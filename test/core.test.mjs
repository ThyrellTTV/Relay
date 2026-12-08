import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, accountEnvironment, codexUsage, claudeUsage, canRedeem, busyCheckout } from '../src/core.mjs';

const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'control-room-test-'));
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
