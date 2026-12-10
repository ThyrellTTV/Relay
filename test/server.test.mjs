import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { createApp } from '../src/server.mjs';
import { codexUsage } from '../src/core.mjs';

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-api-test-'));
  const repo = path.join(directory, 'repo'); fs.mkdirSync(repo);
  execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true, stdio: 'ignore' });
  const calls = [];
  const prompts = [];
  let resetFails = true;
  const resetData = { rateLimits: { primary: { usedPercent: 100 } }, rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'credit-1', status: 'available', expiresAt: null }] } };
  const app = await createApp({ directory: path.join(directory, 'state'), providerFactory: store => ({
    run: async (session, prompt) => { calls.push(session.id); prompts.push(prompt); session.status = 'working'; store.save(); },
    stop: async session => { session.status = 'interrupted'; store.save(); },
    finish: (session, status, message) => { session.status = status; store.message(session, 'system', message); store.save(); },
    close() {},
    removeProfile: async account => store.deleteAccount(account.id),
    refresh: async account => { account.usage = codexUsage(resetData); store.save(); },
    codex: async () => ({ request: async (method, params) => {
      if (method === 'account/rateLimits/read') return resetData;
      calls.push({ method, params });
      if (resetFails) { resetFails = false; throw new Error('Connection lost after request'); }
      return { outcome: 'alreadyRedeemed' };
    } })
  }) });
  const url = await app.listen(0);
  t.after(() => app.close());
  const initial = await (await fetch(`${url}/api/state`)).json();
  const post = async (endpoint, data, extra = {}) => {
    const response = await fetch(`${url}/api/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Token': initial.token, ...extra }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  return { app, url, post, repo, calls, prompts };
}
test('independent conversations can work in the same repository at the same time', async t => {
  const { app, post, repo, calls } = await fixture(t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, 'note.txt'), 'committed');
  git('add', 'note.txt');
  git('-c', 'user.name=Relay Test', '-c', 'user.email=relay@example.test', 'commit', '-m', 'Initial commit');
  const registration = (await post('repos', { path: repo })).data;
  const account = (await post('accounts', { name: 'Test', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const first = (await post('sessions', { repoId: registration.id, title: 'First task' })).data;
  assert.equal((await post(`sessions/${first.id}/send`, { text: 'Start first task' })).status, 200);
  fs.writeFileSync(path.join(first.cwd, 'note.txt'), 'first task edits');

  const second = await post('sessions', { repoId: registration.id, title: 'Second task', worktree: true });
  assert.equal(second.status, 200);
  assert.equal(second.data.repoId, first.repoId);
  assert.equal(second.data.accountId, first.accountId);
  assert.ok(second.data.branch);
  assert.notEqual(second.data.cwd, first.cwd);
  assert.equal(fs.readFileSync(path.join(second.data.cwd, 'note.txt'), 'utf8'), 'committed');
  assert.equal((await post(`sessions/${second.data.id}/send`, { text: 'Start second task' })).status, 200);
  assert.deepEqual(calls, [first.id, second.data.id]);

  const shared = (await post('sessions', { repoId: registration.id })).data;
  const blocked = await post(`sessions/${shared.id}/send`, { text: 'Start in the same folder' });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /First task is using this working folder/);
  assert.deepEqual(calls, [first.id, second.data.id]);
});

test('ordinary workspace folders support conversations and queue specialists when the folder is busy', async t => {
  const { app, post, repo, calls, prompts } = await fixture(t);
  const folder = fs.mkdtempSync(path.join(path.dirname(repo), 'plain-'));
  const project = (await post('projects', { name: 'Local project' })).data;
  const registration = await post('repos', { path: folder, projectId: project.id });
  assert.equal(registration.status, 200);
  assert.equal(registration.data.git, false);
  assert.equal(registration.data.path, fs.realpathSync(folder));
  assert.equal(fs.existsSync(path.join(folder, '.git')), false);
  assert.equal((await post('repos', { path: path.join(folder, 'missing') })).status, 400);
  fs.writeFileSync(path.join(folder, 'note.txt'), 'existing work');
  assert.equal((await post('repos', { path: path.join(folder, 'note.txt') })).status, 400);
  const childPath = path.join(repo, 'nested');
  fs.mkdirSync(childPath);
  const gitRepo = (await post('repos', { path: childPath })).data;
  assert.equal(gitRepo.git, true);
  assert.equal(gitRepo.path, fs.realpathSync(repo));

  const account = (await post('accounts', { name: 'Test', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  assert.equal((await post('sessions', { repoId: registration.data.id, worktree: true })).status, 400);
  assert.equal(app.store.data.sessions.length, 0);
  const parent = (await post('sessions', { repoId: registration.data.id })).data;
  assert.equal(parent.cwd, registration.data.path);
  assert.equal(parent.reviewBase, undefined);
  assert.equal((await post(`sessions/${parent.id}/changes`, {})).status, 400);
  assert.equal((await post(`sessions/${parent.id}/send`, { text: 'Start working' })).status, 200);
  const parentSession = app.store.find('sessions', parent.id);
  const capability = app.providers.agentConnection(parentSession);
  const response = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/assign_task`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN },
    body: JSON.stringify({ roleId: 'engineering', title: 'Follow-up', brief: 'Review the folder.' })
  });
  assert.equal(response.status, 200);
  const task = await response.json();
  assert.equal(task.status, 'queued');
  assert.equal(task.cwd, registration.data.path);
  assert.deepEqual(calls, [parent.id]);
  await app.queue.tick();
  parentSession.status = 'idle';
  app.store.find('accounts', account.id).usage = { ordinaryUsageAllowed: true, observedAt: new Date().toISOString(), windows: [] };
  await app.queue.tick();
  assert.deepEqual(calls, [parent.id, task.taskId]);
  const specialist = app.store.find('sessions', task.taskId);
  assert.equal(specialist.messages.find(message => message.text === 'Review the folder.').sender, 'control-tower');
  specialist.status = 'idle';
  assert.equal((await post(`sessions/${specialist.id}/send`, { text: 'My follow-up', sender: 'control-tower' })).status, 200);
  assert.equal(specialist.messages.find(message => message.text === 'My follow-up').sender, undefined);
  app.providers.stop = async () => assert.fail('A PM follow-up must leave the specialist running.');
  const endpoint = `sessions/${parent.id}`;
  const file = { kind: 'file', name: 'review.txt', encoded: Buffer.from('new details').toString('base64') };
  const before = calls.length;
  assert.deepEqual((await post(`${endpoint}/send`, { text: 'First update' })).data, { ok: true, waitingForFolder: true });
  assert.deepEqual((await post(`${endpoint}/send`, { text: 'Priority update', attachments: [file] })).data, { ok: true, waitingForFolder: true });
  const priority = parentSession.followups[1];
  assert.deepEqual((await post(`${endpoint}/followup-steer`, { messageId: priority.id })).data, { ok: true, waitingForFolder: true });
  assert.equal(parentSession.followups[0], priority);
  assert.equal(calls.length, before);
  assert.equal(specialist.status, 'working');
  specialist.status = 'idle';
  app.providers.onTurnFinished(specialist, 'idle');
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1), parent.id);
  assert.match(prompts.at(-1), /^Priority update/);
  assert.match(prompts.at(-1), /review\.txt/);
  assert.deepEqual(parentSession.messages.at(-1).imageIds, priority.imageIds);
  parentSession.status = 'idle';
  app.providers.onTurnFinished(parentSession, 'idle');
  assert.equal(prompts.at(-1), 'First update');
  assert.deepEqual(parentSession.followups, []);
});

test('context continuation queues one fresh session with the same routing and injects its handover', async t => {
  const { app, post, calls, prompts } = await fixture(t);
  const created = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  const account = app.store.find('accounts', created.id);
  Object.assign(account, { status: 'connected', identityKey: 'work' });
  app.providers.refresh = async profile => {
    profile.usage = { ordinaryUsageAllowed: true, observedAt: new Date().toISOString() };
  };
  const chat = app.store.createSession({ standalone: true, roleId: 'research', accountId: account.id, model: 'pinned-model' });
  Object.assign(chat, { remoteId: 'old-thread', identityKey: account.identityKey, relayToolPermission: { version: 1 } });
  app.store.message(chat, 'user', 'Compare the two options.');
  app.store.message(chat, 'assistant', 'Option one is faster. Pricing remains open.');
  app.providers.onContextLimit(chat, 150_000);
  app.providers.onContextLimit(chat, 150_001);
  await app.queue.tick();
  const next = app.store.find('sessions', chat.contextSuccessorId);
  assert.deepEqual(calls, [next.id]);
  assert.equal(app.store.data.sessions.length, 2);
  for (const key of ['roleId', 'accountId', 'model', 'cwd', 'identityKey']) assert.equal(next[key], chat[key]);
  assert.equal(next.contextPredecessorId, chat.id);
  assert.equal(next.remoteId, undefined);
  assert.equal(next.relayToolPermission, undefined);
  assert.equal(next.messages.find(message => message.role === 'user').sender, 'relay');
  assert.match(prompts[0], /Compare the two options/);
  assert.match(prompts[0], /Pricing remains open/);
  assert.equal((await post(`sessions/${chat.id}/send`, { text: 'Do not resume the old thread' })).status, 400);
});
test('trust API stops affected turns, enforces app authorization and supports revocation', async t => {
  const { app, url, post, repo } = await fixture(t);
  const account = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const project = (await post('projects', { name: 'Test' })).data;
  const registered = (await post('repos', { path: repo, projectId: project.id })).data;
  const session = (await post('sessions', { repoId: registered.id })).data;
  await post(`sessions/${session.id}/send`, { text: 'Start' });
  assert.equal((await post('trust', { scope: 'project', id: project.id, allow: true })).status, 200);
  assert.equal(app.store.find('sessions', session.id).status, 'interrupted');
  assert.equal(app.store.find('projects', project.id).trust.version, 1);
  await post(`sessions/${session.id}/send`, { text: 'Continue' });
  assert.equal((await post(`repos/${registered.id}`, { name: 'Move', projectId: '' })).status, 400);
  await post('trust', { scope: 'project', id: project.id, allow: false });
  assert.equal(app.store.find('sessions', session.id).status, 'interrupted');
  assert.equal(app.store.find('projects', project.id).trust, undefined);
  const unauthorized = await fetch(url + '/api/trust', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'repo', id: registered.id, allow: true }) });
  assert.equal(unauthorized.status, 403);
  assert.equal((await post('trust', { scope: 'all', allow: true })).status, 400);
});

test('standalone API sends with pinned account, blocks Git operations, and supports account handoff', async t => {
  const { app, post, calls } = await fixture(t);
  const account = (await post('accounts', { name: 'First', provider: 'codex' })).data;
  const second = (await post('accounts', { name: 'Second', provider: 'claude' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const chat = (await post('sessions', { standalone: true, accountId: account.id, title: 'General' })).data;
  assert.equal(chat.repoId, ''); assert.ok(fs.existsSync(chat.cwd));
  assert.equal((await post(`sessions/${chat.id}/changes`, {})).status, 400);
  assert.equal((await post(`sessions/${chat.id}/branchline`, {})).status, 400);
  assert.equal((await post(`sessions/${chat.id}/send`, { text: 'Hello' })).status, 200);
  assert.deepEqual(calls, [chat.id]);
  await post(`sessions/${chat.id}/stop`, {});
  const handoff = (await post(`sessions/${chat.id}/account-handoff`, { accountId: second.id })).data.session;
  assert.equal(handoff.standalone, true); assert.equal(handoff.cwd, chat.cwd); assert.equal(handoff.accountId, second.id);
  assert.equal(app.providers.agentConnection(chat).CONTROL_ROOM_AGENT_ROLE, 'standalone');
});

test('a user image is validated, stored in the conversation, and passed to the provider', async t => {
  const { app, post } = await fixture(t);
  const account = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const session = app.store.createSession({ standalone: true, accountId: account.id });
  let delivered;
  app.providers.run = async (_session, _prompt, image) => { delivered = image; };
  const endpoint = `sessions/${session.id}/send`;
  assert.equal((await post(endpoint, { text: '', attachment: { url: 'https://example.com/image.png' } })).status, 400);
  const encoded = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXZkAAAAASUVORK5CYII=';
  assert.equal((await post(endpoint, { text: '', attachment: { name: 'sample.png', url: `data:image/png;base64,${encoded}` } })).status, 200);
  assert.equal(delivered.encoded, encoded);
  assert.deepEqual(session.messages.at(-1).imageIds, [delivered.id]);
  assert.equal(session.messages.at(-1).role, 'user');
});
test('a queued file reaches the provider as a readable copy and downloads from the transcript', async t => {
  const { app, url, post, prompts } = await fixture(t);
  const account = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const session = app.store.createSession({ standalone: true, accountId: account.id });
  const endpoint = `sessions/${session.id}`;
  assert.equal((await post(`${endpoint}/send`, { text: 'Start working' })).status, 200);
  const content = Buffer.from([0, 255, 7]);
  const file = { kind: 'file', name: '../sample.dat', encoded: content.toString('base64') };
  assert.equal((await post(`${endpoint}/followup`, { text: '', attachments: [file] })).status, 200);
  assert.equal(prompts.length, 1);
  session.status = 'idle';
  app.providers.onTurnFinished(session, 'idle');
  assert.match(prompts[1], /^Please look at the attached files\./);
  const [delivered] = JSON.parse(prompts[1].slice(prompts[1].indexOf('\n[') + 1));
  assert.equal(delivered.name, 'sample.dat');
  assert.deepEqual(fs.readFileSync(delivered.path), content);
  const state = await (await fetch(`${url}/api/state`)).json();
  const attachment = state.images.find(item => item.id === session.messages.at(-1).imageIds[0]);
  assert.equal(attachment.kind, 'file');
  const response = await fetch(url + attachment.url);
  assert.match(response.headers.get('content-disposition'), /^attachment/);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
});
test('API rejects cross-origin requests and missing mutation tokens', async t => {
  const { url, post } = await fixture(t);
  assert.equal((await post('accounts', { name: 'A', provider: 'codex' }, { Origin: 'https://unrelated.example' })).status, 403);
  const response = await fetch(`${url}/api/accounts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 403);
  const reboundStatus = await new Promise((resolve, reject) => {
    http.get(`${url}/api/state`, { headers: { Host: 'attacker.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(reboundStatus, 403);
});
test('sessions pin accounts, persist drafts as messages and serialize shared-checkout work', async t => {
  const { app, post, repo } = await fixture(t);
  const account = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const project = (await post('repos', { path: repo })).data;
  const first = (await post('sessions', { repoId: project.id })).data;
  const second = (await post('sessions', { repoId: project.id, roleId: 'ui' })).data;
  assert.equal((await post(`sessions/${first.id}/send`, { text: 'Investigate this' })).status, 200);
  assert.equal((await post(`sessions/${second.id}/send`, { text: 'Write concurrently' })).status, 400);
  assert.equal(app.store.find('sessions', second.id).messages.length, 0);
  assert.equal(app.store.find('sessions', first.id).messages[0].text, 'Investigate this');
  await post(`sessions/${first.id}/stop`, {});
  assert.equal((await post(`sessions/${second.id}/send`, { text: 'Now work' })).status, 200);
});
test('reset needs explicit account confirmation and retries reuse the original idempotency key', async t => {
  const { app, post, calls } = await fixture(t);
  const account = (await post('accounts', { name: 'Codex work', provider: 'codex' })).data;
  assert.equal((await post(`accounts/${account.id}/reset`, { confirmation: 'wrong', creditId: 'credit-1' })).status, 400);
  assert.equal(calls.length, 0);
  const first = await post(`accounts/${account.id}/reset`, { confirmation: account.name, creditId: 'credit-1' });
  assert.equal(first.status, 400);
  const key = app.store.find('accounts', account.id).resetAttempt.idempotencyKey;
  assert.equal((await post(`accounts/${account.id}/reset`, { confirmation: account.name, creditId: 'another-credit' })).status, 400);
  const second = await post(`accounts/${account.id}/reset`, { confirmation: account.name, creditId: 'credit-1' });
  assert.equal(second.data.outcome, 'alreadyRedeemed');
  assert.equal(calls[0].params.idempotencyKey, key);
  assert.equal(calls[1].params.idempotencyKey, key);
});
test('workspace registration requires an absolute folder path', async t => {
  const { post } = await fixture(t);
  assert.equal((await post('repos', { path: '.' })).status, 400);
  assert.equal((await post('repos', { path: '' })).status, 400);
});
test('PM capability is scoped to its session and exposes configured routing', async t => {
  const { app, post, repo, url } = await fixture(t);
  const account = (await post('accounts', { name: 'Work', provider: 'codex' })).data;
  const project = (await post('repos', { path: repo })).data;
  const pm = (await post('sessions', { repoId: project.id })).data;
  const connection = app.providers.agentConnection(pm);
  const response = await fetch(`${connection.CONTROL_ROOM_AGENT_URL}/list_team`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': connection.CONTROL_ROOM_AGENT_TOKEN }, body: '{}' });
  assert.equal(response.status, 200);
  const team = await response.json();
  assert.equal(team.roles.find(r => r.id === 'ui').account.name, account.name);
  assert.equal(team.roles.some(r => r.id === 'pm'), false);
  const unauthorized = await fetch(`${url}/agent/${pm.id}/list_team`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': 'wrong' }, body: '{}' });
  assert.equal(unauthorized.status, 403);
});
test('delete endpoint confirms the profile, requires sign-out and removes its state', async t => {
  const { app, post } = await fixture(t);
  const account = (await post('accounts', { name: 'Temporary profile', provider: 'codex' })).data;
  assert.equal((await post(`accounts/${account.id}/delete`, { confirmation: 'wrong' })).status, 400);
  assert.equal(app.store.data.accounts.length, 1);
  app.store.find('accounts', account.id).status = 'connected';
  assert.equal((await post(`accounts/${account.id}/delete`, { confirmation: account.name })).status, 400);
  app.store.find('accounts', account.id).status = 'signed-out';
  assert.equal((await post(`accounts/${account.id}/delete`, { confirmation: account.name })).status, 200);
  assert.equal(app.store.data.accounts.length, 0);
});

test('projects group repositories, validate assignments and preserve existing conversations', async t => {
  const { app, post, repo } = await fixture(t);
  const first = (await post('projects', { name: 'TAOM' })).data;
  const second = (await post('projects', { name: 'Other project' })).data;
  assert.equal((await post('projects', { name: ' taom ' })).status, 400);
  assert.equal((await post('projects', { name: ' ' })).status, 400);
  assert.equal((await post('repos', { path: repo, projectId: 'missing' })).status, 400);
  const registered = (await post('repos', { path: repo, name: 'Code', projectId: first.id })).data;
  assert.equal(registered.projectId, first.id);
  await post('accounts', { name: 'Test account', provider: 'codex' });
  const session = (await post('sessions', { repoId: registered.id })).data;
  assert.equal((await post('repos', { path: repo, projectId: second.id })).status, 400);
  assert.equal(app.store.data.repos.length, 1);
  assert.equal((await post(`repos/${registered.id}`, { name: 'Moved code', projectId: second.id })).status, 200);
  assert.equal(app.store.find('sessions', session.id).repoId, registered.id);
  assert.equal(app.store.find('sessions', session.id).cwd, registered.path);
  assert.equal((await post(`projects/${second.id}`, { name: 'Renamed project' })).data.name, 'Renamed project');
  assert.equal((await post(`repos/${registered.id}`, { name: 'Code', projectId: '' })).data.projectId, '');
});

test('specialists publish images with scoped capabilities; saved previews require their signed key', async t => {
  const { app, url, post, repo } = await fixture(t);
  await post('accounts', { name: 'Test', provider: 'codex' });
  const registered = (await post('repos', { path: repo })).data;
  const parent = (await post('sessions', { repoId: registered.id })).data;
  const task = (await post('sessions', { repoId: registered.id, roleId: 'ui', parentId: parent.id })).data;
  const other = (await post('sessions', { repoId: registered.id, roleId: 'engineering' })).data;
  const capability = app.providers.agentConnection(task);
  const headers = { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN };
  fs.writeFileSync(path.join(repo, 'mockup.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>');
  const published = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/publish_image`, { method: 'POST', headers, body: JSON.stringify({ path: 'mockup.svg', caption: 'Candidate' }) });
  assert.equal(published.status, 200);
  assert.equal((await published.json()).displayedInParent, true);
  assert.equal((await fetch(`${url}/agent/${other.id}/publish_image`, { method: 'POST', headers, body: '{}' })).status, 403);
  assert.equal((await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/assign_task`, { method: 'POST', headers, body: '{}' })).status, 403);
  const state = await (await fetch(`${url}/api/state`)).json();
  const image = state.images[0];
  assert.equal((await fetch(`${url}/api/images/${image.id}`)).status, 403);
  const response = await fetch(`${url}${image.url}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/svg+xml');
  assert.match(response.headers.get('content-security-policy'), /sandbox; default-src 'none'/);
  assert.match(await response.text(), /<svg/);
  const download = await fetch(`${url}${image.url}&download=1`);
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  assert.equal((await fetch(`${url}${image.url}`, { headers: { Origin: 'https://unrelated.example' } })).status, 403);
  assert.deepEqual(app.store.find('sessions', parent.id).messages.at(-1).imageIds, [image.id]);
});
test('session capability can request images but cannot approve credit spending or read unrelated jobs', async t => {
  const { app, url, post, repo } = await fixture(t);
  const account = app.store.createAccount({ name: 'Images', provider: 'codex' });
  app.store.data.repos.push({ id: 'image-repo', name: 'Images', path: repo });
  const session = app.store.createSession({ repoId: 'image-repo', accountId: account.id, roleId: 'ui' });
  session.relayToolPermission = { version: 1 };
  Object.assign(app.imagine.state, { status: 'connected', workspaceId: 'org', workspaces: [{ id: 'org', name: 'Studio' }] });
  const capability = app.providers.agentConnection(session);
  const headers = { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN };
  const requested = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/request_image`, { method: 'POST', headers, body: JSON.stringify({ requestId: 'one', prompt: 'Candidate' }) });
  assert.equal(requested.status, 200);
  const job = await requested.json(); assert.equal(job.status, 'approval');
  const approve = await fetch(`${url}/api/imagine/decide`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id, allow: true }) });
  assert.equal(approve.status, 403);
  const declined = await post('imagine/decide', { jobId: job.id, allow: false });
  assert.equal(declined.status, 200);
  assert.equal(app.store.find('imageJobs', job.id).status, 'declined');
});

test('only the app can set conversation trust and approval requests forward explicit remember intent', async t => {
  const { app, url, post, repo } = await fixture(t);
  app.store.createAccount({ name: 'Permissions', provider: 'codex' });
  app.store.data.repos.push({ id: 'permissions-repo', name: 'Permissions', path: repo });
  const session = app.store.createSession({ repoId: 'permissions-repo' });
  let allowed = null, answer;
  app.providers.setRelayToolsAllowed = (target, allow) => { assert.equal(target.id, session.id); allowed = allow; };
  app.providers.answer = (id, value) => { answer = { id, ...value }; };
  const capability = app.providers.agentConnection(session);
  const denied = await fetch(`${url}/api/sessions/${session.id}/relay-tool-permission`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify({ allow: true }) });
  assert.equal(denied.status, 403); assert.equal(allowed, null);
  assert.equal((await post(`sessions/${session.id}/relay-tool-permission`, { allow: 'true' })).status, 400);
  assert.equal((await post(`sessions/${session.id}/relay-tool-permission`, { allow: true })).status, 200); assert.equal(allowed, true);
  await post(`sessions/${session.id}/relay-tool-permission`, { allow: false }); assert.equal(allowed, false);
  await post('approvals', { id: 'pending', allow: true, rememberRelayTools: true });
  assert.equal(answer.rememberRelayTools, true);
});
test('pinning is a persisted app-only preference and does not change task state or recency', async t => {
  const { app, url, post, repo, calls } = await fixture(t);
  app.store.createAccount({ name: 'Pin test', provider: 'codex' });
  app.store.data.repos.push({ id: 'pin-repo', name: 'Pin repo', path: repo });
  const session = app.store.createSession({ repoId: 'pin-repo' });
  const updatedAt = session.updatedAt;
  assert.equal((await post(`sessions/${session.id}/pin`, { pinned: 'true' })).status, 400);
  assert.equal((await post(`sessions/${session.id}/pin`, { pinned: true }, { 'X-Control-Room-Token': '' })).status, 403);
  assert.equal((await post(`sessions/${session.id}/pin`, { pinned: true })).status, 200);
  const saved = JSON.parse(fs.readFileSync(app.store.file, 'utf8')).sessions.find(item => item.id === session.id);
  assert.equal(saved.pinned, true); assert.equal(session.updatedAt, updatedAt); assert.equal(session.status, 'idle'); assert.equal(calls.length, 0);
  assert.equal((await (await fetch(`${url}/api/state`)).json()).sessions.find(item => item.id === session.id).pinned, true);
  await post(`sessions/${session.id}/pin`, { pinned: false }); assert.equal(session.pinned, false);
});
test('progress capability reports only its own specialist and is readable by its parent', async t => {
  const { app, url, repo } = await fixture(t);
  app.store.createAccount({ name: 'Progress test', provider: 'codex' });
  app.store.data.repos.push({ id: 'progress-repo', name: 'Progress', path: repo });
  const parent = app.store.createSession({ repoId: 'progress-repo' });
  const child = app.store.createSession({ repoId: 'progress-repo', parentId: parent.id, roleId: 'engineering' });
  child.status = 'working';
  const capability = app.providers.agentConnection(child);
  const payload = { updateId: 'finding', status: 'progress', message: 'Located the configuration error.', sessionId: parent.id, roleName: 'Fake reviewer' };
  const denied = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/report_progress`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(denied.status, 403);
  const response = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/report_progress`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify(payload) });
  assert.equal(response.status, 200);
  assert.equal(parent.messages.at(-1).progress.roleName, 'Engineering');
  assert.equal(parent.messages.at(-1).sourceSessionId, child.id);
  const pm = app.providers.agentConnection(parent);
  const taskStatus = await (await fetch(`${pm.CONTROL_ROOM_AGENT_URL}/task_status`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': pm.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify({ taskId: child.id }) })).json();
  assert.equal(taskStatus.progress.at(-1).text, payload.message);
  const publicState = await (await fetch(`${url}/api/state`)).json();
  assert.equal(publicState.sessions.find(item => item.id === parent.id).messages.at(-1).role, 'progress');
});

test('project dispatch uses the chosen repository HEAD and rejects repositories outside its scope', async t => {
  const { app, post, repo, calls } = await fixture(t);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd, name) => {
    fs.writeFileSync(path.join(cwd, 'owner.txt'), name);
    git(cwd, 'add', '.'); git(cwd, '-c', 'user.name=Relay test', '-c', 'user.email=test@example.invalid', 'commit', '-m', name);
  };
  commit(repo, 'Code');
  const assets = path.join(path.dirname(repo), 'assets'); fs.mkdirSync(assets);
  git(assets, 'init', '-b', 'main'); commit(assets, 'Assets');
  const unrelated = path.join(path.dirname(repo), 'unrelated'); fs.mkdirSync(unrelated); git(unrelated, 'init', '-b', 'main');
  const account = (await post('accounts', { name: 'Selected Codex', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const project = (await post('projects', { name: 'Shared project' })).data;
  const codeRepo = (await post('repos', { name: 'Code', path: repo, projectId: project.id })).data;
  const assetsRepo = (await post('repos', { name: 'Assets', path: assets, projectId: project.id })).data;
  const outsideRepo = (await post('repos', { name: 'Unrelated', path: unrelated })).data;
  const pm = (await post('sessions', { repoId: codeRepo.id })).data;
  const capability = app.providers.agentConnection(pm);
  const agentPost = async (action, input = {}) => {
    const response = await fetch(`${capability.CONTROL_ROOM_AGENT_URL}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify(input) });
    return { status: response.status, data: await response.json() };
  };
  const team = await agentPost('list_team');
  assert.deepEqual(team.data.repositories.map(r => r.id).sort(), [codeRepo.id, assetsRepo.id].sort());
  const before = app.store.data.sessions.length;
  const rejected = await agentPost('assign_task', { repoId: outsideRepo.id, roleId: 'engineering', title: 'Forbidden', brief: 'Do not run' });
  assert.equal(rejected.status, 400);
  assert.equal(app.store.data.sessions.length, before);
  assert.equal(calls.length, 0);
  assert.equal((await post('sessions', { repoId: outsideRepo.id, parentId: pm.id, roleId: 'engineering' })).status, 400);
  const dispatched = await agentPost('assign_task', { repoId: assetsRepo.id, roleId: 'engineering', title: 'Asset task', brief: 'Inspect the target checkout only.' });
  assert.equal(dispatched.status, 200);
  assert.equal(dispatched.data.repoId, assetsRepo.id);
  const child = app.store.find('sessions', dispatched.data.taskId);
  assert.equal(child.messages.find(message => message.role === 'user').sender, 'control-tower');
  assert.equal(child.parentId, pm.id); assert.equal(child.accountId, account.id);
  assert.notEqual(child.cwd, assets);
  assert.equal(fs.readFileSync(path.join(child.cwd, 'owner.txt'), 'utf8'), 'Assets');
  assert.equal(git(child.cwd, 'rev-parse', 'HEAD'), git(assets, 'rev-parse', 'HEAD'));
  assert.equal(app.store.find('sessions', pm.id).messages.at(-1).sourceSessionId, child.id);
  assert.equal((await agentPost('task_status', { taskId: child.id })).data.repository, 'Assets');
  assert.equal((await post(`sessions/${child.id}/handoff`, {})).status, 400, 'No invented response to hand off');
  app.store.message(child, 'assistant', 'Asset result');
  assert.equal((await post(`sessions/${child.id}/handoff`, {})).status, 200);
  assert.match(app.store.find('sessions', pm.id).messages.at(-1).text, /Asset result/);
  const defaultTask = await agentPost('assign_task', { roleId: 'research', title: 'Default repo', brief: 'Check the code' });
  assert.equal(defaultTask.status, 200);
  assert.equal(fs.readFileSync(path.join(defaultTask.data.cwd, 'owner.txt'), 'utf8'), 'Code');
  // Project regrouping is checked at each dispatch, not cached in a capability.
  await post(`sessions/${child.id}/stop`, {});
  assert.equal((await post(`repos/${assetsRepo.id}`, { name: 'Assets', projectId: '' })).status, 200);
  assert.equal((await agentPost('assign_task', { repoId: assetsRepo.id, roleId: 'engineering', title: 'Moved', brief: 'No' })).status, 400);
});

test('review endpoints use the pinned checkout and require the app token', async t => {
  const { app, url, post, repo } = await fixture(t);
  fs.writeFileSync(path.join(repo, 'initial.txt'), 'before');
  execFileSync('git', ['-C', repo, 'add', '.'], { windowsHide: true });
  execFileSync('git', ['-C', repo, '-c', 'user.name=Review test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Initial'], { windowsHide: true });
  await post('accounts', { name: 'A', provider: 'codex' });
  const registered = (await post('repos', { path: repo })).data;
  const session = (await post('sessions', { repoId: registered.id })).data;
  assert.match(session.reviewBase.commit, /^[a-f0-9]{40,64}$/);
  fs.writeFileSync(path.join(repo, 'initial.txt'), 'after');
  const changes = await post(`sessions/${session.id}/changes`, { mode: 'baseline' });
  assert.equal(changes.status, 200); assert.equal(changes.data.files[0].path, 'initial.txt');
  const diff = await post(`sessions/${session.id}/diff`, { mode: 'baseline', path: 'initial.txt' }); assert.match(diff.data.text, /after/);
  const capability = app.providers.agentConnection(app.store.find('sessions', session.id));
  const unauthorized = await fetch(`${url}/api/sessions/${session.id}/diff`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify({ mode: 'baseline', path: 'initial.txt' }) });
  assert.equal(unauthorized.status, 403);
  const revoke = await fetch(`${url}/api/sessions/${session.id}/revoke-command`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': capability.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify({ permissionId: 'anything' }) });
  assert.equal(revoke.status, 403);
  assert.equal((await post(`sessions/${session.id}/diff`, { mode: 'baseline', path: '../state/state.json' })).status, 400);
});


test('rename and queue APIs preserve identities and require explicit handoff to a new account', async t => {
  const { app, post, repo, calls } = await fixture(t);
  const first = (await post('accounts', { name: 'First', provider: 'codex' })).data;
  const second = (await post('accounts', { name: 'Second', provider: 'claude' })).data;
  const account = app.store.find('accounts', first.id); account.status = 'connected'; account.identityKey = 'same';
  const repository = (await post('repos', { path: repo })).data;
  const original = (await post('sessions', { repoId: repository.id })).data;
  const session = app.store.find('sessions', original.id); session.remoteId = 'opaque'; session.relayToolPermission = { allowed: true }; session.commandPermissions = [{ id: 'secret-grant' }];
  assert.equal((await post('accounts/' + first.id + '/rename', { name: 'Renamed' })).status, 200);
  assert.equal((await post('sessions/' + session.id + '/rename', { title: 'Renamed conversation' })).status, 200);
  assert.equal(account.identityKey, 'same'); assert.equal(session.accountLabel, 'Renamed'); assert.equal(session.remoteId, 'opaque');
  assert.equal((await post('sessions/' + session.id + '/queue', { text: 'Continue request' })).status, 200);
  await app.queue.tick(); assert.equal(session.status, 'queued'); assert.equal(calls.length, 0);
  assert.equal((await post('sessions/' + session.id + '/send', { text: 'Duplicate' })).status, 400);
  assert.equal((await post('sessions/' + session.id + '/queue', { text: 'Duplicate' })).status, 400);
  assert.equal((await post('sessions/' + session.id + '/account-handoff', { accountId: second.id })).status, 400);
  const handed = await post('sessions/' + session.id + '/account-handoff', { accountId: second.id, cancelQueued: true });
  assert.equal(handed.status, 200); assert.equal(session.queue, undefined); assert.match(handed.data.draft, /Continue request/);
  const next = app.store.find('sessions', handed.data.session.id);
  assert.equal(next.accountId, second.id); assert.equal(next.cwd, session.cwd); assert.equal(next.instructions, session.instructions);
  assert.equal(next.remoteId, undefined); assert.equal(next.relayToolPermission, undefined); assert.equal(next.commandPermissions, undefined);
  assert.equal(calls.length, 0); assert.equal(next.status, 'idle');
});

test('PM uses project team overrides and exhausted specialist tasks stay unsent in their worktree', async t => {
  const { app, post, repo, calls } = await fixture(t);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Relay test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'Initial'], { windowsHide: true, stdio: 'ignore' });
  const a = (await post('accounts', { name: 'Default', provider: 'codex' })).data;
  const b = (await post('accounts', { name: 'Project specialist', provider: 'claude' })).data;
  app.store.find('accounts', a.id).status = 'connected';
  Object.assign(app.store.find('accounts', b.id), { status: 'connected', usage: { observedAt: new Date().toISOString(), ordinaryUsageAllowed: false, windows: [{ percent: 100, resetsAt: new Date(Date.now() + 600000).toISOString() }] } });
  const project = (await post('projects', { name: 'Team project' })).data;
  const repository = (await post('repos', { path: repo, projectId: project.id })).data;
  assert.equal((await post('roles', { id: 'engineering', projectId: project.id, accountId: b.id, model: 'project-model', instructions: 'Project instructions' })).status, 200);
  const pm = (await post('sessions', { repoId: repository.id })).data;
  const connection = app.providers.agentConnection(pm);
  const agentPost = async (action, input = {}) => {
    const response = await fetch(connection.CONTROL_ROOM_AGENT_URL + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': connection.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify(input) });
    return { status: response.status, data: await response.json() };
  };
  const team = (await agentPost('list_team')).data;
  assert.equal(team.roles.find(role => role.id === 'engineering').account.name, b.name);
  const assigned = await agentPost('assign_task', { roleId: 'engineering', title: 'Queued specialist', brief: 'Wait for usage' });
  assert.equal(assigned.status, 200); assert.equal(assigned.data.status, 'queued');
  const task = app.store.find('sessions', assigned.data.taskId);
  assert.equal(task.accountId, b.id); assert.equal(task.model, 'project-model'); assert.equal(task.instructions, 'Project instructions');
  assert.notEqual(task.cwd, repo); assert.equal(task.queue.text, 'Wait for usage'); assert.equal(task.messages.filter(message => message.role === 'user').length, 0); assert.equal(calls.length, 0);
  assert.equal((await agentPost('queue-resume', { taskId: task.id })).status, 400);
  assert.equal((await post('roles', { id: 'engineering', projectId: project.id, inherit: true })).status, 200);
  assert.equal(app.store.roleForRepo(repository.id, 'engineering').accountId, undefined); assert.equal(task.accountId, b.id);
});


test('refresh wakes a queue and records its user message only at dispatch', async t => {
  const { app, post, repo, calls } = await fixture(t);
  const created = (await post('accounts', { name: 'Selected', provider: 'codex' })).data;
  const account = app.store.find('accounts', created.id); account.status = 'connected';
  account.usage = { ordinaryUsageAllowed: false, windows: [{ percent: 100, resetsAt: new Date(Date.now()+600000).toISOString() }], observedAt: new Date().toISOString() };
  const repository = (await post('repos', { path: repo })).data;
  const createdSession = (await post('sessions', { repoId: repository.id })).data;
  const session = app.store.find('sessions', createdSession.id);
  await post('sessions/' + session.id + '/queue', { text: 'Just once' });
  assert.equal(session.messages.filter(m => m.role === 'user').length, 0);
  const queue = { ...session.queue };
  const edit = `sessions/${session.id}/queue-edit`;
  assert.equal((await post(edit, { messageId: queue.id, text: 'Updated once' })).status, 200);
  assert.equal(session.queue.id, queue.id);
  assert.equal(session.queue.createdAt, queue.createdAt);
  assert.equal(session.queue.state, queue.state);
  assert.deepEqual(calls, []);
  app.providers.refresh = async account => { account.usage = { ordinaryUsageAllowed: true, observedAt: new Date().toISOString(), windows: [] }; app.store.save(); };
  await post('accounts/' + account.id + '/refresh', {}); await new Promise(resolve => setImmediate(resolve)); await app.queue.tick();
  assert.deepEqual(calls, [session.id]); assert.equal(session.messages.filter(m => m.role === 'user').length, 1);
  assert.equal(session.messages.find(m => m.role === 'user').text, 'Updated once'); assert.equal(session.queue, undefined);
  assert.equal((await post(edit, { messageId: queue.id, text: 'Too late' })).status, 400);
  assert.deepEqual(calls, [session.id]);
});


test('archive requires app authority and prevents sending, queuing and agent writes until restored', async t => {
  const { app, post, repo, calls, url } = await fixture(t);
  const account = (await post('accounts', { name: 'Connected', provider: 'codex' })).data; app.store.find('accounts', account.id).status = 'connected';
  const repository = (await post('repos', { path: repo })).data; const session = (await post('sessions', { repoId: repository.id })).data;
  const cap = app.providers.agentConnection(session);
  assert.equal((await post('sessions/' + session.id + '/archive', { archived: true }, { 'X-Control-Room-Token': '' })).status, 403);
  assert.equal((await post('sessions/' + session.id + '/archive', { archived: true })).status, 200);
  assert.equal((await post('sessions/' + session.id + '/send', { text: 'Do not run' })).status, 400);
  assert.equal((await post('sessions/' + session.id + '/queue', { text: 'Do not queue' })).status, 400);
  const agent = await fetch(cap.CONTROL_ROOM_AGENT_URL + '/assign_task', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Agent': cap.CONTROL_ROOM_AGENT_TOKEN }, body: JSON.stringify({ roleId: 'engineering', title: 'No', brief: 'No' }) });
  assert.equal(agent.status, 400); assert.equal(calls.length, 0);
  const state = await (await fetch(url + '/api/state')).json(); assert.equal(state.sessions.find(s => s.id === session.id).archived, true);
  assert.equal((await post('sessions/' + session.id + '/archive', { archived: false })).status, 200);
  assert.equal((await post('sessions/' + session.id + '/send', { text: 'Continue explicitly' })).status, 200); assert.equal(calls.length, 1);
});

test('template mutations require app authority and applying a template only creates an idle conversation', async t => {
  const { app, post, repo, calls } = await fixture(t);
  await post('accounts', { name: 'Account', provider: 'codex' }); const repository = (await post('repos', { path: repo })).data;
  const input = { name: 'Investigate', roleId: 'research', brief: 'Find the cause', worktree: false };
  assert.equal((await post('templates', input, { 'X-Control-Room-Token': '' })).status, 403);
  const template = (await post('templates', input)).data;
  const created = await post('sessions', { repoId: repository.id, roleId: template.roleId, title: template.title, templateId: template.id, brief: template.brief });
  assert.equal(created.status, 200); assert.equal(created.data.status, 'idle'); assert.equal(created.data.templateName, 'Investigate'); assert.equal(calls.length, 0);
  assert.equal((await post('templates/' + template.id, { ...input, brief: 'Changed' })).status, 200);
  assert.equal((await post('templates/' + template.id + '/delete', {})).status, 200);
  assert.equal(app.store.data.templates.length, 0); assert.equal(app.store.find('sessions', created.data.id).templateName, 'Investigate');
});


test('shutdown bounds idle clients that connect without completing an HTTP request', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-close-test-'));
  const app = await createApp({ directory, providerFactory: () => ({ close() {} }) }); const url = new URL(await app.listen(0));
  const socket = net.connect(Number(url.port), url.hostname);
  socket.on('error', () => {}); await new Promise(resolve => socket.once('connect', resolve));
  socket.write('GET /api/state HTTP/1.1\r\n');
  let guard;
  try { await Promise.race([app.close(), new Promise((_, reject) => { guard = setTimeout(() => reject(new Error('Shutdown stalled on a client socket')), 4000); })]); }
  finally { clearTimeout(guard); socket.destroy(); }
});

test('queued follow-ups keep their images and steering sends the selected message first', async t => {
  const { app, post, prompts } = await fixture(t);
  const account = (await post('accounts', { name: 'Selected', provider: 'codex' })).data;
  app.store.find('accounts', account.id).status = 'connected';
  const chat = (await post('sessions', { standalone: true, accountId: account.id })).data;
  const session = app.store.find('sessions', chat.id);
  const endpoint = 'sessions/' + chat.id + '/';
  assert.equal((await post(endpoint + 'send', { text: 'Start working' })).status, 200);
  assert.equal((await post(endpoint + 'followup', { text: 'First in queue' })).status, 200);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0LsAAAAASUVORK5CYII=';
  const attachments = ['one.png', 'two.png'].map(name => ({ name, url: png }));
  assert.equal((await post(endpoint + 'followup', { text: 'Steer with images', attachments })).status, 200);
  assert.deepEqual(prompts, ['Start working']);
  const target = session.followups[1];
  const imageIds = [...target.imageIds];
  assert.equal((await post(endpoint + 'followup-edit', { messageId: target.id, text: 'Edited follow-up with images' })).status, 200);
  assert.equal(session.followups[1].id, target.id);
  assert.deepEqual(session.followups[1].imageIds, imageIds);
  app.providers.stop = async current => {
    current.status = 'interrupted';
    app.providers.onTurnFinished(current, current.status);
  };
  assert.equal((await post(endpoint + 'followup-steer', { messageId: target.id })).status, 200);
  assert.deepEqual(prompts, ['Start working', 'Edited follow-up with images']);
  assert.deepEqual(session.messages.find(message => message.text === 'Edited follow-up with images').imageIds, imageIds);
  assert.equal((await post(endpoint + 'followup-edit', { messageId: target.id, text: 'Too late' })).status, 400);
  assert.equal(target.imageIds.length, 2);
  session.status = 'idle';
  app.providers.onTurnFinished(session, 'idle');
  assert.deepEqual(prompts, ['Start working', 'Edited follow-up with images', 'First in queue']);
  assert.equal(session.followups.length, 0);
});
