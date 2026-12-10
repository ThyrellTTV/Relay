import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { RpcClient } from '../src/providers.mjs';

function client() {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => child.emit('exit', 0);
  return { rpc: new RpcClient(child), child };
}
test('JSON-RPC handles split lines, events and out-of-order responses', async () => {
  const { rpc, child } = client();
  const events = []; rpc.onEvent = message => events.push(message);
  const first = rpc.request('first'); const second = rpc.request('second');
  child.stdout.write('{"id":2,"result":{"value":2}}\n{"method":"event","params":{}}\n{"id":');
  child.stdout.write('1,"result":{"value":1}}\n');
  assert.deepEqual(await first, { value: 1 }); assert.deepEqual(await second, { value: 2 });
  assert.equal(events[0].method, 'event'); rpc.close();
});
test('JSON-RPC rejects in-flight calls on process exit', async () => {
  const { rpc, child } = client();
  const waiting = rpc.request('unfinished'); child.emit('exit', 1);
  await assert.rejects(waiting, /ended/);
  assert.equal(rpc.pending.size, 0);
});
test('unknown outcome on timeout is surfaced instead of silently retrying an action', async () => {
  const { rpc } = client();
  await assert.rejects(rpc.request('reset', {}, 10), /outcome may be unknown/);
  assert.equal(rpc.pending.size, 0); rpc.close();
});

test('intentional close releases inherited output pipes only after the parent exits', () => {
  const { rpc, child } = client(); let kills = 0;
  child.kill = () => { kills++; };
  rpc.close(); assert.equal(kills, 1);
  assert.equal(child.stdout.destroyed, false);
  child.emit('exit', 0);
  assert.equal(child.stdout.destroyed, true); assert.equal(child.stderr.destroyed, true);
  rpc.close(); assert.equal(kills, 1);
  child.emit('close', 0); assert.equal(rpc.handlesClosed, true);
});
test('closing an already exited client releases readers without targeting its old PID', () => {
  const { rpc, child } = client(); child.pid = 999999;
  child.emit('exit', 1);
  rpc.close();
  assert.equal(child.stdout.destroyed, true); assert.equal(child.stderr.destroyed, true);
});

test('Windows provider shutdown first allows graceful EOF before forced cleanup', { skip: process.platform !== 'win32' }, async () => {
  const { rpc, child } = client(); child.pid = 999999;
  let killed = false, ended = false; child.kill = () => { killed = true; };
  child.stdin.end = () => { ended = true; child.emit('exit', 0); child.emit('close', 0); };
  await rpc.close();
  assert.equal(ended, true); assert.equal(killed, false); assert.equal(rpc.handlesClosed, true);
});
