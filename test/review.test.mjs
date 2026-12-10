import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { captureReviewBase, checkoutFingerprint, reviewChanges, reviewDiff } from '../src/review.mjs';
import { Providers } from '../src/providers.mjs';
import { Store } from '../src/core.mjs';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-review-'));
  git(cwd, 'init', '-b', 'main');
  const write = (name, value) => fs.writeFileSync(path.join(cwd, name), value);
  const commit = () => { git(cwd, 'add', '.'); git(cwd, '-c', 'user.name=Review test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Test changes'); };
  return { cwd, write, commit };
}
test('turn completion requests review only when the checkout changes during the turn', async () => {
  const { cwd, write, commit } = fixture();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-review-state-'));
  try {
    write('tracked.txt', 'original'); commit();
    write('tracked.txt', 'pre-existing edit');
    const store = new Store(stateDir);
    store.createAccount({ name: 'Test', provider: 'codex' });
    store.data.repos.push({ id: 'repo', path: cwd });
    const session = store.createSession({ repoId: 'repo' });
    const providers = new Providers(store);
    const finishTurn = async (text, edit = () => {}) => {
      const checkoutBefore = await checkoutFingerprint(session);
      assert.ok(checkoutBefore);
      providers.runs.set(session.id, { messageStart: session.messages.length, checkoutBefore });
      session.status = 'working';
      edit();
      const response = store.message(session, 'assistant', text);
      await providers.finish(session, 'idle');
      return response;
    };
    await finishTurn('Information only');
    assert.equal(session.reviewResultId, undefined);
    const change = await finishTurn('Edited the file', () => write('tracked.txt', 'revised edit'));
    assert.equal(session.reviewResultId, change.id);
    assert.equal(session.messages.at(-1).progress.kind, 'review_ready');
    await finishTurn('Follow-up question');
    assert.equal(session.reviewResultId, change.id);
    const artifact = await finishTurn('Wrote a file', () => write('new.txt', 'new artifact'));
    assert.equal(session.reviewResultId, artifact.id);
    const committed = await finishTurn('Committed changes', commit);
    assert.equal(session.reviewResultId, committed.id);
  } finally {
    fs.rmSync(cwd, { force: true, recursive: true });
    fs.rmSync(stateDir, { force: true, recursive: true });
  }
});
test('review separates baseline, staged and unstaged changes and leaves the checkout unchanged', async () => {
  const { cwd, write, commit } = fixture();
  write('file.txt', 'original\n'); commit();
  const session = { cwd, reviewBase: await captureReviewBase(cwd) };
  write('file.txt', 'committed result\n'); commit();
  write('file.txt', 'staged result\n'); git(cwd, 'add', '.'); write('file.txt', 'working result\n');
  write('new file.txt', 'Untracked contents');
  const before = fs.readFileSync(path.join(cwd, '.git', 'index'));
  const head = git(cwd, 'rev-parse', 'HEAD');
  const baseline = await reviewChanges(session);
  assert.equal(baseline.mode, 'baseline'); assert.equal(baseline.total, 2);
  assert.match((await reviewDiff(session, { path: 'file.txt', mode: 'baseline' })).text, /-original\n\+working result/);
  const staged = await reviewDiff(session, { path: 'file.txt', mode: 'staged' }); assert.match(staged.text, /-committed result\n\+staged result/);
  const unstaged = await reviewDiff(session, { path: 'file.txt', mode: 'unstaged' }); assert.match(unstaged.text, /-staged result\n\+working result/);
  assert.equal((await reviewChanges(session, { mode: 'staged' })).total, 1);
  assert.equal((await reviewDiff(session, { path: 'new file.txt', mode: 'unstaged' })).text, 'Untracked contents');
  assert.deepEqual(fs.readFileSync(path.join(cwd, '.git', 'index')), before);
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), head); assert.equal(fs.readFileSync(path.join(cwd, 'file.txt'), 'utf8'), 'working result\n');
});
test('review treats filename metacharacters literally and rejects paths not in the changes', async () => {
  const { cwd, write, commit } = fixture();
  write('[x].txt', 'before'); write('x.txt', 'other'); write('-option.txt', 'old'); commit();
  write('[x].txt', 'after'); write('x.txt', 'secret other'); write('-option.txt', 'new');
  const session = { cwd };
  assert.match((await reviewDiff(session, { path: '[x].txt', mode: 'unstaged' })).text, /after/);
  assert.doesNotMatch((await reviewDiff(session, { path: '[x].txt', mode: 'unstaged' })).text, /secret other/);
  assert.match((await reviewDiff(session, { path: '-option.txt', mode: 'unstaged' })).text, /new/);
  await assert.rejects(reviewDiff(session, { path: '../outside.txt', mode: 'unstaged' }), /no longer/);
  await assert.rejects(reviewChanges(session, { mode: '--anything' }), /Choose/);
  await assert.rejects(reviewChanges(session, { mode: 'baseline' }), /no starting commit/);
});
test('review disables repository external diff, clean filters and filesystem monitor commands', async () => {
  const { cwd, write, commit } = fixture();
  write('file.txt', 'original\n'); write('.gitattributes', '*.txt filter=trap diff=trap\n'); commit();
  write('trap.cjs', "require('node:fs').writeFileSync('trap-ran','bad'); process.stdin.pipe(process.stdout);");
  git(cwd, 'config', 'filter.trap.clean', 'node trap.cjs'); git(cwd, 'config', 'diff.trap.command', 'node trap.cjs'); git(cwd, 'config', 'diff.trap.textconv', 'node trap.cjs'); git(cwd, 'config', 'core.fsmonitor', 'node trap.cjs');
  write('file.txt', 'updated\n');
  assert.equal((await reviewChanges({ cwd })).filtersDisabled, true);
  assert.match((await reviewDiff({ cwd }, { path: 'file.txt', mode: 'unstaged' })).text, /updated/);
  assert.equal(fs.existsSync(path.join(cwd, 'trap-ran')), false);
});
test('untracked previews are bounded, binary-aware and do not follow links', async t => {
  const { cwd, write } = fixture();
  write('large.txt', 'x'.repeat(300000)); write('binary.bin', Buffer.from([1, 0, 3]));
  const large = await reviewDiff({ cwd }, { path: 'large.txt' }); assert.equal(large.truncated, true); assert.equal(large.text.length, 256 * 1024);
  assert.equal((await reviewDiff({ cwd }, { path: 'binary.bin' })).binary, true);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-review-outside-')); fs.writeFileSync(path.join(outside, 'private.txt'), 'outside secret');
  try { fs.symlinkSync(outside, path.join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { t.diagnostic(`Link creation unavailable: ${error.code}`); return; }
  const list = await reviewChanges({ cwd });
  for (const file of list.files.filter(file => file.path.startsWith('linked'))) {
    const result = await reviewDiff({ cwd }, { path: file.path }); assert.doesNotMatch(result.text, /outside secret/);
  }
});
test('review includes committed task results even after the working tree becomes clean', async () => {
  const { cwd, write, commit } = fixture(); write('base.txt', 'base'); commit();
  const session = { cwd, reviewBase: await captureReviewBase(cwd) };
  write('result.txt', 'delivered'); commit();
  assert.equal((await reviewChanges(session)).files[0].path, 'result.txt');
  assert.equal((await reviewChanges(session, { mode: 'unstaged' })).total, 0);
});
