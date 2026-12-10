const progressTitles = {
  blocked: 'Action required',
  result_ready: 'Result ready',
  review_ready: 'Ready for review'
};

const imageTitles = {
  approval: 'Image approval required',
  complete: 'Image ready',
  'download-failed': 'Image needs attention'
};

export function trackNotifications(publish) {
  const seen = new Set();
  let initialized = false;
  return ({ sessions, imageJobs = [] }) => {
    const activeSessions = new Map(sessions.filter(session => !session.archived).map(session => [session.id, session]));
    function consider(key, title, session) {
      if (seen.has(key)) return;
      seen.add(key);
      if (initialized) publish({ title, body: session.title.slice(0, 160), sessionId: session.id });
    }

    for (const session of activeSessions.values()) {
      for (const approval of session.pendingApprovals ?? (session.approval ? [session.approval] : [])) {
        consider(`approval:${session.id}:${approval.id}`, 'Action required', session);
      }
      for (const { progress, sourceSessionId } of session.messages) {
        if (!progress?.eventId || sourceSessionId || !Object.hasOwn(progressTitles, progress.kind)) continue;
        if (progress.kind === 'blocked' && progress.runId !== session.progressRunId) continue;
        consider(`progress:${progress.eventId}`, progressTitles[progress.kind], session);
      }
    }
    for (const job of imageJobs) {
      const session = activeSessions.get(job.sessionId);
      if (session && Object.hasOwn(imageTitles, job.status)) {
        consider(`image:${job.id}:${job.status}`, imageTitles[job.status], session);
      }
    }
    initialized = true;
  };
}
