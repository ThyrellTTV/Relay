import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { defaultRoles } from '../src/core.mjs';

const appScript = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
async function setup(t, overrides = {}, { storage = {}, onRequest, desktop } = {}) {
  const state = {
    token: 'test-token', accounts: [
      { id: 'claude', name: 'Claude work', provider: 'claude', status: 'connected', models: [{ value: 'sonnet', label: 'Sonnet' }] },
      { id: 'codex', name: 'Codex personal', provider: 'codex', status: 'connected', models: [{ value: 'test-model', label: 'Test model' }] }
    ], repos: [{ id: 'repo', name: 'Example', path: 'R:\\Example' }], roles: defaultRoles(), sessions: [], activity: [], defaultAccountId: 'claude',
    settingsUrls: { codex: 'https://chatgpt.com/codex/settings/usage', claude: 'https://claude.ai/settings/usage' }, ...overrides
  };
  const dom = new JSDOM('<div id="app"></div><dialog id="modal"></dialog><div id="toast"></div>', { url: 'http://127.0.0.1:4317', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  if (desktop) window.controlRoomDesktop = desktop;
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  const calls = [];
  const events = {};
  window.EventSource = class { addEventListener(name, callback) { events[name] = callback; } };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.setInterval = () => 0;
  window.confirm = () => true;
  window.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => url === '/api/state' ? state : onRequest ? onRequest(url, JSON.parse(options.body), state) : { ok: true } };
  };
  await window.eval(`(async () => { ${appScript}\n })()`);
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  return { window, document: window.document, state, calls, tick, update: async () => { events.change(); await tick(); } };
}
test('specialist transcripts distinguish the control tower, Relay, and the user', async t => {
  const session = {
    id: 'specialist', repoId: 'repo', accountId: 'codex', provider: 'codex', roleId: 'engineering', status: 'idle',
    messages: [
      { id: 'brief', role: 'user', text: 'Assigned brief', sender: 'control-tower' },
      { id: 'continuation', role: 'user', text: 'Continue the assignment', sender: 'relay' },
      { id: 'reply', role: 'user', text: 'My follow-up' }
    ]
  };
  const { document } = await setup(t, { sessions: [session] }, { storage: { 'cr-repo': 'repo', 'cr-session': session.id } });
  assert.deepEqual([...document.querySelectorAll('.message-heading strong')].map(heading => heading.textContent), ['Control tower', 'Relay', 'You']);
});

test('chat search navigates literal matches across conversation pages without losing a draft', async t => {
  const first = {
    id: 'first', repoId: 'repo', title: 'Searchable chat', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: new Date().toISOString(),
    messages: [{ id: 'earlier', role: 'user', text: 'Check [relay] first' }], contextSuccessorId: 'latest'
  };
  const latest = {
    ...first, id: 'latest', contextPredecessorId: 'first', contextSuccessorId: undefined,
    messages: [{ id: 'evidence', role: 'progress', text: 'Verified output', progress: { kind: 'checkpoint_passed', evidence: 'Output contains [Relay]' } }]
  };
  const unrelated = { ...latest, id: 'other', contextPredecessorId: undefined };
  const { document, window, update } = await setup(t, { sessions: [first, latest, unrelated] }, { storage: { 'cr-repo': 'repo', 'cr-session': 'latest' } });
  const composer = document.querySelector('#composer');
  assert.ok(composer, document.querySelector('#toast').textContent);
  composer.value = 'Unsent draft';
  composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  const key = (target, key, options) => target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  key(composer, 'f', { ctrlKey: true });
  const input = document.querySelector('#chat-search-input');
  assert.equal(document.activeElement, input);
  input.value = '[RELAY]';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(document.querySelector('.chat-search [role="status"]').textContent, '1 of 2');
  assert.equal(document.querySelector('.chat-search-current mark').textContent, '[relay]');
  key(input, 'Enter');
  assert.equal(document.querySelector('.chat-search [role="status"]').textContent, '2 of 2');
  assert.equal(document.querySelector('.chat-search-current mark').textContent, '[Relay]');
  assert.equal(document.querySelector('.chat-search-current details').open, true);
  assert.equal(document.querySelector('#composer').value, 'Unsent draft');
  await update();
  assert.equal(document.activeElement, input);
  assert.equal(document.querySelector('.chat-search [role="status"]').textContent, '2 of 2');
  input.value = 'no such text';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(document.querySelector('.chat-search [role="status"]').textContent, 'No matches');
  assert.equal(document.querySelector('[data-action="chat-search-next"]').disabled, true);
  key(input, 'Escape');
  assert.equal(document.querySelector('#chat-search-input'), null);
  assert.equal(document.activeElement.dataset.action, 'chat-search-open');
});

test('standalone chat works without repositories and survives refresh and history', async t => {
  const { document, window, tick, update, calls } = await setup(t, { repos: [] }, { onRequest(url, input, state) {
    if (url === '/api/sessions') {
      const session = { ...input, id: 'general', standalone: true, repoId: '', accountId: 'claude', provider: 'claude', cwd: 'C:/Relay/conversations/general', status: 'idle', messages: [], updatedAt: new Date().toISOString() };
      state.sessions.push(session); return session;
    }
    return { ok: true };
  } });
  document.querySelector('[data-action="new-standalone"]').click();
  document.querySelector('#session-form [name="title"]').value = 'General planning';
  document.querySelector('#session-form [name="brief"]').value = 'Plan a weekend';
  document.querySelector('#session-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  const input = JSON.parse(calls.find(call => call.url === '/api/sessions').options.body);
  assert.equal(input.standalone, true); assert.equal(input.repoId, ''); assert.equal(input.worktree, false);
  assert.equal(document.querySelector('#composer').value, 'Plan a weekend');
  assert.equal(document.querySelector('#project-select').value, '@standalone');
  assert.ok(document.querySelector('[data-action="results"]').hidden);
  await update(); assert.equal(document.querySelector('#composer').value, 'Plan a weekend');
  document.querySelector('[data-page="history"]').click();
  assert.match(document.body.textContent, /General planning/);
  document.querySelector('[data-action="open-history"]').click(); await tick();
  assert.equal(document.querySelector('#project-select').value, '@standalone');
  assert.equal(document.querySelector('#composer').value, 'Plan a weekend');
});

test('plain folders keep conversation results and disable Git-only controls', async t => {
  const session = { id: 'plain', title: 'Folder chat', roleId: 'pm', accountId: 'codex', provider: 'codex', repoId: 'repo', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, calls } = await setup(t, { repos: [{ id: 'repo', name: 'Files', git: false }], sessions: [session] }, {
    storage: { 'cr-repo': 'repo', 'cr-session': session.id }
  });
  assert.equal(document.querySelector('[data-action="branchline"]').hidden, true);
  document.querySelector('[data-action="results"]').click();
  assert.match(document.querySelector('#results-page').textContent, /Latest response/);
  assert.doesNotMatch(document.querySelector('#results-page').textContent, /Checkout changes/);
  assert.equal(calls.some(call => call.url.endsWith('/changes')), false);
  document.querySelector('[data-action="select-session"][data-id="plain"]').click();
  document.querySelector('[data-action="new-session"][data-parent="plain"]').click();
  assert.equal(document.querySelector('[name="worktree"]').disabled, true);
});

test('new conversations offer parallel worktrees by default when the main checkout is in use', async t => {
  const first = { id: 'first', repoId: 'repo', title: 'First task', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'working', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, tick, calls } = await setup(t, { sessions: [first] }, {
    onRequest(url, input, state) {
      if (url !== '/api/sessions') return { ok: true };
      const session = { ...first, ...input, id: 'second', status: 'idle', branch: 'control-room/second' };
      state.sessions.push(session);
      return session;
    }
  });
  document.querySelector('.suite-toolbar [data-action="new-session"]').click();
  assert.equal(document.querySelector('#session-form [name="worktree"]').checked, true);
  document.querySelector('#session-form [name="title"]').value = 'Second task';
  document.querySelector('#session-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  const body = JSON.parse(calls.find(call => call.url === '/api/sessions').options.body);
  assert.equal(body.repoId, 'repo');
  assert.equal(body.worktree, true);
  assert.equal(document.querySelector('.workspace h1').textContent, 'Second task');
  assert.equal(document.querySelector('.session-list [data-id="first"] .dot').classList.contains('working'), true);
});

test('session list groups PM and specialists and related links navigate across repositories', async t => {
  const session = (id, roleId, fields = {}) => ({
    id, title: id, roleId, repoId: 'repo', accountId: 'codex', provider: 'codex', status: 'idle',
    updatedAt: '2026-12-10T12:00:00Z', messages: [], ...fields
  });
  const sessions = [
    session('engineering', 'engineering', { parentId: 'pm', pinned: true }),
    session('unrelated', 'pm'),
    session('pm-old', 'pm', { contextSuccessorId: 'pm' }),
    session('pm', 'pm', { contextPredecessorId: 'pm-old' }),
    session('design-old', 'ui', { parentId: 'pm', repoId: 'other', contextSuccessorId: 'design' }),
    session('design', 'ui', { parentId: 'pm', repoId: 'other', contextPredecessorId: 'design-old' })
  ];
  const { document } = await setup(t, {
    sessions, projects: [{ id: 'project', name: 'Project' }],
    repos: [{ id: 'repo', projectId: 'project', name: 'Code' }, { id: 'other', projectId: 'project', name: 'Design' }]
  }, { storage: { 'cr-project': 'project', 'cr-repo': 'repo', 'cr-session': 'pm-old' } });
  const links = selector => [...document.querySelectorAll(`${selector} [data-action="select-session"]`)];
  const ids = selector => links(selector).map(button => button.dataset.id);
  assert.deepEqual(ids('.session-list'), ['pm', 'engineering', 'unrelated']);
  const childEntry = links('.session-list')[1].closest('.session-entry');
  assert.equal(childEntry.classList.contains('session-child'), true);
  assert.equal(childEntry.dataset.sessionDepth, '1');
  assert.equal(childEntry.hasAttribute('style'), false);
  assert.equal(document.querySelector('.session-group-label span').textContent, '1');
  assert.deepEqual(ids('.inspector .related-conversations'), ['engineering', 'design']);
  assert.deepEqual(ids('.related-compact'), ['engineering', 'design']);
  links('.inspector .related-conversations')[1].click();
  assert.equal(document.querySelector('#repo-select').value, 'other');
  assert.match(links('.session-list')[0].textContent, /Task for pm/);
  assert.deepEqual(ids('.inspector .related-conversations'), ['pm', 'engineering']);
  links('.inspector .related-conversations')[1].click();
  assert.equal(document.querySelector('#repo-select').value, 'repo');
  assert.deepEqual(ids('.inspector .related-conversations'), ['pm', 'design']);
  links('.inspector .related-conversations')[0].click();
  assert.equal(document.querySelector('.workspace h1').textContent, 'pm');
});

test('completed specialists leave the sidebar and remain reachable from the PM', async t => {
  const session = (id, fields = {}) => ({
    id, title: id, repoId: 'repo', accountId: 'codex', provider: 'codex', roleId: 'engineering', parentId: 'pm',
    status: 'working', updatedAt: new Date().toISOString(), messages: [], progressRunId: 'run', ...fields
  });
  const result = { id: 'result', role: 'progress', text: 'Ready', progress: { source: 'app', kind: 'result_ready', runId: 'run' } };
  const pm = session('pm', { roleId: 'pm', parentId: null, status: 'idle' });
  const child = session('child');
  const pinned = session('pinned', { pinned: true, status: 'idle', messages: [result] });
  const pending = session('pending', { status: 'idle', messages: [result] });
  const { document, update } = await setup(t, {
    sessions: [pm, child, pinned, pending], imageJobs: [{ sessionId: pending.id, status: 'approval' }]
  }, { storage: { 'cr-repo': 'repo', 'cr-session': pm.id } });

  const row = id => document.querySelector(`.session-list [data-action="select-session"][data-id="${id}"]`);
  const link = id => document.querySelector(`.inspector .related-conversations [data-id="${id}"]`);
  assert.ok(row(child.id));
  child.status = 'idle'; child.messages = [result];
  await update();
  assert.equal(row(child.id), null);
  assert.ok(row(pinned.id));
  assert.ok(row(pending.id));
  assert.match(link(child.id).textContent, /Completed/);
  link(child.id).click();
  assert.equal(document.querySelector('.workspace h1').textContent, child.title);
  assert.equal(row(child.id), null);
  assert.match(document.querySelector('#messages').textContent, /Ready/);
  child.status = 'working';
  await update();
  assert.ok(row(child.id));
  link(pm.id).click();
  assert.equal(document.querySelector('.workspace h1').textContent, pm.title);
});

test('context handovers share a session row and allow direct navigation across three pages', async t => {
  const first = { id: 'first', title: 'One conversation', roleId: 'pm', accountId: 'codex', provider: 'codex', repoId: 'repo', status: 'idle', updatedAt: new Date().toISOString(), messages: [], contextSuccessorId: 'middle' };
  const middle = { ...first, id: 'middle', contextPredecessorId: 'first', contextSuccessorId: 'latest' };
  const latest = { ...middle, id: 'latest', contextPredecessorId: 'middle', contextSuccessorId: undefined, contextHandover: 'Original assignment: compare options.', pinned: true };
  const { document, update } = await setup(t, { sessions: [first, middle, latest] }, {
    storage: { 'cr-repo': 'repo', 'cr-session': 'latest', 'cr-page': 'workspace' }
  });
  assert.doesNotMatch(document.body.textContent, /WORKING TOGETHER|ACTIVITY/);
  assert.deepEqual([...document.querySelectorAll('.session-row')].map(row => row.dataset.id), ['latest']);
  assert.match(document.body.textContent, /Original assignment: compare options/);
  const pager = document.querySelector('.inspector [aria-label="Conversation pages"]');
  const compact = document.querySelector('.workspace [aria-label="Conversation pages"]');
  const currentPage = nav => nav.querySelector('[aria-current="page"]').dataset.id;
  assert.equal(currentPage(pager), 'latest');
  assert.equal(pager.querySelector('[aria-label="Next page"]').disabled, true);
  pager.querySelector('[data-id="first"]').click();
  assert.equal(currentPage(pager), 'first');
  assert.equal(currentPage(compact), 'first');
  assert.equal(pager.querySelector('[aria-label="Previous page"]').disabled, true);
  assert.equal(document.querySelector('.composer-area').hidden, true);
  assert.equal(document.querySelector('.session-row.selected').dataset.id, 'latest');
  await update();
  assert.equal(currentPage(pager), 'first');
  pager.querySelector('[aria-label="Next page"]').click();
  assert.equal(currentPage(pager), 'middle');
  compact.querySelector('.pagination-pages [data-id="latest"]').click();
  assert.equal(currentPage(pager), 'latest');
  assert.equal(document.querySelector('.composer-area').hidden, false);
});

test('a desktop notification opens its conversation even when another project is selected', async t => {
  let openFromNotification;
  const desktop = { ready() {}, onOpenConversation(callback) { openFromNotification = callback; } };
  const session = { id: 'target', title: 'Result from another project', roleId: 'pm', accountId: 'codex', provider: 'codex', repoId: 'other-repo', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, tick } = await setup(t, {
    projects: [{ id: 'other', name: 'Other project' }],
    repos: [{ id: 'repo', name: 'Example' }, { id: 'other-repo', name: 'Other repo', projectId: 'other' }],
    sessions: [session]
  }, { storage: { 'cr-page': 'board', 'cr-repo': 'repo' }, desktop });
  openFromNotification(session.id);
  await tick();
  assert.equal(document.querySelector('#project-select').value, 'other');
  assert.equal(document.querySelector('.workspace-heading h1').textContent, session.title);
});

test('project trust explains boundaries and submits an explicit revocable grant', async t => {
  const { document, window, tick, calls } = await setup(t, { projects: [{ id: 'project', name: 'My project' }], repos: [{ id: 'repo', name: 'Code', path: 'R:/Code', projectId: 'project' }] }, { onRequest(url, input, state) {
    if (url === '/api/trust') state.projects[0].trust = input.allow ? { version: 1, mode: input.mode, roots: [] } : undefined;
    return { ok: true };
  } });
  document.querySelector('[data-page="projects"]').click();
  document.querySelector('[data-action="trust"][data-scope="project"]').click();
  assert.match(document.querySelector('#trust-form').textContent, /not OS-sandboxed/);
  document.querySelector('#trust-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/trust').options.body), { scope: 'project', id: 'project', allow: true });
  document.querySelector('[data-action="trust"][data-scope="project"]').click();
  assert.equal(document.querySelector('#trust-form [name="allow"]').value, 'false');
  assert.match(document.querySelector('#trust-form button[type="submit"]').textContent, /Revoke trust/);
  document.querySelector('#trust-form [name="trustAll"]').click(); await tick();
  assert.deepEqual(JSON.parse(calls.filter(call => call.url === '/api/trust').at(-1).options.body), { scope: 'project', id: 'project', allow: true, mode: 'all' });
  document.querySelector('[data-action="trust"][data-scope="project"]').click();
  assert.ok(document.querySelector('#trust-form [name="scopedTrust"]'));
});

test('new UI task suggests Codex even when app default is Claude; account changes clear the model', async t => {
  const { document, window } = await setup(t);
  document.querySelector('[data-action="new-session"][data-role="ui"]').click();
  assert.equal(document.querySelector('#task-account').value, 'codex');
  assert.equal(document.querySelector('#task-role').value, 'ui');
  document.querySelector('#task-model').value = 'test-model';
  document.querySelector('#task-account').value = 'claude';
  document.querySelector('#task-account').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(document.querySelector('#task-model').value, '');
  assert.match(document.querySelector('#model-options').innerHTML, /sonnet/);
});
test('conversation text is escaped and sending uses the pinned session and local token', async t => {
  const session = { id: 'session', title: 'Review', repoId: 'repo', roleId: 'review', accountId: 'codex', provider: 'codex', model: 'test-model', status: 'idle', updatedAt: new Date().toISOString(), messages: [{ id: 'm', role: 'assistant', text: '<img src=x onerror=alert(1)>', at: new Date().toISOString() }] };
  const { document, window, calls, tick } = await setup(t, { sessions: [session] });
  document.querySelector('[data-action="select-session"]').click();
  assert.equal(document.querySelector('.message-text img'), null);
  assert.equal(document.querySelector('.message-text').textContent, '<img src=x onerror=alert(1)>');
  const composer = document.querySelector('#composer');
  composer.value = 'Check the result';
  composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  document.querySelector('#composer-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  const send = calls.find(call => call.url === '/api/sessions/session/send');
  assert.equal(JSON.parse(send.options.body).text, 'Check the result');
  assert.equal(send.options.headers['X-Control-Room-Token'], 'test-token');
});
test('accounts show unknown usage without inventing allowance or reset buttons', async t => {
  const { document } = await setup(t);
  document.querySelector('[data-page="accounts"]').click();
  assert.match(document.querySelector('.account-grid').textContent, /Usage is not available yet/);
  assert.equal(document.querySelectorAll('progress').length, 0);
  assert.equal(document.querySelectorAll('[data-action="reset"]').length, 0);
  assert.equal(document.querySelectorAll('.account-card').length, 2);
});
test('eligible reset opens account-specific confirmation, never redeems on click', async t => {
  const account = { id: 'codex', name: 'Personal', provider: 'codex', status: 'connected', usage: { windows: [], observedAt: new Date().toISOString(), resetCredits: { credits: [{ id: 'r1', title: 'Weekly reset', status: 'available', expiresAt: null }] } } };
  const { document, calls } = await setup(t, { accounts: [account], defaultAccountId: 'codex' });
  document.querySelector('[data-action="reset"]').click();
  assert.equal(document.querySelector('#reset-form input[name="id"]').value, 'codex');
  assert.equal(document.querySelector('#reset-form input[name="creditId"]').value, 'r1');
  assert.equal(document.querySelector('#reset-form input[name="confirmation"]').required, true);
  assert.equal(calls.some(call => call.url.includes('/reset')), false);
});
test('subscription plans are rendered from provider identity, including unknown plans', async t => {
  const accounts = [
    { id: 'a', name: 'First', provider: 'codex', status: 'connected', identity: { planType: 'prolite' } },
    { id: 'b', name: 'Second', provider: 'codex', status: 'connected', identity: { planType: 'free' } },
    { id: 'c', name: 'Third', provider: 'claude', status: 'connected', identity: { planType: 'max' } },
    { id: 'd', name: 'Fourth', provider: 'claude', status: 'signed-out' }
  ];
  const { document } = await setup(t, { accounts });
  document.querySelector('[data-page="accounts"]').click();
  assert.deepEqual([...document.querySelectorAll('.subscription-plan strong')].map(element => element.textContent), ['ChatGPT Pro Lite', 'ChatGPT Free', 'Claude Max', 'Plan unavailable']);
});
test('delete profile is available only after sign-out and opens a confirmation without deleting', async t => {
  const accounts = [
    { id: 'a', name: 'Signed in', provider: 'codex', status: 'connected' },
    { id: 'b', name: 'Signed out', provider: 'claude', status: 'signed-out' }
  ];
  const { document, calls } = await setup(t, { accounts });
  document.querySelector('[data-page="accounts"]').click();
  const buttons = document.querySelectorAll('[data-action="delete-account"]');
  assert.equal(buttons.length, 1); assert.equal(buttons[0].dataset.id, 'b');
  buttons[0].click();
  assert.equal(document.querySelector('#delete-account-form input[name="confirmation"]').required, true);
  assert.equal(calls.some(call => call.url.includes('/delete')), false);
});

test('delete confirmation submits even when a named control masks the form id', async t => {
  const account = { id: 'temporary', name: 'Temporary profile', provider: 'codex', status: 'signed-out' };
  const { document, calls, tick } = await setup(t, { accounts: [account] });
  document.querySelector('[data-page="accounts"]').click();
  document.querySelector('[data-action="delete-account"]').click();
  const form = document.querySelector('#delete-account-form');
  // Browsers expose named form controls ahead of built-in properties. jsdom
  // does not implement that behavior, so reproduce it explicitly here.
  Object.defineProperty(form, 'id', { value: form.querySelector('[name="id"]') });
  form.querySelector('[name="confirmation"]').value = account.name;
  form.querySelector('[type="submit"]').click();
  await tick();
  const deletion = calls.find(call => call.url === '/api/accounts/temporary/delete');
  assert.ok(deletion, 'confirmation must send the deletion request');
  assert.deepEqual(JSON.parse(deletion.options.body), { id: account.id, confirmation: account.name });
  assert.equal(document.querySelector('#modal').open, false);
});

const groupedRepos = {
  projects: [{ id: 'taom', name: 'TAOM' }, { id: 'other', name: 'Other project' }, { id: 'empty', name: 'Empty project' }],
  repos: [
    { id: 'web', name: 'Website', path: 'R:\\TAOM\\Website', projectId: 'taom' },
    { id: 'assets', name: 'Assets', path: 'R:\\TAOM\\Assets', projectId: 'taom' },
    { id: 'code', name: 'Code', path: 'R:\\TAOM\\Code', projectId: 'taom' },
    { id: 'other-code', name: 'Code', path: 'R:\\Other', projectId: 'other' }
  ]
};
test('packaged desktop exposes the native update action in the toolbar', async t => {
  let opened = 0;
  const { document } = await setup(t, {}, { desktop: { ready() {}, canInstallUpdate: async () => true, installUpdate: async () => { opened++; } } });
  const button = document.querySelector('[data-action="install-update"]');
  assert.equal(button.textContent.trim(), 'Install update');
  button.click();
  assert.equal(opened, 1);
  const browser = await setup(t);
  assert.equal(browser.document.querySelector('[data-action="install-update"]'), null);
});

test('desktop repository picker fills the form without registering a repository', async t => {
  let ready = 0;
  const { document, calls, tick } = await setup(t, {}, { desktop: { ready: () => ready++, pickRepository: async () => 'R:\\Chosen repo' } });
  assert.equal(ready, 1);
  document.querySelector('[data-action="add-repo"]').click();
  document.querySelector('[data-action="browse-repo"]').click();
  await tick();
  assert.equal(document.querySelector('#repo-form [name="path"]').value, 'R:\\Chosen repo');
  assert.equal(calls.some(call => call.url === '/api/repos'), false);
});

test('agent images render inline, enlarge and zoom with safe captions and downloads', async t => {
  const image = { id: 'preview', name: 'Candidate.png', caption: '<img src=x onerror=alert(1)>', bytes: 2048, url: '/api/images/preview?key=test' };
  const session = { id: 'session', title: 'Mockup', repoId: 'repo', roleId: 'ui', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: new Date().toISOString(), messages: [{ id: 'm', role: 'assistant', text: 'Candidate A', at: new Date().toISOString(), imageIds: ['preview'] }] };
  const { document, window, update } = await setup(t, { sessions: [session], images: [image] });
  document.querySelector('[data-action="select-session"]').click();
  const preview = document.querySelector('.image-preview img');
  assert.equal(preview.getAttribute('src'), image.url);
  assert.equal(preview.getAttribute('alt'), image.caption);
  assert.equal(document.querySelectorAll('.message-image img').length, 1);
  assert.equal(document.querySelector('.message-image a').getAttribute('download'), 'Candidate.png');
  session.messages[0].text += ' streamed';
  await update();
  assert.equal(document.querySelector('.image-preview img'), preview, 'Streaming keeps the loaded image node');
  document.querySelector('.image-preview').click();
  assert.equal(document.querySelector('#modal').open, true);
  assert.equal(document.querySelector('.image-stage img').getAttribute('src'), image.url);
  document.querySelector('[data-action="image-zoom"]').click();
  assert.equal(document.querySelector('.image-stage').classList.contains('actual-size'), true);
  document.querySelector('.image-stage img').dispatchEvent(new window.Event('error'));
  assert.equal(document.querySelector('.image-stage .image-error').hidden, false);
  document.querySelector('[data-action="close-modal"]').click();
  document.querySelector('[data-action="add-repo"]').click();
  assert.equal(document.querySelector('#modal').classList.contains('image-viewer'), false);
});

test('image rendering does not load external image URLs from stored metadata', async t => {
  const session = { id: 's', repoId: 'repo', roleId: 'ui', accountId: 'codex', provider: 'codex', title: 'Image', status: 'idle', updatedAt: new Date().toISOString(), messages: [{ role: 'assistant', text: '', imageIds: ['bad'] }] };
  const { document } = await setup(t, { sessions: [session], images: [{ id: 'bad', url: 'https://unrelated.example/tracker.png' }] });
  document.querySelector('[data-action="select-session"]').click();
  assert.equal(document.querySelector('.message-image img'), null);
  assert.match(document.querySelector('.message-images').textContent, /unavailable/);
});
test('project selection filters repos and sessions, remembers each repo and handles empty projects', async t => {
  const session = { id: 's', repoId: 'code', roleId: 'pm', accountId: 'codex', title: 'TAOM conversation', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window } = await setup(t, { ...groupedRepos, sessions: [session] });
  const select = (id, value) => { const element = document.querySelector(id); element.value = value; element.dispatchEvent(new window.Event('change', { bubbles: true })); };
  select('#project-select', 'taom');
  assert.deepEqual([...document.querySelector('#repo-select').options].map(option => option.value), ['web', 'assets', 'code']);
  select('#repo-select', 'code');
  document.querySelector('[data-action="select-session"]').click();
  document.querySelector('#composer').value = 'Keep this draft';
  document.querySelector('#composer').dispatchEvent(new window.Event('input', { bubbles: true }));
  select('#project-select', 'other');
  assert.equal(document.querySelector('#repo-select').value, 'other-code');
  assert.equal(document.querySelectorAll('[data-action="select-session"]').length, 0);
  assert.equal(document.querySelector('#composer'), null);
  select('#project-select', 'taom');
  assert.equal(document.querySelector('#repo-select').value, 'code');
  assert.equal(document.querySelector('#composer').value, 'Keep this draft');
  select('#project-select', 'empty');
  assert.equal(document.querySelector('#repo-select').disabled, true);
  assert.equal(window.localStorage.getItem('cr-repo'), '');
  document.querySelector('[data-action="add-repo"]').click();
  assert.equal(document.querySelector('#repo-form [name="projectId"]').value, 'empty');
});

test('switching repositories restores each last-opened chat and its draft', async t => {
  const make = (id, repoId, updatedAt) => ({ id, repoId, title: id, roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt, messages: [] });
  const sessions = [
    make('last-opened', 'code', '2026-12-08T10:00:00Z'),
    make('newer-activity', 'code', '2026-12-09T10:00:00Z'),
    make('asset-chat', 'assets', '2026-12-09T10:00:00Z')
  ];
  const overrides = { ...groupedRepos, sessions };
  const storage = { 'cr-project': 'taom', 'cr-repo': 'code', 'cr-session': 'last-opened' };
  const { document, window } = await setup(t, overrides, { storage });
  const selectRepo = value => {
    const picker = document.querySelector('#repo-select');
    picker.value = value;
    picker.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const selectedChat = () => document.querySelector('.session-row.selected')?.dataset.id;
  document.querySelector('#composer').value = 'Still drafting';
  document.querySelector('#composer').dispatchEvent(new window.Event('input', { bubbles: true }));
  selectRepo('assets');
  assert.equal(document.querySelector('#composer'), null);
  document.querySelector('.session-row[data-id="asset-chat"]').click();
  selectRepo('code');
  assert.equal(selectedChat(), 'last-opened');
  assert.equal(document.querySelector('#composer').value, 'Still drafting');
  selectRepo('assets');
  assert.equal(selectedChat(), 'asset-chat');
  sessions[0].archived = true;
  selectRepo('code');
  assert.equal(document.querySelector('#composer'), null);
  const reloaded = await setup(t, overrides, { storage: { 'cr-project': 'taom', 'cr-repo': 'assets', 'cr-repo-session:assets': window.localStorage.getItem('cr-repo-session:assets') } });
  assert.equal(reloaded.document.querySelector('.session-row.selected').dataset.id, 'asset-chat');
});

test('selected project and repository survive page reload', async t => {
  const { document } = await setup(t, groupedRepos, { storage: { 'cr-project': 'taom', 'cr-repo': 'assets' } });
  assert.equal(document.querySelector('#project-select').value, 'taom');
  assert.equal(document.querySelector('#repo-select').value, 'assets');
});

test('project creation and moving an existing repo submit the chosen group', async t => {
  const { document, calls, tick } = await setup(t, {}, { onRequest(url, input, state) {
    if (url === '/api/projects') { const project = { id: 'taom', name: input.name }; state.projects.push(project); return project; }
    if (url === '/api/repos/repo') { Object.assign(state.repos[0], input); return state.repos[0]; }
    throw new Error(`Unexpected request: ${url}`);
  } });
  document.querySelector('[data-action="add-project"]').click();
  document.querySelector('#project-form [name="name"]').value = 'TAOM';
  document.querySelector('#project-form [type="submit"]').click();
  await tick();
  assert.equal(document.querySelector('#project-select').value, 'taom');
  document.querySelector('[data-action="edit-repo"]').click();
  document.querySelector('#edit-repo-form [name="projectId"]').value = 'taom';
  document.querySelector('#edit-repo-form [type="submit"]').click();
  await tick();
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/repos/repo').options.body), { id: 'repo', name: 'Example', projectId: 'taom' });
  assert.equal(document.querySelector('#repo-select').value, 'repo');
});
test('ImagineArt shows unknown renewal, explicit workspace selection and official sign-in', async t => {
  const { document, calls, tick } = await setup(t, { imagine: { status: 'connected', credits: 42, creditWorkspace: 'Studio', workspaces: [{ id: 'org', name: 'Studio' }], workspaceId: '' } });
  document.querySelector('[data-page="accounts"]').click();
  assert.match(document.querySelector('.creative-connection').textContent, /42 credits/);
  assert.match(document.querySelector('.creative-connection').textContent, /Renewal date: not reported/);
  assert.equal(document.querySelector('#imagine-workspace-form select').value, '');
  document.querySelector('[data-action="imagine-refresh"]').click(); await tick();
  assert.ok(calls.some(call => call.url === '/api/imagine/refresh'));
});

test('parent conversation shows image credit approval without auto-submission or unsafe prompt HTML', async t => {
  const session = { id: 'session', title: 'Control tower', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, calls, tick } = await setup(t, { sessions: [session], imageJobs: [{ id: 'image-job', sessionId: 'child', parentId: 'session', status: 'approval', prompt: '<img src=x onerror=alert(1)>', workspaceName: 'Studio', ratio: '16:9' }] });
  document.querySelector('[data-action="select-session"]').click();
  assert.equal(document.querySelector('.image-job img'), null);
  assert.match(document.querySelector('.image-job').textContent, /spends ImagineArt credits/);
  assert.equal(calls.some(call => call.url === '/api/imagine/decide'), false);
  document.querySelector('[data-action="image-approve"]').click(); await tick();
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/imagine/decide').options.body), { jobId: 'image-job', allow: true });
});
test('Relay approval offers explicit remembered consent and the sidebar can revoke it', async t => {
  const session = { id: 'session', title: 'Control tower', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'approval', updatedAt: new Date().toISOString(), messages: [], approval: { id: 'approval', title: 'Allow Relay tool', relayTool: 'assign_task', schema: { type: 'object', properties: {} } } };
  const { document, calls, tick, window } = await setup(t, { sessions: [session] }, { onRequest(url, input) { if (url === '/api/approvals') { session.relayToolPermission = { version: 1 }; delete session.approval; session.status = 'working'; } return { ok: true }; } });
  document.querySelector('[data-action="select-session"]').click();
  const remember = document.querySelector('[name="rememberRelayTools"]');
  assert.ok(remember);
  document.querySelector('#approval-form').dispatchEvent(new window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: remember }));
  await tick();
  assert.equal(JSON.parse(calls.find(call => call.url === '/api/approvals').options.body).rememberRelayTools, true);
  const revoke = document.querySelector('[data-action="relay-tool-permission"]');
  assert.match(revoke.textContent, /Revoke/); revoke.click(); await tick();
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/sessions/session/relay-tool-permission').options.body), { allow: false });
});

test('command approval has no remember-Relay button', async t => {
  const session = { id: 'session', title: 'Work', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'approval', updatedAt: new Date().toISOString(), messages: [], approval: { id: 'approval', title: 'Approve command', details: { command: 'example' } } };
  const { document } = await setup(t, { sessions: [session] });
  document.querySelector('[data-action="select-session"]').click();
  assert.equal(document.querySelector('[name="rememberRelayTools"]'), null);
});
test('specialist filter scopes pinned and recent rows and remembers each repository choice', async t => {
  const make = (id, roleId, pinned, repoId = 'repo') => ({ id, title: id, repoId, roleId, pinned, accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: id === 'recent-ui' ? '2026-12-08T12:00:00Z' : '2026-12-07T12:00:00Z', messages: [] });
  const sessions = [make('recent-ui', 'ui', false), make('pinned-ui', 'ui', true), make('pm', 'pm', true), make('other-ui', 'ui', true, 'other')];
  const { document, window } = await setup(t, { sessions, repos: [{ id: 'repo', name: 'Repo', path: 'R:\\Repo' }, { id: 'other', name: 'Other', path: 'R:\\Other' }] });
  const rows = () => [...document.querySelectorAll('.session-list [data-action="select-session"]')].map(row => row.dataset.id);
  assert.deepEqual(rows(), ['pinned-ui', 'pm', 'recent-ui']);
  document.querySelector('[data-id="recent-ui"][data-action="select-session"]').click();
  document.querySelector('#composer').value = 'Keep this draft';
  document.querySelector('#composer').dispatchEvent(new window.Event('input', { bubbles: true }));
  const select = (id, value) => { const element = document.querySelector(id); element.value = value; element.dispatchEvent(new window.Event('change', { bubbles: true })); };
  select('#specialist-filter', 'ui');
  assert.deepEqual(rows(), ['pinned-ui', 'recent-ui']);
  assert.equal(window.localStorage.getItem('cr-specialist-filter:repo'), 'ui');
  select('#specialist-filter', 'engineering');
  assert.equal(rows().length, 0); assert.match(document.querySelector('.sidebar-empty').textContent, /No conversations for this specialist/);
  assert.equal(document.querySelector('#composer').value, 'Keep this draft');
  document.querySelector('[data-action="clear-specialist-filter"]').click();
  select('#specialist-filter', 'ui');
  select('#repo-select', 'other'); assert.equal(document.querySelector('#specialist-filter').value, '');
  select('#specialist-filter', 'pm'); assert.equal(rows().length, 0);
  select('#repo-select', 'repo'); assert.equal(document.querySelector('#specialist-filter').value, 'ui'); assert.deepEqual(rows(), ['pinned-ui', 'recent-ui']);
  const restored = await setup(t, { sessions }, { storage: { 'cr-specialist-filter:repo': 'ui' } });
  assert.equal(restored.document.querySelector('#specialist-filter').value, 'ui');
  assert.equal(restored.document.querySelectorAll('.session-list [data-action="select-session"]').length, 2);
});

test('pinning reorders conversations without selecting a different session and unpin restores recency', async t => {
  const sessions = ['new', 'old'].map((id, i) => ({ id, title: id, repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: `2026-12-0${8-i}T12:00:00Z`, messages: [] }));
  const { document, calls, tick } = await setup(t, { sessions }, { storage: { 'cr-session': 'new' }, onRequest(url, input) { if (url === '/api/sessions/old/pin') sessions[1].pinned = input.pinned; return { ok: true }; } });
  const rows = () => [...document.querySelectorAll('.session-list [data-action="select-session"]')].map(row => row.dataset.id);
  document.querySelector('[data-action="pin-session"][data-id="old"]').click(); await tick();
  assert.deepEqual(rows(), ['old', 'new']);
  assert.equal(document.querySelector('.session-row.selected').dataset.id, 'new');
  assert.equal(document.querySelector('[data-action="pin-session"][data-id="old"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/sessions/old/pin').options.body), { pinned: true });
  document.querySelector('[data-action="pin-session"][data-id="old"]').click(); await tick();
  assert.deepEqual(rows(), ['new', 'old']);
  assert.equal(document.querySelector('.session-group-label'), null);
});
test('progress cards show reported evidence and link to the specialist without rendering input HTML', async t => {
  const at = new Date().toISOString();
  const child = { id: 'child', title: 'Checks', repoId: 'repo', parentId: 'parent', roleId: 'engineering', accountId: 'codex', provider: 'codex', status: 'working', updatedAt: at, messages: [] };
  const parent = { id: 'parent', title: 'Control tower', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: at, messages: [
    { id: 'one', role: 'progress', at, text: '<img src=x onerror=alert(1)>', sourceSessionId: 'child', progress: { kind: 'checkpoint_passed', roleName: 'Engineering', source: 'agent', taskTitle: 'Checks', evidence: 'npm test: 12 passed. <script>bad</script>' } },
    { id: 'two', role: 'progress', at, text: 'Ready for review.', progress: { kind: 'result_ready', roleName: 'Engineering', source: 'app' } }
  ] };
  const { document } = await setup(t, { sessions: [parent, child] }, { storage: { 'cr-session': 'parent' } });
  assert.equal(document.querySelector('.progress-card img'), null);
  assert.equal(document.querySelector('.progress-card script'), null);
  assert.match(document.querySelector('.progress-badge').textContent, /CHECKPOINT PASSED/);
  assert.match(document.querySelector('.progress-evidence').textContent, /evidence \(reported\)/);
  assert.match(document.querySelector('.result_ready').textContent, /RESPONSE READY/);
  document.querySelector('.progress-card [data-action="select-session"]').click();
  assert.match(document.querySelector('.workspace-heading h1').textContent, /Checks/);
});

test('stream updates preserve chat nodes, open tools, draft selection and reading position', async t => {
  const session = { id: 's', title: 'Streaming', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'working', updatedAt: new Date().toISOString(), messages: [
    { id: 't', role: 'tool', text: 'Command', detail: 'Details' },
    { id: 'a', role: 'assistant', text: 'First', at: new Date().toISOString() }
  ] };
  const { document, window, update } = await setup(t, { sessions: [session] }, { storage: { 'cr-session': 's' } });
  const scroller = document.querySelector('#messages');
  let height = 1000;
  Object.defineProperties(scroller, { scrollHeight: { get: () => height }, clientHeight: { get: () => 400 } });
  scroller.scrollTop = 100;
  scroller.dispatchEvent(new window.Event('scroll'));
  const details = scroller.querySelector('details'); details.open = true;
  const message = scroller.querySelector('.message');
  const composer = document.querySelector('#composer');
  composer.value = 'Draft text'; composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  composer.focus(); composer.setSelectionRange(2, 5);
  session.messages[1].text += ' streamed tokens';
  session.messages.push({ id: 'p', role: 'system', text: 'New event' });
  await update();
  assert.equal(document.querySelector('#messages'), scroller);
  assert.equal(scroller.querySelector('.message'), message);
  assert.equal(scroller.querySelector('details'), details);
  assert.equal(details.open, true);
  assert.equal(scroller.scrollTop, 100);
  assert.equal(document.activeElement, composer);
  assert.equal(composer.value, 'Draft text');
  assert.equal(composer.selectionStart, 2); assert.equal(composer.selectionEnd, 5);
  assert.match(message.textContent, /streamed tokens/);
  // Height can change after rendering (for example an image decoding).
  const image = document.createElement('img'); scroller.append(image);
  height = 1200; image.dispatchEvent(new window.Event('load'));
  assert.equal(scroller.scrollTop, 100);
  scroller.scrollTop = 800; scroller.dispatchEvent(new window.Event('scroll'));
  height = 1400; image.dispatchEvent(new window.Event('load'));
  assert.equal(scroller.scrollTop, 1400, 'Only followers move when an image loads');
  scroller.scrollTop = 1000;
  await update();
  assert.equal(scroller.scrollTop, 1400, 'Followers continue to the latest message');
});

test('command approval explains Relay consent and shows the pending queue', async t => {
  const approval = { id: 'a', title: 'Approve command', details: { command: 'git status' } };
  const session = { id: 's', title: 'Review', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'approval', updatedAt: new Date().toISOString(), messages: [], approval, pendingApprovals: [approval, { id: 'b' }], relayToolPermission: { version: 1 } };
  const { document, update } = await setup(t, { sessions: [session] }, { storage: { 'cr-session': 's' } });
  const form = document.querySelector('#approval-form');
  assert.match(form.textContent, /2 requests waiting/);
  assert.match(form.textContent, /does not approve commands or file access/);
  assert.match(document.querySelector('.inspector').textContent, /Scope trust can authorize local edits/);
  session.approval = { id: 'b', title: 'Second command', details: {} }; session.pendingApprovals.shift();
  await update();
  assert.notEqual(document.querySelector('#approval-form'), form);
  assert.equal(document.querySelector('#approval-form').dataset.id, 'b');
});

test('task board shows project-wide work, real blockers, current actions and stable live cards', async t => {
  const at = new Date(Date.now() - 65000).toISOString();
  const make = (id, repoId, status, extra = {}) => ({ id, repoId, status, title: id, roleId: 'engineering', accountId: 'codex', provider: 'codex', updatedAt: at, createdAt: at, messages: [], ...extra });
  const sessions = [
    make('working', 'code', 'working', { runStartedAt: at, lastEventAt: at, currentActions: [{ id: 'tool', label: '<b>npm test</b>' }] }),
    make('approval', 'assets', 'approval', { approval: { id: 'q', title: 'Approve command' }, pendingApprovals: [{ id: 'q' }, { id: 'q2' }] }),
    make('blocked', 'assets', 'idle', { progressRunId: 'r', messages: [{ role: 'progress', at, text: 'Need a design decision', progress: { source: 'agent', kind: 'blocked', runId: 'r' } }] }),
    make('review', 'assets', 'idle', { runStartedAt: at, runFinishedAt: new Date().toISOString(), parentId: 'working', messages: [{ role: 'assistant', text: 'Result', at }] }),
    make('ready', 'code', 'idle'),
    make('outside', 'outside', 'working'),
    make('parent', 'code', 'working', { roleId: 'pm', messages: [{ role: 'progress', at, text: 'Child blocker', sourceSessionId: 'blocked', progress: { source: 'agent', kind: 'blocked' } }] })
  ];
  const { document, window, update } = await setup(t, { projects: [{ id: 'p', name: 'TAOM' }, { id: 'other', name: 'Other' }], repos: [{ id: 'code', name: 'Code', projectId: 'p' }, { id: 'assets', name: 'Assets', projectId: 'p' }, { id: 'outside', name: 'Outside', projectId: 'other' }], sessions }, { storage: { 'cr-project': 'p', 'cr-repo': 'code', 'cr-page': 'board' } });
  assert.equal(document.querySelectorAll('.task-card').length, 5);
  assert.deepEqual([...document.querySelectorAll('.board-lane')].map(lane => lane.getAttribute('aria-label')), ['Needs attention', 'Working', 'Queued', 'Not started']);
  assert.equal(document.querySelector('[data-session="review"]'), null);
  assert.equal(document.querySelector('[data-session="outside"]'), null);
  assert.equal(document.querySelectorAll('.lane-attention .task-card').length, 2);
  assert.equal(document.querySelectorAll('.lane-working .task-card').length, 2);
  assert.match(document.querySelector('[data-session="approval"]').textContent, /2 request/);
  assert.match(document.querySelector('[data-session="blocked"]').textContent, /Blocker reported/);
  const card = document.querySelector('[data-session="working"]');
  assert.match(card.textContent, /1m/); assert.equal(card.querySelector('.task-actions b'), null);
  assert.match(card.textContent, /<b>npm test<\/b>/);
  sessions[0].currentActions = [];
  sessions[0].messages.push({ role: 'assistant', text: 'Tests finished', at: new Date().toISOString() });
  await update();
  assert.equal(document.querySelector('[data-session="working"]'), card);
  assert.equal(card.querySelector('.task-actions'), null);
  assert.match(card.textContent, /Tests finished/);
  const repoFilter = document.querySelector('#board-repo'); repoFilter.value = 'assets'; repoFilter.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(document.querySelectorAll('.task-card').length, 2);
  document.querySelector('[data-session="blocked"] [data-action="select-session"]').click();
  assert.equal(document.querySelector('#repo-select').value, 'assets');
  assert.equal(document.querySelector('#composer').placeholder.includes('Engineering'), true);
  document.querySelector('[data-page="board"]').click();
  document.querySelector('#project-select').value = 'other'; document.querySelector('#project-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok(document.querySelector('#task-board'));
  assert.equal(document.querySelectorAll('.task-card').length, 1);
  assert.ok(document.querySelector('[data-session="outside"]'));
});

test('completed work stays off the board and review decisions remain available from the conversation', async t => {
  const at = new Date().toISOString();
  const session = { id: 'task', title: 'Review me', roleId: 'engineering', accountId: 'codex', provider: 'codex', repoId: 'repo', status: 'idle', updatedAt: at, messages: [{ id: 'first', role: 'assistant', text: 'First result', at }] };
  const { document, calls, tick, update } = await setup(t, { sessions: [session] }, {
    storage: { 'cr-repo': 'repo', 'cr-page': 'board', 'cr-session': 'task' },
    onRequest(url, input) {
      if (url === '/api/sessions/task/changes') return { files: [], total: 0, observedAt: at };
      if (url === '/api/sessions/task/review-result') session.resultReview = { ...input, at };
      return { ok: true };
    }
  });
  assert.equal(document.querySelector('.task-card'), null);
  session.reviewResultId = 'first';
  await update();
  assert.equal(document.querySelector('.task-card'), null);
  document.querySelector('.suite-brand').click();
  document.querySelector('[data-action="results"][data-id="task"]').click();
  await tick();
  document.querySelector('[data-decision="changes-requested"]').click();
  await tick();
  assert.equal(document.activeElement.id, 'composer');
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith('/review-result')).options.body), { decision: 'changes-requested', messageId: 'first' });
  document.querySelector('[data-page="board"]').click();
  assert.equal(document.querySelector('.task-card'), null);
  session.messages.push({ id: 'second', role: 'assistant', text: 'Revised result', at });
  session.reviewResultId = 'second';
  await update();
  assert.equal(document.querySelector('.task-card'), null);
  document.querySelector('.suite-brand').click();
  document.querySelector('[data-action="results"][data-id="task"]').click();
  await tick();
  document.querySelector('[data-decision="approved"]').click();
  await tick();
  assert.match(document.querySelector('#results-page').textContent, /Result approved/);
  document.querySelector('[data-page="board"]').click();
  assert.equal(document.querySelector('.task-card'), null);
});

test('manual project task picks a target repo, keeps its parent and opens the correct draft', async t => {
  const parent = { id: 'pm', title: 'Project control tower', roleId: 'pm', accountId: 'codex', provider: 'codex', repoId: 'code', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, calls, tick } = await setup(t, { projects: [{ id: 'p', name: 'Project' }], repos: [{ id: 'code', name: 'Code', projectId: 'p' }, { id: 'assets', name: 'Assets', projectId: 'p' }, { id: 'other', name: 'Other', projectId: '' }], sessions: [parent] }, {
    storage: { 'cr-project': 'p', 'cr-repo': 'code', 'cr-session': 'pm' },
    onRequest: (url, input, state) => { const task = { ...input, id: 'child', provider: 'codex', status: 'idle', updatedAt: new Date().toISOString(), messages: [] }; state.sessions.push(task); return task; }
  });
  document.querySelector('[data-parent="pm"]').click();
  assert.deepEqual([...document.querySelector('#task-repo').options].map(option => option.value), ['code', 'assets']);
  assert.equal(document.querySelector('[name="worktree"]').checked, true);
  document.querySelector('#task-repo').value = 'assets';
  document.querySelector('[name="brief"]').value = 'Create an asset preview';
  document.querySelector('#session-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  const input = JSON.parse(calls.find(call => call.url === '/api/sessions').options.body);
  assert.equal(input.parentId, 'pm'); assert.equal(input.repoId, 'assets'); assert.equal(input.worktree, true);
  assert.equal(document.querySelector('#repo-select').value, 'assets');
  assert.equal(document.querySelector('#composer').value, 'Create an asset preview');
});

test('board ignores old blockers from previous turns and highlights image approvals', async t => {
  const at = new Date().toISOString();
  const session = { id: 's', repoId: 'repo', title: 'New turn', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'working', progressRunId: 'new', updatedAt: at, messages: [{ role: 'progress', text: 'Old blocker', at, progress: { source: 'agent', kind: 'blocked', runId: 'old' } }] };
  const { document, state, update } = await setup(t, { sessions: [session] }, { storage: { 'cr-page': 'board' } });
  assert.equal(document.querySelectorAll('.lane-working .task-card').length, 1);
  assert.equal(document.querySelectorAll('.lane-attention .task-card').length, 0);
  session.status = 'idle'; state.imageJobs = [{ id: 'image', sessionId: 's', status: 'approval' }]; await update();
  assert.match(document.querySelector('.lane-attention .task-card').textContent, /Image approval/);
});

test('permissions explain separate scopes and revoke a remembered command', async t => {
  const session = { id: 's', repoId: 'repo', title: 'Review', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'idle', updatedAt: new Date().toISOString(), messages: [], commandPermissions: [{ id: 'grant', command: 'git status', cwd: 'R:\\Example', grantedAt: new Date().toISOString() }] };
  const { document, calls, tick } = await setup(t, { sessions: [session] }, { storage: { 'cr-session': 's' }, onRequest: (url, input) => { if (url.endsWith('revoke-command')) session.commandPermissions = []; return { ok: true }; } });
  document.querySelector('[data-action="permissions"]').click();
  assert.match(document.querySelector('#permission-settings').textContent, /File changes & additional access/);
  assert.match(document.querySelector('#permission-settings').textContent, /git status/);
  document.querySelector('[data-action="revoke-command"]').click(); await tick();
  const request = calls.find(call => call.url.endsWith('/revoke-command'));
  assert.deepEqual(JSON.parse(request.options.body), { permissionId: 'grant' });
  assert.match(document.querySelector('#permission-settings').textContent, /No commands remembered/);
});
test('exact command consent is explicit and readable without expanding the provider JSON', async t => {
  const approval = { id: 'q', title: 'Approve command', permissionKind: 'command', exactCommand: { key: 'key' }, details: { command: '<script>bad</script>', cwd: 'R:\\Example', reason: 'Check the repository' } };
  const session = { id: 's', repoId: 'repo', title: 'Check', roleId: 'pm', accountId: 'codex', provider: 'codex', status: 'approval', updatedAt: new Date().toISOString(), messages: [], approval };
  const { document, window, calls, tick } = await setup(t, { sessions: [session] }, { storage: { 'cr-session': 's' } });
  assert.equal(document.querySelector('.command-request script'), null);
  assert.match(document.querySelector('.command-request').textContent, /Working folder/);
  assert.equal(document.querySelector('.command-request details').open, false);
  const submitter = document.querySelector('[name="rememberCommand"]'); assert.ok(submitter);
  document.querySelector('#approval-form').dispatchEvent(new window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter })); await tick();
  const payload = JSON.parse(calls.find(call => call.url === '/api/approvals').options.body);
  assert.equal(payload.rememberCommand, true); assert.equal(payload.rememberRelayTools, false);
});
test('results show escaped diffs, images and reported evidence without changing the draft', async t => {
  const at = new Date().toISOString();
  const session = { id: 's', repoId: 'repo', title: 'Result', roleId: 'pm', accountId: 'codex', provider: 'codex', cwd: 'R:\\Example', status: 'idle', updatedAt: at, reviewBase: { commit: 'a'.repeat(40) }, messages: [{ role: 'assistant', id: 'm', text: 'Finished <b>work</b>', at, imageIds: ['image'] }, { id: 'p', role: 'progress', text: 'Checks passed', at, progress: { kind: 'checkpoint_passed', evidence: 'npm test: passed' } }] };
  const { document, window, calls, tick, update } = await setup(t, { sessions: [session], images: [{ id: 'image', url: '/api/images/image?key=test', name: 'Preview.png', bytes: 42 }] }, { storage: { 'cr-session': 's' }, onRequest: (url, input) => url.endsWith('/changes') ? { mode: input.mode, label: 'Starting commit comparison', branch: 'main', cwd: session.cwd, observedAt: at, total: 1, files: [{ status: 'M', path: '[file].txt' }] } : { path: input.path, kind: 'diff', text: '-before\n+<script>bad</script>\n', truncated: false } });
  const composer = document.querySelector('#composer'); composer.value = 'Draft preserved'; composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  document.querySelector('[data-action="results"]').click(); await tick();
  assert.ok(document.querySelector('#results-page'));
  assert.match(document.querySelector('.result-response').textContent, /Finished <b>work<\/b>/);
  assert.equal(document.querySelector('.result-response b'), null);
  assert.match(document.querySelector('.reported-check').textContent, /npm test: passed/);
  assert.equal(document.querySelectorAll('.message-image img').length, 1);
  document.querySelector('[data-action="review-file"]').click(); await tick();
  assert.equal(document.querySelector('.diff-preview script'), null);
  assert.equal(document.querySelector('.diff-add').textContent.trim(), '+<script>bad</script>');
  assert.equal(JSON.parse(calls.find(call => call.url.endsWith('/diff')).options.body).path, '[file].txt');
  const reads = calls.filter(call => call.url.endsWith('/changes')).length;
  await update(); assert.equal(calls.filter(call => call.url.endsWith('/changes')).length, reads, 'Stream refresh does not repeatedly invoke Git');
  session.approval = { id: 'new', title: 'Approve command' }; await update(); assert.match(document.querySelector('#results-page').textContent, /Needs your response/);
  document.querySelector('#results-page [data-action="select-session"]').click();
  assert.equal(document.querySelector('#composer').value, 'Draft preserved');
});


test('account and conversation rename forms submit names without losing conversation drafts', async t => {
  const session = { id: 'session', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', title: 'Old title', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, calls, tick } = await setup(t, { sessions: [session] }, { onRequest(url, input, state) {
    if (url.endsWith('/rename')) { if (url.includes('/accounts/')) state.accounts.find(a => a.id === input.id).name = input.name; else session.title = input.title; }
    return { ok: true };
  } });
  document.querySelector('[data-action="select-session"]').click();
  const composer = document.querySelector('#composer'); composer.value = 'Draft remains'; composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  document.querySelector('[data-action="rename-session"]').click();
  document.querySelector('#rename-session-form [name="title"]').value = 'New title';
  document.querySelector('#rename-session-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  assert.equal(document.querySelector('.workspace-heading h1').textContent, 'New title'); assert.equal(document.querySelector('#composer').value, 'Draft remains');
  document.querySelector('[data-page="accounts"]').click();
  document.querySelector('[data-action="rename-account"][data-id="codex"]').click();
  document.querySelector('#rename-account-form [name="name"]').value = 'Personal Codex';
  document.querySelector('#rename-account-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  assert.equal(JSON.parse(calls.find(c => c.url === '/api/accounts/codex/rename').options.body).name, 'Personal Codex');
  assert.match(document.querySelector('.account-grid').textContent, /Personal Codex/);
});

test('specialist settings select a project override and pass that scope when saving', async t => {
  const { document, window, calls, tick } = await setup(t, { projects: [{ id: 'project', name: 'Project team', roles: { ui: { accountId: 'claude', model: 'custom', instructions: 'Project UI instructions' } } }], repos: [{ id: 'repo', projectId: 'project', path: '/repo', name: 'Repo' }] }, { storage: { 'cr-project': 'project' } });
  document.querySelector('[data-action="new-session"][data-role="ui"]').click(); assert.equal(document.querySelector('#task-account').value, 'claude'); assert.equal(document.querySelector('#task-model').value, 'custom');
  document.querySelector('[data-action="close-modal"]').click(); document.querySelector('[data-page="roles"]').click();
  assert.equal(document.querySelector('#team-scope').value, 'project');
  document.querySelector('[data-action="edit-role"][data-id="ui"]').click();
  assert.equal(document.querySelector('#role-form [name="projectId"]').value, 'project');
  document.querySelector('#role-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  const input = JSON.parse(calls.find(c => c.url === '/api/roles').options.body); assert.equal(input.projectId, 'project'); assert.equal(input.accountId, 'claude');
  document.querySelector('#team-scope').value = ''; document.querySelector('#team-scope').dispatchEvent(new window.Event('change', { bubbles: true }));
  document.querySelector('[data-action="edit-role"][data-id="ui"]').click(); assert.equal(document.querySelector('#role-form [name="projectId"]').value, '');
});

test('queue composer action stays on the selected account and cancellation restores its unsent draft', async t => {
  const session = { id: 'session', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', title: 'Queue me', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, calls, tick } = await setup(t, { sessions: [session] }, { onRequest(url, input) {
    if (url.endsWith('/queue')) { session.queue = { id: 'q', text: input.text, state: 'waiting', reason: 'Waiting for quota' }; session.status = 'queued'; }
    if (url.endsWith('/queue-cancel')) { delete session.queue; session.status = 'idle'; }
    return { ok: true };
  } });
  document.querySelector('[data-action="select-session"]').click(); document.querySelector('#composer').value = 'My unsent work';
  const submitter = document.querySelector('button[name="queue"]');
  document.querySelector('#composer-form').dispatchEvent(new window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter })); await tick();
  assert.equal(document.querySelector('#composer').disabled, true); assert.match(document.querySelector('.queue-panel').textContent, /My unsent work/);
  assert.equal(calls.some(c => c.url.endsWith('/send')), false); assert.ok(calls.find(c => c.url === '/api/sessions/session/queue'));
  document.querySelector('[data-action="queue-cancel"]').click(); await tick();
  assert.equal(document.querySelector('#composer').value, 'My unsent work'); assert.equal(document.querySelector('#composer').disabled, false);
});


test('history searches project messages literally, escapes snippets and opens the matching message', async t => {
  const at = new Date().toISOString();
  const make = (id, repoId, text, archived = false) => ({ id, repoId, roleId: 'pm', accountId: 'codex', provider: 'codex', title: id, status: 'idle', updatedAt: at, archived, messages: [{ id: 'm-' + id, role: 'assistant', text, at }] });
  const one = make('One', 'one', 'Found <img src=x> after investigation'); const two = make('Two', 'two', 'Other investigation'); const archived = make('Old', 'one', 'Archived investigation', true);
  const { document, window, tick, update } = await setup(t, { projects: [{ id: 'project', name: 'Project' }, { id: 'elsewhere', name: 'Elsewhere' }], repos: [{ id: 'one', name: 'One', path: '/one', projectId: 'project' }, { id: 'two', name: 'Two', path: '/two', projectId: 'elsewhere' }], sessions: [one, two, archived] }, { storage: { 'cr-project': 'project' } });
  document.querySelector('[data-page="history"]').click();
  const input = document.querySelector('#history-search'); input.focus(); input.value = 'INVESTIGATION'; input.dispatchEvent(new window.Event('input', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(document.activeElement, input); assert.equal(document.querySelectorAll('.history-card').length, 1); assert.equal(document.querySelector('.history-card img'), null); assert.equal(document.querySelector('.history-card mark').textContent, 'investigation');
  await update(); assert.equal(document.querySelector('#history-search'), input); assert.equal(input.value, 'INVESTIGATION');
  document.querySelector('#history-scope').value = 'all'; document.querySelector('#history-scope').dispatchEvent(new window.Event('change', { bubbles: true })); assert.equal(document.querySelectorAll('.history-card').length, 2);
  document.querySelector('#history-archive').value = 'all'; document.querySelector('#history-archive').dispatchEvent(new window.Event('change', { bubbles: true })); assert.equal(document.querySelectorAll('.history-card').length, 3);
  document.querySelector('[data-action="open-history"][data-id="One"]').click(); assert.equal(document.querySelector('.search-hit').dataset.key, 'message:m-One'); assert.equal(document.querySelector('.message-text img'), null);
});

test('archive hides a pinned conversation without deleting it and restore preserves its draft', async t => {
  const session = { id: 'session', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', title: 'Pinned work', status: 'idle', pinned: true, updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, tick } = await setup(t, { sessions: [session] }, { onRequest(url, input) { if (url.endsWith('/archive')) session.archived = input.archived; return { ok: true }; } });
  document.querySelector('[data-action="select-session"]').click();
  document.querySelector('#composer').value = 'Preserve my draft'; document.querySelector('#composer').dispatchEvent(new window.Event('input', { bubbles: true }));
  document.querySelector('[data-action="archive-session"]').click(); await tick();
  assert.equal(document.querySelector('.session-list [data-id="session"]'), null); assert.equal(document.querySelector('#composer').disabled, true); assert.ok(document.querySelector('.archive-notice'));
  document.querySelector('[data-page="history"]').click(); document.querySelector('#history-archive').value = 'archived'; document.querySelector('#history-archive').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(document.querySelectorAll('.history-card').length, 1); document.querySelector('.history-card [data-action="archive-session"]').click(); await tick();
  document.querySelector('.session-list [data-action="select-session"]').click(); assert.equal(document.querySelector('#composer').value, 'Preserve my draft'); assert.equal(document.querySelector('#composer').disabled, false); assert.equal(session.pinned, true);
});

test('template application uses the chosen repository and current project routing, then opens an unsent draft', async t => {
  const template = { id: 'template', name: 'UI check', projectId: 'project', repoId: 'assets', title: 'Review interface', roleId: 'ui', brief: 'Check the menu and report evidence', worktree: true };
  const { document, window, calls, tick } = await setup(t, { templates: [template], projects: [{ id: 'project', name: 'Project', roles: { ui: { accountId: 'claude', model: 'project-model', instructions: 'Project rules' } } }], repos: [{ id: 'code', name: 'Code', path: '/code', projectId: 'project' }, { id: 'assets', name: 'Assets', path: '/assets', projectId: 'project' }] }, { storage: { 'cr-project': 'project' }, onRequest(url, input, state) {
    if (url === '/api/sessions') { const session = { ...input, id: 'new', provider: 'claude', status: 'idle', updatedAt: new Date().toISOString(), messages: [] }; state.sessions.push(session); return session; }
    return { ok: true };
  } });
  document.querySelector('[data-page="templates"]').click(); document.querySelector('[data-action="use-template"]').click();
  assert.equal(document.querySelector('#task-repo').value, 'assets'); assert.equal(document.querySelector('#task-account').value, 'claude'); assert.equal(document.querySelector('#task-model').value, 'project-model'); assert.equal(document.querySelector('[name="worktree"]').checked, true);
  assert.equal(document.querySelector('[name="brief"]').value, template.brief); document.querySelector('[name="brief"]').value += ' and keyboard focus';
  document.querySelector('#session-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  const body = JSON.parse(calls.find(c => c.url === '/api/sessions').options.body); assert.equal(body.repoId, 'assets'); assert.equal(body.templateId, 'template'); assert.equal(body.accountId, 'claude'); assert.equal(body.worktree, true);
  assert.match(document.querySelector('#composer').value, /keyboard focus/); assert.equal(calls.some(c => /\/(send|queue)$/.test(c.url)), false);
});

test('saving a conversation as a template copies only the reviewed brief and routing role', async t => {
  const session = { id: 'session', repoId: 'repo', roleId: 'research', accountId: 'codex', provider: 'codex', title: 'Investigate bug', status: 'idle', updatedAt: new Date().toISOString(), remoteId: 'opaque', messages: [{ id: 'm', role: 'user', text: 'Original task', at: new Date().toISOString() }] };
  const { document, window, calls, tick } = await setup(t, { sessions: [session] }, { onRequest(url, input, state) { if (url === '/api/templates') { const template = { ...input, id: 'saved' }; state.templates.push(template); return template; } return { ok: true }; } });
  document.querySelector('[data-action="select-session"]').click(); document.querySelector('[data-action="save-template"]').click();
  assert.equal(document.querySelector('#template-form [name="brief"]').value, 'Original task'); document.querySelector('#template-form [name="brief"]').value = 'Reusable task';
  document.querySelector('#template-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick();
  const body = JSON.parse(calls.find(c => c.url === '/api/templates').options.body); assert.equal(body.roleId, 'research'); assert.equal(body.brief, 'Reusable task'); assert.equal(body.accountId, undefined); assert.equal(body.remoteId, undefined);
  assert.match(document.querySelector('.template-card').textContent, /Reusable task/); assert.equal(calls.some(c => c.url === '/api/sessions'), false);
});


test('compact actions retain accessible names and stable overflow-menu keyboard behavior', async t => {
  const session = { id: 'session', repoId: 'repo', roleId: 'pm', accountId: 'codex', provider: 'codex', title: 'Compact controls', status: 'idle', updatedAt: new Date().toISOString(), messages: [] };
  const { document, window, update } = await setup(t, { sessions: [session] });
  document.querySelector('[data-action="select-session"]').click();
  const rename = document.querySelector('[data-action="rename-session"]');
  assert.equal(rename.textContent.trim(), ''); assert.equal(rename.getAttribute('aria-label'), 'Rename conversation'); assert.equal(rename.title, 'Rename conversation'); assert.ok(rename.querySelector('svg'));
  for (const action of document.querySelectorAll('button.action-icon')) { assert.ok(action.title); assert.equal(action.getAttribute('aria-label'), action.title); }
  const menu = document.querySelector('.conversation-menu'); const trigger = menu.querySelector('summary');
  assert.equal(trigger.textContent.trim(), ''); assert.equal(trigger.getAttribute('aria-label'), 'More conversation actions');
  menu.open = true; await update(); assert.equal(document.querySelector('.conversation-menu'), menu); assert.equal(menu.open, true);
  trigger.focus(); trigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert.equal(menu.open, false); assert.equal(document.activeElement, trigger);
  menu.open = true; document.querySelector('h1').click(); assert.equal(menu.open, false);
  menu.open = true; menu.querySelector('[data-action="save-template"]').click(); assert.equal(menu.open, false); assert.ok(document.querySelector('#template-form'));
  document.querySelector('[data-action="close-modal"]').click(); rename.click(); assert.ok(document.querySelector('#rename-session-form'));
});

test('queued follow-up cards keep their message, attachments and actions together', async t => {
  const session = {
    id: 'chat', title: 'Working chat', repoId: 'repo', accountId: 'codex', provider: 'codex', roleId: 'pm',
    status: 'working', messages: [], followups: [
      { id: 'first', text: 'First paragraph.\n\nSecond paragraph.', imageIds: ['image'] },
      { id: 'second', text: 'Separate message', imageIds: [] }
    ]
  };
  const { document, calls, tick } = await setup(t, { sessions: [session] }, {
    storage: { 'cr-repo': 'repo', 'cr-session': 'chat' },
    onRequest(url, input) {
      if (url.endsWith('/followup-edit')) session.followups.find(item => item.id === input.messageId).text = input.text;
      if (url.endsWith('/followup-remove')) session.followups = session.followups.filter(item => item.id !== input.messageId);
      return { ok: true };
    }
  });
  const cards = [...document.querySelectorAll('.followup-list > li')];
  assert.deepEqual(cards.map(card => card.querySelector('p').textContent), session.followups.map(item => item.text));
  assert.equal(cards[0].querySelector('small').textContent, '1 attached image');
  assert.equal(cards[1].querySelector('small'), null);
  assert.equal(cards[0].querySelector('[data-action="followup-steer"]').dataset.message, 'first');
  const edit = cards[0].querySelector('[aria-label="Edit queued message"]');
  assert.ok(edit.querySelector('svg[aria-hidden="true"]'));
  edit.click();
  const form = document.querySelector('#queued-message-form');
  assert.equal(form.elements.text.value, 'First paragraph.\n\nSecond paragraph.');
  form.elements.text.value = 'Updated follow-up';
  form.querySelector('[type=submit]').click();
  await tick();
  const edited = calls.find(call => call.url.endsWith('/followup-edit'));
  assert.deepEqual(JSON.parse(edited.options.body), { messageId: 'first', text: 'Updated follow-up' });
  assert.deepEqual([...document.querySelectorAll('.followup-list > li')], cards);
  assert.equal(cards[0].querySelector('p').textContent, 'Updated follow-up');
  assert.equal(cards[0].querySelector('small').textContent, '1 attached image');
  cards[1].querySelector('[data-action="followup-remove"]').click();
  await tick();
  const request = calls.find(call => call.url.endsWith('/followup-remove'));
  assert.deepEqual(JSON.parse(request.options.body), { messageId: 'second' });
  assert.deepEqual([...document.querySelectorAll('.followup-list > li')], [cards[0]]);
});

test('the composer accepts picked and dropped files and sends their bytes', async t => {
  const session = { id: 'chat', title: 'Chat', repoId: 'repo', accountId: 'codex', provider: 'codex', roleId: 'pm', status: 'idle', messages: [] };
  const { window, document, calls, tick } = await setup(t, { sessions: [session] }, { storage: { 'cr-repo': 'repo', 'cr-session': 'chat' } });
  const picker = document.querySelector('#composer-image');
  const attach = document.querySelector('button[aria-label="Attach files"]');
  assert.equal(attach.title, 'Attach files');
  assert.equal(attach.textContent.trim(), '');
  assert.ok(attach.querySelector('svg[aria-hidden="true"]'));
  assert.equal(picker.accept, '');
  const picked = new window.File(['alpha'], 'picked.txt', { type: 'text/plain' });
  Object.defineProperty(picker, 'files', { value: [picked] });
  picker.dispatchEvent(new window.Event('change', { bubbles: true }));
  await tick();
  const dropped = new window.File(['beta'], 'dropped.dat');
  const drop = new window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [dropped] } });
  document.querySelector('#composer').dispatchEvent(drop);
  await tick();
  assert.equal(drop.defaultPrevented, true);
  assert.deepEqual([...document.querySelectorAll('.composer-file-name')].map(item => item.textContent), ['picked.txt', 'dropped.dat']);
  document.querySelector('.send-button').click();
  await tick();
  const request = calls.find(call => call.url === '/api/sessions/chat/send');
  assert.deepEqual(JSON.parse(request.options.body).attachments, [
    { kind: 'file', name: 'picked.txt', encoded: 'YWxwaGE=' },
    { kind: 'file', name: 'dropped.dat', encoded: 'YmV0YQ==' }
  ]);
});

test('active composer previews multiple pasted images and queues the remaining attachment', async t => {
  const session = { id: 'chat', title: 'Working chat', repoId: 'repo', accountId: 'codex', provider: 'codex', roleId: 'pm', status: 'working', messages: [] };
  const { window, document, calls, tick } = await setup(t, { sessions: [session] }, { storage: { 'cr-repo': 'repo', 'cr-session': 'chat' } });
  const composer = document.querySelector('#composer');
  assert.equal(document.querySelector('#composer-image').multiple, true);
  composer.value = 'Use the second image';
  composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  const paste = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { files: ['first.png', 'second.png'].map(name => new window.File(['image'], name, { type: 'image/png' })) } });
  composer.dispatchEvent(paste);
  await tick();
  assert.equal(document.querySelectorAll('.composer-previews img').length, 2);
  document.querySelector('[aria-label="Remove first.png"]').click();
  assert.equal(document.querySelectorAll('.composer-previews img').length, 1);
  assert.equal(composer.value, 'Use the second image');
  document.querySelector('[name="followup"]').click();
  await tick();
  const request = calls.find(call => call.url === '/api/sessions/chat/followup');
  const payload = JSON.parse(request.options.body);
  assert.equal(payload.text, 'Use the second image');
  assert.deepEqual(payload.attachments.map(item => item.name), ['second.png']);
  assert.equal(document.querySelectorAll('.composer-previews img').length, 0);
});
