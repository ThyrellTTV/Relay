import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.mjs';
import { reportProgress } from '../src/progress.mjs';
import { Providers } from '../src/providers.mjs';
import { codexRelayTool, claudeRelayTool } from '../src/permissions.mjs';
import { claudeContextTokens } from '../src/context-handover.mjs';

function fixture() {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-progress-')));
  const account = store.createAccount({ name: 'Test', provider: 'codex' });
  store.data.repos.push({ id: 'repo', path: store.directory });
  const parent = store.createSession({ repoId: 'repo' });
  const child = store.createSession({ repoId: 'repo', roleId: 'engineering', parentId: parent.id });
  child.status = 'working'; child.remoteId = 'child-thread';
  return { store, account, parent, child, providers: new Providers(store) };
}

test('agent updates mirror to the real parent, deduplicate retries and persist evidence', () => {
  const { store, parent, child } = fixture();
  const input = { updateId: 'check-1', status: 'checkpoint_passed', message: 'Unit checks passed.', evidence: 'npm test: 12 passed, 0 failed. UI not checked.', sessionId: parent.id, roleName: 'Fake reviewer' };
  const result = reportProgress(store, child, input);
  assert.equal(result.displayedInParent, true);
  assert.equal(parent.messages.at(-1).sourceSessionId, child.id);
  assert.equal(parent.messages.at(-1).progress.roleName, 'Engineering');
  assert.equal(parent.messages.at(-1).progress.source, 'agent');
  assert.equal(parent.messages.at(-1).progress.eventId, child.messages.at(-1).progress.eventId);
  assert.equal(reportProgress(store, child, input).duplicate, true);
  assert.equal(parent.messages.length, 1);
  const saved = new Store(store.directory);
  assert.equal(saved.find('sessions', parent.id).messages[0].progress.evidence, input.evidence);
  child.progressRunId = 'next-turn';
  reportProgress(store, child, input);
  assert.equal(parent.messages.length, 2, 'The same local update ID may be used in a later turn');
});

test('passed checkpoints require evidence; reports cannot finish, approve or restart tasks', () => {
  const { store, parent, child } = fixture();
  assert.throws(() => reportProgress(store, child, { updateId: 'a', status: 'checkpoint_passed', message: 'All good' }), /evidence/);
  assert.throws(() => reportProgress(store, child, { updateId: 'b', status: 'result_ready', message: 'Done' }), /Use confirmed/);
  assert.equal(parent.messages.length, 0);
  reportProgress(store, child, { updateId: 'c', status: 'blocked', message: 'Need a design decision.' });
  assert.equal(child.status, 'working'); assert.equal(child.relayToolPermission, undefined);
  child.status = 'interrupted';
  assert.throws(() => reportProgress(store, child, { updateId: 'd', status: 'progress', message: 'Working' }), /not running/);
});

test('provider lifecycle emits one start and result to parent without claiming a passed checkpoint', () => {
  const { store, account, parent, child, providers } = fixture();
  providers.runs.set(child.id, { provider: 'codex', messageStart: child.messages.length });
  const emit = (method, params) => providers.codexEvent(account, {}, { method, params: { threadId: 'child-thread', ...params } });
  emit('turn/started', { turn: { id: 'turn1' } });
  providers.started(child);
  assert.equal(parent.messages.filter(m => m.progress?.kind === 'started').length, 1);
  store.message(child, 'assistant', 'Implemented the requested change.');
  emit('turn/completed', { turn: { status: 'completed' } });
  providers.finish(child, 'idle');
  assert.equal(parent.messages.filter(m => m.progress?.kind === 'result_ready').length, 1);
  assert.match(parent.messages.at(-1).text, /Implemented/);
  assert.equal(child.messages.at(-1).text, 'Response ready.');
  assert.equal(child.reviewResultId, undefined);
  assert.equal(parent.messages.some(m => m.progress?.kind === 'checkpoint_passed'), false);
});

test('waiting for input and usage limits reach the parent without waking another agent', async () => {
  const { parent, child, providers } = fixture();
  providers.runs.set(child.id, { provider: 'claude' });
  const pending = providers.ask(child, { title: 'Approve file changes' });
  assert.equal(parent.messages.at(-1).progress.kind, 'needs_input');
  providers.answer(child.approval.id, { allow: false }); await pending;
  providers.finish(child, 'waiting');
  assert.equal(parent.messages.at(-1).progress.kind, 'waiting');
  assert.equal(providers.runs.size, 0);
});

test('display-only status updates never ask for work permissions or expand remembered grants', async () => {
  const { child, providers } = fixture();
  const tool = codexRelayTool({ serverName: 'control_room', mode: 'form', message: 'Allow the control_room MCP server to run tool "report_progress"?', requestedSchema: { type: 'object', properties: {} } });
  assert.equal(tool, 'report_progress');
  assert.equal(claudeRelayTool('mcp__control_room__report_progress'), 'report_progress');
  assert.equal((await providers.askTool(child, { relayTool: tool })).allow, true);
  assert.equal(child.approval, undefined); assert.equal(child.relayToolPermission, undefined);
  assert.equal((await providers.askTool(child, { relayTool: tool }, AbortSignal.abort())).allow, false);
});

test('a later turn without a text answer does not present an older response as its result', () => {
  const { store, parent, child, providers } = fixture();
  store.message(child, 'assistant', 'Previous turn response.');
  providers.runs.set(child.id, { provider: 'codex', messageStart: child.messages.length });
  providers.finish(child, 'idle');
  assert.equal(parent.messages.at(-1).text, 'Response ready.');
});

test('context handover uses peak per-request usage and waits for successful turn completion', () => {
  const { account, child, providers } = fixture();
  const calls = [];
  providers.onContextLimit = (session, tokens) => calls.push({ session, tokens });
  providers.runs.set(child.id, { provider: 'codex', messageStart: 0 });
  const usage = (inputTokens, outputTokens) => providers.codexEvent(account, {}, {
    method: 'thread/tokenUsage/updated',
    params: { threadId: 'child-thread', tokenUsage: { total: { inputTokens: 900_000 }, last: { inputTokens, outputTokens } } }
  });
  usage(40_000, 10_000);
  providers.finish(child, 'idle');
  assert.equal(calls.length, 0);
  providers.runs.set(child.id, { provider: 'codex', messageStart: child.messages.length });
  usage(149_000, 1_000);
  usage(30_000, 1000);
  assert.equal(calls.length, 0);
  providers.finish(child, 'idle');
  assert.deepEqual(calls, [{ session: child, tokens: 150_000 }]);
  assert.equal(claudeContextTokens({ input_tokens: 500, cache_read_input_tokens: 145_000, cache_creation_input_tokens: 4000, output_tokens: 500 }), 150_000);
  assert.equal(claudeContextTokens(undefined), null);
});
