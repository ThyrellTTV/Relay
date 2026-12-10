import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { id, now, requireText } from './core.mjs';
import { publishImage, within, MAX_IMAGE_BYTES } from './images.mjs';

const cli = fileURLToPath(new URL('../node_modules/@imagineartofficial/mcp/dist/cli.js', import.meta.url));
const busy = new Set(['generating', 'saving']);
export function imagineEnvironment(home, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) if (/^(IMAGINE_|NODE_OPTIONS$|NODE_PATH$|ANTHROPIC_|OPENAI_|CODEX_|CLAUDE_)/i.test(key)) delete env[key];
  return { ...env, IMAGINE_MCP_HOME: home, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1', CI: '1' };
}
export function signInUrl(text) {
  for (const match of text.matchAll(/https:\/\/[^\s<>"\x1b]+/g)) {
    try {
      const url = new URL(match[0]);
      if (['imagine.art', 'www.imagine.art', 'auth.vyro.ai'].includes(url.hostname) && !url.username && !url.password && !url.port && url.searchParams.has('client_id') && url.searchParams.has('state')) return url.href;
    } catch { /* Wait for a complete URL. */ }
  }
  return null;
}
export function allowedAssetUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && ['imagine.art', 'vyro.ai'].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}
export async function downloadImage(url, fetcher = fetch) {
  // Never send authentication to image hosts. Check every redirect as well.
  for (let redirects = 0; redirects < 5; redirects++) {
    if (!allowedAssetUrl(url)) throw new Error('ImagineArt returned an unsupported image host. The generated job was kept; no new generation was started.');
    const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      url = new URL(response.headers.get('location'), url).href;
      continue;
    }
    if (!response.ok) throw new Error(`Image download failed (HTTP ${response.status}).`);
    const extension = ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' })[response.headers.get('content-type')?.split(';')[0]];
    if (!extension || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) { await response.body?.cancel(); throw new Error('Expected a supported image up to 20 MB.'); }
    const chunks = []; let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > MAX_IMAGE_BYTES) throw new Error('Generated image exceeds the 20 MB preview limit.');
      chunks.push(chunk);
    }
    return { extension, bytes: Buffer.concat(chunks) };
  }
  throw new Error('Too many image download redirects.');
}

export class ImagineArt {
  constructor(store, { spawnProcess = spawn, download = downloadImage } = {}) {
    this.store = store; this.spawnProcess = spawnProcess; this.download = download;
    this.children = new Set(); this.background = new Set(); this.pending = new Set(); this.operation = false; this.closed = false;
    store.data.imagine ??= { status: 'signed-out', workspaces: [], workspaceId: '', credits: null };
    store.data.imageJobs ??= [];
    delete this.state.login;
    if (this.state.status === 'signing-in') this.state.status = 'unknown';
    for (const job of store.data.imageJobs) if (busy.has(job.status)) {
      job.status = job.assetUrl ? 'download-failed' : 'uncertain';
      job.error = 'Relay restarted. The provider may have completed and charged for this job. Check ImagineArt before requesting another generation.';
    }
    this.home = path.join(store.directory, 'imagine');
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    store.save();
  }
  get state() { return this.store.data.imagine; }
  publicJobs() { return this.store.data.imageJobs.map(({ assetUrl, ...job }) => job); }
  command(args, { timeout = 45000, onOutput } = {}) {
    const child = this.spawnProcess(process.execPath, [cli, ...args], { cwd: this.home, env: imagineEnvironment(this.home), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.children.add(child);
    let stdout = '', output = '', failure;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { failure = new Error('ImagineArt did not finish in time. Check its website before retrying a generation.'); child.kill(); }, timeout);
      child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 2 * 1024 * 1024) { failure = new Error('ImagineArt response was too large.'); child.kill(); } });
      const receive = chunk => { output = (output + chunk.toString()).slice(-16000); onOutput?.(output); };
      child.stdout.on('data', receive); child.stderr.on('data', receive);
      child.on('error', () => { failure = new Error('Could not start the bundled ImagineArt client.'); });
      child.on('close', code => {
        clearTimeout(timer); this.children.delete(child);
        // Never expose arbitrary client output: it may include sign-in data.
        if (failure || code !== 0) return reject(failure || new Error('ImagineArt could not complete this request. Refresh the connection or check ImagineArt; a generation may already have used credits.'));
        resolve(stdout);
      });
    });
    this.pending.add(promise);
    promise.then(() => this.pending.delete(promise), () => this.pending.delete(promise));
    return { child, promise };
  }
  async json(args) { return JSON.parse(await this.command([...args, '--json']).promise); }
  async exclusive(action) {
    if (this.operation || this.loginProcess || this.store.data.imageJobs.some(job => busy.has(job.status))) throw new Error('Wait for the current ImagineArt operation to finish.');
    this.operation = true;
    try { return await action(); } finally { this.operation = false; }
  }
  async refreshUnlocked() {
    try {
      const report = await this.json(['status']);
      this.state.status = report.signedIn ? report.reachable ? 'connected' : 'unknown' : 'signed-out';
      this.state.credits = typeof report.credits?.current === 'number' ? report.credits.current : null;
      this.state.creditWorkspace = report.workspace?.name || '';
      this.state.error = report.signedIn && !report.reachable ? 'The saved sign-in could not reach ImagineArt. Try signing in again.' : null;
      if (this.state.status === 'connected') {
        const workspaces = await this.json(['org']);
        this.state.workspaces = workspaces.map(({ id, name }) => ({ id, name }));
        if (!this.state.workspaces.some(workspace => workspace.id === this.state.workspaceId)) this.state.workspaceId = '';
      }
      // CLI status expiresAt is OAuth token expiry, NOT a subscription renewal.
      this.state.checkedAt = now();
    } catch (error) { this.state.status = 'unknown'; this.state.credits = null; this.state.error = error.message; }
    this.store.save();
    return this.state;
  }
  refresh() { return this.exclusive(() => this.refreshUnlocked()); }
  login() {
    if (this.operation || this.loginProcess || this.store.data.imageJobs.some(job => busy.has(job.status))) throw new Error('Wait for the current ImagineArt operation to finish.');
    this.state.status = 'signing-in'; this.state.error = null;
    this.state.login = { message: 'Preparing official browser sign-in…' }; this.store.save();
    const run = this.command(['login', '--no-browser', '--no-welcome'], { timeout: 300000, onOutput: output => {
      const url = signInUrl(output);
      if (url && this.state.login?.url !== url) { this.state.login = { url }; this.store.save(); }
    } });
    this.loginProcess = run;
    const completion = run.promise.then(async () => { if (!this.closed) { delete this.state.login; await this.refreshUnlocked(); } }).catch(() => {
      if (!this.closed) { this.state.status = 'unknown'; this.state.error = 'Sign-in did not finish. You can try again.'; }
    }).finally(() => { this.loginProcess = null; delete this.state.login; if (!this.closed) this.store.save(); });
    run.completion = completion;
    this.track(completion);
    return { ok: true };
  }
  async cancelLogin() {
    if (this.loginProcess) { this.loginProcess.child.kill(); await this.loginProcess.completion; }
    this.state.status = 'unknown'; delete this.state.login; this.state.error = null; this.store.save();
  }
  logout() { return this.exclusive(async () => {
    await this.command(['logout']).promise;
    Object.assign(this.state, { status: 'signed-out', credits: null, workspaceId: '', workspaces: [], error: null });
    for (const job of this.store.data.imageJobs) if (job.status === 'approval') job.status = 'declined';
    this.store.save();
  }); }
  selectWorkspace(workspaceId) { return this.exclusive(async () => {
    if (this.state.status !== 'connected' || !this.state.workspaces.some(item => item.id === workspaceId)) throw new Error('Choose a workspace from the connected ImagineArt account.');
    if (this.store.data.imageJobs.some(job => job.status === 'approval')) throw new Error('Approve or decline pending image requests before changing the billing workspace.');
    await this.command(['org', '--', workspaceId]).promise;
    this.state.workspaceId = workspaceId; await this.refreshUnlocked();
  }); }
  request(session, input) {
    const requestId = requireText(input.requestId, 'Request ID', 100);
    const previous = this.store.data.imageJobs.find(job => job.sessionId === session.id && job.requestId === requestId);
    if (previous) return this.describe(previous);
    if (this.state.status !== 'connected' || !this.state.workspaceId || this.operation || this.loginProcess) throw new Error('Connect ImagineArt and choose its billing workspace in Accounts first.');
    if (this.store.data.imageJobs.some(job => job.sessionId === session.id && ['approval', ...busy].includes(job.status))) throw new Error('This conversation already has a pending image request.');
    const prompt = requireText(input.prompt, 'Image prompt', 12000);
    const ratio = input.ratio || '1:1';
    if (!['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'].includes(ratio)) throw new Error('Choose a supported aspect ratio.');
    const model = input.model ? requireText(input.model, 'Model', 120) : '';
    if (model && !/^[a-zA-Z0-9._:/-]+$/.test(model)) throw new Error('Use an ImagineArt model ID.');
    const workspace = this.state.workspaces.find(item => item.id === this.state.workspaceId);
    const job = { id: id(), requestId, sessionId: session.id, parentId: session.parentId || '', prompt, ratio, model, workspaceId: workspace.id, workspaceName: workspace.name, status: 'approval', createdAt: now() };
    this.store.data.imageJobs.push(job); this.store.save();
    return this.describe(job);
  }
  describe(job) {
    const { assetUrl, ...result } = job;
    return { ...result, message: job.status === 'approval' ? 'Waiting for the user to approve one image and its credit charge in Relay. Do not retry or use another generator. You can finish your turn; the app will display the image when ready.' : undefined };
  }
  status(session, jobId) {
    const job = this.store.find('imageJobs', jobId);
    if (job.sessionId !== session.id && job.parentId !== session.id) throw new Error('Image job belongs to another conversation.');
    return this.describe(job);
  }
  decide(jobId, allow) {
    const job = this.store.find('imageJobs', jobId);
    if (job.status !== 'approval') throw new Error('This image request was already handled.');
    if (!allow) { job.status = 'declined'; this.store.save(); return; }
    if (this.operation || this.loginProcess || this.store.data.imageJobs.some(item => busy.has(item.status))) throw new Error('Another ImagineArt operation is running. Please wait.');
    if (this.state.status !== 'connected' || this.state.workspaceId !== job.workspaceId) throw new Error('Reconnect the original ImagineArt workspace before approving.');
    job.status = 'generating'; job.approvedAt = now(); this.store.save();
    this.operation = true;
    this.track(this.run(job).finally(() => { this.operation = false; })); // persisted before submission; never automatically retry it
  }
  async run(job) {
    try {
      const args = ['image', '--json', '--no-download', '--count', '1', '--timeout', '600', '--org', job.workspaceId, '--ratio', job.ratio];
      if (job.model) args.push('--model', job.model);
      args.push('--', job.prompt);
      const result = JSON.parse(await this.command(args, { timeout: 630000 }).promise);
      const outcome = result.results?.[0];
      if (outcome?.id) job.providerJobId = String(outcome.id).slice(0, 200);
      if (outcome?.error || !outcome?.asset?.mediaUrl) throw new Error('ImagineArt did not return a finished image. Check its website before requesting another generation.');
      job.assetUrl = outcome.asset.mediaUrl; this.store.save();
      await this.saveResult(job);
    } catch (error) {
      job.status = job.assetUrl ? 'download-failed' : 'uncertain'; job.error = error.message; this.store.save();
    }
    if (!this.closed) await this.refreshUnlocked();
  }
  async saveResult(job) {
    job.status = 'saving'; delete job.error; this.store.save();
    const { bytes, extension } = await this.download(job.assetUrl);
    const session = this.store.find('sessions', job.sessionId);
    const cwd = fs.realpathSync(session.cwd);
    const folder = path.join(cwd, '.control-room-images');
    fs.mkdirSync(folder, { recursive: true });
    if (fs.lstatSync(folder).isSymbolicLink() || !within(cwd, fs.realpathSync(folder))) throw new Error('The image output folder points outside this repository.');
    const filename = path.join(folder, `${job.id}${extension}`);
    if (fs.existsSync(filename)) {
      if (fs.lstatSync(filename).isSymbolicLink() || !fs.readFileSync(filename).equals(bytes)) throw new Error('The saved image path already contains a different file.');
    } else fs.writeFileSync(filename, bytes, { flag: 'wx' });
    const image = publishImage(this.store, session, { path: filename, caption: `ImagineArt · ${job.prompt.slice(0, 1900)}` });
    job.imageId = image.id; job.path = filename; job.status = 'complete'; job.completedAt = now(); this.store.save();
  }
  retryDownload(jobId) {
    const job = this.store.find('imageJobs', jobId);
    if (job.status !== 'download-failed' || !job.assetUrl) throw new Error('No finished image is available to download again.');
    if (this.operation || this.loginProcess || this.store.data.imageJobs.some(item => busy.has(item.status))) throw new Error('Wait for the active ImagineArt operation.');
    this.operation = true;
    this.track(this.saveResult(job).catch(error => { job.status = 'download-failed'; job.error = error.message; this.store.save(); }).finally(() => { this.operation = false; }));
  }
  track(promise) {
    this.background.add(promise);
    promise.then(() => this.background.delete(promise), () => this.background.delete(promise));
  }
  async close() {
    this.closed = true;
    for (const child of this.children) child.kill();
    await Promise.allSettled([...this.pending, ...this.background]);
  }
}
