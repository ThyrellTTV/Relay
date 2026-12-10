import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.mjs';
import { TaskQueue, usageState } from '../src/queue.mjs';

function fixture(t, refresh) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-queue-'));
  const store = new Store(directory);
  const account = store.createAccount({ name: 'Chosen', provider: 'codex' });
  account.status = 'connected'; account.identityKey = 'identity';
  store.data.repos.push({ id: 'repo', path: '/repo' });
  const session = store.createSession({ repoId: 'repo' });
  let time = Date.now(); const started = []; let refreshed = 0;
  const available = () => { account.usage = { observedAt: new Date(time).toISOString(), windows: [{ percent: 5 }] }; };
  const queue = new TaskQueue(store, { interval: 0, clock: () => time, refresh: async a => { refreshed++; if (refresh) await refresh(a); else available(); }, start: (s, text) => { started.push({ id: s.id, text, accountId: s.accountId }); s.status = 'working'; } });
  t.after(() => queue.close());
  return { store, account, session, queue, started, available, advance: ms => time += ms, refreshed: () => refreshed, time: () => time, directory };
}

test('unknown usage is never availability and stale or exhausted windows cannot auto-start', () => {
  const at = Date.now(); const observedAt = new Date(at).toISOString();
  for (const usage of [null, { observedAt, windows: [] }, { observedAt, windows: [{ percent: null }] }, { observedAt: new Date(at - 300001).toISOString(), windows: [{ percent: 1 }] }, { observedAt, windows: [{ percent: 100 }] }]) assert.equal(usageState({ usage }, at).available, false);
  assert.equal(usageState({ usage: { observedAt, ordinaryUsageAllowed: true, windows: [] } }, at).available, true);
  assert.equal(usageState({ error: 'Refresh failed', usage: { observedAt, windows: [{ percent: 1 }] } }, at).available, false);
});

test('reset time only permits a fresh check; confirmed usage dispatches the same account once', async t => {
  const f = fixture(t); const reset = new Date(f.time() + 60000).toISOString();
  f.account.usage = { observedAt: new Date(f.time()).toISOString(), windows: [{ percent: 100, resetsAt: reset }] };
  f.queue.add(f.session, 'Continue carefully'); await f.queue.tick();
  assert.equal(f.refreshed(), 0); assert.equal(f.started.length, 0); assert.equal(f.session.queue.retryAt, reset);
  f.advance(60001); await Promise.all([f.queue.tick(), f.queue.tick()]);
  assert.equal(f.refreshed(), 1); assert.deepEqual(f.started, [{ id: f.session.id, text: 'Continue carefully', accountId: f.account.id }]);
  assert.equal(f.session.queue, undefined); await f.queue.tick(); assert.equal(f.started.length, 1);
});

test('unknown usage stays queued, cancellation prevents dispatch after async refresh', async t => {
  let release; const f = fixture(t, () => new Promise(resolve => { release = resolve; }));
  f.queue.add(f.session, 'Unsent'); const tick = f.queue.tick();
  f.queue.cancel(f.session); f.available(); release(); await tick;
  assert.equal(f.started.length, 0); assert.equal(f.session.status, 'idle');
  const g = fixture(t, async () => {}); g.queue.add(g.session, 'Unknown'); await g.queue.tick();
  assert.match(g.session.queue.reason, /unknown or stale/); assert.equal(g.started.length, 0);
});

test('pause, identity change, competing checkout and close during refresh prevent dispatch', async t => {
  for (const change of ['pause', 'identity', 'checkout', 'close', 'signed-out']) {
    let release; const f = fixture(t, () => new Promise(resolve => { release = resolve; }));
    f.queue.add(f.session, change); const tick = f.queue.tick(); let closing;
    if (change === 'pause') f.queue.pause(f.session);
    if (change === 'identity') f.account.identityKey = 'different';
    if (change === 'checkout') { const other = f.store.createSession({ repoId: 'repo' }); other.status = 'working'; }
    if (change === 'close') closing = f.queue.close();
    if (change === 'signed-out') f.account.status = 'signed-out';
    f.available(); release(); await tick; await closing;
    assert.equal(f.started.length, 0, change); assert.ok(f.session.queue, change);
  }
});

test('queue serializes one account across worktrees and resumes paused work explicitly', async t => {
  const f = fixture(t); const second = f.store.createSession({ repoId: 'repo' }); second.cwd = '/isolated';
  f.queue.add(f.session, 'First'); f.queue.add(second, 'Second'); f.queue.pause(f.session);
  await f.queue.tick(); assert.equal(f.started[0].id, second.id);
  second.status = 'idle'; f.queue.resume(f.session); await f.queue.tick(); assert.equal(f.started[1].id, f.session.id);
});

test('restart pauses unsent work and a consumed queue never replays', async t => {
  const f = fixture(t); f.queue.add(f.session, 'Persistent');
  const restarted = new Store(f.directory); const saved = restarted.find('sessions', f.session.id);
  assert.equal(saved.status, 'queued'); assert.equal(saved.queue.state, 'paused');
  assert.equal(saved.queue.text, 'Persistent');
  await f.queue.tick();
  assert.equal(new Store(f.directory).find('sessions', f.session.id).queue, undefined);
});

test('startup errors are recorded and never automatically retried', async t => {
  const f = fixture(t); let attempts = 0;
  f.queue.start = () => { attempts++; throw new Error('Rejected before run'); };
  f.queue.add(f.session, 'Try once'); await f.queue.tick(); await f.queue.tick();
  assert.equal(attempts, 1); assert.equal(f.session.status, 'error'); assert.match(f.session.messages.at(-1).text, /Rejected before run/);
});


test('parent specialist cap is rechecked after refresh and a changed identity cannot resume', async t => {
  let release; const f = fixture(t, () => new Promise(resolve => { release = resolve; }));
  const parent = f.store.createSession({ repoId: 'repo' }); f.session.parentId = parent.id;
  f.queue.add(f.session, 'Wait for room'); const tick = f.queue.tick();
  for (let i=0;i<3;i++) { const child = f.store.createSession({ repoId: 'repo', parentId: parent.id }); child.cwd = '/child-' + i; child.accountId = 'different-' + i; child.status = 'working'; }
  f.available(); release(); await tick; assert.equal(f.started.length, 0); assert.ok(f.session.queue);
  f.queue.pause(f.session); f.account.identityKey = 'changed'; assert.throws(() => f.queue.resume(f.session), /identity changed/);
});


test('archived conversations cannot enter or resume a queue', async t => {
  const f = fixture(t); f.session.archived = true; assert.throws(() => f.queue.add(f.session, 'No'), /Restore/);
  f.session.archived = false; f.queue.add(f.session, 'Existing'); f.session.archived = true;
  assert.throws(() => f.queue.resume(f.session), /Restore/); await f.queue.tick(); assert.equal(f.started.length, 0); assert.equal(f.session.queue.state, 'paused');
});
