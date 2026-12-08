import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const activeStates = new Set(['starting', 'working', 'approval']);
export function requireText(value, label, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label} is required (maximum ${max} characters).`);
  return value.trim();
}
export const defaultRoles = () => [
  { id: 'pm', name: 'Control tower', short: 'PM', color: '#e8b866', instructions: 'Coordinate the requested work. Identify scope, done-when criteria and dependencies. Recommend specialist tasks with concrete briefs. Report evidence, blockers and next steps. Never claim a task was assigned unless a tool actually assigned it.' },
  { id: 'ui', name: 'UI & experience', short: 'UI', color: '#a69bfb', preferredProvider: 'codex', instructions: 'Own interface design, accessibility and frontend implementation. Inspect the existing design. Implement and verify the actual UI. Give preview evidence and distinguish checks run from assumptions.' },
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
    for (const session of this.data.sessions) {
      if (activeStates.has(session.status)) {
        session.status = 'interrupted';
        session.messages.push({ id: id(), role: 'system', text: 'Control Room restarted. Review the last action before continuing; it may have finished outside the app.', at: now() });
      }
      delete session.approval;
    }
    for (const account of this.data.accounts) {
      delete account.login;
      if (account.status === 'signing-in') account.status = 'unknown';
    }
    this.save();
  }
  save() {
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    this.onChange?.();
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
    const repo = this.find('repos', input.repoId);
    const role = this.find('roles', input.roleId || 'pm');
    if (role.requiresAccount && !input.accountId) throw new Error(`Choose a new account for ${role.name}; its previous profile was deleted.`);
    const accountId = input.accountId || role.accountId || this.data.defaultAccountId;
    const account = this.find('accounts', accountId);
    const parent = input.parentId ? this.find('sessions', input.parentId) : null;
    if (parent && parent.repoId !== repo.id) throw new Error('A task must belong to its parent repository.');
    const session = {
      id: id(), title: requireText(input.title || role.name, 'Session title', 160), repoId: repo.id,
      roleId: role.id, accountId: account.id, accountLabel: account.name, provider: account.provider, model: input.model ?? (role.accountId === account.id ? role.model : '') ?? '',
      parentId: parent?.id || null, cwd: repo.path, status: 'idle', messages: [], createdAt: now(), updatedAt: now(), instructions: role.instructions
    };
    if (session.model.length > 150) throw new Error('Model name too long.');
    this.data.sessions.push(session);
    this.activity(`${session.title} created · ${account.name}`, session.id);
    this.save();
    return session;
  }
  deleteAccount(accountId) {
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
      fs.rmSync(target, { recursive: true });
    }
    for (const session of sessions) {
      session.accountLabel = account.name;
      session.accountDeleted = true;
      this.message(session, 'system', 'This account profile was deleted from Control Room. History is preserved; start a new conversation with another account to continue.');
    }
    for (const role of this.data.roles.filter(role => role.accountId === account.id)) {
      role.accountId = ''; role.model = ''; role.requiresAccount = true;
    }
    if (this.data.defaultAccountId === account.id) this.data.defaultAccountId = '';
    this.data.accounts = this.data.accounts.filter(item => item.id !== account.id);
    this.activity(`Deleted signed-out profile ${account.name}`);
    this.save();
  }
  publicData() {
    return { ...this.data, accounts: this.data.accounts.map(({ resetAttempt, ...account }) => ({ ...account, resetPending: resetAttempt && !resetAttempt.outcome ? { creditId: resetAttempt.creditId, at: resetAttempt.at } : null })) };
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
  return data.sessions.find(other => other.id !== session.id && path.resolve(other.cwd).toLowerCase() === path.resolve(session.cwd).toLowerCase() && activeStates.has(other.status));
}
