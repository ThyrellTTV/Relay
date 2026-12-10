import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { accountEnvironment } from '../src/core.mjs';

// Invoked only by --smoke-test with a separate data directory. No sign-in or
// model inference: exercise the packaged native clients and bundled Node bridge.
export async function runSmoke({ service, origin }) {
  assert.ok(service, 'Smoke test must own an isolated backend');
  const health = await (await fetch(`${origin}/api/health`)).json();
  assert.equal(health.version, '0.9.0');
  const assets = ['/suite.css', '/fonts/Inter-Regular.ttf', '/fonts/JetBrainsMono-Regular.ttf'];
  for (const asset of assets) assert.equal((await fetch(`${origin}${asset}`)).status, 200);
  await service.imagine.refresh();
  assert.equal(service.imagine.state.status, 'signed-out');
  const statuses = { imagine: 'signed-out' };
  for (const provider of ['codex', 'claude']) {
    const account = service.store.createAccount({ name: `Disposable ${provider}`, provider });
    await service.providers.refresh(account);
    assert.equal(account.status, 'signed-out', `${provider} native client: ${account.error || account.status}`);
    statuses[provider] = account.status;
    if (provider === 'codex') {
      const checkout = path.join(service.store.directory, 'smoke-checkout');
      fs.mkdirSync(checkout);
      const rpc = await service.providers.codex(account);
      const sandboxPolicy = { type: 'workspaceWrite', writableRoots: [checkout], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
      const thread = await rpc.request('thread/start', { cwd: checkout, sandbox: 'workspace-write', approvalPolicy: 'on-request', ephemeral: true });
      assert.equal(thread.sandbox.type, 'workspaceWrite', 'Windows configuration must actually enable writes');
      if (process.platform === 'win32') {
        const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const run = target => rpc.request('command/exec', { cwd: checkout, sandboxPolicy, timeoutMs: 10000, command: [shell, '-NoProfile', '-NonInteractive', '-Command', `Set-Content -LiteralPath '${target}' -Value 'sandbox proof' -ErrorAction Stop`] });
        assert.equal((await run('write-proof.txt')).exitCode, 0);
        assert.ok(fs.existsSync(path.join(checkout, 'write-proof.txt')));
        await assert.rejects(run('../outside-proof.txt'));
        assert.equal(fs.existsSync(path.join(service.store.directory, 'outside-proof.txt')), false);
      }
      execFileSync('git', ['init', '-b', 'main', checkout], { windowsHide: true, stdio: 'ignore' });
      service.store.data.repos.push({ id: 'smoke-repo', name: 'Smoke repository', path: checkout });
      const pm = service.store.createSession({ repoId: 'smoke-repo' });
      const config = service.providers.mcpConfig(pm);
      assert.equal(config.env.ELECTRON_RUN_AS_NODE, '1');
      const transport = new StdioClientTransport({ ...config, env: { ...accountEnvironment(account, service.store.accountHome(account)), ...config.env }, stderr: 'ignore' });
      const client = new Client({ name: 'desktop-smoke', version: '1' });
      try {
        await client.connect(transport);
        const tools = (await client.listTools()).tools;
        assert.equal(tools.length, 8);
        assert.equal(tools.find(tool => tool.name === 'assign_task').inputSchema.properties.repoId.type, 'string');
        const team = await client.callTool({ name: 'list_team', arguments: {} });
        assert.ok(!team.isError);
        assert.deepEqual(JSON.parse(team.content[0].text).repositories.map(repo => repo.id), ['smoke-repo']);
        fs.copyFileSync(fileURLToPath(new URL('../build/icon.png', import.meta.url)), path.join(pm.cwd, 'preview.png'));
        const published = await client.callTool({ name: 'publish_image', arguments: { path: 'preview.png', caption: 'Packaged image attachment check' } });
        assert.ok(!published.isError);
        const state = await (await fetch(`${origin}/api/state`)).json();
        const image = state.images[0];
        assert.ok(image);
        const response = await fetch(`${origin}${image.url}`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.equal((await response.arrayBuffer()).byteLength, image.bytes);
        const changes = await fetch(`${origin}/api/sessions/${pm.id}/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Token': state.token }, body: JSON.stringify({ mode: 'unstaged' }) });
        assert.equal(changes.status, 200);
        assert.ok((await changes.json()).files.some(file => file.path === 'preview.png'));
      } finally { await client.close(); }
      const task = service.store.createSession({ repoId: 'smoke-repo', roleId: 'ui', parentId: pm.id });
      const workerConfig = service.providers.mcpConfig(task);
      const worker = new Client({ name: 'specialist-smoke', version: '1' });
      try {
        await worker.connect(new StdioClientTransport({ ...workerConfig, env: { ...accountEnvironment(account, service.store.accountHome(account)), ...workerConfig.env }, stderr: 'ignore' }));
        assert.deepEqual((await worker.listTools()).tools.map(tool => tool.name), ['publish_image', 'request_image', 'image_job', 'report_progress']);
        assert.ok(!(await worker.callTool({ name: 'publish_image', arguments: { path: 'preview.png', caption: 'Specialist preview' } })).isError);
        assert.equal(pm.messages.at(-1).sourceSessionId, task.id);
        assert.equal(pm.messages.at(-1).imageIds.length, 1);
        task.status = 'working';
        const update = await worker.callTool({ name: 'report_progress', arguments: { updateId: 'smoke-progress', status: 'checkpoint_passed', message: 'Packaged image attachment delivered.', evidence: 'Published the test PNG and retrieved its bytes through the app.' } });
        assert.ok(!update.isError);
        assert.equal(pm.messages.at(-1).progress.kind, 'checkpoint_passed');
        assert.equal(pm.messages.at(-1).sourceSessionId, task.id);
        task.status = 'idle'; service.store.save();
      } finally { await worker.close(); }
      const snapshot = await (await fetch(origin + '/api/state')).json();
      const post = async (endpoint, input) => {
        const response = await fetch(origin + '/api/' + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Token': snapshot.token }, body: JSON.stringify(input) });
        assert.equal(response.status, 200); return response.json();
      };
      await post('trust', { scope: 'repo', id: 'smoke-repo', allow: true });
      assert.equal(service.store.find('repos', 'smoke-repo').trust.version, 1);
      await post('trust', { scope: 'repo', id: 'smoke-repo', allow: false });
      const standalone = await post('sessions', { standalone: true, title: 'Standalone smoke' });
      assert.equal(standalone.repoId, ''); assert.ok(fs.statSync(standalone.cwd).isDirectory());
      const template = await post('templates', { name: 'Packaged template', roleId: 'research', brief: 'Inspect without running automatically', worktree: false });
      const draft = await post('sessions', { repoId: 'smoke-repo', roleId: template.roleId, templateId: template.id, title: template.title });
      assert.equal(draft.status, 'idle'); assert.equal(draft.messages.length, 0); assert.equal(draft.templateName, template.name);
      assert.equal((await post('sessions/' + draft.id + '/archive', { archived: true })).archived, true);
      assert.equal((await post('sessions/' + draft.id + '/archive', { archived: false })).archived, false);
      await post('templates/' + template.id + '/delete', {});
      assert.equal(service.store.find('sessions', draft.id).templateName, template.name);
    }
    await service.providers.removeProfile(account);
  }
  return { version: health.version, nativeProviders: statuses, bundledNodeMcp: true, localFonts: true, imagePublication: true, progressDelivery: true, projectRepositoryDiscovery: true, checkoutReview: true, templatesAndArchive: true, sandboxWrites: true, trustAndStandalone: true };
}
