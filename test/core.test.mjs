import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, accountEnvironment, codexUsage, claudeUsage, canRedeem, busyCheckout } from '../src/core.mjs';

const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'control-room-test-'));
test('review decisions persist and apply only to the response reviewed', () => {
  const dir = directory();
  try {
    const store = new Store(dir);
    store.createAccount({ name: 'Codex', provider: 'codex' });
    store.data.repos.push({ id: 'repo', name: 'Code', path: '/code' });
    const session = store.createSession({ repoId: 'repo' });
    const first = store.message(session, 'assistant', 'First result');
    session.reviewResultId = first.id;
    store.reviewResult(session.id, { messageId: first.id, decision: 'changes-requested' });
    const restarted = new Store(dir);
    const restored = restarted.find('sessions', session.id);
    assert.equal(restored.resultReview.decision, 'changes-requested');
    const next = restarted.message(restored, 'assistant', 'Revised result');
    restored.reviewResultId = next.id;
    assert.throws(() => restarted.reviewResult(session.id, { messageId: first.id, decision: 'approved' }), /latest checkout changes/);
    restarted.reviewResult(session.id, { messageId: next.id, decision: 'approved' });
    assert.equal(restored.resultReview.messageId, next.id);
    assert.equal(restored.resultReview.decision, 'approved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('existing state gains project grouping without changing repo or session identity', () => {
  const dir = directory();
  const store = new Store(dir);
  store.createAccount({ name: 'Codex', provider: 'codex' });
  store.data.repos.push({ id: 'legacy', name: 'Code', path: '/code' });
  const session = store.createSession({ repoId: 'legacy' });
  delete store.data.projects;
  store.save();
  const migrated = new Store(dir);
  assert.deepEqual(migrated.data.projects, []);
  assert.equal(migrated.find('repos', 'legacy').projectId, '');
  const project = migrated.saveProject({ name: 'TAOM' });
  migrated.updateRepo('legacy', { name: 'Code', projectId: project.id });
  assert.equal(migrated.find('sessions', session.id).repoId, 'legacy');
  assert.equal(migrated.find('sessions', session.id).cwd, '/code');
  assert.throws(() => migrated.saveProject({ name: 'taom' }), /already exists/);
  assert.throws(() => migrated.updateRepo('legacy', { name: 'Changed', projectId: 'missing' }), /not found/);
  assert.equal(migrated.find('repos', 'legacy').name, 'Code');
  const restarted = new Store(dir);
  assert.equal(restarted.find('repos', 'legacy').projectId, project.id);
  assert.equal(restarted.find('projects', project.id).name, 'TAOM');
});
test('profiles isolate credentials and never inherit API billing or provider endpoints', () => {
  const inherited = { PATH: '/bin', LOCALAPPDATA: 'local', ANTHROPIC_API_KEY: 'secret', OPENAI_API_KEY: 'secret', CODEX_HOME: 'old', CLAUDE_CONFIG_DIR: 'old', ANTHROPIC_BASE_URL: 'other', CLAUDE_CODE_OAUTH_TOKEN: 'secret', AWS_PROFILE: 'paid', GOOGLE_APPLICATION_CREDENTIALS: 'paid' };
  const codex = accountEnvironment({ provider: 'codex' }, 'account-a', inherited);
  const claude = accountEnvironment({ provider: 'claude' }, 'account-b', inherited);
  assert.deepEqual(codex, { PATH: '/bin', LOCALAPPDATA: 'local', CODEX_HOME: 'account-a' });
  assert.deepEqual(claude, { PATH: '/bin', LOCALAPPDATA: 'local', CLAUDE_CONFIG_DIR: 'account-b' });
  assert.equal(inherited.ANTHROPIC_API_KEY, 'secret');
});
test('roles select accounts once; later defaults cannot move a live conversation', () => {
  const store = new Store(directory());
  const codex = store.createAccount({ name: 'Codex work', provider: 'codex' });
  const claude = store.createAccount({ name: 'Claude work', provider: 'claude' });
  store.data.repos.push({ id: 'repo', name: 'Project', path: '/project' });
  store.find('roles', 'ui').accountId = codex.id;
  store.find('roles', 'ui').model = 'chosen-model';
  const session = store.createSession({ repoId: 'repo', roleId: 'ui' });
  store.find('roles', 'ui').accountId = claude.id;
  store.data.defaultAccountId = claude.id;
  assert.equal(session.accountId, codex.id);
  assert.equal(session.model, 'chosen-model');
  assert.equal(store.createSession({ repoId: 'repo', roleId: 'ui', accountId: codex.id }).model, '');
  assert.notEqual(store.accountHome(codex), store.accountHome(claude));
});
test('restart preserves history but does not claim interrupted work completed', () => {
  const dir = directory();
  const store = new Store(dir);
  store.createAccount({ name: 'Codex', provider: 'codex' });
  store.data.repos.push({ id: 'repo', path: '/project' });
  const session = store.createSession({ repoId: 'repo' });
  session.status = 'working'; session.remoteId = 'thread-1'; session.approval = { id: 'old' };
  store.message(session, 'user', 'Keep my work'); store.save();
  const restored = new Store(dir).data.sessions[0];
  assert.equal(restored.status, 'interrupted');
  assert.equal(restored.remoteId, 'thread-1');
  assert.equal(restored.messages[0].text, 'Keep my work');
  assert.equal(restored.approval, undefined);
});
test('usage preserves unknown values, provider windows and authoritative blocked state', () => {
  const usage = codexUsage({ ordinaryUsageAllowed: false, rateLimitsByLimitId: {
    codex: { limitId: 'codex', primary: { usedPercent: 37, resetsAt: 1800000000, windowDurationMins: 300 } },
    review: { limitId: 'review', primary: { usedPercent: null, resetsAt: null } }
  } });
  assert.equal(usage.windows[0].percent, 37);
  assert.equal(usage.windows[0].resetsAt, '2027-01-15T08:00:00.000Z');
  assert.equal(usage.windows[1].percent, null);
  assert.equal(usage.windows[1].resetsAt, null);
  assert.equal(usage.ordinaryUsageAllowed, false);
  assert.equal(claudeUsage(null).unavailable, true);
  assert.equal(claudeUsage({ rate_limits: { limits: [] } }).unavailable, false);
  const claude = claudeUsage({ rate_limits: { limits: [{ kind: 'weekly_all', percent: 45, resets_at: '2026-12-10T09:00:00Z' }] } });
  assert.equal(claude.windows[0].percent, 45);
});
test('expired, missing and redeemed reset credits cannot be consumed', () => {
  const usage = { resetCredits: { availableCount: 9, credits: [{ id: 'valid', status: 'available', expiresAt: 200 }, { id: 'expired', status: 'available', expiresAt: 10 }, { id: 'used', status: 'redeemed' }] } };
  assert.equal(canRedeem(usage, 'valid', 100000), true);
  for (const key of ['expired', 'used', 'missing']) assert.equal(canRedeem(usage, key, 100000), false);
  assert.equal(canRedeem({ resetCredits: { availableCount: 1 } }, 'missing'), false);
});
test('same working folder is locked while a session waits for approval', () => {
  const sessions = [{ id: 'a', cwd: '/repo', status: 'approval' }, { id: 'b', cwd: '/repo', status: 'idle' }, { id: 'c', cwd: '/worktree', status: 'idle' }];
  assert.equal(busyCheckout({ sessions }, sessions[1]).id, 'a');
  assert.equal(busyCheckout({ sessions }, sessions[2]), undefined);
});
test('deleting a signed-out profile removes only its private directory and preserves readable history', () => {
  const store = new Store(directory());
  const removed = store.createAccount({ name: 'Remove me', provider: 'codex' });
  const other = store.createAccount({ name: 'Keep me', provider: 'claude' });
  store.data.repos.push({ id: 'repo', path: '/project' });
  const session = store.createSession({ repoId: 'repo', roleId: 'ui' });
  const home = store.accountHome(removed);
  fs.writeFileSync(path.join(home, 'provider-data.txt'), 'test data');
  removed.status = 'connected';
  assert.throws(() => store.deleteAccount(removed.id), /Sign out/);
  assert.equal(fs.existsSync(home), true);
  removed.status = 'signed-out';
  store.deleteAccount(removed.id);
  assert.equal(fs.existsSync(home), false);
  assert.equal(fs.existsSync(store.accountHome(other)), true);
  assert.equal(session.accountDeleted, true);
  assert.equal(session.accountLabel, 'Remove me');
  assert.equal(store.data.defaultAccountId, '');
  assert.equal(store.find('roles', 'ui').requiresAccount, true);
  assert.throws(() => store.createSession({ repoId: 'repo', roleId: 'ui' }), /Choose a new account/);
  assert.equal(store.createSession({ repoId: 'repo', roleId: 'ui', accountId: other.id }).accountId, other.id);
  const restored = new Store(store.directory);
  assert.equal(restored.data.accounts.length, 1);
  assert.equal(restored.data.sessions[0].accountDeleted, true);
});
test('profile deletion refuses active tasks and path traversal identifiers', () => {
  const store = new Store(directory());
  const account = store.createAccount({ name: 'Profile', provider: 'codex' });
  store.data.repos.push({ id: 'repo', path: '/project' });
  const session = store.createSession({ repoId: 'repo' }); session.status = 'working';
  assert.throws(() => store.deleteAccount(account.id), /Stop/);
  session.status = 'idle'; account.id = '../escape';
  assert.throws(() => store.deleteAccount(account.id), /Invalid profile/);
});

test('ungrouped and non-control-tower parents cannot delegate across repositories', () => {
  const store = new Store(directory()); store.createAccount({ name: 'A', provider: 'codex' });
  store.data.repos.push({ id: 'a', path: '/a', projectId: '' }, { id: 'b', path: '/b', projectId: '' });
  const pm = store.createSession({ repoId: 'a' });
  assert.deepEqual(store.taskRepos(pm).map(repo => repo.id), ['a']);
  assert.throws(() => store.createSession({ repoId: 'b', parentId: pm.id }), /project/);
  const project = store.saveProject({ name: 'Project' });
  store.updateRepo('a', { name: 'A', projectId: project.id }); store.updateRepo('b', { name: 'B', projectId: project.id });
  const child = store.createSession({ repoId: 'b', parentId: pm.id, roleId: 'engineering' });
  assert.equal(child.cwd, '/b'); assert.equal(child.parentId, pm.id);
  assert.throws(() => store.createSession({ repoId: 'a', parentId: child.id, roleId: 'research' }), /project/);
  child.status = 'working'; child.currentActions = [{ id: 'stale', label: 'Command' }]; store.save();
  const restored = new Store(store.directory).find('sessions', child.id);
  assert.equal(restored.status, 'interrupted'); assert.equal(restored.currentActions, undefined);
});


test('project teams inherit defaults, isolate overrides and pin existing conversations', () => {
  const store = new Store(directory());
  const a = store.createAccount({ name: 'First', provider: 'codex' });
  const b = store.createAccount({ name: 'Second', provider: 'claude' });
  const p = store.saveProject({ name: 'Project' });
  store.data.repos.push({ id: 'one', path: '/one', projectId: p.id }, { id: 'two', path: '/two' });
  store.saveRole({ id: 'engineering', accountId: a.id, model: 'base', instructions: 'Default rules' });
  const before = store.createSession({ repoId: 'one', roleId: 'engineering' });
  store.saveRole({ id: 'engineering', projectId: p.id, accountId: b.id, model: 'custom', instructions: 'Project rules' });
  const custom = store.createSession({ repoId: 'one', roleId: 'engineering' });
  const unrelated = store.createSession({ repoId: 'two', roleId: 'engineering' });
  assert.equal(custom.accountId, b.id); assert.equal(custom.model, 'custom'); assert.equal(custom.instructions, 'Project rules');
  assert.equal(before.accountId, a.id); assert.equal(before.instructions, 'Default rules'); assert.equal(unrelated.accountId, a.id);
  store.saveRole({ id: 'engineering', projectId: p.id, inherit: true });
  assert.equal(store.roleForRepo('one', 'engineering').accountId, a.id);
  assert.equal(custom.accountId, b.id);
  store.saveRole({ id: 'engineering', projectId: p.id, accountId: b.id, instructions: 'Custom' });
  store.deleteAccount(b.id);
  assert.equal(store.roleForRepo('one', 'engineering').requiresAccount, true);
  assert.throws(() => store.createSession({ repoId: 'one', roleId: 'engineering' }), /Choose a new account/);
});

test('rename preserves account identity, session routing, pins and history across restart', () => {
  const dir = directory(); const store = new Store(dir);
  const account = store.createAccount({ name: 'Old', provider: 'codex' });
  account.identity = { email: 'identity@example.test' }; account.identityKey = 'same';
  store.data.repos.push({ id: 'repo', path: '/repo' });
  const session = store.createSession({ repoId: 'repo' }); session.pinned = true; session.remoteId = 'provider-thread';
  store.message(session, 'user', 'Keep this'); const before = structuredClone(session);
  store.renameAccount(account.id, ' New label '); store.renameSession(session.id, ' New conversation ');
  assert.throws(() => store.renameAccount(account.id, ' ')); assert.throws(() => store.renameSession(session.id, 'x'.repeat(161)));
  assert.deepEqual(account.identity, { email: 'identity@example.test' });
  const saved = new Store(dir).find('sessions', session.id);
  assert.deepEqual(saved, { ...before, title: 'New conversation', accountLabel: 'New label' });
});


test('async profile removal validates sign-out and retains history after removing its directory', async () => {
  const store = new Store(directory()); const account = store.createAccount({ name: 'Temporary', provider: 'codex' });
  store.data.repos.push({ id: 'repo', path: '/repo' }); const session = store.createSession({ repoId: 'repo' });
  const home = store.accountHome(account); account.status = 'connected';
  await assert.rejects(store.deleteAccountAsync(account.id), /Sign out/); assert.equal(fs.existsSync(home), true);
  account.status = 'signed-out'; await store.deleteAccountAsync(account.id);
  assert.equal(fs.existsSync(home), false); assert.equal(session.accountDeleted, true); assert.equal(store.data.accounts.length, 0);
});


test('archiving preserves history, routing and pins; active descendants, queues and images block it', () => {
  const dir = directory(); const store = new Store(dir); store.createAccount({ name: 'Account', provider: 'codex' });
  store.data.repos.push({ id: 'repo', path: '/repo' });
  const parent = store.createSession({ repoId: 'repo' }); parent.pinned = true; parent.remoteId = 'remote';
  store.message(parent, 'user', 'Keep the history'); const before = structuredClone(parent);
  const child = store.createSession({ repoId: 'repo', parentId: parent.id }); child.status = 'working';
  assert.throws(() => store.archiveSession(parent.id, true), /active work/); child.status = 'idle'; child.queue = { state: 'paused' };
  assert.throws(() => store.archiveSession(parent.id, true), /queued/); delete child.queue;
  store.data.imageJobs = [{ sessionId: child.id, status: 'approval' }]; assert.throws(() => store.archiveSession(parent.id, true), /image/);
  store.data.imageJobs[0].status = 'complete'; store.archiveSession(parent.id, true);
  assert.equal(parent.archived, true); assert.equal(child.archived, undefined); assert.equal(parent.pinned, true);
  assert.throws(() => store.createSession({ repoId: 'repo', parentId: parent.id }), /Restore the parent/);
  assert.throws(() => store.archiveSession(parent.id, 'false'), /Choose whether/);
  const reopened = new Store(dir); assert.equal(reopened.find('sessions', parent.id).archived, true);
  reopened.archiveSession(parent.id, false);
  assert.deepEqual(reopened.find('sessions', parent.id), { ...before, archived: false });
});

test('templates persist scoped briefs, validate ownership and never freeze account routing', () => {
  const dir = directory(); const store = new Store(dir);
  const a = store.createAccount({ name: 'First', provider: 'codex' }); const b = store.createAccount({ name: 'Second', provider: 'claude' });
  const project = store.saveProject({ name: 'Project' }); const other = store.saveProject({ name: 'Other' });
  store.data.repos.push({ id: 'one', path: '/one', projectId: project.id }, { id: 'other', path: '/other', projectId: other.id });
  const input = { name: 'Review UI', projectId: project.id, repoId: 'one', roleId: 'ui', brief: 'Check the interface', worktree: true, accountId: a.id, model: 'do-not-save' };
  const template = store.saveTemplate(input); assert.equal(template.accountId, undefined); assert.equal(template.model, undefined);
  assert.throws(() => store.saveTemplate({ ...input, repoId: 'other' }), /template project/);
  assert.throws(() => store.saveTemplate({ ...input, projectId: '' }), /template project/);
  assert.throws(() => store.saveTemplate({ ...input, name: 'review ui' }), /already exists/);
  assert.throws(() => store.saveTemplate({ ...input, name: 'Bad', brief: ' ' }), /Task brief/);
  store.saveRole({ id: 'ui', projectId: project.id, accountId: b.id, model: 'new-model', instructions: 'Latest instructions' });
  const session = store.createSession({ repoId: 'one', roleId: template.roleId, templateId: template.id });
  assert.equal(session.accountId, b.id); assert.equal(session.model, 'new-model'); assert.equal(session.status, 'idle'); assert.equal(session.messages.length, 0);
  assert.throws(() => store.createSession({ repoId: 'other', templateId: template.id }), /another project/);
  store.saveTemplate({ ...input, name: 'Updated', brief: 'New brief' }, template.id); assert.equal(session.templateName, 'Review UI');
  const restored = new Store(dir); assert.equal(restored.find('templates', template.id).brief, 'New brief');
  restored.deleteTemplate(template.id); assert.equal(restored.data.templates.length, 0); assert.equal(restored.find('sessions', session.id).templateName, 'Review UI');
});
