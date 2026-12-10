import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

const execute = promisify(execFile);
const MAX_FILES = 400;
const MAX_DIFF = 256 * 1024;
function environment() {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
}
async function git(cwd, args, config = [], maxBuffer = 2 * 1024 * 1024) {
  const { stdout } = await execute('git', ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...config, '-C', cwd, ...args], { windowsHide: true, timeout: 15000, maxBuffer, encoding: 'utf8', env: environment() });
  return stdout;
}
async function context(session) {
  const cwd = fs.realpathSync(session.cwd);
  const top = fs.realpathSync((await git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  if (path.relative(top, cwd) !== '') throw new Error('The saved working folder is no longer the repository root.');
  // Diff drivers/textconv are disabled below. Clean/process filters must also
  // be disabled: reviewing a repository must not execute its configured tools.
  let filters = '';
  try { filters = await git(cwd, ['config', '--name-only', '--get-regexp', '^filter\..*\.(clean|smudge|process|required)$']); }
  catch (error) { if (error.code !== 1) throw error; }
  const names = new Set(filters.trim().split(/\r?\n/).filter(Boolean).map(key => key.replace(/\.(clean|smudge|process|required)$/, '')));
  const config = [...names].flatMap(name => ['-c', `${name}.clean=`, '-c', `${name}.smudge=`, '-c', `${name}.process=`, '-c', `${name}.required=false`]);
  return { cwd, config, filtersDisabled: names.size > 0 };
}
export async function captureReviewBase(cwd) {
  let commit = null;
  try { commit = (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).trim(); } catch { /* An unborn checkout has no baseline commit. */ }
  return { commit: /^[a-f0-9]{40,64}$/.test(commit || '') ? commit : null, at: new Date().toISOString() };
}
function comparison(session, mode) {
  if (!['baseline', 'unstaged', 'staged'].includes(mode)) throw new Error('Choose baseline, unstaged or staged changes.');
  if (mode === 'staged') return { args: ['--cached'], label: 'Staged changes compared with HEAD' };
  if (mode === 'unstaged') return { args: [], label: 'Unstaged changes compared with the index' };
  if (!/^[a-f0-9]{40,64}$/.test(session.reviewBase?.commit || '')) throw new Error('This conversation has no starting commit recorded. Choose staged or unstaged changes.');
  return { args: [session.reviewBase.commit], label: `Changes since starting commit ${session.reviewBase.commit.slice(0, 10)}` };
}
const diffOptions = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-renames'];
export async function checkoutFingerprint(session) {
  if (session.standalone) return null;
  try {
    const { cwd, config } = await context(session);
    const diff = ['diff', ...diffOptions, '--binary', '--full-index', '--no-color', '--no-relative', '--no-indent-heuristic'];
    const [base, staged, unstaged, untracked] = await Promise.all([
      captureReviewBase(cwd),
      git(cwd, [...diff, '--cached', '--'], config),
      git(cwd, [...diff, '--'], config),
      git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], config)
    ]);
    const files = untracked.split('\0').filter(Boolean).map(file => {
      const { size, mtimeNs, ctimeNs, mode } = fs.lstatSync(path.join(cwd, file), { bigint: true });
      return [file, String(size), String(mtimeNs), String(ctimeNs), String(mode)];
    });
    return createHash('sha256').update(JSON.stringify([base.commit, staged, unstaged, files])).digest('hex');
  } catch {
    return null;
  }
}
async function listFiles(session, mode, ctx) {
  const compare = comparison(session, mode);
  const raw = await git(ctx.cwd, ['diff', ...diffOptions, '--name-status', '-z', ...compare.args, '--'], ctx.config);
  const parts = raw.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] && parts[i + 1]) files.push({ status: parts[i], path: parts[i + 1], untracked: false });
  if (mode !== 'staged') {
    const untracked = await git(ctx.cwd, ['ls-files', '--others', '--exclude-standard', '-z'], ctx.config);
    for (const file of untracked.split('\0').filter(Boolean)) {
      const existing = files.find(item => item.path === file);
      if (existing) { existing.status += ' / ?'; existing.untracked = true; }
      else files.push({ status: '?', path: file, untracked: true });
    }
  }
  return { files, compare };
}
export async function reviewChanges(session, input = {}) {
  const mode = input.mode || (session.reviewBase?.commit ? 'baseline' : 'unstaged');
  const ctx = await context(session);
  const { files, compare } = await listFiles(session, mode, ctx);
  const branch = (await git(ctx.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  return { mode, label: compare.label, cwd: session.cwd, branch: branch || 'No commit yet', base: session.reviewBase || null, observedAt: new Date().toISOString(), total: files.length, truncated: files.length > MAX_FILES, filtersDisabled: ctx.filtersDisabled, files: files.slice(0, MAX_FILES) };
}
function untrackedPreview(root, file) {
  const candidate = path.resolve(root, file);
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) throw new Error('File is outside the working folder.');
  // Reject links/junctions at every level before opening an untracked file.
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) return { text: 'Symbolic link preview is not available.', binary: false, truncated: false };
  }
  const real = fs.realpathSync(candidate);
  const realRelative = path.relative(root, real);
  if (realRelative.startsWith(`..${path.sep}`) || realRelative === '..' || path.isAbsolute(realRelative)) throw new Error('File resolves outside the working folder.');
  const fd = fs.openSync(real, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { text: 'Only regular files can be previewed.', binary: false, truncated: false };
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_DIFF));
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, count);
    const binary = bytes.includes(0);
    return { text: binary ? 'Binary file. Publish an image to preview supported artwork in Results.' : bytes.toString('utf8'), binary, truncated: stat.size > MAX_DIFF };
  } finally { fs.closeSync(fd); }
}
export async function reviewDiff(session, input = {}) {
  const mode = input.mode || (session.reviewBase?.commit ? 'baseline' : 'unstaged');
  if (typeof input.path !== 'string' || input.path.length > 4000) throw new Error('Choose a changed file.');
  const ctx = await context(session);
  const { files, compare } = await listFiles(session, mode, ctx);
  const file = files.find(file => file.path === input.path);
  if (!file) throw new Error('This file is no longer in the selected changes. Refresh the list.');
  if (file.untracked) return { path: file.path, kind: 'untracked', ...untrackedPreview(ctx.cwd, file.path) };
  try {
    const text = await git(ctx.cwd, ['--literal-pathspecs', 'diff', ...diffOptions, '--no-color', '--unified=3', ...compare.args, '--', file.path], ctx.config, MAX_DIFF);
    return { path: file.path, kind: 'diff', text: text || 'No difference remains in this comparison.', binary: /Binary files .* differ|GIT binary patch/.test(text), truncated: false };
  } catch (error) {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { path: file.path, kind: 'diff', text: String(error.stdout || '').slice(0, MAX_DIFF), truncated: true, binary: false };
    throw error;
  }
}
