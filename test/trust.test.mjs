import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.mjs';
import { Providers } from '../src/providers.mjs';
import { setTrust, sessionTrust, recordWorktree, trustedClaudeInput } from '../src/permissions.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-trust-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new Store(path.join(directory, 'data'));
  const project = store.saveProject({ name: 'Project' });
  const account = store.createAccount({ name: 'Local test', provider: 'codex' });
  for (const id of ['one', 'two', 'outside']) {
    const root = path.join(directory, id); fs.mkdirSync(root);
    store.data.repos.push({ id, name: id, path: root, projectId: id === 'outside' ? '' : project.id });
  }
  const session = store.createSession({ repoId: 'one' });
  return { directory, store, project, account, session };
}

test('trust is opt-in, scoped, persistent and revocable across conversations', t => {
  const { directory, store, project, session } = fixture(t);
  const sibling = store.createSession({ repoId: 'two' }), outside = store.createSession({ repoId: 'outside' });
  assert.equal(sessionTrust(store, session), null);
  setTrust(store, 'repo', 'one', true);
  assert.equal(sessionTrust(store, session).scope, 'repo'); assert.equal(sessionTrust(store, sibling), null);
  assert.equal(sessionTrust(new Store(store.directory), session).scope, 'repo');
  const task = store.createSession({ repoId: 'one', parentId: session.id });
  task.cwd = path.join(directory, 'task'); fs.mkdirSync(task.cwd);
  assert.equal(sessionTrust(store, task), null);
  recordWorktree(store, task); assert.ok(sessionTrust(store, task));
  task.cwd = sibling.cwd; assert.equal(sessionTrust(store, task), null);
  setTrust(store, 'project', project.id, true);
  setTrust(store, 'repo', 'one', false);
  assert.equal(sessionTrust(store, session).scope, 'project'); assert.ok(sessionTrust(store, sibling)); assert.equal(sessionTrust(store, outside), null);
  store.updateRepo('two', { name: 'Moved', projectId: '' }); assert.equal(sessionTrust(store, sibling), null);
  store.updateRepo('outside', { name: 'Added', projectId: project.id }); assert.ok(sessionTrust(store, outside));
  setTrust(store, 'project', project.id, false); assert.equal(sessionTrust(store, session), null); assert.equal(sessionTrust(store, outside), null);
  assert.throws(() => setTrust(store, 'all', '', true));
});

test('trust rejects changed checkout roots, redirected files, shell composition and other tools', t => {
  const { store, session, directory } = fixture(t);
  setTrust(store, 'repo', 'one', true);
  const edit = file_path => trustedClaudeInput(store, session, 'Write', { file_path, content: 'test' });
  assert.ok(edit('new/sub/file.txt'));
  assert.equal(edit('../two/escape.txt'), null); assert.equal(edit('.git/config'), null);
  fs.symlinkSync(path.join(directory, 'two'), path.join(session.cwd, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(edit('link/escape.txt'), null);
  assert.match(trustedClaudeInput(store, session, 'Bash', { command: 'npm test' }).command, /^cd -- '.+' && npm test$/);
  for (const command of ['npm test; whoami', 'npm test\nwhoami', 'cd ../two && npm test', 'git reset --hard', 'curl example.com', 'npm install', 'node script.js']) assert.equal(trustedClaudeInput(store, session, 'Bash', { command }), null);
  assert.equal(trustedClaudeInput(store, session, 'Bash', { command: 'npm test', dangerouslyDisableSandbox: true }), null);
  assert.equal(trustedClaudeInput(store, session, 'mcp__other__write', {}), null);
  store.find('repos', 'one').path = path.join(directory, 'two'); session.cwd = path.join(directory, 'two');
  assert.equal(sessionTrust(store, session), null);
});

test('Codex applies write sandbox and current trust to new and resumed turns', async t => {
  const { store, account, session } = fixture(t);
  const providers = new Providers(store), calls = [];
  providers.codex = async () => ({ request: async (method, params) => { calls.push({ method, params }); return method === 'turn/start' ? { turn: { id: 'turn' } } : { thread: { id: 'remote' }, cwd: session.cwd, sandbox: { type: 'workspaceWrite' } }; } });
  await providers.run(session, 'first');
  assert.equal(calls[0].method, 'thread/start'); assert.equal(calls[0].params.approvalPolicy, 'untrusted');
  if (process.platform === 'win32') assert.equal(calls[0].params.config.windows.sandbox, 'unelevated');
  assert.deepEqual(calls[1].params.sandboxPolicy.writableRoots, [session.cwd]);
  assert.equal(calls[1].params.sandboxPolicy.networkAccess, false);
  setTrust(store, 'repo', 'one', true); await providers.run(session, 'next');
  assert.equal(calls[2].method, 'thread/resume'); assert.equal(calls[2].params.approvalPolicy, 'on-request');
  assert.equal(calls[3].params.approvalPolicy, 'on-request');
  setTrust(store, 'repo', 'one', true, 'all');
  await assert.rejects(providers.run(session, 'managed policy'), /did not enable Trust All/);
  assert.equal(calls.length, 5);
  providers.codex = async () => ({ request: async (method, params) => {
    calls.push({ method, params });
    return method === 'turn/start' ? { turn: { id: 'turn' } } : {
      thread: { id: 'remote' }, cwd: session.cwd, approvalPolicy: params.approvalPolicy,
      sandbox: { type: params.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'workspaceWrite' }
    };
  } });
  await providers.run(session, 'trust all');
  assert.equal(calls[5].params.sandbox, 'danger-full-access');
  assert.equal(calls[6].params.approvalPolicy, 'never');
  assert.deepEqual(calls[6].params.sandboxPolicy, { type: 'dangerFullAccess' });
  setTrust(store, 'repo', 'one', false); await providers.run(session, 'again'); assert.equal(calls[8].params.approvalPolicy, 'untrusted');
  providers.codex = async () => ({ request: async () => ({ thread: { id: 'remote' }, sandbox: { type: 'readOnly' } }) });
  await assert.rejects(providers.run(session, 'blocked'), /did not enable workspace writes/);
  assert.equal(session.access.sandbox, 'readOnly');
});

test('Trust All allows compound Claude commands and Relay tools only in matching checkouts', async t => {
  const { store, session } = fixture(t);
  const sibling = store.createSession({ repoId: 'two' });
  const input = { command: 'node script.js && npm test' };
  setTrust(store, 'repo', 'one', true);
  assert.equal(trustedClaudeInput(store, session, 'Bash', input), null);
  setTrust(store, 'repo', 'one', true, 'all');
  assert.equal(trustedClaudeInput(store, session, 'Bash', input), input);
  assert.equal(trustedClaudeInput(store, sibling, 'Bash', input), null);
  assert.equal(trustedClaudeInput(store, session, 'AskUserQuestion', {}), null);
  const providers = new Providers(store);
  assert.deepEqual(await providers.askTool(session, { relayTool: 'assign_task' }), { allow: true, content: {} });
  assert.equal(sessionTrust(new Store(store.directory), session).mode, 'all');
  setTrust(store, 'repo', 'one', true);
  assert.equal(trustedClaudeInput(store, session, 'Bash', input), null);
});

test('standalone chats pin account and private working folder without a repository', t => {
  const { store, account } = fixture(t);
  const chat = store.createSession({ standalone: true, roleId: 'research', accountId: account.id });
  assert.equal(chat.repoId, ''); assert.equal(chat.accountId, account.id); assert.ok(fs.statSync(chat.cwd).isDirectory());
  assert.equal(path.dirname(chat.cwd), path.join(store.directory, 'conversations'));
  assert.deepEqual(store.taskRepos(chat), []); assert.equal(sessionTrust(store, chat), null);
  assert.notEqual(store.createSession({ standalone: true }).cwd, chat.cwd);
  assert.throws(() => store.createSession({ standalone: true, repoId: 'one' }));
  assert.throws(() => store.createSession({ standalone: true, worktree: true }));
  assert.throws(() => store.createSession({ repoId: 'one', parentId: chat.id }));
  const provider = new Providers(store); assert.match(provider.instructions(chat), /standalone chat with no repository/);
  assert.doesNotMatch(provider.instructions(store.createSession({ standalone: true })), /assign real specialist tasks/);
});
