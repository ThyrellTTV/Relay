import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { Store } from '../src/core.mjs';
import { Providers } from '../src/providers.mjs';
import { claudeRelayTool, codexRelayTool } from '../src/permissions.mjs';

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

const relayPrompt = (tool = 'assign_task') => ({ threadId: 'thread-1', mode: 'form', serverName: 'control_room', message: `Allow the control_room MCP server to run tool "${tool}"?`, requestedSchema: { type: 'object', properties: {} } });

test('a burst of streamed output stays visible and coalesces disk writes', t => {
  const { store, account, session, providers } = fixture();
  t.after(() => { store.flushStreaming(); fs.rmSync(store.directory, { recursive: true, force: true }); });
  const emit = (method, params) => providers.codexEvent(account, {}, { method, params: { threadId: session.remoteId, ...params } });
  const writeState = store.writeState.bind(store);
  let writes = 0;
  store.writeState = () => { writes++; writeState(); };
  const savedText = () => JSON.parse(fs.readFileSync(store.file, 'utf8')).sessions[0].messages.at(-1)?.text;

  for (let i = 0; i < 500; i++) {
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'a' });
    emit('item/reasoning/textDelta', { itemId: 'reasoning', delta: 'ignored' });
  }
  assert.equal(session.messages.at(-1).text, 'a'.repeat(500));
  assert.equal(writes, 0);
  store.flushStreaming();
  assert.equal(writes, 1);
  assert.equal(savedText(), 'a'.repeat(500));

  emit('item/agentMessage/delta', { itemId: 'reply', delta: 'b' });
  emit('item/completed', { item: { id: 'reply', type: 'agentMessage', text: 'Final response' } });
  assert.equal(savedText(), 'Final response');
  store.flushStreaming();
  assert.equal(writes, 2);
});

test('resumed control tower instructions dispatch specialists by scope and sequence independent review', t => {
  const { store, session, providers } = fixture();
  t.after(() => fs.rmSync(store.directory, { recursive: true, force: true }));
  session.instructions = 'Use the saved project instructions.';
  const instructions = providers.instructions(session);
  assert.match(instructions, /Use the saved project instructions/);
  assert.match(instructions, /use assign_task without waiting for the user to name a specialist/);
  assert.match(instructions, /or ask for delegation again/);
  assert.match(instructions, /assign_task starts a Relay-managed session on the configured team/);
  assert.match(instructions, /Provider-native subagent tools are a separate workflow/);
  assert.match(instructions, /UI & experience \(ui\): create UI mockups, images/);
  assert.match(instructions, /Engineering \(engineering\): implement code changes, including frontend code/);
  assert.match(instructions, /Research & planning \(research\): investigate questions/);
  assert.match(instructions, /after the requested UI & experience and Engineering work has returned results, assign an independent review/);
  assert.match(instructions, /implementation working folder or diff/);
  assert.match(instructions, /check its existing task ID/);
  assert.doesNotMatch(providers.instructions({ ...session, standalone: true }), /Proactively delegate/);
  assert.doesNotMatch(providers.instructions({ ...session, roleId: 'engineering' }), /Proactively delegate/);
  assert.match(providers.instructions({ ...session, roleId: 'ui', parentId: session.id }), /leave application code changes to Engineering/);
});

test('remembered Relay consent persists, covers built-in tools only and can be revoked', async () => {
  const { store, account, session, providers } = fixture();
  const responses = [];
  const client = { respond: (id, result) => responses.push({ id, result }) };
  const emit = (id, params) => providers.codexEvent(account, client, { id, method: 'mcpServer/elicitation/request', params });
  emit(101, relayPrompt());
  assert.equal(session.approval.relayTool, 'assign_task');
  assert.equal(responses.length, 0);
  providers.answer(session.approval.id, { allow: true, rememberRelayTools: true });
  await Promise.resolve();
  assert.equal(responses[0].result.action, 'accept');
  assert.equal(session.relayToolPermission.version, 1);
  assert.equal(new Store(store.directory).find('sessions', session.id).relayToolPermission.version, 1);
  emit(102, relayPrompt('publish_image')); await Promise.resolve();
  assert.equal(session.approval, undefined);
  assert.equal(responses[1].result.action, 'accept');
  emit(103, { ...relayPrompt(), serverName: 'other_server' });
  assert.ok(session.approval); assert.equal(session.approval.relayTool, null);
  providers.answer(session.approval.id, { allow: false }); await Promise.resolve();
  providers.setRelayToolsAllowed(session, false);
  emit(104, relayPrompt());
  assert.ok(session.approval);
  providers.answer(session.approval.id, { allow: false }); await Promise.resolve();
  const other = store.createSession({ repoId: 'repo', parentId: session.id, roleId: 'ui' });
  assert.equal(other.relayToolPermission, undefined, 'Consent never leaks into another conversation');
});

test('one-time approval stays one-time and cannot remember command permissions', async () => {
  const { account, session, providers } = fixture();
  const client = { respond() {} };
  const event = { id: 1, method: 'mcpServer/elicitation/request', params: relayPrompt() };
  providers.codexEvent(account, client, event);
  providers.answer(session.approval.id, { allow: true }); await Promise.resolve();
  assert.equal(session.relayToolPermission, undefined);
  providers.codexEvent(account, client, { ...event, id: 2 });
  assert.ok(session.approval); providers.answer(session.approval.id, { allow: false }); await Promise.resolve();
  providers.codexEvent(account, client, { id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', command: 'example' } });
  assert.throws(() => providers.answer(session.approval.id, { allow: true, rememberRelayTools: true }), /Only a Relay tool/);
  providers.setRelayToolsAllowed(session, true);
  assert.ok(session.approval, 'Enabling Relay consent must not answer the pending command');
  providers.answer(session.approval.id, { allow: false }); await Promise.resolve();
});

test('prompt recognition excludes structured forms, URL challenges, unknown tools and server lookalikes', () => {
  assert.equal(codexRelayTool(relayPrompt()), 'assign_task');
  for (const extra of [
    { serverName: 'control_room_other' }, { mode: 'url' }, { url: 'https://example.com' },
    { message: 'Please allow the control_room MCP server to run tool "assign_task"?' },
    { message: 'Allow the control_room MCP server to run tool "delete_everything"?' },
    { requestedSchema: { type: 'object', properties: { confirmed: { type: 'boolean' } } } },
    { requestedSchema: { type: 'object', properties: {}, anyOf: [] } }
  ]) assert.equal(codexRelayTool({ ...relayPrompt(), ...extra }), null);
  assert.equal(claudeRelayTool('mcp__control_room__assign_task'), 'assign_task');
  for (const name of ['Bash', 'mcp__other__assign_task', 'mcp__control_room__delete_everything', 'mcp__control_room__assign_task_extra']) assert.equal(claudeRelayTool(name), null);
});

test('Claude Relay permissions use the same remembered policy without bypassing other tools', async () => {
  const { session, providers } = fixture();
  const first = providers.askTool(session, { title: 'mcp__control_room__task_status', relayTool: claudeRelayTool('mcp__control_room__task_status') });
  providers.answer(session.approval.id, { allow: true, rememberRelayTools: true });
  assert.equal((await first).allow, true);
  assert.equal((await providers.askTool(session, { relayTool: claudeRelayTool('mcp__control_room__publish_image') })).allow, true);
  const command = providers.askTool(session, { title: 'Bash', relayTool: claudeRelayTool('Bash') });
  assert.ok(session.approval); providers.answer(session.approval.id, { allow: false });
  assert.equal((await command).allow, false);
});

test('profile deletion waits for provider handles to close after process exit', async () => {
  const { store, account, session, providers } = fixture();
  session.status = 'idle';
  const child = new EventEmitter();
  const client = { child, closed: false, close() { this.closed = true; child.emit('exit', 0); } };
  providers.clients.set(account.id, client);
  const home = store.accountHome(account);
  const deleting = providers.removeProfile(account);
  await Promise.resolve();
  assert.ok(fs.existsSync(home), 'process exit alone must not remove the directory');
  assert.ok(store.data.accounts.some(item => item.id === account.id));
  child.emit('close', 0);
  await deleting;
  assert.equal(fs.existsSync(home), false);
  assert.equal(store.data.accounts.some(item => item.id === account.id), false);
});
test('streamed response updates one message and completion releases the session', () => {
  const { account, session, providers } = fixture();
  providers.runs.set(session.id, { provider: 'codex' });
  const emit = (method, params) => providers.codexEvent(account, {}, { method, params: { threadId: 'thread-1', ...params } });
  emit('item/agentMessage/delta', { itemId: 'reply-1', delta: 'First ' });
  emit('item/agentMessage/delta', { itemId: 'reply-1', delta: 'reply' });
  emit('item/completed', { item: { id: 'reply-1', type: 'agentMessage', text: 'First reply.' } });
  emit('turn/completed', { turn: { status: 'completed' } });
  assert.equal(session.messages.filter(item => item.role === 'assistant').length, 1);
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

test('parallel approvals stay visible until each request is answered', async () => {
  const { session, providers, store } = fixture();
  const first = providers.ask(session, { title: 'First command' });
  const firstId = session.approval.id;
  const second = providers.ask(session, { title: 'Second command' });
  assert.equal(session.approval.id, firstId);
  assert.equal(session.pendingApprovals.length, 2);
  providers.answer(firstId, { allow: true });
  assert.equal((await first).allow, true);
  assert.equal(session.approval.title, 'Second command');
  assert.equal(session.status, 'approval');
  assert.equal(providers.approvals.size, 1);
  providers.answer(session.approval.id, { allow: false });
  assert.equal((await second).allow, false);
  assert.equal(session.approval, undefined);
  assert.equal(session.status, 'working');
  assert.equal(providers.approvals.size, 0);
  const third = providers.ask(session, { title: 'Interrupted request' });
  const fourth = providers.ask(session, { title: 'Another interrupted request' });
  const restored = new Store(store.directory).find('sessions', session.id);
  assert.equal(restored.pendingApprovals, undefined);
  assert.equal(restored.approval, undefined);
  providers.finish(session, 'interrupted');
  assert.equal((await third).allow, false);
  assert.equal((await fourth).allow, false);
  assert.equal(providers.approvals.size, 0);
});

test('queued aborts and remembered Relay consent cannot lose or approve a command', async () => {
  const { session, providers } = fixture();
  const command = providers.ask(session, { title: 'Approve command' });
  const commandId = session.approval.id;
  const controller = new AbortController();
  const aborted = providers.ask(session, { title: 'Aborted request' }, controller.signal);
  const relay = providers.ask(session, { title: 'Relay tool', relayTool: 'assign_task' });
  controller.abort();
  assert.equal((await aborted).allow, false);
  assert.equal(session.approval.id, commandId);
  providers.setRelayToolsAllowed(session, true);
  assert.equal((await relay).allow, true);
  assert.equal(session.pendingApprovals.length, 1);
  assert.equal(session.approval.id, commandId);
  assert.equal(session.status, 'approval');
  providers.answer(commandId, { allow: false });
  assert.equal((await command).allow, false);
});

test('live provider actions are tracked individually without exposing reasoning or retaining finished work', () => {
  const { providers, session, account } = fixture();
  const emit = (method, item) => providers.codexEvent(account, {}, { method, params: { threadId: 'thread-1', item } });
  emit('item/started', { id: 'private', type: 'reasoning', text: 'Not public' });
  assert.equal(session.currentActions, undefined);
  emit('item/started', { id: 'one', type: 'commandExecution', command: 'git status' });
  emit('item/started', { id: 'two', type: 'mcpToolCall', server: 'control_room', tool: 'task_status' });
  emit('item/started', { id: 'one', type: 'commandExecution', command: 'git status' });
  assert.equal(session.currentActions.length, 2);
  assert.equal(session.currentActions[0].label, 'git status');
  assert.ok(session.currentActions[0].startedAt); assert.ok(session.lastEventAt);
  emit('item/completed', { id: 'one', type: 'commandExecution', command: 'git status' });
  assert.equal(session.currentActions.length, 1);
  assert.equal(session.currentActions[0].id, 'two');
  providers.finish(session, 'idle');
  assert.deepEqual(session.currentActions, []); assert.ok(session.runFinishedAt);
  emit('item/started', { id: 'late', type: 'commandExecution', command: 'late event' });
  assert.deepEqual(session.currentActions, []);
  session.status = 'working';
  providers.trackAction(session, { id: 'claude-tool', type: 'claudeTool', name: 'Bash', command: 'npm test' });
  assert.equal(session.currentActions[0].label, 'npm test');
  providers.endAction(session, 'claude-tool'); assert.deepEqual(session.currentActions, []);
});

test('exact command grants persist, stay local to a conversation and can be revoked', async () => {
  const { store, providers, session, account } = fixture();
  const responses = [];
  const client = { respond: (id, value) => responses.push({ id, value }) };
  const params = { threadId: 'thread-1', turnId: 'turn1', itemId: 'item1', startedAtMs: 1, kind: 'command', command: 'git status', cwd: session.cwd, environmentId: null };
  const emit = (id, extra = {}) => providers.codexEvent(account, client, { id, method: 'item/commandExecution/requestApproval', params: { ...params, ...extra } });
  emit(1); assert.ok(session.approval.exactCommand);
  providers.answer(session.approval.id, { allow: true, rememberCommand: true }); await Promise.resolve();
  assert.equal(session.commandPermissions.length, 1);
  assert.equal(new Store(store.directory).find('sessions', session.id).commandPermissions.length, 1);
  emit(2, { itemId: 'item2', turnId: 'turn2', startedAtMs: 2 });
  assert.equal(session.approval, undefined); assert.equal(responses.at(-1).value.decision, 'accept');
  emit(3, { command: 'git status --short' }); assert.ok(session.approval); providers.answer(session.approval.id, { allow: false });
  emit(4, { reason: 'Extra access requested' }); assert.ok(session.approval); providers.answer(session.approval.id, { allow: false });
  emit(5, { cwd: path.dirname(session.cwd) }); assert.equal(session.approval.exactCommand, null);
  assert.throws(() => providers.answer(session.approval.id, { allow: true, rememberCommand: true }), /Only this exact/); providers.answer(session.approval.id, { allow: false });
  const child = store.createSession({ repoId: session.repoId, parentId: session.id, roleId: 'engineering' }); assert.equal(child.commandPermissions, undefined);
  providers.revokeCommand(session, session.commandPermissions[0].id); assert.equal(session.commandPermissions.length, 0);
  emit(6); assert.ok(session.approval); providers.answer(session.approval.id, { allow: false });
});
test('remembering never applies to stdin, network, file or other permission requests', async () => {
  const { providers, session, account } = fixture(); const client = { respond() {} };
  const base = { threadId: session.remoteId, command: 'git status', cwd: session.cwd };
  for (const extra of [{ kind: 'stdin' }, { environmentId: 'remote' }, { networkApprovalContext: { host: 'example.com' } }]) {
    providers.codexEvent(account, client, { id: 1, method: 'item/commandExecution/requestApproval', params: { ...base, ...extra } });
    assert.equal(session.approval.exactCommand, null); providers.answer(session.approval.id, { allow: false });
  }
  providers.codexEvent(account, client, { id: 2, method: 'item/fileChange/requestApproval', params: base });
  assert.throws(() => providers.answer(session.approval.id, { allow: true, rememberCommand: true }), /Only this exact/);
  providers.answer(session.approval.id, { allow: false });
  const pending = providers.ask(session, { title: 'Bash', details: { command: 'git status' } });
  assert.throws(() => providers.answer(session.approval.id, { allow: true, rememberCommand: true }), /Only this exact/);
  providers.answer(session.approval.id, { allow: false }); await pending;
});


test('profile removal yields for transient Windows locks without retrying validation failures', async () => {
  const { store, account, session, providers } = fixture(); session.status = 'idle';
  const remove = store.deleteAccountAsync.bind(store); let attempts = 0; let yielded = false;
  store.deleteAccountAsync = id => { attempts++; if (!yielded) throw Object.assign(new Error('Native handle closing'), { code: 'EPERM' }); return remove(id); };
  setTimeout(() => { yielded = true; }, 0); await providers.removeProfile(account);
  assert.equal(attempts, 2); assert.equal(store.data.accounts.length, 0);
  const second = fixture(); second.session.status = 'idle'; let validations = 0;
  second.store.deleteAccountAsync = () => { validations++; throw new Error('Refusing redirected profile'); };
  await assert.rejects(second.providers.removeProfile(second.account), /redirected/); assert.equal(validations, 1);
});
