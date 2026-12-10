import { recordProgress } from './progress.mjs';
import { activeStates, busyCheckout, id, requireText } from './core.mjs';

export function usageState(account, at = Date.now()) {
  const usage = account?.usage;
  const windows = (usage?.windows || []).filter(window => window.active !== false);
  const exhausted = windows.filter(window => Number.isFinite(window.percent) && window.percent >= 100);
  const limited = usage?.ordinaryUsageAllowed === false || (usage?.ordinaryUsageAllowed !== true && exhausted.length > 0);
  const resets = exhausted.map(window => new Date(window.resetsAt).valueOf()).filter(value => Number.isFinite(value) && value > at);
  const observed = new Date(usage?.observedAt).valueOf();
  const known = usage?.ordinaryUsageAllowed === true || (windows.length > 0 && windows.every(window => Number.isFinite(window.percent)));
  return { limited, available: !limited && known && !account?.error && at - observed >= 0 && at - observed < 5 * 60000,
    low: !limited && windows.some(window => window.percent >= 90), retryAt: limited && resets.length ? new Date(Math.max(...resets)).toISOString() : null };
}

export class TaskQueue {
  constructor(store, { refresh, start, clock = Date.now, interval = 30000 }) {
    this.store = store; this.refresh = refresh; this.start = start; this.clock = clock; this.nextRefresh = new Map();
    if (interval) { this.timer = setInterval(() => this.tick(), interval); this.timer.unref(); }
  }
  add(session, text, sender) {
    if (session.contextSuccessorId) throw new Error('Open the continuation to queue your next message.');
    if (session.archived) throw new Error('Restore this conversation before queueing work.');
    if (activeStates.has(session.status) || session.queue) throw new Error('Wait for this turn or cancel its existing queued message first.');
    if (session.accountDeleted || session.worktreeFailed) throw new Error('This conversation cannot run. Create a new conversation.');
    const account = this.store.find('accounts', session.accountId);
    if (account.status !== 'connected' || account.login) throw new Error('Finish signing in to the selected account before queueing work.');
    if (session.identityKey && session.identityKey !== account.identityKey) throw new Error('The account identity changed. Create a new conversation.');
    session.queue = { id: id(), text: requireText(text, 'Queued message', 60000), accountIdentity: account.identityKey || null, createdAt: new Date(this.clock()).toISOString(), previousStatus: session.status, state: 'waiting', reason: 'Waiting for an available account and working folder.' };
    if (sender) session.queue.sender = sender;
    session.status = 'queued';
    recordProgress(this.store, session, { kind: 'waiting', message: `Message queued on ${account.name}. It has not been sent; Relay will wait for confirmed usage and a free working folder.` });
    return session.queue;
  }
  pause(session) {
    if (!session.queue) throw new Error('No message is queued.');
    session.queue.state = 'paused'; session.queue.reason = 'Paused by you.'; this.store.save();
  }
  edit(session, messageId, text) {
    const pending = session.queue;
    if (!pending || pending.id !== messageId) throw new Error('This queued message has already been sent or removed.');
    pending.text = requireText(text, 'Queued message', 60000);
    this.store.save();
  }
  resume(session) {
    if (session.archived) throw new Error('Restore this conversation before resuming work.');
    if (!session.queue) throw new Error('No message is queued.');
    const account = this.store.find('accounts', session.accountId);
    if (session.accountDeleted || (account.identityKey || null) !== session.queue.accountIdentity) throw new Error('The queued account identity changed. Cancel this message or create an explicit handoff.');
    session.queue.state = 'waiting'; session.queue.reason = 'Checking the selected account.'; this.nextRefresh.delete(account.id); this.store.save();
  }
  cancel(session) {
    if (!session.queue) throw new Error('No message is queued.');
    session.status = ['idle', 'waiting', 'interrupted', 'error'].includes(session.queue.previousStatus) ? session.queue.previousStatus : 'idle';
    delete session.queue; this.store.activity('Queued message cancelled', session.id); this.store.save();
  }
  tick() {
    if (this.closed || this.running) return this.running;
    this.running = this.process().catch(error => {
      for (const session of this.store.data.sessions.filter(item => item.queue?.state === 'waiting')) this.reason(session, `Queue check failed: ${error.message}. Refresh the account or pause and resume the queue.`);
    }).finally(() => { this.running = null; });
    return this.running;
  }
  reason(session, text, retryAt = null) {
    if (session.queue.reason === text && session.queue.retryAt === retryAt) return;
    Object.assign(session.queue, { reason: text, retryAt }); this.store.save();
  }
  async process() {
    const entries = this.store.data.sessions.filter(session => session.queue?.state === 'waiting').sort((a, b) => a.queue.createdAt.localeCompare(b.queue.createdAt));
    for (const session of entries) {
      if (this.closed) return;
      const pending = session.queue;
      if (!pending || pending.state !== 'waiting') continue;
      const account = this.store.data.accounts.find(account => account.id === session.accountId);
      if (!account || session.archived || session.accountDeleted || session.worktreeFailed) { pending.state = 'paused'; this.reason(session, 'This conversation or account is no longer available.'); continue; }
      if ((account.identityKey || null) !== pending.accountIdentity || (session.identityKey && session.identityKey !== account.identityKey)) { pending.state = 'paused'; this.reason(session, 'Account identity changed. Cancel or create an explicit handoff.'); continue; }
      if (account.status !== 'connected' || account.login) { this.reason(session, 'Sign in to the selected account and refresh its connection.'); continue; }
      const busy = busyCheckout(this.store.data, session);
      if (busy) { this.reason(session, `${busy.title} is using this working folder.`); continue; }
      if (this.store.data.sessions.some(other => other.accountId === account.id && activeStates.has(other.status))) { this.reason(session, 'Waiting for this account\'s active work to finish.'); continue; }
      if (session.parentId && this.store.data.sessions.filter(other => other.parentId === session.parentId && activeStates.has(other.status)).length >= 3) { this.reason(session, 'Three specialists are already active for this control tower.'); continue; }
      let usage = usageState(account, this.clock());
      const freshForQueue = () => new Date(account.usage?.observedAt).valueOf() >= new Date(pending.createdAt).valueOf();
      if (!usage.available || !freshForQueue()) {
        const due = usage.retryAt ? new Date(usage.retryAt).valueOf() : this.nextRefresh.get(account.id) || 0;
        if (due <= this.clock()) {
          this.nextRefresh.set(account.id, this.clock() + 5 * 60000);
          try { await this.refresh(account); } catch { /* Leave queued and retry later. */ }
          if (this.closed || session.queue !== pending || pending.state !== 'waiting') continue;
          if ((account.identityKey || null) !== pending.accountIdentity) { pending.state = 'paused'; this.reason(session, 'Account identity changed during refresh.'); continue; }
          usage = usageState(account, this.clock());
        }
      }
      if (!usage.available || !freshForQueue()) { this.reason(session, usage.limited ? 'Waiting for included usage to reset and be confirmed by the provider.' : 'Usage is unknown or stale. Refresh the account, or cancel the queue and send explicitly.', usage.retryAt); continue; }
      // Recheck after asynchronous refresh: another request may have started work.
      if (account.status !== 'connected' || account.login || session.archived || session.accountDeleted || session.worktreeFailed || (session.parentId && this.store.data.sessions.filter(other => other.parentId === session.parentId && activeStates.has(other.status)).length >= 3) || busyCheckout(this.store.data, session) || this.store.data.sessions.some(other => other.accountId === account.id && activeStates.has(other.status))) continue;
      // Persist consumption before dispatch. A crash must never replay a message
      // whose provider-side outcome may already have occurred.
      delete session.queue; session.status = 'idle'; this.store.save();
      try { this.start(session, pending.text, pending.sender); }
      catch (error) { session.status = 'error'; this.store.message(session, 'system', `Queued message could not start: ${error.message}`); this.store.save(); }
    }
  }
  async close() { this.closed = true; clearInterval(this.timer); await this.running; }
}
