import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../src/core.mjs';
import { Providers } from '../src/providers.mjs';

function fixture() {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-provider-test-')));
  const account = store.createAccount({ name: 'Codex work', provider: 'codex' });
  account.identityKey = 'identity-a';
  store.data.repos.push({ id: 'repo', path: store.directory });
  const session = store.createSession({ repoId: 'repo' });
  session.remoteId = 'thread-1'; session.status = 'working';
  const providers = new Providers(store);
  return { store, account, session, providers };
}
test('streamed response updates one message and completion releases the session', () => {
  const { account, session, providers } = fixture();
  providers.runs.set(session.id, { provider: 'codex' });
  const emit = (method, params) => providers.codexEvent(account, {}, { method, params: { threadId: 'thread-1', ...params } });
  emit('item/agentMessage/delta', { itemId: 'reply-1', delta: 'First ' });
  emit('item/agentMessage/delta', { itemId: 'reply-1', delta: 'reply' });
  emit('item/completed', { item: { id: 'reply-1', type: 'agentMessage', text: 'First reply.' } });
  emit('turn/completed', { turn: { status: 'completed' } });
  assert.equal(session.messages.length, 1);
  assert.equal(session.messages[0].text, 'First reply.');
  assert.equal(session.status, 'idle');
  assert.equal(providers.runs.has(session.id), false);
});
test('tool approval waits for explicit response and unsupported requests fail closed', async () => {
  const { account, session, providers } = fixture();
  const responses = [];
  const client = { respond: (id, result) => responses.push({ id, result }), reject: id => responses.push({ id, rejected: true }) };
  providers.codexEvent(account, client, { id: 8, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', command: 'example' } });
  assert.equal(session.status, 'approval'); assert.equal(responses.length, 0);
  providers.answer(session.approval.id, { allow: true });
  await Promise.resolve();
  assert.deepEqual(responses[0], { id: 8, result: { decision: 'accept' } });
  providers.codexEvent(account, client, { id: 9, method: 'unknown/requestApproval', params: { threadId: 'thread-1' } });
  assert.deepEqual(responses[1], { id: 9, rejected: true });
});
test('stop during client startup cannot start a turn afterwards', async () => {
  const { session, providers } = fixture();
  delete session.remoteId; session.status = 'starting';
  let release;
  let requests = 0;
  providers.codex = () => new Promise(resolve => { release = () => resolve({ request: async () => { requests++; } }); });
  const running = providers.run(session, 'Do work');
  await providers.stop(session);
  release(); await running;
  assert.equal(requests, 0);
  assert.equal(session.status, 'interrupted');
});
test('a different signed-in identity cannot resume an existing conversation', async () => {
  const { session, providers } = fixture();
  session.identityKey = 'identity-from-another-login';
  await assert.rejects(providers.run(session, 'Continue'), /different identity/);
  assert.equal(providers.runs.size, 0);
});
test('MCP confirmation validates required structured input before accepting', async () => {
  const { account, session, providers } = fixture();
  const responses = [];
  const client = { respond: (id, result) => responses.push({ id, result }) };
  providers.codexEvent(account, client, { id: 20, method: 'mcpServer/elicitation/request', params: { threadId: 'thread-1', mode: 'form', serverName: 'control_room', message: 'Allow this task?', requestedSchema: { type: 'object', properties: { confirmed: { type: 'boolean' } }, required: ['confirmed'] } } });
  assert.equal(session.status, 'approval');
  assert.throws(() => providers.answer(session.approval.id, { allow: true, content: {} }), /Answer/);
  assert.equal(responses.length, 0);
  providers.answer(session.approval.id, { allow: true, content: { confirmed: true, extra: 'ignored' } });
  await Promise.resolve();
  assert.deepEqual(responses[0], { id: 20, result: { action: 'accept', content: { confirmed: true }, _meta: null } });
});
test('additional permissions are granted only for the current turn', async () => {
  const { account, session, providers } = fixture();
  const responses = [];
  const client = { respond: (id, result) => responses.push(result) };
  providers.codexEvent(account, client, { id: 21, method: 'item/permissions/requestApproval', params: { threadId: 'thread-1', permissions: { network: { enabled: true }, fileSystem: null } } });
  providers.answer(session.approval.id, { allow: true }); await Promise.resolve();
  assert.deepEqual(responses[0], { permissions: { network: { enabled: true } }, scope: 'turn' });
});
test('a pending login cannot change the identity underneath a new turn', async () => {
  const { account, session, providers } = fixture();
  providers.logins.set(account.id, { provider: 'codex' });
  await assert.rejects(providers.run(session, 'Work'), /Finish this profile/);
  assert.equal(providers.runs.size, 0);
});
