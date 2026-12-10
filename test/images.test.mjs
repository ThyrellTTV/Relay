import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.mjs';
import { publishImage, imageFile, MAX_IMAGE_BYTES } from '../src/images.mjs';

const png = fs.readFileSync(new URL('../build/icon.png', import.meta.url));
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-image-test-'));
  const cwd = path.join(directory, 'repo'); fs.mkdirSync(cwd);
  const store = new Store(path.join(directory, 'state'));
  store.createAccount({ name: 'Test', provider: 'codex' });
  store.data.repos.push({ id: 'repo', name: 'Test repo', path: cwd });
  const parent = store.createSession({ repoId: 'repo' });
  const task = store.createSession({ repoId: 'repo', roleId: 'ui', parentId: parent.id });
  fs.writeFileSync(path.join(cwd, 'mockup.png'), png);
  return { store, cwd, directory, parent, task };
}
test('image publication snapshots bytes and shares specialist images with the parent', () => {
  const { store, cwd, task, parent } = fixture();
  const image = publishImage(store, task, { path: 'mockup.png', caption: 'Candidate A' });
  assert.equal(image.mimeType, 'image/png');
  assert.deepEqual(task.messages.at(-1).imageIds, [image.id]);
  assert.deepEqual(parent.messages.at(-1).imageIds, [image.id]);
  assert.equal(parent.messages.at(-1).sourceSessionId, task.id);
  fs.unlinkSync(path.join(cwd, 'mockup.png'));
  const restarted = new Store(store.directory);
  assert.deepEqual(fs.readFileSync(imageFile(restarted, restarted.find('images', image.id))), png);
});
test('images cannot escape a session working folder or use unsupported contents', () => {
  const { store, cwd, directory, task } = fixture();
  fs.writeFileSync(path.join(directory, 'outside.png'), png);
  assert.throws(() => publishImage(store, task, { path: '../outside.png' }), /working folder/);
  assert.throws(() => publishImage(store, task, { path: path.join(directory, 'outside.png') }), /working folder/);
  fs.writeFileSync(path.join(cwd, 'fake.png'), '<html>Not an image</html>');
  assert.throws(() => publishImage(store, task, { path: 'fake.png' }), /contents/);
  fs.writeFileSync(path.join(cwd, 'file.html'), '<svg/>');
  assert.throws(() => publishImage(store, task, { path: 'file.html' }), /PNG/);
  fs.writeFileSync(path.join(cwd, 'external.svg'), '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///secret">]><svg>&x;</svg>');
  assert.throws(() => publishImage(store, task, { path: 'external.svg' }), /contents/);
  const large = path.join(cwd, 'large.png'); fs.writeFileSync(large, png); fs.truncateSync(large, MAX_IMAGE_BYTES + 1);
  assert.throws(() => publishImage(store, task, { path: 'large.png' }), /20 MB/);
  assert.equal(store.data.images.length, 0);
});
test('linked directories cannot expose files outside the session or redirect stored images', () => {
  const { store, cwd, directory, task } = fixture();
  const outside = path.join(directory, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.png'), png);
  fs.symlinkSync(outside, path.join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => publishImage(store, task, { path: 'linked/secret.png' }), /linked external/);
  fs.symlinkSync(outside, path.join(store.directory, 'images'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => publishImage(store, task, { path: 'mockup.png' }), /redirected/);
});
