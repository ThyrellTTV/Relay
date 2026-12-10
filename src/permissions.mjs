import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

// Version 1 grants only Relay's existing built-in tools. New tools require a
// separate policy decision rather than inheriting an old user's consent.
export const RELAY_TOOLS_V1 = new Set(['list_team', 'assign_task', 'task_status', 'wait_for_task', 'publish_image', 'request_image', 'image_job']);
export const relayToolsAllowed = session => session.relayToolPermission?.version === 1;
// Display-only progress is an agent reply, not consent to perform work. It has
// its own explicit policy and does not expand any saved version-1 grant.
const recognizedTool = tool => RELAY_TOOLS_V1.has(tool) || tool === 'report_progress';

export function claudeRelayTool(name) {
  const tool = typeof name === 'string' && name.match(/^mcp__control_room__([a-z_]+)$/)?.[1];
  return recognizedTool(tool) ? tool : null;
}

export function codexRelayTool(params) {
  // The installed Codex app-server emits its own MCP permission prompt as an
  // empty form. Do not treat arbitrary server elicitation/questions as consent.
  if (params.serverName !== 'control_room' || params.mode !== 'form' || params.url) return null;
  const schema = params.requestedSchema;
  if (schema != null && (schema.type !== 'object' || Object.keys(schema.properties || {}).length || schema.required?.length || Object.keys(schema).some(key => !['type', 'properties', 'required', 'additionalProperties'].includes(key)))) return null;
  const tool = typeof params.message === 'string' && params.message.match(/^Allow the control_room MCP server to run tool "([a-z_]+)"\?$/)?.[1];
  return recognizedTool(tool) ? tool : null;
}


const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

// Remember only an explicit local command request, including its full approval
// context. No prefix rules, environment changes, stdin, or extra permissions.
export function exactCommand(session, params) {
  if (session.provider !== 'codex' || (params.kind && params.kind !== 'command') || params.environmentId || params.networkApprovalContext || typeof params.command !== 'string' || !params.command || params.command.length > 20000 || typeof params.cwd !== 'string' || !path.isAbsolute(params.cwd)) return null;
  let realCwd, realRoot;
  try { realCwd = fs.realpathSync(params.cwd); realRoot = fs.realpathSync(session.cwd); if (!fs.statSync(realCwd).isDirectory()) return null; } catch { return null; }
  const relative = path.relative(realRoot, realCwd);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  const context = { ...params };
  for (const key of ['threadId', 'turnId', 'itemId', 'approvalId', 'startedAtMs']) delete context[key];
  const key = createHash('sha256').update(JSON.stringify(canonical({ provider: session.provider, accountId: session.accountId, cwd: session.cwd, realRoot, realCwd, context }))).digest('hex');
  return { key, command: params.command, cwd: params.cwd };
}

const samePath = (a, b) => path.relative(a, b) === '';
function legacyWorktree(store, session, root, cwd) {
  // Existing versions recorded cwd/branch instead of explicit provenance.
  // Accept those only when the Git backlink proves this registered repository
  // owns the worktree at the exact Relay-created location.
  try {
    const worktrees = path.join(canonicalDirectory(store.directory), 'worktrees');
    const owner = store.data.sessions.find(candidate => candidate.repoId === session.repoId && candidate.branch === `control-room/${candidate.id.slice(0, 8)}` && samePath(cwd, path.join(worktrees, candidate.id)));
    if (!owner) return false;
    const gitFile = path.join(cwd, '.git');
    if (fs.statSync(gitFile).size > 4096) return false;
    const pointer = fs.readFileSync(gitFile, 'utf8').trim().match(/^gitdir: (.+)$/)?.[1];
    if (!pointer) return false;
    const gitdir = canonicalDirectory(path.resolve(cwd, pointer));
    const common = canonicalDirectory(path.join(root, '.git'));
    if (!samePath(path.dirname(gitdir), path.join(common, 'worktrees'))) return false;
    const backlink = fs.readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim();
    return samePath(fs.realpathSync(backlink), fs.realpathSync(gitFile));
  } catch { return false; }
}
export function canonicalDirectory(folder) {
  const resolved = fs.realpathSync(folder);
  if (!fs.statSync(resolved).isDirectory()) throw new Error('Working folder is not a directory.');
  return resolved;
}

// Store canonical roots at consent time. A moved or redirected checkout must
// receive fresh consent; a common parent directory never grants sibling access.
export function setTrust(store, scope, targetId, allow, mode = 'scoped') {
  if (!['repo', 'project'].includes(scope) || typeof allow !== 'boolean' || !['scoped', 'all'].includes(mode)) throw new Error('Choose a repository or project trust setting.');
  const target = store.find(scope === 'repo' ? 'repos' : 'projects', targetId);
  if (allow) {
    const repos = scope === 'repo' ? [target] : store.data.repos.filter(repo => repo.projectId === targetId);
    target.trust = { version: 1, mode, grantedAt: new Date().toISOString(), roots: repos.map(repo => ({ repoId: repo.id, path: canonicalDirectory(repo.path) })) };
  } else delete target.trust;
  store.activity(`${allow ? 'Trusted' : 'Revoked trust for'} ${scope}: ${target.name}`);
  store.save();
}

export function updateProjectTrustRoot(store, repo) {
  for (const project of store.data.projects) {
    if (project.trust?.version !== 1) continue;
    project.trust.roots = project.trust.roots.filter(entry => entry.repoId !== repo.id);
    if (project.id === repo.projectId) project.trust.roots.push({ repoId: repo.id, path: canonicalDirectory(repo.path) });
  }
}

export function sessionTrust(store, session) {
  const repo = store.data.repos.find(repo => repo.id === session.repoId);
  if (!repo) return null;
  const project = store.data.projects.find(project => project.id === repo.projectId);
  if (repo.trust?.version !== 1 && project?.trust?.version !== 1) return null;
  try {
    const root = canonicalDirectory(repo.path), cwd = canonicalDirectory(session.cwd);
    const ownCheckout = samePath(cwd, root);
    // Worktrees are recorded only after Relay successfully creates them. Handoff
    // keeps that provenance. Merely choosing a path under worktrees is not enough.
    const worktree = session.relayWorktree;
    const ownedWorktree = worktree ? worktree.repoId === repo.id && samePath(worktree.repoRoot, root) && samePath(worktree.path, cwd) : legacyWorktree(store, session, root, cwd);
    if (!ownCheckout && !ownedWorktree) return null;
    let scopedTrust = null;
    for (const [scope, target] of [['repo', repo], ['project', project]]) {
      if (target?.trust?.version !== 1 || !target.trust.roots.some(entry => entry.repoId === repo.id && samePath(entry.path, root))) continue;
      const grant = { scope, id: target.id, root: cwd, mode: target.trust.mode === 'all' ? 'all' : 'scoped' };
      if (grant.mode === 'all') return grant;
      scopedTrust ??= grant;
    }
    return scopedTrust;
  } catch { /* Missing or redirected roots cannot inherit trust. */ }
  return null;
}

export function recordWorktree(store, session) {
  session.relayWorktree = { repoId: session.repoId, repoRoot: canonicalDirectory(store.find('repos', session.repoId).path), path: canonicalDirectory(session.cwd) };
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Resolve existing ancestors too: new files through a junction must not escape.
function scopedFile(root, value) {
  if (typeof value !== 'string' || !value) return false;
  const target = path.resolve(root, value);
  if (!inside(root, target)) return false;
  const relative = path.relative(root, target);
  if (relative.split(path.sep).some(part => ['.git', '.codex', '.claude', '.agents'].includes(part.toLowerCase()))) return false;
  let ancestor = target;
  while (!fs.existsSync(ancestor)) { const parent = path.dirname(ancestor); if (parent === ancestor) return false; ancestor = parent; }
  return inside(root, fs.realpathSync(ancestor));
}

export function trustedClaudeTool(store, session, tool, input) {
  const trust = sessionTrust(store, session);
  if (!trust) return false;
  if (['Edit', 'Write', 'MultiEdit'].includes(tool)) { try { return scopedFile(trust.root, input.file_path); } catch { return false; } }
  if (tool !== 'Bash' || typeof input.command !== 'string' || input.run_in_background || input.dangerouslyDisableSandbox) return false;
  // Native Windows Claude has no shell sandbox. Consent covers these exact
  // project scripts; arbitrary shell composition, paths and flags still ask.
  return /^(?:(?:npm|pnpm|yarn) (?:test|run (?:test|build|check|lint|typecheck))|cargo (?:test|build|check)|dotnet (?:test|build)|git (?:status|diff|log))$/.test(input.command.trim());
}

export function trustedClaudeInput(store, session, tool, input) {
  if (tool !== 'AskUserQuestion' && sessionTrust(store, session)?.mode === 'all') return input;
  if (!trustedClaudeTool(store, session, tool, input)) return null;
  if (tool !== 'Bash') return input;
  // Bash can retain a previous directory. Always anchor project scripts anew.
  const root = sessionTrust(store, session).root.replaceAll('\\', '/').replaceAll("'", "'\\''");
  return { ...input, command: `cd -- '${root}' && ${input.command.trim()}` };
}
