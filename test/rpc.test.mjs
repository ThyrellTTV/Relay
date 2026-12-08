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
