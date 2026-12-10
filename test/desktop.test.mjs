import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedExternal, isTrustedFrame, hasActiveWork, isRelayInstallerName } from '../desktop/policy.mjs';
import { trackNotifications } from '../desktop/notifications.mjs';

test('desktop IPC trusts only the local main document', () => {
  const origin = 'http://127.0.0.1:4317';
  assert.equal(isTrustedFrame(`${origin}/`, origin), true);
  for (const url of ['https://evil.example/', `${origin}/api/state`, 'http://127.0.0.1:4318/', 'file:///C:/test.html']) assert.equal(isTrustedFrame(url, origin), false);
});
test('the update picker accepts versioned Relay installer filenames', () => {
  assert.equal(isRelayInstallerName('Relay-Setup-0.9.0.exe'), true);
  assert.equal(isRelayInstallerName('Relay-Setup-1.0.0-beta.1.exe'), true);
  for (const name of ['setup.exe', 'Relay-Setup.exe', 'Relay-Setup-1.0.0.exe.lnk', 'Other/Relay-Setup-1.0.0.exe']) assert.equal(isRelayInstallerName(name), false);
});
test('external browser opening is restricted to official sign-in and usage sites', () => {
  assert.equal(allowedExternal('https://auth.openai.com/authorize?code_challenge=test'), true);
  assert.equal(allowedExternal('https://claude.ai/settings/usage'), true);
  for (const url of ['file:///C:/Windows/cmd.exe', 'javascript:alert(1)', 'https://auth.openai.com.evil.example/', 'https://evil@chatgpt.com/', 'http://chatgpt.com/', 'https://chatgpt.com:9999/', 'ms-settings:']) assert.equal(allowedExternal(url), false);
});
test('desktop remains available for running work, approvals and sign-in', () => {
  assert.equal(hasActiveWork({ accounts: [], sessions: [{ status: 'idle' }] }), false);
  assert.equal(hasActiveWork({ accounts: [], sessions: [{ status: 'approval' }] }), true);
  assert.equal(hasActiveWork({ accounts: [{ status: 'signing-in' }], sessions: [] }), true);
  assert.equal(hasActiveWork({ accounts: [], sessions: [], imagine: { status: 'signing-in' } }), true);
  assert.equal(hasActiveWork({ accounts: [], sessions: [], imageJobs: [{ status: 'generating' }] }), true);
  assert.equal(hasActiveWork({ accounts: [], sessions: [], imageJobs: [{ status: 'complete' }] }), false);
});

test('waiting queues keep the tray alive but paused queues do not', () => {
  assert.equal(hasActiveWork({ accounts: [], sessions: [{ status: 'queued', queue: { state: 'waiting' } }] }), true);
  assert.equal(hasActiveWork({ accounts: [], sessions: [{ status: 'queued', queue: { state: 'paused' } }] }), false);
});

test('Windows notification tracking reports new approvals and results once', () => {
  const alerts = [];
  const observe = trackNotifications(alert => alerts.push(alert));
  const progress = (eventId, kind) => ({ progress: { eventId, kind, runId: 'run' } });
  const task = { id: 'task', title: 'Review a file', progressRunId: 'run', messages: [progress('older', 'result_ready')] };
  const parent = { id: 'parent', title: 'Parent', messages: [] };
  const state = { sessions: [task, parent], imageJobs: [] };
  observe(state);
  assert.deepEqual(alerts, []);

  task.pendingApprovals = [{ id: 'approval' }];
  const review = progress('review', 'review_ready');
  task.messages.push(progress('blocked', 'blocked'), review, progress('progress', 'checkpoint_passed'));
  parent.messages.push({ ...review, sourceSessionId: task.id });
  state.imageJobs.push({ id: 'job', sessionId: task.id, status: 'approval' });
  observe(state);
  observe(state);
  delete task.pendingApprovals;
  state.imageJobs[0].status = 'complete';
  task.messages.push(progress('new-result', 'result_ready'));
  observe(state);
  assert.deepEqual(alerts.map(({ title, sessionId }) => [title, sessionId]), [
    ['Action required', 'task'],
    ['Action required', 'task'],
    ['Ready for review', 'task'],
    ['Image approval required', 'task'],
    ['Result ready', 'task'],
    ['Image ready', 'task']
  ]);
});
