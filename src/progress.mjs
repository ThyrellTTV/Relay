import { activeStates, id, requireText } from './core.mjs';

const agentKinds = new Set(['confirmed', 'progress', 'checkpoint_passed', 'blocked']);
const kinds = new Set([...agentKinds, 'sent', 'started', 'needs_input', 'result_ready', 'review_ready', 'waiting', 'stopped', 'error']);

export function recordProgress(store, session, { kind, message, parentMessage = message, evidence = '', source = 'app', updateId = '' }) {
  if (!kinds.has(kind)) throw new Error('Unknown progress status.');
  const role = store.find('roles', session.roleId);
  const progress = { eventId: id(), kind, source, roleName: role.name, taskTitle: session.title, evidence, updateId, runId: session.progressRunId || null };
  const entry = store.message(session, 'progress', message, { progress });
  if (session.parentId) {
    const parent = store.find('sessions', session.parentId);
    store.message(parent, 'progress', parentMessage, { progress: { ...progress }, sourceSessionId: session.id });
  }
  store.activity(`${role.name}: ${message.slice(0, 160)}`, session.parentId || session.id);
  store.save();
  return entry;
}

export function reportProgress(store, session, input) {
  if (!activeStates.has(session.status)) throw new Error('This conversation is not running. Progress updates cannot restart a task.');
  const updateId = requireText(input.updateId, 'Update ID', 100);
  const previous = session.messages.find(item => item.role === 'progress' && item.progress?.source === 'agent' && item.progress.updateId === updateId && item.progress.runId === (session.progressRunId || null));
  if (previous) return { eventId: previous.progress.eventId, displayedInConversation: true, displayedInParent: Boolean(session.parentId), duplicate: true };
  if (!agentKinds.has(input.status)) throw new Error('Use confirmed, progress, checkpoint_passed or blocked.');
  const message = requireText(input.message, 'Progress summary', 2000);
  const evidence = input.evidence == null || input.evidence === '' ? '' : requireText(input.evidence, 'Evidence', 4000);
  if (input.status === 'checkpoint_passed' && !evidence) throw new Error('A passed checkpoint needs concrete evidence: the check run and its observed result.');
  const entry = recordProgress(store, session, { kind: input.status, message, evidence, source: 'agent', updateId });
  return { eventId: entry.progress.eventId, displayedInConversation: true, displayedInParent: Boolean(session.parentId) };
}
