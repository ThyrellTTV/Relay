import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Store } from '../src/core.mjs';
import { ImagineArt, imagineEnvironment, signInUrl, allowedAssetUrl, downloadImage } from '../src/imagine.mjs';

const png = fs.readFileSync(new URL('../build/icon.png', import.meta.url));
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-imagine-'));
  const store = new Store(directory);
  const repo = path.join(directory, 'repo'); fs.mkdirSync(repo);
  store.createAccount({ name: 'Test', provider: 'codex' });
  store.data.repos.push({ id: 'repo', name: 'Repo', path: repo });
  const parent = store.createSession({ repoId: 'repo' });
  const session = store.createSession({ repoId: 'repo', roleId: 'ui', parentId: parent.id });
  const calls = [];
  const spawnProcess = (_exe, args, settings) => {
    calls.push({ args: args.slice(1), settings });
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => setImmediate(() => child.emit('close', 1));
    setImmediate(() => {
      const verb = args[1];
      if (verb === 'image' && options.failGeneration) return child.emit('close', 1);
      const output = verb === 'image' ? { results: [{ id: 'provider-job', asset: { mediaUrl: 'https://cdn-imagine.vyro.ai/image.png' } }] } : verb === 'status' ? { signedIn: true, reachable: true, credits: { current: 42 }, workspace: { id: 'org', name: 'Studio' }, expiresAt: '2027-01-01' } : verb === 'org' ? [{ id: 'org', name: 'Studio' }] : {};
      child.stdout.end(JSON.stringify(output)); child.emit('close', 0);
    });
    return child;
  };
  const imagine = new ImagineArt(store, { spawnProcess, download: options.download || (async () => ({ bytes: png, extension: '.png' })) });
  Object.assign(imagine.state, { status: 'connected', workspaceId: 'org', workspaces: [{ id: 'org', name: 'Studio' }] });
  t.after(() => imagine.close());
  return { store, imagine, session, parent, calls, directory };
}
async function settled(imagine) { await Promise.all([...imagine.background]); }

test('ImagineArt isolates official credentials and rejects unrelated OAuth or download hosts', () => {
  const env = imagineEnvironment('isolated', { PATH: 'bin', IMAGINE_MCP_TOKEN: 'secret', IMAGINE_MCP_ORG: 'wrong', IMAGINE_MCP_SERVER_URL: 'https://evil', NODE_OPTIONS: 'unsafe', OPENAI_API_KEY: 'secret' });
  assert.equal(env.IMAGINE_MCP_HOME, 'isolated'); assert.equal(env.IMAGINE_MCP_TOKEN, undefined); assert.equal(env.IMAGINE_MCP_ORG, undefined); assert.equal(env.NODE_OPTIONS, undefined); assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(signInUrl('https://evil.example/?client_id=1&state=2'), null);
  assert.equal(signInUrl('Sign in: https://imagine.art/authorize?client_id=1&state=2\n'), 'https://imagine.art/authorize?client_id=1&state=2');
  for (const url of ['http://cdn-imagine.vyro.ai/a', 'https://vyro.ai.evil.com/a', 'https://localhost/a', 'https://user@imagine.art/a']) assert.equal(allowedAssetUrl(url), false);
});

test('generation requires explicit approval, pins workspace, deduplicates retries and publishes to parent', async t => {
  const { imagine, session, parent, store, calls } = fixture(t);
  const input = { requestId: 'candidate-one', prompt: '--model malicious is just a prompt', ratio: '16:9' };
  const requested = imagine.request(session, input);
  assert.equal(calls.length, 0); assert.equal(requested.status, 'approval');
  assert.equal(imagine.request(session, input).id, requested.id);
  assert.throws(() => imagine.status({ id: 'unrelated' }, requested.id), /another conversation/);
  await assert.rejects(imagine.selectWorkspace('org'), /pending image/);
  imagine.decide(requested.id, true);
  assert.throws(() => imagine.decide(requested.id, true), /already handled/);
  await settled(imagine);
  const job = store.find('imageJobs', requested.id);
  assert.equal(job.status, 'complete'); assert.ok(fs.existsSync(job.path));
  assert.equal(parent.messages.at(-1).imageIds[0], job.imageId);
  const generation = calls.filter(call => call.args[0] === 'image');
  assert.equal(generation.length, 1);
  assert.deepEqual(generation[0].args.slice(-2), ['--', input.prompt]);
  assert.equal(generation[0].args[generation[0].args.indexOf('--org') + 1], 'org');
  assert.equal(imagine.publicJobs()[0].assetUrl, undefined);
  assert.equal(imagine.state.credits, 42);
  assert.equal(imagine.state.renewalAt, undefined, 'OAuth expiry is never a renewal date');
});

test('declining does not invoke ImagineArt and uncertain generation is never resubmitted', async t => {
  const { imagine, session, store, calls } = fixture(t, { failGeneration: true });
  const declined = imagine.request(session, { requestId: 'no', prompt: 'No' });
  imagine.decide(declined.id, false); assert.equal(calls.length, 0);
  const input = { requestId: 'uncertain', prompt: 'Candidate' };
  const job = imagine.request(session, input); imagine.decide(job.id, true);
  await settled(imagine);
  assert.equal(store.find('imageJobs', job.id).status, 'uncertain');
  assert.equal(imagine.request(session, input).id, job.id);
  assert.throws(() => imagine.retryDownload(job.id), /No finished image/);
  assert.equal(calls.filter(call => call.args[0] === 'image').length, 1);
});

test('failed download can be retried without another generation or credit charge', async t => {
  let downloads = 0;
  const { imagine, session, store, calls } = fixture(t, { download: async () => { if (!downloads++) throw new Error('Network failed'); return { bytes: png, extension: '.png' }; } });
  const job = imagine.request(session, { requestId: 'download', prompt: 'Candidate' });
  imagine.decide(job.id, true); await settled(imagine);
  assert.equal(store.find('imageJobs', job.id).status, 'download-failed');
  imagine.retryDownload(job.id); await settled(imagine);
  assert.equal(store.find('imageJobs', job.id).status, 'complete');
  assert.equal(calls.filter(call => call.args[0] === 'image').length, 1);
});

test('download blocks redirected private hosts and excessive image sizes', async () => {
  let calls = 0;
  await assert.rejects(downloadImage('https://cdn-imagine.vyro.ai/a', async () => { calls++; return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret' } }); }), /unsupported image host/);
  assert.equal(calls, 1);
  await assert.rejects(downloadImage('https://cdn-imagine.vyro.ai/a', async () => new Response('', { headers: { 'content-type': 'image/png', 'content-length': '30000000' } })), /20 MB/);
  const actual = await downloadImage('https://cdn-imagine.vyro.ai/a', async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
  assert.deepEqual(actual.bytes, png);
});

test('restart preserves pending approvals and marks in-flight submissions uncertain', async t => {
  const { imagine, session, store } = fixture(t);
  const job = imagine.request(session, { requestId: 'restart', prompt: 'Candidate' });
  store.find('imageJobs', job.id).status = 'generating'; store.save();
  const restored = new ImagineArt(new Store(store.directory));
  t.after(() => restored.close());
  assert.equal(restored.publicJobs()[0].status, 'uncertain');
  assert.equal(restored.children.size, 0);
});
