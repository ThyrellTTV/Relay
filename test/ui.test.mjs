import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { defaultRoles } from '../src/core.mjs';

const appScript = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
async function setup(t, overrides = {}) {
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
  const calls = [];
  window.EventSource = class { addEventListener() {} };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.setInterval = () => 0;
  window.confirm = () => true;
  window.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => url === '/api/state' ? state : { ok: true } };
  };
  await window.eval(`(async () => { ${appScript}\n })()`);
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  return { window, document: window.document, state, calls, tick };
}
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
