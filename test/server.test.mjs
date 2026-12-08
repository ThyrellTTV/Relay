import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { createApp } from '../src/server.mjs';
import { codexUsage } from '../src/core.mjs';

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-api-test-'));
  const repo = path.join(directory, 'repo'); fs.mkdirSync(repo);
  execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true, stdio: 'ignore' });
  const calls = [];
  let resetFails = true;
  const resetData = { rateLimits: { primary: { usedPercent: 100 } }, rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'credit-1', status: 'available', expiresAt: null }] } };
  const app = await createApp({ directory: path.join(directory, 'state'), providerFactory: store => ({
    run: async session => { calls.push(session.id); session.status = 'working'; store.save(); },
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
  return { app, url, post, repo, calls };
}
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
test('full repo paths are validated and rejected if not Git checkouts', async t => {
  const { post } = await fixture(t);
  assert.equal((await post('repos', { path: '.' })).status, 400);
  assert.equal((await post('repos', { path: os.tmpdir() })).status, 400);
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
