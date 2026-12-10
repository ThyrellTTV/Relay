import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { updateProjectTrustRoot, sessionTrust } from './permissions.mjs';

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const activeStates = new Set(['starting', 'working', 'approval']);
export function requireText(value, label, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label} is required (maximum ${max} characters).`);
  return value.trim();
}
export const defaultRoles = () => [
  { id: 'pm', name: 'Control tower', short: 'PM', color: '#e8b866', instructions: 'Coordinate the requested work. Identify scope, done-when criteria and dependencies. Dispatch in-scope specialist tasks with concrete briefs when Relay team tools are available. Report evidence, blockers and next steps. Never claim a task was assigned unless a tool actually assigned it.' },
  { id: 'ui', name: 'UI & experience', short: 'UI', color: '#a69bfb', preferredProvider: 'codex', instructions: 'Own interface design and visual deliverables. Inspect the existing design and create the requested mockups, images or design specifications. Provide preview and accessibility evidence as applicable. Leave application code changes to Engineering.' },
  { id: 'engineering', name: 'Engineering', short: 'EN', color: '#7eb3e9', instructions: 'Own implementation. Read project instructions, inspect current code and preserve unrelated changes. Make focused changes, run relevant checks and report exact outcomes.' },
  { id: 'review', name: 'Review & quality', short: 'QA', color: '#81c5b2', instructions: 'Independently review changes for correctness and regressions. Verify findings against source; explain impact and reproduction. Do not edit code unless explicitly asked.' },
  { id: 'research', name: 'Research & planning', short: 'RE', color: '#d998ae', instructions: 'Investigate the assigned question. Prefer primary evidence, identify unknowns, cite sources and give a concrete recommendation. Do not implement changes unless requested.' }
];

export class Store {
  constructor(directory = process.env.CONTROL_ROOM_DATA || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'ControlRoom')) {
    this.directory = path.resolve(directory);
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.file = path.join(this.directory, 'state.json');
    this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {
      version: 1, accounts: [], repos: [], roles: defaultRoles(), sessions: [], defaultAccountId: '', activity: []
    };
    if (this.data.version !== 1) throw new Error('Unsupported state version; state has not been overwritten.');
    this.data.projects ??= [];
    this.data.images ??= [];
    this.data.templates ??= [];
    for (const repo of this.data.repos) repo.projectId ??= '';
    for (const session of this.data.sessions) {
      if (session.queue) { session.queue.state = 'paused'; session.queue.reason = 'Relay restarted. Resume this queued message when ready.'; session.status = 'queued'; }
      if (activeStates.has(session.status)) {
        session.status = 'interrupted';
        session.messages.push({ id: id(), role: 'system', text: 'Relay restarted. Review the last action before continuing; it may have finished outside the app.', at: now() });
      }
      delete session.approval;
      delete session.pendingApprovals;
      delete session.currentActions;
    }
    for (const account of this.data.accounts) {
      delete account.login;
      if (account.status === 'signing-in') account.status = 'unknown';
    }
    this.save();
  }
  save() {
    this.writeState();
    clearTimeout(this.streamCheckpoint);
    this.streamCheckpoint = null;
    this.onChange?.();
  }
  writeState() {
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
  saveStreaming() {
    // Expose partial output immediately. A normal save also commits it, so
    // approvals, final results and other durable actions keep their ordering.
    this.onChange?.({ streaming: true });
    if (this.streamCheckpoint) return;
    this.streamCheckpoint = setTimeout(() => {
      try { this.flushStreaming(); }
      catch (error) { console.error(`Relay could not save partial output: ${error.code || error.name}`); }
    }, 1000);
    this.streamCheckpoint.unref();
  }
  flushStreaming() {
    if (!this.streamCheckpoint) return;
    clearTimeout(this.streamCheckpoint);
    this.streamCheckpoint = null;
    this.writeState();
  }
  find(collection, key) {
    const value = this.data[collection].find(item => item.id === key);
    if (!value) throw new Error(`${collection} entry not found.`);
    return value;
  }
  accountHome(account) {
    const home = path.join(this.directory, 'accounts', account.id);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    return home;
  }
  activity(text, sessionId) {
    this.data.activity.unshift({ id: id(), text, sessionId, at: now() });
    this.data.activity = this.data.activity.slice(0, 100);
  }
  message(session, role, text, extra = {}) {
    const message = { id: id(), role, text, at: now(), ...extra };
    session.messages.push(message);
    session.updatedAt = now();
    return message;
  }
  saveProject(input, projectId = '') {
    const name = requireText(input.name, 'Project name', 100);
    if (this.data.projects.some(project => project.id !== projectId && project.name.toLowerCase() === name.toLowerCase())) throw new Error('A project with this name already exists.');
    const project = projectId ? this.find('projects', projectId) : { id: id(), createdAt: now() };
    project.name = name;
    if (!projectId) this.data.projects.push(project);
    this.save();
    return project;
  }
  updateRepo(repoId, input) {
    const repo = this.find('repos', repoId);
    const name = requireText(input.name, 'Repository name', 100);
    const projectId = input.projectId || '';
    if (projectId) this.find('projects', projectId);
    if (repo.projectId !== projectId && this.data.sessions.some(session => session.repoId === repo.id && activeStates.has(session.status))) throw new Error('Stop active work in this repository before moving it between projects.');
    repo.name = name;
    if (repo.projectId !== projectId) { repo.projectId = projectId; updateProjectTrustRoot(this, repo); }
    this.save();
    return repo;
  }
  createAccount(input) {
    if (!['codex', 'claude'].includes(input.provider)) throw new Error('Choose Codex or Claude.');
    const account = { id: id(), name: requireText(input.name, 'Account name', 80), provider: input.provider, status: 'signed-out', createdAt: now(), models: [], usage: null };
    this.accountHome(account);
    this.data.accounts.push(account);
    for (const role of this.data.roles) {
      if (role.preferredProvider === account.provider && !role.accountId && !role.requiresAccount) role.accountId = account.id;
    }
    if (!this.data.defaultAccountId) this.data.defaultAccountId = account.id;
    this.save();
    return account;
  }
  createSession(input) {
    const standalone = input.standalone === true;
    if (standalone && (input.repoId || input.parentId || input.worktree || input.templateId)) throw new Error('Standalone chats cannot attach a repository, task parent, worktree or repository template.');
    const repo = standalone ? { id: '', projectId: '' } : this.find('repos', input.repoId);
    if (input.worktree && repo.git === false) throw new Error('An isolated worktree requires a Git checkout.');
    const role = this.roleForRepo(repo.id, input.roleId || 'pm');
    if (role.requiresAccount && !input.accountId) throw new Error(`Choose a new account for ${role.name}; its previous profile was deleted.`);
    const accountId = input.accountId || role.accountId || this.data.defaultAccountId;
    const account = this.find('accounts', accountId);
    const parent = input.parentId ? this.find('sessions', input.parentId) : null;
    if (parent?.standalone) throw new Error('Start a repository conversation before assigning specialist tasks.');
    if (parent?.archived) throw new Error('Restore the parent conversation before assigning tasks.');
    let template;
    if (input.templateId) {
      template = this.find('templates', input.templateId);
      if (template.projectId && template.projectId !== repo.projectId) throw new Error('This template belongs to another project.');
    }
    if (parent && !this.taskRepos(parent).some(candidate => candidate.id === repo.id)) throw new Error('Choose a repository in the control tower\'s project. Ungrouped conversations can only use their own repository.');
    const session = {
      id: id(), title: requireText(input.title || role.name, 'Session title', 160), repoId: repo.id,
      roleId: role.id, accountId: account.id, accountLabel: account.name, provider: account.provider, model: input.model ?? (role.accountId === account.id ? role.model : '') ?? '',
      parentId: parent?.id || null, cwd: repo.path, status: 'idle', messages: [], createdAt: now(), updatedAt: now(), instructions: role.instructions
    };
    if (standalone) {
      session.standalone = true;
      session.cwd = path.join(this.directory, 'conversations', session.id);
      fs.mkdirSync(session.cwd, { recursive: true });
    }
    if (template) { session.templateId = template.id; session.templateName = template.name; }
    if (session.model.length > 150) throw new Error('Model name too long.');
    this.data.sessions.push(session);
    this.activity(`${session.title} created · ${account.name}`, session.id);
    this.save();
    return session;
  }
  taskRepos(parent) {
    if (parent.standalone) return [];
    const home = this.find('repos', parent.repoId);
    // Ungrouped repositories are not an implicit shared project. Non-PM parents
    // keep their original single-repository scope.
    return this.data.repos.filter(repo => repo.id === home.id || (parent.roleId === 'pm' && home.projectId && repo.projectId === home.projectId));
  }
  continueContext(session, { assignment, text }, tokens) {
    if (session.contextSuccessorId || session.archived || session.queue || session.status !== 'idle' || session.accountDeleted) return null;
    const account = this.find('accounts', session.accountId);
    if (session.identityKey && session.identityKey !== account.identityKey) throw new Error('The previous account identity is no longer signed in.');
    const next = {
      id: id(), title: session.title, repoId: session.repoId, parentId: session.parentId,
      roleId: session.roleId, accountId: session.accountId, accountLabel: session.accountLabel,
      provider: session.provider, model: session.model, identityKey: session.identityKey,
      instructions: session.instructions, cwd: session.cwd, branch: session.branch,
      standalone: session.standalone, relayWorktree: session.relayWorktree, reviewBase: session.reviewBase,
      contextPredecessorId: session.id, contextAssignment: assignment, contextHandover: text,
      status: 'idle', messages: [], createdAt: now(), updatedAt: now()
    };
    session.contextSuccessorId = next.id;
    session.contextAtHandover = tokens;
    if (session.pinned) { next.pinned = true; delete session.pinned; }
    for (const child of this.data.sessions) {
      if (child.parentId === session.id) child.parentId = next.id;
    }
    this.data.sessions.push(next);
    this.message(next, 'system', 'Relay prepared a handover from the previous conversation.');
    this.save();
    return next;
  }
  reviewResult(sessionId, { messageId, decision }) {
    if (!['approved', 'changes-requested'].includes(decision)) throw new Error('Choose a review decision.');
    const session = this.find('sessions', sessionId);
    if (session.archived || session.queue || activeStates.has(session.status)) throw new Error('This conversation is unavailable for review.');
    const resultId = session.reviewResultId || session.resultReview?.messageId;
    if (!resultId || resultId !== messageId) throw new Error('The result changed. Review the latest checkout changes.');
    if (session.resultReview?.messageId === messageId && session.resultReview.decision === decision) return session;
    session.resultReview = { messageId, decision, at: now() };
    this.save();
    return session;
  }
  archiveSession(sessionId, archived) {
    if (typeof archived !== 'boolean') throw new Error('Choose whether to archive this conversation.');
    const session = this.find('sessions', sessionId);
    if (archived) {
      const family = new Set([session.id]);
      let previousSize;
      do { previousSize = family.size; for (const item of this.data.sessions) if (family.has(item.parentId)) family.add(item.id); } while (family.size !== previousSize);
      if (this.data.sessions.some(item => family.has(item.id) && (activeStates.has(item.status) || item.queue))) throw new Error('Finish or stop active work and cancel queued messages in this conversation and its tasks before archiving.');
      if ((this.data.imageJobs || []).some(job => family.has(job.sessionId) && ['approval', 'generating', 'saving'].includes(job.status))) throw new Error('Resolve pending image requests before archiving.');
    }
    session.archived = archived;
    if (archived) session.archivedAt = now(); else delete session.archivedAt;
    this.activity(archived ? 'Conversation archived' : 'Conversation restored', session.id);
    this.save(); return session;
  }
  saveTemplate(input, templateId = '') {
    const existing = templateId ? this.find('templates', templateId) : null;
    const name = requireText(input.name, 'Template name', 100);
    const title = requireText(input.title || name, 'Conversation title', 160);
    const brief = requireText(input.brief, 'Task brief', 30000);
    const projectId = input.projectId || '';
    if (projectId) this.find('projects', projectId);
    const repoId = input.repoId || '';
    if (repoId) {
      const repo = this.find('repos', repoId);
      if (!projectId || repo.projectId !== projectId) throw new Error('Choose a repository in the template project, or use the selected repository.');
    }
    this.find('roles', input.roleId);
    if (typeof input.worktree !== 'boolean') throw new Error('Choose whether new tasks use a worktree.');
    if (this.data.templates.some(item => item.id !== templateId && item.projectId === projectId && item.name.toLowerCase() === name.toLowerCase())) throw new Error('A template with this name already exists in this scope.');
    const template = existing || { id: id(), createdAt: now() };
    Object.assign(template, { name, title, brief, projectId, repoId, roleId: input.roleId, worktree: input.worktree, updatedAt: now() });
    if (!existing) this.data.templates.push(template);
    this.save(); return template;
  }
  deleteTemplate(templateId) {
    this.find('templates', templateId);
    this.data.templates = this.data.templates.filter(item => item.id !== templateId);
    this.save();
  }
  rolesForProject(projectId = '') {
    const overrides = projectId ? this.find('projects', projectId).roles || {} : {};
    return this.data.roles.map(role => ({ ...role, ...(overrides[role.id] || {}), projectOverride: Boolean(overrides[role.id]) }));
  }
  roleForRepo(repoId, roleId) {
    const role = this.rolesForProject(repoId ? this.find('repos', repoId).projectId || '' : '').find(role => role.id === roleId);
    if (!role) throw new Error('Specialist role not found.');
    return role;
  }
  saveRole(input) {
    const base = this.find('roles', input.id);
    const project = input.projectId ? this.find('projects', input.projectId) : null;
    if (input.inherit === true) {
      if (!project) throw new Error('Only project overrides can be reset.');
      if (project.roles) delete project.roles[base.id];
    } else {
      if (input.accountId) this.find('accounts', input.accountId);
      const settings = { accountId: input.accountId || '', model: typeof input.model === 'string' ? input.model.slice(0, 150) : '', instructions: requireText(input.instructions, 'Role instructions', 6000), requiresAccount: false };
      if (project) { project.roles ??= {}; project.roles[base.id] = settings; }
      else Object.assign(base, settings);
    }
    this.save(); return this.rolesForProject(input.projectId || '').find(role => role.id === base.id);
  }
  renameAccount(accountId, name) {
    const account = this.find('accounts', accountId);
    account.name = requireText(name, 'Account name', 80);
    for (const session of this.data.sessions.filter(session => session.accountId === accountId)) session.accountLabel = account.name;
    this.save(); return account;
  }
  renameSession(sessionId, title) {
    const session = this.find('sessions', sessionId);
    session.title = requireText(title, 'Conversation name', 160);
    this.save(); return session;
  }
  accountDeletion(accountId) {
    const account = this.find('accounts', accountId);
    if (account.status !== 'signed-out') throw new Error('Sign out before deleting this account profile.');
    const sessions = this.data.sessions.filter(session => session.accountId === account.id);
    if (sessions.some(session => activeStates.has(session.status))) throw new Error('Stop this account’s active sessions first.');
    if (!/^[a-f0-9-]{36}$/i.test(account.id)) throw new Error('Invalid profile directory identifier.');
    const parent = path.resolve(this.directory, 'accounts');
    const target = path.resolve(parent, account.id);
    if (path.dirname(target) !== parent) throw new Error('Profile directory is outside the account store.');
    if (fs.existsSync(target)) {
      if (fs.lstatSync(target).isSymbolicLink() || path.dirname(fs.realpathSync(target)) !== fs.realpathSync(parent)) throw new Error('Refusing to delete a redirected profile directory.');
    }
    return { account, sessions, target };
  }
  async deleteAccountAsync(accountId) {
    const { target } = this.accountDeletion(accountId);
    // Async rm uses the Windows-aware JS removal path and lets process/file
    // handles settle. Native synchronous removal can fail even after close.
    if (fs.existsSync(target)) await fs.promises.rm(target, { recursive: true, maxRetries: 5, retryDelay: 100 });
    this.deleteAccount(accountId);
  }
  deleteAccount(accountId) {
    const { account, sessions, target } = this.accountDeletion(accountId);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, maxRetries: 5, retryDelay: 100 });
    for (const session of sessions) {
      session.accountLabel = account.name;
      session.accountDeleted = true;
      if (session.queue) { session.queue.state = 'paused'; session.queue.reason = 'The selected account profile was deleted.'; }
      this.message(session, 'system', 'This account profile was deleted from Relay. History is preserved; start a new conversation with another account to continue.');
    }
    for (const role of this.data.roles.filter(role => role.accountId === account.id)) {
      role.accountId = ''; role.model = ''; role.requiresAccount = true;
    }
    for (const project of this.data.projects) for (const role of Object.values(project.roles || {}).filter(role => role.accountId === account.id)) {
      role.accountId = ''; role.model = ''; role.requiresAccount = true;
    }
    if (this.data.defaultAccountId === account.id) this.data.defaultAccountId = '';
    this.data.accounts = this.data.accounts.filter(item => item.id !== account.id);
    this.activity(`Deleted signed-out profile ${account.name}`);
    this.save();
  }
  publicData() {
    const sessions = this.data.sessions.map(session => {
      const trust = sessionTrust(this, session);
      return { ...session, trustScope: trust?.scope || null, trustMode: trust?.mode || null };
    });
    return { ...this.data, sessions, accounts: this.data.accounts.map(({ resetAttempt, ...account }) => ({ ...account, resetPending: resetAttempt && !resetAttempt.outcome ? { creditId: resetAttempt.creditId, at: resetAttempt.at } : null })) };
  }
}

// Subscriptions are owned by the official clients. Do not inherit host API billing,
// alternate endpoints or another account's credential/config environment.
export function accountEnvironment(account, home, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    if (/^(ANTHROPIC_|OPENAI_|CODEX_|CLAUDE_|CLAUDECODE$|AWS_|GOOGLE_APPLICATION_CREDENTIALS$|AZURE_OPENAI_)/i.test(key)) delete env[key];
  }
  if (account.provider === 'codex') env.CODEX_HOME = home;
  else env.CLAUDE_CONFIG_DIR = home;
  return env;
}

const percentage = value => typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
const timestamp = value => {
  if (value === null || value === undefined) return null;
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
};
export function codexUsage(data) {
  const buckets = data.rateLimitsByLimitId ? Object.values(data.rateLimitsByLimitId) : data.rateLimits ? [data.rateLimits] : [];
  const windows = [];
  for (const bucket of buckets.filter(Boolean)) {
    for (const key of ['primary', 'secondary']) {
      const window = bucket[key];
      if (window) {
        const minutes = window.windowDurationMins;
        const duration = minutes === 10080 ? 'weekly' : minutes >= 1440 && minutes % 1440 === 0 ? `${minutes / 1440}-day window` : minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}-hour window` : minutes > 0 ? `${minutes}-minute window` : `${key} window`;
        windows.push({ label: `${bucket.limitName || bucket.limitId || 'Usage'} · ${duration}`, percent: percentage(window.usedPercent), resetsAt: timestamp(window.resetsAt), durationMinutes: minutes });
      }
    }
  }
  return { windows, observedAt: now(), source: 'Codex account/rateLimits/read', ordinaryUsageAllowed: data.ordinaryUsageAllowed ?? null, resetCredits: data.rateLimitResetCredits || null, unavailable: windows.length === 0 };
}
export function claudeUsage(report) {
  const limits = report?.rate_limits;
  return {
    windows: (limits?.limits || []).map(row => ({ label: [row.kind, row.scope?.model?.display_name, row.scope?.surface?.display_name].filter(Boolean).join(' · '), percent: percentage(row.percent), resetsAt: timestamp(row.resets_at), severity: row.severity, active: row.is_active })),
    observedAt: now(), source: 'Claude Code /usage', extraUsage: limits?.extra_usage || null, unavailable: !Array.isArray(limits?.limits)
  };
}
export function canRedeem(usage, creditId, at = Date.now()) {
  const credit = usage?.resetCredits?.credits?.find(item => item.id === creditId);
  return Boolean(credit && credit.status === 'available' && (credit.expiresAt == null || credit.expiresAt * 1000 > at));
}
export function busyCheckout(data, session) {
  const cwd = path.resolve(session.cwd).toLowerCase();
  const plainFolders = new Set(data.repos?.filter(repo => repo.git === false).map(repo => repo.id));
  const nested = (folder, root) => {
    const relative = path.relative(root, folder);
    return relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
  };
  return data.sessions.find(other => {
    if (other.id === session.id || !activeStates.has(other.status)) return false;
    const otherCwd = path.resolve(other.cwd).toLowerCase();
    return cwd === otherCwd || ((plainFolders.has(session.repoId) || plainFolders.has(other.repoId)) &&
      (nested(cwd, otherCwd) || nested(otherCwd, cwd)));
  });
}
