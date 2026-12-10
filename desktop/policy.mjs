export function isRelayInstallerName(name) {
  return /^Relay-Setup-\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?\.exe$/i.test(name);
}

export function isTrustedFrame(url, origin) {
  try { const parsed = new URL(url); return parsed.origin === origin && parsed.pathname === '/'; } catch { return false; }
}
export function allowedExternal(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && (!parsed.port || parsed.port === '443') && [
      'auth.openai.com', 'chatgpt.com', 'platform.openai.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com', 'imagine.art', 'www.imagine.art', 'auth.vyro.ai'
    ].includes(parsed.hostname);
  } catch { return false; }
}
export function hasActiveWork(state) {
  return state.sessions.some(session => (['starting', 'working', 'approval'].includes(session.status) || session.queue?.state === 'waiting')) || state.accounts.some(account => account.status === 'signing-in') || state.imagine?.status === 'signing-in' || Boolean(state.imageJobs?.some(job => ['generating', 'saving'].includes(job.status)));
}
