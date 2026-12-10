let state;
let page = localStorage.getItem('cr-page') || 'workspace';
let repoId = localStorage.getItem('cr-repo') || '';
let projectId = localStorage.getItem('cr-project');
let sessionId = localStorage.getItem('cr-session') || '';
const drafts = new Map();
const draftImages = new Map();
const composerRequests = new Set();
const composerImageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const reviews = new Map();
let boardRepo = '', boardRole = '', teamScope = null;
function roleList(scope = projectId) {
  const overrides = state.projects.find(project => project.id === scope)?.roles || {};
  return state.roles.map(role => ({ ...role, ...(overrides[role.id] || {}), projectOverride: Boolean(overrides[role.id]) }));
}
let desktopReady = false;
let desktopUpdateAvailable = false;
let historyQuery = '', historyScope = 'project', historyRepo = '', historyRole = '', historyArchive = 'active', historyLimit = 50;
let searchTimer;
let chatSearch;
const historyText = message => message.role === 'tool' ? '' : [message.text, message.progress?.evidence].filter(Boolean).join('\n');
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const active = session => ['starting', 'working', 'approval'].includes(session?.status);
const statusNames = { queued: 'Queued', idle: 'Ready', starting: 'Starting', working: 'Working', approval: 'Needs you', waiting: 'Usage limit', interrupted: 'Stopped', error: 'Attention' };
const accountName = account => account?.identity?.email || account?.name || 'No account';
const providerName = provider => provider === 'claude' ? 'Claude' : 'Codex';
const subscriptionPlan = account => {
  const raw = account?.identity?.planType;
  if (!raw || ['unknown', 'none'].includes(raw)) return 'Plan unavailable';
  const label = ({ prolite: 'Pro Lite', max_5x: 'Max 5x', max_20x: 'Max 20x' })[raw] || String(raw).replaceAll('_', ' ').replaceAll('-', ' ').replace(/\b\w/g, char => char.toUpperCase());
  return `${account.provider === 'codex' ? 'ChatGPT' : 'Claude'} ${label}`;
};
const badge = provider => `<span class="provider ${provider}">${provider === 'claude' ? '✳' : '◇'} ${providerName(provider)}</span>`;
const icon = (name, size = 20) => {
  const paths = { search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>', paperclip: '<path d="m21 11.5-8.5 8.5a5 5 0 0 1-7.1-7.1l9.1-9.1a3.5 3.5 0 0 1 5 5l-9.2 9.1a2 2 0 0 1-2.8-2.8l8.4-8.4"/>', 'chevron-left': '<path d="m15 6-6 6 6 6"/>', 'chevron-right': '<path d="m9 6 6 6-6 6"/>', edit: '<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/>', more: '<circle cx="12" cy="5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="19" r="1" fill="currentColor"/>', archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v12h14V8M10 12h4"/>', restore: '<path d="M4 8h7M4 8V2M4 8a9 9 0 1 1-1 8"/>', trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>', document: '<path d="M14 3H5v18h14V8ZM14 3v5h5M8 12h8M8 16h6"/>', assign: '<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M19 8v8M15 12h8"/>', logout: '<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>', star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z"/>', pause: '<path d="M8 5v14M16 5v14"/>', play: '<path d="m7 4 14 8-14 8Z"/>', swap: '<path d="M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4"/>', open: '<path d="M14 3h7v7M21 3 10 14M10 3H3v18h18v-7"/>', pin: '<path d="M9 3h6M10 3v6l-3 4v3h10v-3l-3-4V3M12 16v6"/>', grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>', users: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v3"/>', settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>', plus: '<path d="M12 5v14M5 12h14"/>', folder: '<path d="M3 7V5h7l2 3h9v12H3Z"/>', send: '<path d="m4 4 17 8-17 8 3-8Zm3 8h14"/>', branch: '<circle cx="6" cy="4" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="20" r="2"/><path d="M6 6v12m12-10c0 6-12 2-12 8"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', refresh: '<path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>', check: '<path d="m5 12 4 4L19 6"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>' };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.grid}</svg>`;
};

// Prepare presentation before reconciliation so streaming keeps control nodes,
// focus and open disclosure state instead of rebuilding mounted buttons.
function compactControls(root) {
  const actions = {
    'rename-session': ['edit', 'Rename conversation'], 'rename-account': ['edit', 'Rename account'],
    'edit-project': ['edit', 'Rename project'], 'edit-repo': ['edit', 'Edit or move repository'],
    'edit-template': ['edit', 'Edit template'], 'delete-template': ['trash', 'Delete template'],
    'edit-role': ['settings', 'Configure specialist'], 'inherit-role': ['restore', 'Use default team'],
    'refresh-account': ['refresh', 'Refresh connection and usage'], 'refresh-changes': ['refresh', 'Refresh changes'],
    'imagine-refresh': ['refresh', 'Refresh ImagineArt connection and credits'],
    'logout': ['logout', 'Sign out'], 'imagine-logout': ['logout', 'Sign out of ImagineArt'],
    'make-default': ['star', 'Use as default account'], 'delete-account': ['trash', 'Delete profile'],
    'results': ['document', 'Changes and results'], 'permissions': ['settings', 'Conversation permissions'],
    'chat-search-open': ['search', 'Search in chat'],
    'select-project': ['folder', 'Open project'], 'save-template': ['document', 'Save task as template'],
    'queue-pause': ['pause', 'Pause queue'], 'queue-resume': ['play', 'Resume queue'],
    'queue-cancel': ['close', 'Cancel queue and move message to composer'], 'account-handoff': ['swap', 'Continue with another account'],
    'queue-edit': ['edit', 'Edit queued message'], 'followup-edit': ['edit', 'Edit queued message'],
    'stop': ['stop', 'Stop work'], 'pick-draft-images': ['paperclip', 'Attach files']
  };
  for (const button of root.querySelectorAll('button')) {
    let spec = actions[button.dataset.action];
    if (button.dataset.action === 'archive-session') spec = button.dataset.archived === 'true' ? ['archive', 'Archive conversation'] : ['restore', 'Restore conversation'];
    if (button.dataset.action === 'new-session' && button.dataset.parent) spec = ['assign', 'Assign specialist task'];
    if (button.dataset.action === 'add-repo' && button.closest('.project-actions')) spec = ['plus', 'Add repository'];
    if (button.closest('#composer-form') && button.type === 'submit') spec = button.name === 'queue' ? ['clock', 'Queue when available'] : ['send', 'Send message'];
    if (!spec) continue;
    const [glyph, label] = spec;
    button.title = label; button.setAttribute('aria-label', label);
    if (button.closest('.conversation-menu')) {
      button.classList.add('menu-command');
      button.innerHTML = icon(glyph, 16) + '<span>' + esc(label) + '</span>';
    } else {
      button.classList.add('action-icon');
      button.innerHTML = icon(glyph, 18);
    }
  }
}

function date(value) {
  if (!value) return 'Reset time unavailable';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(typeof value === 'number' ? value * 1000 : value));
}
function ago(value) {
  if (!value) return 'Never refreshed';
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).valueOf()) / 60000));
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}
async function request(endpoint, data) {
  const response = await fetch(`/api/${endpoint}`, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-Room-Token': state.token }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
let refreshing = false, refreshAgain = false, notificationConversation;
async function refresh() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    const previouslySelected = state?.sessions.find(session => session.id === sessionId);
    state = await request('state');
    state.projects ??= [];
    state.templates ??= [];
    const notificationTarget = notificationConversation && state.sessions.find(session => session.id === notificationConversation);
    notificationConversation = undefined;
    if (notificationTarget) {
      sessionId = notificationTarget.id;
      repoId = notificationTarget.repoId;
      projectId = sessionProject(repoId);
      page = 'workspace';
      revealSession(notificationTarget);
    }
    if (projectId === null) projectId = repoId ? sessionProject(repoId) : state.repos.length ? '' : '@standalone';
    if (projectId && projectId !== '@standalone' && !state.projects.some(project => project.id === projectId)) projectId = '';
    const repos = projectRepos();
    if (!repos.some(repo => repo.id === repoId)) repoId = repos[0]?.id || '';
    const selected = state.sessions.find(session => session.id === sessionId && session.repoId === repoId);
    if (!selected) sessionId = page === 'workspace' ? rememberedConversation() : '';
    else if (!notificationTarget && page === 'workspace' && previouslySelected?.id === selected.id && !previouslySelected.contextSuccessorId && selected.contextSuccessorId) {
      sessionId = conversationPages(selected).at(-1).id;
      moveDraft(selected.id, sessionId);
    }
    rememberSelection();
    render();
    if (!desktopReady && window.controlRoomDesktop) { desktopReady = true; window.controlRoomDesktop.ready(); }
  } catch (error) { toast(error.message); }
  finally { refreshing = false; if (refreshAgain) { refreshAgain = false; refresh(); } }
}
function toast(text) {
  $('#toast').textContent = text; $('#toast').classList.add('visible');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $('#toast').classList.remove('visible'), 6500);
}
function options(accounts, selected = '', empty = 'Choose an account') {
  return `<option value="">${empty}</option>` + accounts.map(account => `<option value="${account.id}" ${account.id === selected ? 'selected' : ''}>${esc(account.name)} · ${providerName(account.provider)}</option>`).join('');
}
const standaloneScope = '@standalone';
const standaloneRepo = { id: '', name: 'Standalone chats' };
function projectRepos() { return projectId === standaloneScope ? [standaloneRepo] : state.repos.filter(repo => (repo.projectId || '') === projectId); }
function sessionProject(id) { return id ? state.repos.find(repo => repo.id === id)?.projectId || '' : standaloneScope; }
function specialistFilter() {
  const saved = localStorage.getItem(`cr-specialist-filter:${repoId}`) || '';
  return state.roles.some(role => role.id === saved) ? saved : '';
}
function revealSession(session) {
  if (specialistFilter() && specialistFilter() !== session.roleId) localStorage.setItem(`cr-specialist-filter:${repoId}`, session.roleId);
}
function completedSpecialist(session, pendingImages) {
  if (!session.parentId || session.roleId === 'pm' || session.status !== 'idle' || session.queue ||
      session.followups?.length || session.approval || session.pendingApprovals?.length || pendingImages.has(session.id)) return false;
  const reported = session.messages.findLast(message => !message.sourceSessionId && message.progress?.source === 'agent' &&
    (!session.progressRunId || message.progress.runId === session.progressRunId));
  if (reported?.progress.kind === 'blocked') return false;
  if (session.progressRunId) {
    return session.messages.some(message => !message.sourceSessionId && message.progress?.source === 'app' &&
      message.progress.runId === session.progressRunId && ['result_ready', 'review_ready'].includes(message.progress.kind));
  }
  const latest = session.messages.findLast(message => !message.sourceSessionId && ['user', 'assistant'].includes(message.role) && message.text);
  return latest?.role === 'assistant';
}
function sessionGroups(items) {
  const visible = new Set(items.map(item => item.id));
  const children = new Map();
  const roots = [];
  for (const item of items) {
    if (!visible.has(item.parentId)) {
      roots.push(item);
      continue;
    }
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item);
  }
  function family(item, depth = 0) {
    return [{ item, depth }, ...(children.get(item.id) || []).flatMap(child => family(child, depth + 1))];
  }
  const pinned = [], recent = [];
  for (const root of roots) {
    const rows = family(root);
    (rows.some(({ item }) => item.pinned) ? pinned : recent).push(...rows);
  }
  return { pinned, recent };
}
function sessionRows(items, selectedId) {
  return items.map(({ item, depth }) => {
    const role = state.roles.find(role => role.id === item.roleId);
    const account = state.accounts.find(account => account.id === item.accountId);
    const parent = state.sessions.find(session => session.id === item.parentId);
    return `<div data-key="session:${item.id}" data-session-depth="${Math.min(depth, 4)}" class="session-entry ${depth ? 'session-child' : ''} ${selectedId === item.id && page === 'workspace' ? 'selected' : ''}"><button class="session-row ${selectedId === item.id && page === 'workspace' ? 'selected' : ''}" data-action="select-session" data-id="${item.id}" ${parent ? `title="Task for ${esc(parent.title)}"` : ''}><span class="session-initial ${esc(item.roleId)}">${esc(role?.short)}</span><span class="session-copy"><strong>${esc(item.title)}</strong><small>${esc(account?.name || item.accountLabel)} · ${statusNames[item.status] || item.status}</small>${parent && !depth ? `<small class="session-parent-label">Task for ${esc(parent.title)}</small>` : ''}</span><i class="dot ${item.status}"></i></button><button class="session-pin ${item.pinned ? 'pinned' : ''}" data-action="pin-session" data-id="${item.id}" data-pinned="${!item.pinned}" aria-pressed="${Boolean(item.pinned)}" aria-label="${item.pinned ? 'Unpin' : 'Pin'} ${esc(item.title)}" title="${item.pinned ? 'Unpin conversation' : 'Pin conversation'}">${icon('pin', 15)}</button></div>`;
  }).join('');
}
function projectOptions(selected = projectId, standalone = false) {
  return [...(standalone ? [{ id: standaloneScope, name: 'Standalone chats' }] : []), { id: '', name: 'Ungrouped repositories' }, ...state.projects].map(project => `<option value="${project.id}" ${project.id === selected ? 'selected' : ''}>${esc(project.name)}</option>`).join('');
}
function rememberSelection() {
  localStorage.setItem('cr-project', projectId);
  localStorage.setItem('cr-repo', repoId);
  localStorage.setItem('cr-session', sessionId);
  if (repoId) localStorage.setItem(`cr-project-repo:${projectId}`, repoId);
  if (page === 'workspace' && sessionId && (repoId || projectId === standaloneScope)) {
    localStorage.setItem(`cr-repo-session:${repoId}`, sessionId);
  }
}
function rememberedConversation() {
  if (!repoId && projectId !== standaloneScope) return '';
  const remembered = localStorage.getItem(`cr-repo-session:${repoId}`);
  return state.sessions.find(session => session.id === remembered && session.repoId === repoId && !session.archived)?.id || '';
}
function selectProject(id) {
  projectId = id; teamScope = null;
  const repos = projectRepos();
  const remembered = localStorage.getItem(`cr-project-repo:${id}`);
  repoId = repos.find(repo => repo.id === remembered)?.id || repos[0]?.id || '';
  sessionId = rememberedConversation(); page = ['board', 'history', 'templates'].includes(page) ? page : 'workspace'; historyRepo = ''; historyLimit = 50; boardRepo = ''; boardRole = ''; rememberSelection(); render();
}
function conversationPages(session) {
  const byId = new Map(state.sessions.map(item => [item.id, item]));
  const seen = new Set([session.id]);
  function neighbors(link, reverseLink) {
    const pages = [];
    let current = session;
    while (current[link] && !seen.has(current[link])) {
      const neighbor = byId.get(current[link]);
      if (!neighbor || neighbor[reverseLink] !== current.id || neighbor.repoId !== session.repoId) break;
      seen.add(neighbor.id);
      pages.push(neighbor);
      current = neighbor;
    }
    return pages;
  }
  const earlier = neighbors('contextPredecessorId', 'contextSuccessorId');
  const later = neighbors('contextSuccessorId', 'contextPredecessorId');
  return [...earlier.reverse(), session, ...later];
}
function chatMatches(pages) {
  const query = chatSearch.query.trim().toLowerCase();
  if (!query) return [];
  return pages.flatMap(session => session.messages.filter(message => message.role !== 'tool' &&
    [message.text, message.progress?.evidence].some(text => text?.toLowerCase().includes(query)))
    .map(message => ({ sessionId: session.id, messageId: message.id })));
}
function chatSearchView(pages) {
  const matches = chatMatches(pages);
  const selected = matches.findIndex(match => match.sessionId === chatSearch.match?.sessionId && match.messageId === chatSearch.match.messageId);
  return `<div class="chat-search" role="search" aria-label="Search in chat">
    <input id="chat-search-input" type="search" aria-label="Find text in chat" placeholder="Find in chat" maxlength="300" value="${esc(chatSearch.query)}">
    <span role="status">${matches.length ? (selected < 0 ? `${matches.length} matching messages` : `${selected + 1} of ${matches.length}`) : chatSearch.query.trim() ? 'No matches' : ''}</span>
    <button class="action-icon" type="button" data-action="chat-search-previous" aria-label="Previous match" title="Previous match" ${matches.length ? '' : 'disabled'}>${icon('chevron-left', 16)}</button>
    <button class="action-icon" type="button" data-action="chat-search-next" aria-label="Next match" title="Next match" ${matches.length ? '' : 'disabled'}>${icon('chevron-right', 16)}</button>
    <button class="action-icon" type="button" data-action="chat-search-close" aria-label="Close chat search" title="Close chat search">${icon('close', 16)}</button>
  </div>`;
}
function openChatSearch() {
  const session = state.sessions.find(item => item.id === sessionId);
  const rootId = conversationPages(session)[0].id;
  if (chatSearch?.rootId !== rootId) chatSearch = { rootId, query: '', match: null };
  render();
  $('#chat-search-input').focus();
  $('#chat-search-input').select();
}
function closeChatSearch() {
  chatSearch = undefined;
  render();
  $('[data-action="chat-search-open"]')?.focus();
}
function moveChatMatch(direction) {
  const session = state.sessions.find(item => item.id === sessionId);
  const matches = chatMatches(conversationPages(session));
  const index = matches.findIndex(match => match.sessionId === chatSearch.match?.sessionId && match.messageId === chatSearch.match.messageId);
  const next = index < 0 ? (direction < 0 ? matches.length - 1 : 0) : (index + direction + matches.length) % matches.length;
  chatSearch.match = matches[next];
  if (chatSearch.match && chatSearch.match.sessionId !== sessionId) openConversation(chatSearch.match.sessionId);
  else render();
  const scroller = $('#messages');
  const target = scroller?.querySelector('.chat-search-current');
  if (target) {
    const evidence = target.querySelector('.progress-evidence mark');
    if (evidence) evidence.closest('details').open = true;
    scroller.followLatest = false;
    target.scrollIntoView?.({ block: 'center' });
  }
}
function moveDraft(from, to) {
  if (from === to || drafts.has(to) || draftImages.has(to)) return;
  for (const draft of [drafts, draftImages]) {
    if (draft.has(from)) {
      draft.set(to, draft.get(from));
      draft.delete(from);
    }
  }
}
function render() {
  const scroller = $('#messages');
  const atBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
  const oldScroll = scroller?.scrollTop || 0;
  const session = state.sessions.find(item => item.id === sessionId);
  const selectedRepo = projectId === standaloneScope ? standaloneRepo : state.repos.find(item => item.id === repoId);
  const repos = projectRepos();
  const pages = session ? conversationPages(session) : [];
  const latestId = pages.at(-1)?.id;
  const predecessors = new Map(state.sessions.filter(item => item.contextPredecessorId).map(item => [item.id, item.contextPredecessorId]));
  const currentSessions = state.sessions.filter(item => predecessors.get(item.contextSuccessorId) !== item.id);
  const pendingImages = new Set((state.imageJobs || []).filter(job => !['declined', 'complete'].includes(job.status)).map(job => job.sessionId));
  const completed = new Set(currentSessions.filter(item => completedSpecialist(item, pendingImages)).map(item => item.id));
  const repoSessions = currentSessions.filter(item => item.repoId === repoId && (repoId || projectId === standaloneScope) && !item.archived &&
    (!completed.has(item.id) || item.pinned || drafts.get(item.id)?.trim() || draftImages.get(item.id)?.length));
  const filter = specialistFilter();
  const work = repoSessions.filter(item => !filter || item.roleId === filter).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const { pinned, recent } = sessionGroups(work);
  const template = document.createElement('template');
  template.innerHTML = `
    <div class="shell"><header class="topbar"><a class="suite-brand" href="#" data-action="page" data-page="workspace"><img src="/icon.svg" alt="">Relay</a>
      <nav class="suite-tabs" aria-label="Main navigation">${[['workspace', 'grid', 'Workspace'], ['board', 'branch', 'Task board'], ['history', 'clock', 'History'], ['templates', 'grid', 'Templates'], ['projects', 'folder', 'Projects'], ['accounts', 'users', 'Accounts'], ['roles', 'settings', 'Specialists']].map(([key, glyph, title]) => `<button class="suite-tab ${page === key ? 'selected' : ''}" aria-label="${title}" aria-current="${page === key ? 'page' : 'false'}" data-action="page" data-page="${key}">${icon(glyph, 15)}<span>${title}</span></button>`).join('')}</nav><span class="suite-companion">Branchline companion</span></header>
      <div class="suite-toolbar"><button class="toolbar-button" data-action="new-session">${icon('plus', 16)} New conversation</button><button class="toolbar-button" data-action="add-repo">${icon('folder', 16)} Add repository</button><button class="toolbar-button" data-action="new-standalone">${icon('plus', 16)} Standalone chat</button><span class="toolbar-divider"></span><span class="toolbar-context">${icon('branch', 15)} ${esc(projectId === standaloneScope ? 'Standalone chats' : state.projects.find(project => project.id === projectId)?.name || 'Ungrouped')} ${selectedRepo ? `<span class="separator">/</span> ${esc(selectedRepo.name)}` : ''}</span><button class="toolbar-button toolbar-accounts" data-action="page" data-page="accounts"><i class="dot ${state.accounts.some(account => account.status === 'connected') ? 'connected' : ''}"></i>${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}</button>${desktopUpdateAvailable ? `<button class="toolbar-button" data-action="install-update">${icon('refresh', 16)} Install update</button>` : ''}</div>
    <div class="body-layout">
      <aside class="sidebar"><div class="sidebar-heading">PROJECT<button class="icon-button" title="Add project" aria-label="Add project" data-action="add-project">${icon('plus', 16)}</button></div>
      <div class="repo-select"><select id="project-select" aria-label="Active project">${projectOptions(projectId, true)}</select></div>
      <button class="text-button manage-projects" data-action="page" data-page="projects">Manage projects</button>
      <div class="sidebar-heading">REPOSITORIES<button class="icon-button" title="Add repository" aria-label="Add repository" data-action="add-repo">${icon('plus', 16)}</button></div>
      <div class="repo-select">${icon('folder', 18)}<select id="repo-select" aria-label="Active repository" ${repos.length ? '' : 'disabled'}>${repos.length ? repos.map(repo => `<option value="${repo.id}" ${repo.id === repoId ? 'selected' : ''}>${esc(repo.name)}</option>`).join('') : '<option value="">No repositories yet</option>'}</select></div>
      <div class="sidebar-heading sessions-heading">SESSIONS <span>${filter ? `${work.length} / ${repoSessions.length}` : work.length}</span></div>
      <div class="specialist-filter"><label for="specialist-filter">Specialist</label><select id="specialist-filter"><option value="">All specialists</option>${state.roles.map(role => `<option value="${esc(role.id)}" ${filter === role.id ? 'selected' : ''}>${esc(role.name)}</option>`).join('')}</select></div>
      <button class="new-session" data-action="new-session">${icon('plus', 17)} New conversation</button>
      <div class="session-list">${work.length ? `${pinned.length ? `<div class="session-group-label">${icon('pin', 12)} PINNED <span>${pinned.filter(({ item }) => item.pinned).length}</span></div>${sessionRows(pinned, latestId)}${recent.length ? '<div class="session-group-label">RECENT</div>' : ''}` : ''}${sessionRows(recent, latestId)}` : filter && repoSessions.length ? '<p class="sidebar-empty">No conversations for this specialist.<br><button class="text-button" data-action="clear-specialist-filter">Show all specialists</button></p>' : '<p class="sidebar-empty">Conversations and specialist tasks will live here.</p>'}</div>
      <div class="sidebar-footer"><div class="sidebar-heading">YOUR TEAM<button class="icon-button" title="Configure specialists" data-action="page" data-page="roles">${icon('settings', 15)}</button></div>${state.roles.map(role => `<button class="team-row" data-action="new-session" data-role="${role.id}"><span class="tiny-initial ${role.id}">${role.short}</span>${esc(role.name)}<span class="team-plus">+</span></button>`).join('')}</div></aside>
      ${page === 'history' ? historyPage() : page === 'templates' ? templatesPage() : page === 'results' && session ? resultsPage(session) : page === 'board' ? taskBoard() : page === 'accounts' ? accountsPage() : page === 'projects' ? projectsPage() : page === 'roles' ? rolesPage() : `<main class="workspace">${session && session.repoId === repoId && (repoId || projectId === standaloneScope) ? conversation(session, pages, conversationPagination(session, pages, 'compact') + relatedConversations(pages.at(-1), currentSessions, completed, 'compact')) : welcome(selectedRepo, repoSessions.length)}</main><aside class="inspector">${inspector(session?.repoId === repoId ? session : null, pages, session?.repoId === repoId ? relatedConversations(pages.at(-1), currentSessions, completed, 'inspector') : '')}</aside>`}
    </div><footer class="statusbar"><span>${state.sessions.filter(active).length} working / ${state.sessions.filter(item => item.queue).length} queued <span class="separator">/</span> ${state.sessions.filter(item => item.status === 'approval').length} need your attention</span><span>${esc(session?.cwd || selectedRepo?.path || (projectId === standaloneScope ? 'Standalone chats' : 'Add a repository to get started'))}<span class="separator">/</span> Europe/Amsterdam</span></footer></div>`;
  compactControls(template.content);
  patchChildren($('#app'), template.content);
  updateBoardClocks();
  const addPlan = (container, account) => {
    if (!container) return;
    const plan = document.createElement('div');
    plan.className = 'subscription-plan';
    const label = document.createElement('span'); label.textContent = 'SUBSCRIPTION';
    const value = document.createElement('strong'); value.textContent = subscriptionPlan(account);
    plan.append(label, value); container.insertBefore(plan, container.querySelector('.usage-windows'));
  };
  document.querySelectorAll('.account-card').forEach((card, index) => {
    const account = state.accounts[index];
    addPlan(card, account);
    if (account.status === 'signed-out') {
      const remove = document.createElement('button');
      remove.className = 'text-button delete-profile'; remove.textContent = 'Delete profile';
      remove.dataset.action = 'delete-account'; remove.dataset.id = account.id;
      const holder = document.createElement('div'); holder.append(remove); compactControls(holder);
      card.querySelector('.account-actions').append(remove);
    }
  });
  document.querySelectorAll('.role-card').forEach((card, index) => {
    if (roleList(teamScope ?? projectId)[index].requiresAccount) card.querySelector('.role-routing').textContent = 'Choose a new account — the previous profile was deleted.';
  });
  addPlan($('.active-account'), state.accounts.find(account => account.id === (session?.accountId || state.defaultAccountId)));
  if (session?.accountDeleted && $('#composer')) {
    $('#composer').disabled = true;
    $('#composer').placeholder = 'Account profile deleted. Start a new conversation with another account.';
    $('#composer-form button[type="submit"]').disabled = true;
  }
  const current = $('#messages');
  if (current) {
    current.scrollTop = current !== scroller || atBottom ? current.scrollHeight : oldScroll;
    current.followLatest = current !== scroller || atBottom;
    if (!current.trackScroll) {
      current.trackScroll = true;
      current.addEventListener('scroll', () => { current.followLatest = current.scrollHeight - current.scrollTop - current.clientHeight < 24; });
      current.addEventListener('load', event => {
        if (event.target.tagName === 'IMG' && current.followLatest) current.scrollTop = current.scrollHeight;
      }, true);
    }
  }
}
// Reconcile the live tree so streaming does not recreate images, focused fields,
// expanded tool results or the scroll container. Keys isolate conversations/forms.
function nodeKey(node) {
  return node.nodeType === 1 ? node.getAttribute('data-key') || node.id || null : null;
}
function patchChildren(parent, incoming) {
  let cursor = parent.firstChild;
  for (const next of [...incoming.childNodes]) {
    const key = nodeKey(next);
    let existing = key ? [...parent.childNodes].find(node => nodeKey(node) === key) : cursor;
    if (!existing || nodeKey(existing) !== key || existing.nodeType !== next.nodeType || existing.nodeName !== next.nodeName) existing = null;
    if (!existing) { parent.insertBefore(next, cursor); continue; }
    if (existing !== cursor) parent.insertBefore(existing, cursor);
    if (existing.nodeType === 1) {
      const selectedValue = next.tagName === 'SELECT' ? next.value : null;
      for (const attr of [...existing.attributes]) {
        if (!next.hasAttribute(attr.name) && !(existing.tagName === 'DETAILS' && attr.name === 'open')) existing.removeAttribute(attr.name);
      }
      for (const attr of [...next.attributes]) if (existing.getAttribute(attr.name) !== attr.value) existing.setAttribute(attr.name, attr.value);
      if (existing.tagName === 'TEXTAREA') {
        if (existing.value !== next.value) existing.value = next.value;
      } else if (existing.tagName !== 'INPUT') patchChildren(existing, next);
      if (['project-select', 'repo-select', 'specialist-filter', 'board-repo', 'board-role', 'review-mode', 'team-scope', 'history-scope', 'history-repo', 'history-role', 'history-archive'].includes(existing.id)) existing.value = selectedValue;
    } else if (existing.nodeValue !== next.nodeValue) existing.nodeValue = next.nodeValue;
    cursor = existing.nextSibling;
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}
function reviewableResult(session) {
  const id = session.reviewResultId || session.resultReview?.messageId;
  return id ? session.messages.find(message => message.id === id) : undefined;
}
function boardStatus(session) {
  if (session.queue) return { lane: 'queued', label: session.queue.state === 'paused' ? 'Queue paused' : 'Queued', summary: session.queue.text, detail: session.queue.reason };
  const own = session.messages.filter(message => !message.sourceSessionId);
  const progress = own.filter(message => message.progress?.source === 'agent' && (!session.progressRunId || message.progress.runId === session.progressRunId)).at(-1);
  const jobs = (state.imageJobs || []).filter(job => job.sessionId === session.id);
  const summary = progress?.text || [...own].reverse().find(message => ['assistant', 'user', 'system'].includes(message.role))?.text || 'No task has been sent yet.';
  if (session.approval) return { lane: 'attention', label: 'Needs your response', summary: session.approval.title, detail: `${session.pendingApprovals?.length || 1} request(s) waiting. Open the conversation to respond.` };
  if (jobs.some(job => job.status === 'approval')) return { lane: 'attention', label: 'Image approval', summary: 'An image request needs your approval before credits are spent.' };
  if (jobs.some(job => ['uncertain', 'download-failed'].includes(job.status))) return { lane: 'attention', label: 'Image needs attention', summary: 'Open the conversation to review the image request.' };
  if (['waiting', 'error', 'interrupted'].includes(session.status)) return { lane: 'attention', label: statusNames[session.status], summary: [...own].reverse().find(message => message.role === 'system')?.text || summary };
  if (progress?.progress.kind === 'blocked') return { lane: 'attention', label: 'Blocker reported', summary, detail: active(session) ? 'The agent reported a blocker; its turn is still active.' : 'The agent reported this blocker. Review it before continuing.' };
  if (active(session)) return { lane: 'working', label: statusNames[session.status], summary };
  if (jobs.some(job => ['generating', 'saving'].includes(job.status))) return { lane: 'working', label: 'Image in progress', summary: 'ImagineArt is generating or saving the requested image.' };
  if (reviewableResult(session) || own.some(message => message.role === 'assistant' && message.text)) return null;
  return { lane: 'ready', label: 'Ready to start', summary };
}
function durationBetween(start, end = Date.now()) {
  const seconds = Math.max(0, Math.floor((Number(end) - new Date(start).valueOf()) / 1000));
  if (!Number.isFinite(seconds)) return 'Unavailable';
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}
function updateBoardClocks() {
  document.querySelectorAll('[data-elapsed-start]').forEach(node => {
    node.textContent = durationBetween(node.dataset.elapsedStart, node.dataset.elapsedEnd ? new Date(node.dataset.elapsedEnd).valueOf() : Date.now());
  });
  document.querySelectorAll('[data-last-update]').forEach(node => { node.textContent = `${durationBetween(node.dataset.lastUpdate)} ago`; });
}
function taskBoard() {
  const repos = projectRepos();
  if (!repos.some(repo => repo.id === boardRepo)) boardRepo = '';
  const sessions = state.sessions.filter(session => !session.archived && repos.some(repo => repo.id === session.repoId) && (!boardRepo || session.repoId === boardRepo) && (!boardRole || session.roleId === boardRole));
  const entries = sessions.map(session => ({ session, status: boardStatus(session) })).filter(entry => entry.status).sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt));
  const lanes = [['attention', 'Needs attention'], ['working', 'Working'], ['queued', 'Queued'], ['ready', 'Not started']];
  const project = state.projects.find(item => item.id === projectId);
  return `<main class="task-board" id="task-board"><div class="page-heading"><div><div class="eyebrow">PROJECT OVERVIEW</div><h1>${esc(project?.name || 'Ungrouped repositories')}</h1><p>Live work across ${repos.length} repositories. Open a conversation to respond.</p></div><button class="primary" data-action="new-session" data-role="pm">${icon('plus', 16)} New control tower</button></div>
    <div class="board-filters"><label>Repository<select id="board-repo"><option value="">All repositories</option>${repos.map(repo => `<option value="${repo.id}" ${boardRepo === repo.id ? 'selected' : ''}>${esc(repo.name)}</option>`).join('')}</select></label><label>Specialist<select id="board-role"><option value="">All specialists</option>${state.roles.map(role => `<option value="${role.id}" ${boardRole === role.id ? 'selected' : ''}>${esc(role.name)}</option>`).join('')}</select></label><span>${entries.length} conversations</span></div>
    ${!projectId ? '<p class="board-note">Ungrouped repositories are shown together here. Cross-repository delegation requires a named project.</p>' : ''}
    <div class="board-lanes">${lanes.map(([key, title]) => {
      const items = entries.filter(entry => entry.status.lane === key);
      return `<section class="board-lane lane-${key}" data-key="lane:${key}" aria-label="${title}"><h2><i class="lane-dot"></i>${title}<span>${items.length}</span></h2><div class="board-cards">${items.length ? items.map(({ session, status }) => taskCard(session, status)).join('') : '<p class="board-empty">Nothing here.</p>'}</div></section>`;
    }).join('')}</div></main>`;
}
function taskCard(session, status) {
  const repo = state.repos.find(repo => repo.id === session.repoId);
  const role = state.roles.find(role => role.id === session.roleId);
  const account = state.accounts.find(account => account.id === session.accountId);
  const parent = state.sessions.find(item => item.id === session.parentId);
  const updated = [session.lastEventAt, session.messages.at(-1)?.at, session.updatedAt].filter(Boolean).sort().at(-1);
  const actions = active(session) ? session.currentActions || [] : [];
  return `<article class="task-card" data-key="task:${session.id}" data-session="${session.id}"><div class="task-card-top"><span>${esc(repo?.name)}</span><span class="task-state">${esc(status.label)}</span></div><button class="task-title" data-action="select-session" data-id="${session.id}">${esc(session.title)}</button><div class="task-routing"><strong>${esc(role?.name)}</strong><span>${esc(account?.name || session.accountLabel)} / ${providerName(session.provider)}</span><small>${esc(session.model || 'Provider default')}</small></div><p class="task-summary">${esc(status.summary.slice(0, 500))}</p>${status.detail ? `<p class="board-note">${esc(status.detail)}</p>` : ''}
    ${actions.length ? `<div class="task-actions"><span>CURRENT ACTION${actions.length > 1 ? 'S' : ''}</span>${actions.map(action => `<p title="${esc(action.label)}">${esc(action.label)}</p>`).join('')}</div>` : active(session) && !session.approval ? '<p class="board-note">Waiting for the next provider update.</p>' : ''}
    <div class="task-times">${session.runStartedAt && (active(session) || session.runFinishedAt) ? `<span>${active(session) ? 'Elapsed' : 'Last run'} <strong data-elapsed-start="${esc(session.runStartedAt)}" data-elapsed-end="${esc(session.runFinishedAt || (!active(session) ? session.lastEventAt || session.updatedAt : ''))}"></strong></span>` : '<span>Run duration unavailable</span>'}<span title="${esc(updated ? date(updated) : '')}">Last update <strong data-last-update="${esc(updated || session.createdAt)}"></strong></span></div>
    <div class="task-card-links"><button class="subtle" data-action="select-session" data-id="${session.id}">${status.lane === 'attention' ? 'Open & respond' : 'Open conversation'}</button>${parent ? `<button class="text-button" data-action="select-session" data-id="${parent.id}">Parent: ${esc(parent.title)}</button>` : session.roleId === 'pm' && !session.standalone ? `<button class="text-button" data-action="new-session" data-parent="${session.id}">Assign task</button>` : ''}</div></article>`;
}
function welcome(repo, sessionCount) {
  const pendingSteps = [
    { title: 'Connect accounts', description: 'Separate logins, visible allowances.', done: state.accounts.some(account => account.status === 'connected') },
    { title: 'Choose a repository', description: 'Each project keeps its own context.', done: Boolean(repo) },
    { title: 'Set your team', description: 'Choose an account for every specialist.', done: state.roles.some(role => role.accountId) }
  ].filter(step => !step.done);
  return `<div class="workspace-heading"><div><div class="eyebrow">WORKSPACE</div><h1>${esc(projectId === standaloneScope ? 'Standalone chats' : repo?.name || 'Your team. Your repositories.')}</h1></div><span class="pill">${sessionCount} sessions</span></div>
    <div class="welcome"><div class="welcome-mark">${icon('grid', 34)}</div><div class="eyebrow">ONE PLACE TO RUN THE WORK</div><h2>Bring your specialists<br>to the same table.</h2><p>Talk to Codex or Claude. Choose who takes each task.<br>Keep the decisions, progress and results together.</p>
    <div class="welcome-actions"><button class="primary" data-action="${!state.accounts.length ? 'add-account' : !repo ? 'add-repo' : 'new-session'}">${icon('plus', 17)} ${!state.accounts.length ? 'Connect your first account' : !repo ? 'Add a repository' : 'Start a conversation'}</button>${!state.accounts.length ? '<button class="subtle" data-action="add-repo">Add a repository</button>' : ''}</div>
    ${pendingSteps.length ? `<div class="getting-started">${pendingSteps.map(({ title, description }) => `<div><strong>${title}</strong><small>${description}</small></div>`).join('')}</div>` : ''}</div>`;
}
function draftImagePreviews(session) {
  const images = draftImages.get(session.id) || [];
  return images.length ? `<div class="composer-previews" aria-label="Attachments">${images.map(({ name, url }, index) => `<div class="composer-preview">${url ? `<img src="${esc(url)}" alt="${esc(name)}">` : `<span class="composer-file-name" title="${esc(name)}">${esc(name)}</span>`}<button type="button" class="subtle" data-action="remove-draft-image" data-index="${index}" aria-label="Remove ${esc(name)}">?</button></div>`).join('')}</div>` : '';
}
function followupView(session) {
  if (!session.followups?.length) return '';
  const blocked = session.archived || session.queue || session.contextSuccessorId || session.accountDeleted;
  const steering = active(session);
  return `<section class="followup-queue" aria-label="Queued follow-ups">
    <h2>Queued follow-ups</h2>
    <ol class="followup-list" role="list">${session.followups.map(item => {
      const imageCount = item.imageIds?.length || 0;
      const attachmentLabel = item.imageIds?.some(id => state.images?.find(item => item.id === id)?.kind === 'file') ? 'file' : 'image';
      return `<li class="followup-card" data-key="followup:${item.id}">
        <p>${esc(item.text)}</p>
        <div class="followup-footer">
          ${imageCount ? `<small>${imageCount} attached ${attachmentLabel}${imageCount === 1 ? '' : 's'}</small>` : ''}
          ${item.waitForFolder ? '<small>Waiting for the shared folder</small>' : ''}
          <div class="queue-actions">
            <button type="button" class="subtle" data-action="followup-edit" data-id="${session.id}" data-message="${item.id}">Edit queued message</button>
            <button type="button" class="subtle" data-action="followup-steer" data-id="${session.id}" data-message="${item.id}" ${blocked ? 'disabled' : ''} title="${steering ? 'Stop the current turn and send this follow-up next' : item.waitForFolder ? 'Send this follow-up first when the folder is free' : 'Send this follow-up now'}">${steering ? 'Steer' : item.waitForFolder ? 'Send next' : 'Send now'}</button>
            <button type="button" class="text-button" data-action="followup-remove" data-id="${session.id}" data-message="${item.id}">Remove</button>
          </div>
        </div>
      </li>`;
    }).join('')}</ol>
  </section>`;
}
function conversationPagination(session, pages, layout) {
  if (!session || pages.length < 2) return '';
  const current = pages.indexOf(session);
  const latest = pages.at(-1);
  const arrows = [
    { item: pages[current - 1], label: 'Previous page', iconName: 'chevron-left' },
    { item: pages[current + 1], label: 'Next page', iconName: 'chevron-right' }
  ];
  return `<nav class="conversation-pagination pagination-${layout}" aria-label="Conversation pages">
    <div class="pagination-heading">
      <div><h2>Conversation pages</h2><p aria-live="polite">Page ${current + 1} of ${pages.length}</p></div>
      <div class="pagination-arrows">${arrows.map(({ item, label, iconName }) => `<button type="button" aria-label="${label}" title="${label}" data-action="conversation-page" data-id="${item?.id || ''}" ${item ? '' : 'disabled'}>${icon(iconName, 16)}</button>`).join('')}</div>
    </div>
    <ol class="pagination-pages">${pages.map((item, index) => `<li data-key="page:${item.id}"><button type="button" data-action="conversation-page" data-id="${item.id}" ${item === session ? 'aria-current="page"' : ''}>
      <span class="pagination-number" aria-hidden="true">${index + 1}</span><span>${item === latest ? 'Latest page' : `Page ${index + 1}`}</span>
    </button></li>`).join('')}</ol>
  </nav>`;
}
function sessionHasGit(session) {
  return !session.standalone && state.repos.find(repo => repo.id === session.repoId)?.git !== false;
}
function conversation(session, pages, pagination) {
  const searching = chatSearch?.rootId === pages[0].id;
  const query = searching ? chatSearch.query.trim() : '';
  const currentMatch = searching && chatSearch.match?.sessionId === session.id ? chatSearch.match.messageId : null;
  const composerBlocked = session.archived || session.queue || session.accountDeleted || session.contextSuccessorId;
  const account = state.accounts.find(account => account.id === session.accountId);
  const role = state.roles.find(role => role.id === session.roleId);
  return `<div class="workspace-heading"><div><div class="eyebrow">${esc(role?.name)} ${session.parentId ? '· SPECIALIST TASK' : ''}</div><h1>${esc(session.title)}</h1><div class="conversation-meta">${badge(session.provider)}<span>${esc(account?.name || session.accountLabel)}</span><span>·</span><span>${esc(session.model || 'Provider default')}</span></div></div><div class="heading-actions"><button class="subtle" type="button" data-action="chat-search-open">Search in chat</button><button class="subtle" data-action="rename-session" data-id="${session.id}">Rename</button><button class="subtle" ${session.standalone ? 'hidden' : ''} data-action="results" data-id="${session.id}">Changes & results</button><button class="subtle" data-action="permissions" data-id="${session.id}" aria-label="Conversation permissions">${icon('settings', 16)}</button><button class="subtle" ${session.standalone ? 'hidden' : ''} data-action="new-session" data-parent="${session.id}" ${session.archived ? 'disabled' : ''}>${icon('plus', 16)} Assign task</button><button class="icon-button" title="Open working folder in Branchline" aria-label="Open in Branchline" ${sessionHasGit(session) ? '' : 'hidden'} data-action="branchline" data-id="${session.id}">${icon('branch')}</button><details class="conversation-menu"><summary class="action-icon" title="More conversation actions" aria-label="More conversation actions">${icon('more', 18)}</summary><div><button class="text-button" ${session.standalone ? 'hidden' : ''} data-action="save-template" data-id="${session.id}">Save task as template</button><button class="text-button" data-action="archive-session" data-id="${session.id}" data-archived="${!session.archived}">${session.archived ? 'Restore conversation' : 'Archive conversation'}</button></div></details></div></div>
    ${pagination}
    ${searching ? chatSearchView(pages) : ''}
    <div class="messages" id="messages" data-key="messages:${session.id}">${!session.messages.length ? `<div class="chat-empty"><span class="large-initial ${session.roleId}">${role?.short}</span><h2>${esc(role?.name)} is ready.</h2><p>Connected to ${esc(account?.name)}.<br>Describe the task and what a good result looks like.</p></div>` : session.messages.map(message => messageView(message, session, query, message.id === currentMatch)).join('')}${active(session) ? `<div class="working-indicator"><i class="dot working"></i>${session.status === 'approval' ? 'Waiting for your response below' : `${providerName(session.provider)} is working…`}</div>` : ''}</div>
    ${session.contextPredecessorId ? `<div class="queue-panel" data-key="context-handover:${session.id}"><details><summary>Context handover</summary><pre>${esc(session.contextHandover)}</pre></details></div>` : ''}
    ${session.archived ? `<div class="archive-notice"><span>Archived. Restore this conversation to send messages. History and working files are preserved.</span><button class="subtle" data-action="archive-session" data-id="${session.id}" data-archived="false">Restore</button></div>` : session.contextSuccessorId ? '' : queueView(session, account)}${followupView(session)}${imageJobsView(session)}${session.approval ? approvalView(session.approval, session.pendingApprovals?.length || 1) : ''}
    <div class="composer-area" ${session.contextSuccessorId ? 'hidden' : ''} data-key="composer:${session.id}">${session.parentId ? `<button class="handoff-button" data-action="handoff" data-id="${session.id}">Send latest result to parent session</button>` : ''}<form id="composer-form" class="composer">${draftImagePreviews(session)}<textarea id="composer" ${composerBlocked ? 'disabled' : ''} rows="3" placeholder="${session.status === 'waiting' ? 'Usage limit reached. Refresh your account before retrying.' : `Message ${esc(role?.name)}…`}" aria-label="Message">${esc(drafts.get(session.id) || '')}</textarea><div class="composer-toolbar"><span>${icon('folder', 14)} ${esc(state.repos.find(repo => repo.id === session.repoId)?.name)} ${session.branch ? '· isolated worktree' : '· shared working folder'}</span>${!composerBlocked ? `<button class="subtle" type="button" data-action="pick-draft-images">Attach files</button><input type="file" id="composer-image" hidden multiple>` : ''}${active(session) ? `<button type="submit" class="subtle" name="followup">Queue follow-up</button><button class="stop-button" type="button" data-action="stop" data-id="${session.id}">${icon('stop', 15)} Stop</button>` : `<button class="subtle" type="submit" name="queue" ${session.archived || session.queue || session.accountDeleted ? 'disabled' : ''}>Queue when available</button><button class="send-button" type="submit" ${session.archived || session.queue || session.accountDeleted ? 'disabled' : ''} title="Send message">${icon('send', 18)}<span>Send</span></button>`}</div></form><div class="composer-note">${active(session) ? 'Queue a follow-up to send after this turn. ' : 'Enter to send'} · Shift + Enter for a new line · Account is fixed for this conversation</div></div>`;
}
function queueView(session, account) {
  if (!session.queue) {
    const low = account?.usage?.windows?.some(window => window.active !== false && typeof window.percent === 'number' && window.percent >= 90);
    return low || session.status === 'waiting' ? `<div class="queue-panel"><p>Included usage is low or exhausted on ${esc(account?.name)}. Queue an unsent message to wait for confirmed availability.</p><button class="text-button" data-action="account-handoff" data-id="${session.id}" ${active(session) ? 'disabled' : ''}>Use another account</button></div>` : '';
  }
  const queued = session.queue;
  return `<section class="queue-panel" data-key="queued:${queued.id}" aria-label="Queued message"><strong>${queued.state === 'paused' ? 'Queue paused' : 'Queued'} / ${esc(account?.name || session.accountLabel)}</strong><p>${esc(queued.reason)}</p>${queued.retryAt ? `<p>Next provider reset: ${date(queued.retryAt)}</p>` : ''}<details><summary>Unsent message</summary><pre>${esc(queued.text)}</pre></details><div class="queue-actions"><button class="subtle" type="button" data-action="queue-edit" data-id="${session.id}" data-message="${queued.id}">Edit queued message</button><button class="subtle" data-action="queue-${queued.state === 'paused' ? 'resume' : 'pause'}" data-id="${session.id}">${queued.state === 'paused' ? 'Resume queue' : 'Pause queue'}</button><button class="subtle" data-action="queue-cancel" data-id="${session.id}">Cancel & edit</button><button class="text-button" data-action="account-handoff" data-id="${session.id}">Use another account</button></div><small>Sends on this account after a fresh usage check and when the working folder is free. Reopening Relay pauses queued work until you resume it.</small></section>`;
}
function messageView(message, session, query, selected) {
  const matchClass = selected ? ' chat-search-current' : '';
  if (message.role === 'progress' && message.progress) return progressView(message, query, matchClass);
  if (message.role === 'tool') return `<details data-key="message:${message.id}" class="tool-message"><summary>${icon('check', 14)} ${esc(message.text)}</summary><pre>${esc(message.detail)}</pre></details>`;
  if (message.role === 'system') return `<div data-key="message:${message.id}" class="system-message${matchClass}">${marked(message.text, query)}</div>`;
  const inputAuthor = message.sender === 'control-tower' ? 'Control tower' : message.sender === 'relay' ? 'Relay' : 'You';
  const author = message.role === 'user' ? inputAuthor : message.role === 'handoff' ? 'Specialist result'
    : state.roles.find(role => role.id === session.roleId)?.name || providerName(session.provider);
  return `<article data-key="message:${message.id}" class="message ${message.role} ${session.roleId === 'pm' ? 'control-tower' : ''}${matchClass}"><div class="message-heading"><strong>${esc(author)}</strong><time>${date(message.at)}</time></div><div class="message-text">${marked(message.text, query)}</div>${imageAttachments(message)}${message.sourceSessionId ? `<button class="text-button" data-action="select-session" data-id="${message.sourceSessionId}">View task</button>` : ''}</article>`;
}
function progressView(message, query, matchClass) {
  const progress = message.progress;
  const labels = { sent: 'JOB SENT', started: 'STARTED', confirmed: 'CONFIRMED', progress: 'IN PROGRESS', checkpoint_passed: 'CHECKPOINT PASSED', blocked: 'BLOCKED', needs_input: 'NEEDS YOU', result_ready: 'RESPONSE READY', review_ready: 'READY FOR REVIEW', waiting: 'WAITING', stopped: 'STOPPED', error: 'ATTENTION' };
  const kind = Object.hasOwn(labels, progress.kind) ? progress.kind : 'progress';
  return `<article data-key="message:${message.id}" class="progress-card ${kind}${matchClass}"><div class="progress-card-heading"><span class="progress-badge">${labels[kind]}</span><strong>${esc(progress.roleName)}</strong><time>${date(message.at)}</time></div><p class="progress-summary">${marked(message.text, query)}</p>${progress.evidence ? `<details class="progress-evidence"><summary>Checkpoint evidence (reported)</summary><pre>${marked(progress.evidence, query)}</pre></details>` : ''}<div class="progress-card-footer"><span>${progress.source === 'agent' ? 'Agent update' : 'Relay status'}</span>${message.sourceSessionId ? `<button class="text-button" data-action="select-session" data-id="${esc(message.sourceSessionId)}">View task · ${esc(progress.taskTitle)}</button>` : ''}</div></article>`;
}
function safeImageUrl(image) {
  try { const url = new URL(image.url, location.origin); return url.origin === location.origin && url.pathname === `/api/images/${image.id}` ? url.pathname + url.search : ''; } catch { return ''; }
}
function imageAttachments(message) {
  return `<div class="message-images">${(message.imageIds || []).map(id => {
    const image = state.images?.find(item => item.id === id);
    const url = image && safeImageUrl(image);
    if (!url) return '<p class="image-error">Image unavailable.</p>';
    if (image.kind === 'file') return `<a class="message-file text-link" href="${esc(url)}" download="${esc(image.name)}">${esc(image.name)} <small>${Math.ceil(image.bytes / 1024)} KB</small></a>`;
    return `<figure class="message-image"><button class="image-preview" data-action="view-image" data-id="${image.id}" aria-label="Enlarge ${esc(image.name)}"><img src="${esc(url)}" alt="${esc(image.caption || image.name)}" loading="lazy" decoding="async"><span class="image-error" hidden>Image could not be loaded.</span></button><figcaption><span>${esc(image.name)} <small>${Math.max(1, Math.round(image.bytes / 1024))} KB</small></span><button class="text-button" data-action="view-image" data-id="${image.id}">Enlarge</button><a class="text-link" href="${esc(url)}&amp;download=1" download="${esc(image.name)}">Save image</a></figcaption></figure>`;
  }).join('')}</div>`;
}
function viewImage(id) {
  const image = state.images?.find(item => item.id === id);
  const url = image && safeImageUrl(image);
  if (!url) return toast('This image is unavailable.');
  const dialog = $('#modal');
  dialog.classList.add('image-viewer');
  dialog.innerHTML = `<div class="modal-heading"><h2>${esc(image.name)}</h2><button class="icon-button" aria-label="Close image" data-action="close-modal">${icon('close')}</button></div><div class="image-stage"><img src="${esc(url)}" alt="${esc(image.caption || image.name)}"><p class="image-error" hidden>Image could not be loaded.</p></div><div class="image-viewer-footer"><p>${esc(image.caption)}</p><button class="subtle" data-action="image-zoom">Actual size</button><a class="subtle" href="${esc(url)}&amp;download=1" download="${esc(image.name)}">Save image</a></div>`;
  dialog.showModal();
}
function approvalDetails(approval) {
  const details = approval.details || {};
  const command = typeof details.command === 'string' ? details.command : null;
  if (!command) return `<pre>${esc(JSON.stringify(details, null, 2))}</pre>`;
  return `<div class="command-request"><div class="eyebrow">COMMAND</div><pre>${esc(command)}</pre>${details.cwd ? `<p><strong>Working folder</strong><br>${esc(details.cwd)}</p>` : ''}${details.reason || details.description ? `<p><strong>Reason provided</strong><br>${esc(details.reason || details.description)}</p>` : ''}${approval.exactCommand ? '<p class="fine-print">Remembering applies only to this exact command, working folder and approval context in this conversation. It survives restarting Relay and can be revoked in Permissions. A changed request asks again.</p>' : ''}<details><summary>Full provider request</summary><pre>${esc(JSON.stringify(details, null, 2))}</pre></details></div>`;
}
function permissionsDialog(id) {
  const session = state.sessions.find(item => item.id === id);
  const allowed = session.relayToolPermission?.version === 1;
  modal('Conversation permissions', `<section id="permission-settings">${session.repoId ? `<div class="permission-row"><div><strong>Repository / project trust</strong><p>${session.trustScope ? `${session.trustMode === 'all' ? 'Trust All' : 'Scoped trust'} from ${esc(session.trustScope)} settings.` : 'No scope trust is active for this working folder.'} </p><p>Working folder: ${esc(session.cwd)}${session.access ? `<br>Codex access: ${esc(session.access.sandbox)}` : ''}</p></div><div><button type="button" class="subtle" data-action="trust" data-scope="repo" data-id="${session.repoId}">Repository trust</button>${state.repos.find(repo => repo.id === session.repoId)?.projectId ? `<button type="button" class="subtle" data-action="trust" data-scope="project" data-id="${state.repos.find(repo => repo.id === session.repoId).projectId}">Project trust</button>` : ''}</div></div>` : `<p>Standalone working folder: ${esc(session.cwd)}</p>`}<p class="modal-description">${esc(session.title)} / ${providerName(session.provider)}. The controls below apply to this conversation. Scope trust above is shared across matching conversations and tasks.</p><div class="permission-row"><div><strong>Relay tools</strong><p>Delegation, status and image requests. ${allowed ? 'Allowed for this conversation.' : 'Ask before using work tools.'}</p></div><button type="button" class="subtle" data-action="relay-tool-permission" data-id="${id}" data-allow="${!allowed}">${allowed ? 'Revoke Relay permission' : 'Allow Relay tools'}</button></div><div class="permission-row"><div><strong>Commands</strong><p>${session.trustMode === 'all' ? 'Trust All lets the provider run commands without routine approvals.' : session.provider === 'codex' ? 'Scope trust permits sandboxed local commands. Otherwise new requests ask; you can remember an exact local command from its prompt.' : 'Without scope trust, Claude requests use one-time approval. Trust permits scoped edits and common project scripts.'}</p></div></div><div class="permission-row"><div><strong>File changes & additional access</strong><p>Provider-controlled requests are approved separately. Additional access is granted only for the displayed turn.</p></div></div><div class="permission-row"><div><strong>Image credit spending</strong><p>Always approve each ImagineArt generation before credits are spent.</p></div></div><h3>Remembered commands (${session.commandPermissions?.length || 0})</h3>${(session.commandPermissions || []).map(permission => `<div class="saved-command"><pre>${esc(permission.command)}</pre><small>${esc(permission.cwd)}<br>Allowed ${date(permission.grantedAt)}</small><button type="button" class="text-button" data-action="revoke-command" data-id="${id}" data-permission="${permission.id}">Revoke command permission</button></div>`).join('') || '<p class="fine-print">No commands remembered.</p>'}<p class="fine-print">Revoking applies to future requests; it does not stop a command already running. Existing provider or repository rules can also affect when the provider asks.</p></section>`, 'permissions-form');
}
async function loadChanges(id, mode) {
  const session = state.sessions.find(item => item.id === id);
  if (!sessionHasGit(session)) return;
  const entry = { mode: mode || (session.reviewBase?.commit ? 'baseline' : 'unstaged'), loading: true };
  reviews.set(id, entry); render();
  try { entry.data = await request(`sessions/${id}/changes`, { mode: entry.mode }); }
  catch (error) { entry.error = error.message; }
  finally { entry.loading = false; if (reviews.get(id) === entry && page === 'results' && sessionId === id) render(); }
}
async function loadDiff(id, file) {
  const entry = reviews.get(id);
  if (!entry?.data || entry.loading) return;
  const requestId = Symbol(); entry.diffRequest = requestId; entry.selected = file; entry.diffLoading = true; delete entry.diff; delete entry.diffError; render();
  try {
    const diff = await request(`sessions/${id}/diff`, { mode: entry.mode, path: file });
    if (entry.diffRequest === requestId) entry.diff = diff;
  } catch (error) { if (entry.diffRequest === requestId) entry.diffError = error.message; }
  finally { if (entry.diffRequest === requestId) entry.diffLoading = false; if (reviews.get(id) === entry && page === 'results' && sessionId === id) render(); }
}
function resultsPage(session) {
  const git = sessionHasGit(session);
  const entry = reviews.get(session.id);
  const data = entry?.data;
  const repo = state.repos.find(repo => repo.id === session.repoId);
  const result = reviewableResult(session);
  const response = session.messages.findLast(message => ['assistant', 'handoff'].includes(message.role) && message.text);
  const review = result && session.resultReview?.messageId === result.id ? session.resultReview : null;
  const canReview = Boolean(result?.id) && !session.archived && boardStatus(session) === null;
  const checks = session.messages.filter(message => message.progress?.kind === 'checkpoint_passed');
  const images = [...new Set(session.messages.flatMap(message => message.imageIds || []))];
  const children = state.sessions.filter(child => child.parentId === session.id);
  const mode = entry?.mode || (session.reviewBase?.commit ? 'baseline' : 'unstaged');
  return `<main class="results-page" id="results-page" data-key="results:${session.id}"><div class="page-heading"><div><div class="eyebrow">${git ? 'CHANGES & RESULTS' : 'RESULTS'} / ${esc(repo?.name)}</div><h1>${esc(session.title)}</h1><p>${esc(session.cwd || repo?.path)}</p></div><div class="heading-actions"><button class="subtle" data-action="select-session" data-id="${session.id}">Back to conversation</button>${git ? `<button class="subtle" data-action="branchline" data-id="${session.id}">Open in Branchline</button>` : ''} </div></div>
    ${canReview ? `<section class="result-section"><div class="result-section-heading"><h2>${review ? review.decision === 'approved' ? 'Result approved' : 'Changes requested' : 'Review decision'}</h2><div><button class="subtle" data-action="review-result" data-id="${session.id}" data-message="${esc(result.id)}" data-decision="approved" ${review?.decision === 'approved' ? 'disabled' : ''}>Approve result</button><button class="subtle" data-action="review-result" data-id="${session.id}" data-message="${esc(result.id)}" data-decision="changes-requested">Request changes</button></div></div></section>` : ''}
    ${session.approval ? `<p class="review-notice"><strong>Needs your response: ${esc(session.approval.title)}</strong> <button class="text-button" data-action="select-session" data-id="${session.id}">Open approval in conversation</button></p>` : active(session) && git ? '<p class="review-notice">This conversation is still working. Refresh the checkout snapshot to see newer changes.</p>' : ''}
    ${children.length ? `<section class="result-section"><h2>Specialist results</h2><div class="child-results">${children.map(child => `<button class="subtle" data-action="results" data-id="${child.id}"><strong>${esc(child.title)}</strong><small>${esc(state.repos.find(repo => repo.id === child.repoId)?.name)} / ${statusNames[child.status] || esc(child.status)}</small></button>`).join('')}</div></section>` : ''}
    ${git ? `<section class="result-section"><div class="result-section-heading"><h2>Checkout changes</h2><div><select id="review-mode" aria-label="Change comparison"><option value="baseline" ${mode === 'baseline' ? 'selected' : ''} ${!session.reviewBase?.commit ? 'disabled' : ''}>Since starting commit</option><option value="unstaged" ${mode === 'unstaged' ? 'selected' : ''}>Unstaged</option><option value="staged" ${mode === 'staged' ? 'selected' : ''}>Staged</option></select><button class="subtle" data-action="refresh-changes" data-id="${session.id}" ${entry?.loading ? 'disabled' : ''}>Refresh changes</button></div></div><p class="fine-print">This is a read-only view of the checkout, including any pre-existing or user changes. It does not attribute every change to this agent. Refresh to capture later edits; files may change while work is running.</p>${!session.reviewBase?.commit ? '<p class="fine-print">No starting commit was recorded for this conversation. Staged and unstaged comparisons remain available.</p>' : ''}
    ${entry?.loading ? '<p class="review-notice" role="status">Reading Git changes...</p>' : entry?.error ? `<p class="review-notice error-text" role="alert">${esc(entry.error)}</p>` : data ? `<div class="review-meta">${esc(data.label)} / ${esc(data.branch)} / ${data.total} files / Snapshot ${date(data.observedAt)}</div>${data.filtersDisabled ? '<p class="fine-print">Custom Git clean filters are disabled during review. Filtered files may appear different from normal Git output.</p>' : ''}${data.truncated ? '<p class="review-notice">Showing the first 400 files. Use Branchline for the complete list.</p>' : ''}<div class="change-browser"><div class="changed-files" aria-label="Changed files">${data.files.length ? data.files.map(file => `<button class="changed-file ${entry.selected === file.path ? 'selected' : ''}" data-action="review-file" data-id="${session.id}" data-path="${esc(file.path)}"><span>${esc(file.status)}</span><strong>${esc(file.path)}</strong></button>`).join('') : '<p class="review-notice">No changes in this comparison.</p>'}</div><div class="diff-preview" data-key="diff:${session.id}:${esc(entry.selected || '')}">${entry.diffLoading ? '<p class="review-notice" role="status">Loading file preview...</p>' : entry.diffError ? `<p class="review-notice error-text" role="alert">${esc(entry.diffError)}</p>` : entry.diff ? `<div class="diff-heading">${esc(entry.diff.path)}${entry.diff.kind === 'untracked' ? ' / Untracked file contents' : ''}</div>${entry.diff.truncated ? '<p class="review-notice">Preview truncated at 256 KB.</p>' : ''}<pre class="diff-lines">${entry.diff.text.split('\n').map(line => `<span class="${entry.diff.kind !== 'diff' ? '' : line.startsWith('+') && !line.startsWith('+++') ? 'diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : ''}">${esc(line)}\n</span>`).join('')}</pre>` : '<p class="review-notice">Select a file to inspect its diff or untracked contents.</p>'}</div></div>` : '<p class="review-notice">Refresh changes to inspect this checkout.</p>'}</section>` : ''}
    ${canReview && result !== response ? `<section class="result-section"><h2>Response under review</h2><div class="result-response">${esc(result.text)}</div></section>` : ''}
    <section class="result-section"><h2>Latest response</h2>${response ? `<p class="fine-print">${date(response.at)} / ${response.role === 'handoff' ? 'Specialist handoff' : 'Agent response'}</p><div class="result-response">${esc(response.text)}</div>` : '<p class="fine-print">No response has been returned yet.</p>'}</section>
    <section class="result-section"><h2>Reported checks (${checks.length})</h2><p class="fine-print">These are checks reported by the agent, not independent verification by Relay.</p>${checks.map(check => `<article class="reported-check"><strong>${esc(check.text)}</strong><small>${date(check.at)}</small><pre>${esc(check.progress.evidence)}</pre>${check.sourceSessionId ? `<button class="text-button" data-action="results" data-id="${check.sourceSessionId}">View specialist result</button>` : ''}</article>`).join('')}</section>
    <section class="result-section"><h2>Images (${images.length})</h2>${images.length ? imageAttachments({ imageIds: images }) : '<p class="fine-print">No images published to this conversation yet.</p>'}</section></main>`;
}
function approvalView(approval, pendingCount = 1) {
  const fields = Object.entries(approval.schema?.properties || {}).map(([key, property]) => {
    const values = property.enum || property.oneOf?.map(option => option.const) || (property.type === 'boolean' ? [true, false] : null);
    const required = approval.schema.required?.includes(key) ? 'required' : '';
    return `<label>${esc(property.title || key)}${values ? `<select name="schema:${esc(key)}" ${required}><option value="">Choose…</option>${values.map((value, index) => `<option value="${esc(value)}">${esc(property.oneOf?.[index]?.title || property.enumNames?.[index] || value)}</option>`).join('')}</select>` : `<input name="schema:${esc(key)}" ${required} type="${['number', 'integer'].includes(property.type) ? 'number' : 'text'}">`}</label>`;
  }).join('');
  return `<form class="approval" id="approval-form" data-key="approval:${approval.id}" data-id="${approval.id}"><div class="eyebrow">NEEDS YOUR ATTENTION</div><h3>${esc(approval.title)}</h3>${pendingCount > 1 ? `<p>${pendingCount} requests waiting. Answer this one to see the next.</p>` : ''}${['Approve command', 'Approve file changes', 'Additional permissions for this turn'].includes(approval.title) ? '<p class="permission-explanation">This request is for command or file access. Allowing Relay tools covers delegation, status and images; it does not approve commands or file access.</p>' : ''}${approval.questions?.length ? approval.questions.map(question => `<label>${esc(question.question)}<input name="answer:${esc(question.id || question.question)}" required placeholder="Your answer" list="choices-${esc(question.id || question.header)}"><datalist id="choices-${esc(question.id || question.header)}">${(question.options || []).map(option => `<option value="${esc(option.label)}">${esc(option.description)}</option>`).join('')}</datalist></label>`).join('') : fields || approvalDetails(approval)}${approval.relayTool ? '<p class="fine-print">You can allow built-in Relay tools for this conversation: delegate tasks using your configured accounts, check results, and show images. Image requests still need separate approval before credits are spent. System permissions and other servers stay separate. You can revoke this in the conversation sidebar.</p>' : ''}<div class="button-row"><button type="button" class="subtle" data-action="deny" data-id="${approval.id}">Decline</button><button type="submit" class="primary">${approval.questions ? 'Send answer' : esc(approval.approveLabel || 'Approve once')}</button>${approval.exactCommand ? '<button type="submit" class="subtle" name="rememberCommand" value="true">Allow this exact command in this conversation</button>' : ''}${approval.relayTool ? '<button type="submit" class="primary" name="rememberRelayTools" value="true">Allow Relay tools for this conversation</button>' : ''}</div></form>`;
}
function usageView(account, compact = false) {
  const usage = account.usage;
  return `<div class="usage-windows">${usage?.windows?.length ? usage.windows.map(window => `<div class="usage-window"><div><span>${esc(window.label.replaceAll('_', ' '))}</span><strong>${window.percent == null ? 'Unknown' : `${Math.round(window.percent)}%`}</strong></div>${window.percent == null ? '' : `<progress max="100" value="${window.percent}" class="${window.percent >= 90 ? 'critical' : window.percent >= 70 ? 'warning' : ''}"></progress>`}<small>Resets ${date(window.resetsAt)}</small></div>`).join('') : `<div class="usage-empty">${account.status === 'connected' ? 'Usage is not available yet. Refresh to ask the provider.' : 'Sign in to see usage and reset times.'}</div>`}</div>
    ${account.rateLimitEvent?.status === 'rejected' ? `<p class="notice">Claude reported a usage limit. ${account.rateLimitEvent.resetsAt ? `Reset: ${date(account.rateLimitEvent.resetsAt)}.` : ''}</p>` : ''}
    ${usage?.extraUsage?.is_enabled ? '<p class="notice">Paid usage credits are enabled at Claude. Check your provider spend limit.</p>' : ''}
    ${usage?.resetCredits?.credits?.filter(credit => credit.status === 'available').map(credit => `<button class="reset-credit" data-action="reset" data-id="${account.id}" data-credit="${esc(credit.id)}">${icon('refresh', 15)} ${esc(credit.title || `${credit.resetType} reset`)}<small>${credit.expiresAt ? `Expires ${date(credit.expiresAt)}` : 'Provider reset credit'}</small></button>`).join('') || ''}
    ${account.resetPending ? `<button class="reset-credit" data-action="reset" data-id="${account.id}" data-credit="${esc(account.resetPending.creditId)}">Resolve pending reset</button>` : ''}
    <div class="usage-updated">${usage ? `Updated ${ago(usage.observedAt)}` : 'No usage snapshot'}${compact ? '' : ' · Europe/Amsterdam'}</div>`;
}
function relatedConversations(session, currentSessions, completed, layout) {
  if (!session) return '';
  const parent = currentSessions.find(item => item.id === session.parentId);
  const children = currentSessions.filter(item => item.parentId === session.id);
  const siblings = parent ? currentSessions.filter(item => item.parentId === parent.id && item.id !== session.id) : [];
  if (!parent && !children.length) return '';
  const group = (title, items) => items.length ? `<div class="related-group"><h3>${title}</h3><ul>${items.map(item => {
    const role = state.roles.find(role => role.id === item.roleId);
    const repo = item.repoId !== session.repoId && state.repos.find(repo => repo.id === item.repoId);
    return `<li data-key="related:${item.id}"><button type="button" class="related-row" data-action="select-session" data-id="${esc(item.id)}" title="${esc(item.title)}">
      <span class="session-initial ${esc(item.roleId)}" aria-hidden="true">${esc(role?.short)}</span>
      <span class="session-copy"><strong>${esc(item.title)}</strong><small>${[role?.name, repo?.name, item.archived ? 'Archived' : item.queue ? 'Queued' : completed.has(item.id) ? 'Completed' : statusNames[item.status] || item.status].filter(Boolean).map(esc).join(' · ')}</small></span>
    </button></li>`;
  }).join('')}</ul></div>` : '';
  const links = `${parent ? group('Parent conversation', [parent]) : ''}${group('Specialist sessions', children)}${group('Other specialists', siblings)}`;
  return layout === 'compact'
    ? `<details class="related-conversations related-compact" data-key="related-compact:${session.id}"><summary>Related conversations</summary>${links}</details>`
    : `<section class="inspector-section related-conversations" aria-label="Related conversations">${links}</section>`;
}
function inspector(session, pages, related) {
  const account = state.accounts.find(account => account.id === (session?.accountId || state.defaultAccountId));
  return `${related}${conversationPagination(session, pages, 'inspector')}<div class="inspector-section"><div class="section-label">ACTIVE ACCOUNT${account ? `<button class="icon-button" title="Refresh account usage" aria-label="Refresh account usage" data-action="refresh-account" data-id="${account.id}">${icon('refresh', 16)}</button>` : ''}</div>${account ? `<div class="active-account">${badge(account.provider)}<h3>${esc(account.name)}</h3><span>${esc(account.identity?.email || 'Not signed in')}</span></div>${usageView(account, true)}<a class="text-link" href="${state.settingsUrls[account.provider]}" target="_blank" rel="noreferrer">Open usage settings</a><p class="fine-print">Check that the browser is signed into this account. Available resets are controlled by the provider.</p>` : '<p class="muted">Connect an account to see its live allowance here.</p><button class="subtle" data-action="add-account">Connect account</button>'}</div>
    ${session ? `<div class="inspector-section"><div class="section-label">RELAY TOOL PERMISSIONS</div><p>${session.relayToolPermission?.version === 1 ? 'Relay tools allowed for this conversation.' : 'Ask before using Relay tools.'}</p><p class="fine-print">Delegation uses your configured AI accounts and their usage. Scope trust can authorize local edits and routine commands. Other requests still ask, except exact commands you explicitly remember. Image credit spending and other servers stay separate. Other conversations have their own setting.</p><button class="subtle" data-action="relay-tool-permission" data-id="${session.id}" data-allow="${session.relayToolPermission?.version === 1 ? 'false' : 'true'}">${session.relayToolPermission?.version === 1 ? 'Revoke permission' : 'Allow Relay tools for this conversation'}</button></div>` : ''}`;
}
function imagineCard() {
  const connection = state.imagine || { status: 'signed-out' };
  const signedIn = connection.status === 'connected';
  const signingIn = connection.status === 'signing-in';
  return `<section class="creative-connection"><div class="page-heading"><div><div class="eyebrow">CREATIVE TOOLS</div><h2>ImagineArt</h2><p>Generate images from Codex or Claude conversations using your ImagineArt credits.</p></div><span class="connection-status"><i class="dot ${esc(connection.status)}"></i>${esc(connection.status.replaceAll('-', ' '))}</span></div><div class="imagine-details"><div><strong>${connection.credits == null ? 'Credits unavailable' : `${esc(connection.credits)} credits`}</strong><p>${esc(connection.creditWorkspace || 'Sign in to check your workspace')}</p><small>Renewal date: not reported by the official client${connection.checkedAt ? ` · Checked ${date(connection.checkedAt)}` : ''}</small></div>${signedIn ? `<form id="imagine-workspace-form"><label>Workspace to bill<select name="workspaceId" required><option value="">Choose a workspace</option>${(connection.workspaces || []).map(workspace => `<option value="${esc(workspace.id)}" ${workspace.id === connection.workspaceId ? 'selected' : ''}>${esc(workspace.name)}</option>`).join('')}</select></label><button class="subtle" type="submit">Use workspace</button></form>` : ''}</div>${connection.error ? `<p class="error-text">${esc(connection.error)}</p>` : ''}${signingIn ? `<div class="login-notice">${connection.login?.url ? `<a href="${esc(connection.login.url)}" target="_blank" rel="noreferrer">Continue official ImagineArt sign-in</a>` : 'Preparing browser sign-in…'}<button class="text-button" data-action="imagine-cancel-login">Cancel sign-in</button></div>` : `<div class="account-actions"><button class="${signedIn ? 'subtle' : 'primary'}" data-action="imagine-${signedIn ? 'refresh' : 'login'}">${signedIn ? 'Refresh credits' : 'Sign in to ImagineArt'}</button>${signedIn ? '<button class="text-button" data-action="imagine-logout">Sign out</button>' : '<button class="text-button" data-action="imagine-refresh">Check connection</button>'}<a href="https://www.imagine.art" target="_blank" rel="noreferrer">Open ImagineArt</a></div>`}<p class="fine-print">Every image needs your approval before credits are spent. One shared creative connection; your coding accounts keep their own routing. Credit cost depends on the selected model. No automatic top-ups, account switching or paid fallback.</p></section>`;
}
function imageJobsView(session) {
  const jobs = (state.imageJobs || []).filter(job => job.sessionId === session.id || job.parentId === session.id);
  return jobs.filter(job => !['declined', 'complete'].includes(job.status)).map(job => `<article class="image-job"><div class="eyebrow">IMAGINEART · ${esc(job.status.replaceAll('-', ' '))}</div><h3>${job.status === 'approval' ? 'Approve one image' : 'Image request'}</h3><p class="image-prompt">${esc(job.prompt)}</p><p>${esc(job.workspaceName)} · ${esc(job.model || 'ImagineArt default model')} · ${esc(job.ratio)}</p>${job.status === 'approval' ? `<p class="fine-print">This spends ImagineArt credits at this model’s rate. An exact cost quote is not available. Approve only if you accept that charge.</p><div class="button-row"><button class="subtle" data-action="image-decline" data-id="${job.id}">Decline</button><button class="primary" data-action="image-approve" data-id="${job.id}">Approve & generate 1 image</button></div>` : `<p>${job.status === 'generating' ? 'Generating… The image will appear here when ready.' : job.status === 'saving' ? 'Saving the generated image…' : esc(job.error)}</p>${job.status === 'download-failed' ? `<button class="subtle" data-action="image-retry-download" data-id="${job.id}">Retry saving · no new generation</button>` : ''}`}</article>`).join('');
}
function accountsPage() {
  return `<main class="settings-page"><div class="page-heading"><div><div class="eyebrow">CONNECTIONS & CAPACITY</div><h1>Your accounts</h1><p>Separate sign-ins. Clear usage. You choose where the work goes.</p></div><button class="primary" data-action="add-account">${icon('plus', 17)} Add account</button></div>
    <div class="account-grid">${state.accounts.length ? state.accounts.map(account => `<article class="account-card"><div class="account-card-top">${badge(account.provider)}<span class="connection-status"><i class="dot ${account.status}"></i>${esc(account.status.replaceAll('-', ' '))}</span></div><h2>${esc(account.name)}</h2><p class="account-email">${esc(account.identity?.email || 'Sign in with the official provider client')}${account.identity?.planType ? ` · ${esc(account.identity.planType)}` : ''}</p>${account.id === state.defaultAccountId ? '<span class="default-label">DEFAULT ACCOUNT</span>' : `<button class="text-button" data-action="make-default" data-id="${account.id}">Set as default</button>`}${usageView(account)}
    ${account.error ? `<p class="error-text">${esc(account.error)}</p>` : ''}${account.login ? `<div class="login-notice">${account.login.url ? `<a href="${esc(account.login.url)}" target="_blank" rel="noreferrer">Continue official sign-in</a>` : esc(account.login.message)}<button class="text-button" data-action="cancel-login" data-id="${account.id}">Cancel sign-in</button></div>` : ''}
    <div class="account-actions"><button class="text-button" data-action="rename-account" data-id="${account.id}">Rename</button>${account.status === 'signing-in' ? '' : account.status === 'connected' ? `<button class="subtle" data-action="refresh-account" data-id="${account.id}">${icon('refresh', 15)} Refresh</button><button class="text-button" data-action="logout" data-id="${account.id}">Sign out</button>` : `<button class="primary" data-action="login" data-id="${account.id}">Sign in</button><button class="subtle" data-action="refresh-account" data-id="${account.id}">Check connection</button>`}<a href="${state.settingsUrls[account.provider]}" target="_blank" rel="noreferrer">Usage settings</a></div></article>`).join('') : '<div class="empty-card"><h2>Bring your own accounts.</h2><p>Add a Codex or Claude profile, then complete the provider’s official sign-in. Credentials stay with the provider client on this computer.</p><button class="primary" data-action="add-account">Add first account</button></div>'}</div>
    ${imagineCard()}<div class="settings-note">Usage is shared by sessions using the same provider account. Account profiles do not create extra allowance. Paid usage settings are managed by the provider; Relay never automatically switches accounts or billing modes. Browser settings may be signed into a different account.</div></main>`;
}
function projectsPage() {
  const groups = [...state.projects, { id: '', name: 'Ungrouped repositories' }];
  return `<main class="settings-page"><div class="page-heading"><div><div class="eyebrow">PROJECT PROFILES</div><h1>Your projects</h1><p>Keep related repositories together. Choose a project, then its website, assets or code repository.</p></div><button class="primary" data-action="add-project">${icon('plus', 17)} Add project</button></div><div class="project-list">${groups.map(project => {
    const repos = state.repos.filter(repo => (repo.projectId || '') === project.id);
    return `<article class="project-card"><div class="project-heading"><div><h2>${esc(project.name)}</h2><p>${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'}</p></div><div class="project-actions">${project.id ? `<button class="icon-button" title="Project trust" aria-label="Project trust" data-action="trust" data-scope="project" data-id="${project.id}">${icon('settings', 16)}</button><button class="text-button" data-action="edit-project" data-id="${project.id}">Rename</button>` : ''}<button class="subtle" data-action="select-project" data-id="${project.id}">Open project</button><button class="subtle" data-action="add-repo" data-project="${project.id}">Add repository</button></div></div>${repos.length ? repos.map(repo => `<div class="project-repo"><div><strong>${esc(repo.name)}</strong><small>${esc(repo.path)}</small></div><button class="icon-button" title="Repository trust" aria-label="Repository trust" data-action="trust" data-scope="repo" data-id="${repo.id}">${icon('settings', 16)}</button><button class="text-button" data-action="edit-repo" data-id="${repo.id}">Edit / move</button></div>`).join('') : '<p class="muted">No folders yet. Add a local folder or move one here using Edit / move.</p>'}</article>`;
  }).join('')}</div><p class="settings-note">Projects organize your local checkouts. Moving a repository between projects keeps its conversations, working folder and Git files intact. Accounts are shared; specialist teams can be customized per project.</p></main>`;
}
function rolesPage() {
  const scope = teamScope ?? projectId;
  return `<main class="settings-page"><div class="page-heading"><div><div class="eyebrow">YOUR TEAM</div><h1>Specialist routing</h1><p>Set the default team or customize accounts, models and instructions for one project.</p></div></div><label class="team-scope">Team settings<select id="team-scope"><option value="" ${!scope ? 'selected' : ''}>Default team (all projects)</option>${state.projects.map(project => `<option value="${project.id}" ${scope === project.id ? 'selected' : ''}>${esc(project.name)}</option>`).join('')}</select></label><div class="roles-grid">${roleList(scope).map(role => {
    const account = state.accounts.find(account => account.id === role.accountId);
    return `<article class="role-card"><span class="large-initial ${role.id}">${role.short}</span><div><h2>${esc(role.name)}</h2><small>${scope ? role.projectOverride ? 'Customized for this project' : 'Inherited from default team' : 'Default team'}</small><p>${esc(role.instructions)}</p><div class="role-routing">${account ? `${badge(account.provider)} <strong>${esc(account.name)}</strong>` : '<span>Uses your default account</span>'}<span>${esc(role.model || 'Provider default model')}</span></div></div><div class="role-controls"><button class="subtle" data-action="edit-role" data-id="${role.id}" data-project="${scope}">Configure</button>${scope && role.projectOverride ? `<button class="text-button" data-action="inherit-role" data-id="${role.id}" data-project="${scope}">Use default team</button>` : ''}</div></article>`;
  }).join('')}</div><div class="settings-note">Changes apply to new conversations and newly assigned tasks. Existing conversations keep their account, model and instructions.</div></main>`;
}
function marked(text, query) {
  if (!query) return esc(text);
  text = String(text ?? '');
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  return at < 0 ? esc(text) : `${esc(text.slice(0, at))}<mark>${esc(text.slice(at, at + query.length))}</mark>${esc(text.slice(at + query.length))}`;
}
function historyPage() {
  const query = historyQuery.trim();
  const repos = historyScope === 'all' ? [...state.repos, standaloneRepo] : projectRepos();
  if (!repos.some(repo => repo.id === historyRepo)) historyRepo = '';
  const matches = state.sessions.filter(session => repos.some(repo => repo.id === session.repoId) && (!historyRepo || session.repoId === historyRepo) && (!historyRole || session.roleId === historyRole) && (historyArchive === 'all' || Boolean(session.archived) === (historyArchive === 'archived'))).map(session => {
    const message = query ? session.messages.find(item => historyText(item).toLowerCase().includes(query.toLowerCase())) : [...session.messages].reverse().find(item => ['user', 'assistant', 'handoff'].includes(item.role) && item.text);
    if (query && !session.title.toLowerCase().includes(query.toLowerCase()) && !message) return null;
    const text = message ? historyText(message) : '';
    const at = query ? Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()) - 90) : 0;
    return { session, message, snippet: (at ? '...' : '') + text.slice(at, at + 320) + (text.length > at + 320 ? '...' : '') };
  }).filter(Boolean).sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt));
  return `<main class="settings-page history-page"><div class="page-heading"><div><div class="eyebrow">CONVERSATION LIBRARY</div><h1>History</h1><p>Search saved titles, messages and reported evidence. Everything stays on this computer.</p></div></div><label class="history-search">Search conversations<input id="history-search" type="search" value="${esc(historyQuery)}" maxlength="300" placeholder="A task, decision or phrase..."></label><div class="board-filters"><label>Scope<select id="history-scope"><option value="project" ${historyScope === 'project' ? 'selected' : ''}>Selected project</option><option value="all" ${historyScope === 'all' ? 'selected' : ''}>All projects</option></select></label><label>Repository<select id="history-repo"><option value="">All repositories</option>${repos.map(repo => `<option value="${repo.id}" ${historyRepo === repo.id ? 'selected' : ''}>${esc(repo.name)}</option>`).join('')}</select></label><label>Specialist<select id="history-role"><option value="">All specialists</option>${state.roles.map(role => `<option value="${role.id}" ${historyRole === role.id ? 'selected' : ''}>${esc(role.name)}</option>`).join('')}</select></label><label>Show<select id="history-archive"><option value="active" ${historyArchive === 'active' ? 'selected' : ''}>Unarchived</option><option value="archived" ${historyArchive === 'archived' ? 'selected' : ''}>Archived</option><option value="all" ${historyArchive === 'all' ? 'selected' : ''}>All conversations</option></select></label></div><p class="history-count" aria-live="polite">${matches.length} conversation${matches.length === 1 ? '' : 's'} found${matches.length > historyLimit ? ` / showing ${historyLimit}` : ''}</p><div class="history-results">${matches.slice(0, historyLimit).map(({ session, message, snippet }) => {
    const repo = state.repos.find(repo => repo.id === session.repoId);
    const project = state.projects.find(project => project.id === repo?.projectId);
    const account = state.accounts.find(account => account.id === session.accountId);
    return `<article class="history-card" data-key="history:${session.id}"><div><span class="history-location">${esc(session.standalone ? 'Standalone chat' : project?.name || 'Ungrouped')} / ${esc(repo?.name)} ${session.archived ? '/ Archived' : ''} ${session.pinned ? '/ Pinned' : ''}</span><button class="task-title" data-action="open-history" data-id="${session.id}" data-message="${esc(message?.id || '')}">${marked(session.title, query)}</button><small>${esc(state.roles.find(role => role.id === session.roleId)?.name)} / ${esc(account?.name || session.accountLabel)} / ${date(session.updatedAt)}</small>${snippet ? `<p class="history-snippet">${marked(snippet, query)}</p>` : '<p class="history-snippet">No saved message yet.</p>'}</div><div class="history-actions"><button class="subtle" data-action="open-history" data-id="${session.id}" data-message="${esc(message?.id || '')}">${query && message ? 'Open matching message' : 'Open conversation'}</button><button class="text-button" data-action="archive-session" data-id="${session.id}" data-archived="${!session.archived}">${session.archived ? 'Restore' : 'Archive'}</button></div></article>`;
  }).join('') || '<div class="empty-card"><h2>No conversations found.</h2><p>Try a shorter phrase, another project or include archived conversations.</p></div>'}</div>${matches.length > historyLimit ? '<button class="subtle history-more" data-action="history-more">Show 50 more</button>' : ''}</main>`;
}
function templatesPage() {
  const templates = state.templates.filter(item => !item.projectId || item.projectId === projectId);
  return `<main class="settings-page templates-page"><div class="page-heading"><div><div class="eyebrow">REPEATABLE WORK</div><h1>Task templates</h1><p>Saved briefs for this project and reusable templates for every project.</p></div><button class="primary" data-action="new-template">${icon('plus', 16)} New template</button></div><div class="template-grid">${templates.map(template => {
    const repo = state.repos.find(repo => repo.id === template.repoId);
    const invalidRepo = template.repoId && (!repo || repo.projectId !== template.projectId);
    return `<article class="template-card" data-key="template:${template.id}"><span class="eyebrow">${template.projectId ? esc(state.projects.find(project => project.id === template.projectId)?.name) : 'ALL PROJECTS'}</span><h2>${esc(template.name)}</h2><p>${esc(template.brief)}</p><small>${esc(state.roles.find(role => role.id === template.roleId)?.name)} / ${esc(repo?.name || 'Selected repository')} / ${template.worktree ? 'New isolated worktree' : 'Shared checkout'}</small>${invalidRepo ? '<p class="error-text">The saved repository moved projects. Edit this template to choose a repository.</p>' : ''}<div class="template-actions"><button class="primary" data-action="use-template" data-id="${template.id}" ${invalidRepo ? 'disabled' : ''}>Use template</button><button class="subtle" data-action="edit-template" data-id="${template.id}">Edit</button><button class="text-button" data-action="delete-template" data-id="${template.id}">Delete</button></div></article>`;
  }).join('') || '<div class="empty-card"><h2>Save a brief you use often.</h2><p>Create a template here, or choose More / Save task as template in a conversation.</p></div>'}</div><p class="settings-note">Templates use current specialist routing. Review account, model, repository and brief before creating a conversation. Nothing is sent automatically.</p></main>`;
}
function templateRepoOptions(scope, selected = '') {
  return '<option value="">Use selected repository</option>' + (scope ? state.repos.filter(repo => repo.projectId === scope) : []).map(repo => `<option value="${repo.id}" ${repo.id === selected ? 'selected' : ''}>${esc(repo.name)}</option>`).join('');
}
function editTemplate(id = '', fromSession = null) {
  const template = state.templates.find(item => item.id === id);
  const scope = template?.projectId ?? (fromSession ? state.repos.find(repo => repo.id === fromSession.repoId)?.projectId || '' : projectId);
  const brief = template?.brief ?? (fromSession ? drafts.get(fromSession.id) || fromSession.queue?.text || fromSession.messages.find(message => message.role === 'user')?.text || '' : 'Goal:\n\nScope:\n\nDone when:\n\nEvidence to report:');
  const roleId = template?.roleId || fromSession?.roleId || 'engineering';
  modal(template ? 'Edit task template' : 'Save task template', `<input type="hidden" name="id" value="${id}"><label>Template name<input name="name" required maxlength="100" value="${esc(template?.name || fromSession?.title?.slice(0, 100) || '')}"></label><label>Available in<select name="projectId" id="template-project"><option value="" ${!scope ? 'selected' : ''}>All projects</option>${state.projects.map(project => `<option value="${project.id}" ${scope === project.id ? 'selected' : ''}>${esc(project.name)}</option>`).join('')}</select></label><div class="form-columns"><label>Repository<select name="repoId" id="template-repo">${templateRepoOptions(scope, template?.repoId || (scope ? fromSession?.repoId : '') || '')}</select></label><label>Specialist<select name="roleId">${state.roles.map(role => `<option value="${role.id}" ${role.id === roleId ? 'selected' : ''}>${esc(role.name)}</option>`).join('')}</select></label></div><label>Conversation title<input name="title" maxlength="160" value="${esc(template?.title || fromSession?.title || '')}" placeholder="Defaults to the template name"></label><label>Task brief<textarea name="brief" rows="9" required maxlength="30000">${esc(brief)}</textarea></label><label class="checkbox-label"><input type="checkbox" name="worktree" ${(template ? template.worktree : Boolean(fromSession?.branch) || !fromSession) ? 'checked' : ''}> Create a new isolated worktree</label><p class="field-hint">Account and model come from the project's current specialist settings. Applying this template opens an editable draft; it does not start work.</p>${buttons('Save template')}`, 'template-form');
}

function modal(title, content, formId) {
  $('#modal').classList.remove('image-viewer');
  $('#modal').innerHTML = `<form id="${formId}"><div class="modal-heading"><h2>${title}</h2><button type="button" class="icon-button" aria-label="Close dialog" data-action="close-modal">${icon('close')}</button></div>${content}<p class="modal-error" role="alert"></p></form>`;
  $('#modal').showModal();
}
function buttons(label) { return `<div class="modal-actions"><button type="button" class="subtle" data-action="close-modal">Cancel</button><button type="submit" class="primary">${label}</button></div>`; }
function newStandalone(roleId = 'pm') {
  if (!state.accounts.length) return addAccount();
  const role = roleList('').find(item => item.id === roleId) || state.roles[0];
  const accountId = role.requiresAccount ? '' : role.accountId || state.defaultAccountId;
  modal('New standalone chat', `<input type="hidden" name="standalone" value="true"><p class="modal-description">Chat without selecting a repository. Relay gives this conversation its own working folder for files and images. Repository trust and Git tasks do not apply.</p><label>Title<input name="title" maxlength="160" placeholder="${esc(role.name)}"></label><div class="form-columns"><label>Specialist<select name="roleId" id="task-role">${state.roles.map(item => `<option value="${item.id}" ${item.id === role.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label><label>Account<select name="accountId" id="task-account" required>${options(state.accounts, accountId)}</select></label></div><label>Model<input name="model" id="task-model" list="model-options" value="${esc(role.accountId === accountId ? role.model || '' : '')}" placeholder="Provider default"><datalist id="model-options"></datalist></label><label>Message <span class="optional">optional</span><textarea name="brief" rows="4" maxlength="30000"></textarea></label>${buttons('Create chat')}`, 'session-form');
  modelOptions(accountId);
}
function trustDialog(scope, id) {
  const target = state[scope === 'project' ? 'projects' : 'repos'].find(item => item.id === id);
  const trusted = target.trust?.version === 1;
  const repos = scope === 'project' ? state.repos.filter(repo => repo.projectId === id) : [target];
  modal(`${trusted ? target.trust.mode === 'all' ? 'Manage Trust All' : 'Manage trust' : 'Trust this ' + (scope === 'project' ? 'project' : 'repository')}`, `<p class="modal-description"><strong>${esc(target.name)}</strong></p><p>${scope === 'project' ? 'Applies to its registered repositories, including repositories you add to this project later.' : 'Applies to this checkout and its Relay-created worktrees.'} Each conversation keeps its own selected working folder.</p><ul>${repos.map(repo => `<li>${esc(repo.name)}<br><small>${esc(repo.path)}</small></li>`).join('') || '<li>No repositories registered yet.</li>'}</ul><p>Codex can edit and run local development commands inside its workspace sandbox. Outside access and network escalation can still ask.</p><p>Claude can edit files in the checkout and run common test, build and lint scripts. On native Windows those scripts run as your Windows user and are not OS-sandboxed; trust only projects whose scripts you accept. Other commands still ask.</p><p><strong>Trust All</strong> lets agents run arbitrary commands and use the files and network available to your Windows account. It applies to every eligible conversation and specialist in this scope. Actual questions and paid image generation still need your response.</p><p>Changing trust stops affected active turns. Continue the conversation when ready.</p>${scope === 'repo' && state.projects.find(project => project.id === target.projectId)?.trust ? '<p class="field-hint">This repository also inherits project trust. Revoke project trust to remove that grant.</p>' : ''}<input type="hidden" name="scope" value="${scope}"><input type="hidden" name="id" value="${id}"><input type="hidden" name="allow" value="${!trusted}"><div class="modal-actions"><button type="button" class="subtle" data-action="close-modal">Cancel</button><button type="submit" class="subtle">${trusted ? 'Revoke trust' : 'Trust ' + (scope === 'project' ? 'project' : 'repository')}</button>${target.trust?.mode === 'all' ? '<button type="submit" class="subtle" name="scopedTrust">Use scoped trust</button>' : '<button type="submit" class="primary" name="trustAll">Trust All</button>'}</div>`, 'trust-form');
}
function newSession(roleId = 'pm', parentId = '', template = null) {
  if (!state.accounts.length) return addAccount();
  if (!parentId && !template && (projectId === standaloneScope || !state.repos.length)) return newStandalone(roleId);
  if (!repoId) return addRepo();
  if (template?.projectId && template.projectId !== projectId) throw new Error("Select this template's project first.");
  if (template?.repoId && !projectRepos().some(repo => repo.id === template.repoId)) throw new Error('The saved repository moved projects. Edit the template before using it.');
  const role = roleList().find(role => role.id === roleId) || roleList()[0];
  const parent = state.sessions.find(item => item.id === parentId);
  const homeRepo = state.repos.find(item => item.id === (parent?.repoId || template?.repoId || repoId));
  const choices = parent ? state.repos.filter(item => item.id === homeRepo.id || (parent.roleId === 'pm' && homeRepo.projectId && item.projectId === homeRepo.projectId)) : projectRepos();
  const accountId = role.requiresAccount ? '' : role.accountId || (role.preferredProvider ? state.accounts.find(a => a.provider === role.preferredProvider)?.id : null) || state.defaultAccountId;
  modal(parentId ? 'Assign a specialist task' : 'New conversation', `<input type="hidden" name="templateId" value="${template?.id || ''}">${template ? `<p class="field-hint">Template: ${esc(template.name)}. Review the brief and current specialist routing before creating the conversation.</p>` : ''}<input type="hidden" name="parentId" value="${parentId}"><label>Repository<select name="repoId" id="task-repo">${choices.map(item => `<option value="${item.id}" ${item.id === homeRepo.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>${parent ? '<p class="field-hint">The task stays linked to this control tower and uses the selected repository and its instructions.</p>' : ''}<label>Title<input name="title" value="${esc(template?.title || '')}" placeholder="${esc(role.name)}" maxlength="160"></label><div class="form-columns"><label>Specialist<select name="roleId" id="task-role">${state.roles.map(item => `<option value="${item.id}" ${role.id === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label><label>Account<select name="accountId" id="task-account" required>${options(state.accounts, accountId)}</select></label></div><label>Model<input name="model" id="task-model" list="model-options" placeholder="Provider default" value="${esc(role.accountId === accountId ? role.model : '')}"><datalist id="model-options"></datalist></label><label>Task brief <span class="optional">optional</span><textarea name="brief" rows="4" maxlength="30000" placeholder="Goal, scope, done when…">${esc(template?.brief || '')}</textarea></label><label class="checkbox-label"><input type="checkbox" name="worktree" data-preference="${template ? Boolean(template.worktree) : parent ? 'true' : 'auto'}"> Use a separate Git worktree</label><p class="field-hint" id="task-worktree-note"></p>${buttons(parentId ? 'Create task' : 'Create conversation')}`, 'session-form');
  updateTaskWorktree(homeRepo.id);
  modelOptions(accountId);
}
function updateTaskWorktree(id) {
  const repo = state.repos.find(item => item.id === id);
  const worktree = $('#session-form [name=worktree]');
  const sharedConversation = state.sessions.some(session => session.repoId === id && !session.archived && !session.contextSuccessorId && !session.branch);
  worktree.disabled = repo?.git === false;
  worktree.checked = !worktree.disabled && (worktree.dataset.preference === 'auto' ? sharedConversation : worktree.dataset.preference === 'true');
  $('#task-worktree-note').textContent = worktree.disabled
    ? 'Conversations share this folder and take turns. Separate worktrees require Git.'
    : 'A separate worktree can run in parallel. It starts from the latest commit and leaves uncommitted changes in the original folder.';
}
function modelOptions(accountId) {
  const account = state.accounts.find(account => account.id === accountId);
  if ($('#model-options')) $('#model-options').innerHTML = (account?.models || []).map(model => `<option value="${esc(model.value)}">${esc(model.label)}</option>`).join('');
}
function addAccount() {
  modal('Add an account', `<p class="modal-description">Create a private profile, then sign in through the official provider. Your existing app logins stay separate.</p><label>Provider<select name="provider"><option value="codex">Codex · ChatGPT subscription</option><option value="claude">Claude · Claude Code subscription</option></select></label><label>Profile name<input name="name" required maxlength="80" placeholder="e.g. Codex personal or Claude work"></label>${buttons('Create account profile')}`, 'account-form');
}
function editProject(id = '') {
  const project = state.projects.find(item => item.id === id);
  modal(project ? 'Rename project' : 'Add project', `<input type="hidden" name="id" value="${id}"><p class="modal-description">Group related repositories under one project profile.</p><label>Project name<input name="name" required maxlength="100" placeholder="e.g. TAOM" value="${esc(project?.name || '')}"></label>${buttons(project ? 'Save project' : 'Create project')}`, 'project-form');
}
function addRepo(selectedProject = projectId) {
  modal('Add a folder', `<p class="modal-description">Choose an existing folder to use for conversations and specialist tasks. Git is optional.</p><label>Project<select name="projectId">${projectOptions(selectedProject)}</select></label><label>Workspace folder<div class="folder-picker"><input name="path" required placeholder="R:\\YourProject" spellcheck="false">${window.controlRoomDesktop ? '<button type="button" class="subtle" data-action="browse-repo">Browse…</button>' : ''}</div></label><label>Display name <span class="optional">optional</span><input name="name" maxlength="100" placeholder="e.g. Website, Assets or Code"></label>${buttons('Add repository')}`, 'repo-form');
}
async function action(button) {
  const { action: command, id, role, parent, credit } = button.dataset;
  if (command === 'queue-edit' || command === 'followup-edit') {
    const session = state.sessions.find(item => item.id === id);
    const pending = command === 'queue-edit' ? session?.queue : session?.followups?.find(item => item.id === button.dataset.message);
    if (!pending || pending.id !== button.dataset.message) throw new Error('This queued message has already been sent or removed.');
    modal('Edit queued message', `<label>Message<textarea name="text" rows="7" maxlength="60000" ${pending.imageIds?.length ? '' : 'required'}>${esc(pending.text)}</textarea></label>${buttons('Save changes')}`, 'queued-message-form');
    const form = $('#queued-message-form');
    Object.assign(form.dataset, { sessionId: id, messageId: pending.id, command });
    form.elements.text.focus();
    return;
  }
  if (command === 'chat-search-open') return openChatSearch();
  if (command === 'chat-search-close') return closeChatSearch();
  if (command === 'chat-search-next' || command === 'chat-search-previous') return moveChatMatch(command === 'chat-search-next' ? 1 : -1);
  if (command === 'install-update') return window.controlRoomDesktop.installUpdate();
  if (command === 'pick-draft-images') return $('#composer-image')?.click();
  if (command === 'history-more') { historyLimit += 50; return render(); }
  if (command === 'new-template') return editTemplate();
  if (command === 'edit-template') return editTemplate(id);
  if (command === 'save-template') return editTemplate('', state.sessions.find(session => session.id === id));
  if (command === 'use-template') { const template = state.templates.find(item => item.id === id); return newSession(template.roleId, '', template); }
  if (command === 'open-history') {
    const session = state.sessions.find(item => item.id === id);
    sessionId = id; repoId = session.repoId; projectId = sessionProject(repoId); page = 'workspace'; revealSession(session); rememberSelection(); render();
    const target = [...document.querySelectorAll('#messages [data-key]')].find(node => node.dataset.key === 'message:' + button.dataset.message);
    if (target) { const evidence = target.querySelector('.progress-evidence'); if (evidence && historyQuery.trim() && evidence.textContent.toLowerCase().includes(historyQuery.trim().toLowerCase())) evidence.open = true; target.scrollIntoView?.({ block: 'center', behavior: 'instant' }); target.classList.add('search-hit'); if ($('#messages')) $('#messages').followLatest = false; }
    return;
  }
  if (command === 'rename-account' || command === 'rename-session') {
    const isAccount = command === 'rename-account';
    const item = (isAccount ? state.accounts : state.sessions).find(item => item.id === id);
    modal(isAccount ? 'Rename account' : 'Rename conversation', `<input type="hidden" name="id" value="${id}"><label>${isAccount ? 'Account name' : 'Conversation name'}<input name="${isAccount ? 'name' : 'title'}" required maxlength="${isAccount ? 80 : 160}" value="${esc(isAccount ? item.name : item.title)}"></label>${buttons('Save name')}`, isAccount ? 'rename-account-form' : 'rename-session-form'); return;
  }
  if (command === 'account-handoff') {
    const session = state.sessions.find(item => item.id === id);
    modal('Continue with another account', `<input type="hidden" name="id" value="${id}"><p class="modal-description">Creates a new conversation in the same working folder. Review the copied context and send it yourself to start. Any queued message in the original conversation will be cancelled.</p><label>New conversation name<input name="title" required maxlength="160" value="${esc((session.title + ' - handoff').slice(0,160))}"></label><label>Account<select name="accountId" id="task-account" required>${options(state.accounts.filter(account => account.id !== session.accountId))}</select></label><label>Model<input name="model" id="task-model" list="model-options" placeholder="Provider default"><datalist id="model-options"></datalist></label>${buttons('Create handoff draft')}`, 'account-handoff-form'); return;
  }
  if (command === 'permissions') return permissionsDialog(id);
  if (command === 'trust') return trustDialog(button.dataset.scope, id);
  if (command === 'new-standalone') return newStandalone();
  if (command === 'results') { sessionId = id; repoId = state.sessions.find(s => s.id === id).repoId; projectId = sessionProject(repoId); page = 'results'; rememberSelection(); render(); if (!reviews.has(id)) await loadChanges(id); return; }
  if (command === 'refresh-changes') return loadChanges(id, reviews.get(id)?.mode);
  if (command === 'review-file') return loadDiff(id, button.dataset.path);
  if (command === 'close-modal') return $('#modal').close();
  if (command === 'view-image') return viewImage(id);
  if (command === 'image-zoom') { const actual = $('.image-stage').classList.toggle('actual-size'); button.textContent = actual ? 'Fit to window' : 'Actual size'; return; }
  if (command === 'page') { page = button.dataset.page; localStorage.setItem('cr-page', page); return render(); }
  if (command === 'add-account') return addAccount();
  if (command === 'add-project') return editProject();
  if (command === 'edit-project') return editProject(id);
  if (command === 'select-project') return selectProject(id);
  if (command === 'add-repo') return addRepo(button.dataset.project ?? projectId);
  if (command === 'browse-repo') { const folder = await window.controlRoomDesktop.pickRepository(); if (folder && $('#repo-form [name="path"]')) $('#repo-form [name="path"]').value = folder; return; }
  if (command === 'edit-repo') {
    const repo = state.repos.find(item => item.id === id);
    modal('Edit repository', `<input type="hidden" name="id" value="${id}"><p class="modal-description">${esc(repo.path)}</p><label>Display name<input name="name" required maxlength="100" value="${esc(repo.name)}"></label><label>Project<select name="projectId">${projectOptions(repo.projectId || '')}</select></label><p class="field-hint">Your conversations stay with this repository. Its folder and Git files are unchanged.</p>${buttons('Save repository')}`, 'edit-repo-form'); return;
  }
  if (command === 'new-session') return newSession(role || (parent ? 'engineering' : 'pm'), parent);
  if (command === 'clear-specialist-filter') { localStorage.removeItem(`cr-specialist-filter:${repoId}`); return render(); }
  if (command === 'conversation-page') return openConversationPage(id);
  if (command === 'select-session') return openConversationPage(id);
  if (command === 'edit-role') {
    const role = roleList(button.dataset.project || '').find(role => role.id === id);
    modal(`Configure ${esc(role.name)}`, `<input type="hidden" name="projectId" value="${esc(button.dataset.project || '')}"><input type="hidden" name="id" value="${id}"><label>Default account<select name="accountId" id="task-account">${options(state.accounts, role.accountId, 'Use app default')}</select></label><label>Model<input name="model" id="task-model" list="model-options" value="${esc(role.model)}" placeholder="Provider default"><datalist id="model-options"></datalist></label><label>Responsibilities & instructions<textarea name="instructions" rows="7" required maxlength="6000">${esc(role.instructions)}</textarea></label>${buttons('Save specialist')}`, 'role-form'); modelOptions(role.accountId); return;
  }
  if (command === 'delete-account') {
    const account = state.accounts.find(account => account.id === id);
    modal('Delete account profile', `<input type="hidden" name="id" value="${id}"><p class="modal-description">Remove <strong>${esc(account.name)}</strong> and its local provider data from this computer? Your actual ${providerName(account.provider)} account is not deleted. Relay conversation history stays readable, but those sessions cannot resume. Specialists using this profile will need a new account selected.</p><label>Type “${esc(account.name)}” to confirm<input name="confirmation" required autocomplete="off"></label>${buttons('Delete profile')}`, 'delete-account-form'); return;
  }
  if (command === 'reset') {
    const account = state.accounts.find(account => account.id === id);
    const reset = account.usage?.resetCredits?.credits?.find(item => item.id === credit);
    modal(account.resetPending ? 'Resolve pending reset' : 'Use a reset credit', `<input type="hidden" name="id" value="${id}"><input type="hidden" name="creditId" value="${esc(credit)}"><p class="modal-description">${esc(reset?.description || 'This asks Codex to redeem the selected reset credit. The provider determines which limits it resets. A used credit cannot be undone.')} ${account.resetPending ? 'This retries the same recorded request, using the same idempotency key.' : ''}</p><p><strong>${esc(account.name)}</strong><br>${esc(account.identity?.email)}</p><label>Type “${esc(account.name)}” to confirm<input name="confirmation" required autocomplete="off"></label>${buttons(account.resetPending ? 'Resolve same reset' : 'Use this reset')}`, 'reset-form'); return;
  }
  button.disabled = true;
  try {
    if (command.startsWith('imagine-')) {
      const operation = command.slice(8);
      if (operation === 'logout' && !confirm('Sign out of ImagineArt? Pending image approvals will be declined.')) return;
      await request(`imagine/${operation}`, {});
    }
    if (command === 'image-approve' || command === 'image-decline') await request('imagine/decide', { jobId: id, allow: command === 'image-approve' });
    if (command === 'image-retry-download') await request('imagine/retry-download', { jobId: id });
    if (command === 'login') { await request(`accounts/${id}/login`, {}); toast('Complete the official sign-in, then refresh the connection.'); }
    if (command === 'refresh-account') { await request(`accounts/${id}/refresh`, {}); toast('Connection and usage refreshed.'); }
    if (command === 'cancel-login') await request(`accounts/${id}/cancel-login`, {});
    if (command === 'logout') { if (!confirm('Sign out this account profile? Its saved conversations will remain.')) return; await request(`accounts/${id}/logout`, {}); }
    if (command === 'inherit-role') await request('roles', { id, projectId: button.dataset.project, inherit: true });
    if (command === 'remove-draft-image') {
      const images = draftImages.get(sessionId) || [];
      if (composerRequests.has(sessionId)) return;
      draftImages.set(sessionId, images.filter((_, index) => index !== Number(button.dataset.index)));
      render();
      return;
    }
    if (['followup-steer', 'followup-remove'].includes(command)) {
      const result = await request(`sessions/${id}/${command}`, { messageId: button.dataset.message });
      if (result.waitingForFolder) toast('Queued for the Control tower when the shared folder is free.');
    }
    if (['queue-pause', 'queue-resume', 'queue-cancel'].includes(command)) {
      const queuedText = state.sessions.find(session => session.id === id)?.queue?.text;
      await request(`sessions/${id}/${command}`, {});
      if (command === 'queue-cancel' && queuedText) drafts.set(id, queuedText);
    }
    if (command === 'review-result') {
      const { decision, message: messageId } = button.dataset;
      await request(`sessions/${id}/review-result`, { messageId, decision });
      if (decision === 'changes-requested') {
        openConversation(id);
        document.querySelector('#composer')?.focus();
        toast('Changes requested. Send your feedback in the conversation.');
      } else toast('Result approved.');
    }
    if (command === 'archive-session') {
      await request(`sessions/${id}/archive`, { archived: button.dataset.archived === 'true' });
      toast(button.dataset.archived === 'true' ? 'Archived. Find it in History / Archived.' : 'Conversation restored.');
    }
    if (command === 'delete-template') {
      if (!confirm('Delete this saved template? Conversations already created from it will stay.')) return;
      await request(`templates/${id}/delete`, {}); toast('Template deleted.');
    }
    if (command === 'make-default') await request('default-account', { accountId: id });
    if (command === 'revoke-command') await request(`sessions/${id}/revoke-command`, { permissionId: button.dataset.permission });
    if (command === 'stop') await request(`sessions/${id}/stop`, {});
    if (command === 'handoff') { await request(`sessions/${id}/handoff`, {}); toast('Result delivered to the parent conversation.'); }
    if (command === 'branchline') await request(`sessions/${id}/branchline`, {});
    if (command === 'relay-tool-permission') await request(`sessions/${id}/relay-tool-permission`, { allow: button.dataset.allow === 'true' });
    if (command === 'pin-session') await request(`sessions/${id}/pin`, { pinned: button.dataset.pinned === 'true' });
    if (command === 'deny') await request('approvals', { id, allow: false });
    await refresh();
    if (['revoke-command', 'relay-tool-permission'].includes(command) && $('#modal').open && $('#permission-settings')) permissionsDialog(id);
  } finally { button.disabled = false; }
}
function openConversationPage(id) {
  const current = state.sessions.find(item => item.id === sessionId);
  if (current?.contextSuccessorId && id === conversationPages(current).at(-1).id) moveDraft(current.id, id);
  openConversation(id);
}
function openConversation(id) {
  const session = state.sessions.find(item => item.id === id);
  sessionId = id;
  repoId = session.repoId;
  projectId = sessionProject(repoId);
  page = 'workspace';
  revealSession(session);
  rememberSelection();
  render();
}
document.addEventListener('click', event => {
  for (const menu of document.querySelectorAll('.conversation-menu[open]')) if (!menu.contains(event.target) || event.target.closest('button')) menu.open = false;
  const button = event.target.closest('[data-action]');
  if (button) { event.preventDefault(); action(button).catch(error => toast(error.message)); }
});
document.addEventListener('error', event => {
  const image = event.target;
  if (image.tagName === 'IMG' && image.closest('.message-image, .image-stage')) {
    image.hidden = true;
    const notice = image.parentElement.querySelector('.image-error');
    if (notice) notice.hidden = false;
  }
}, true);
document.addEventListener('change', event => {
  if (event.target.id === 'composer-image') {
    const files = Array.from(event.target.files);
    event.target.value = '';
    addDraftAttachments(files);
    return;
  }
  if (event.target.id === 'template-project') { $('#template-repo').innerHTML = templateRepoOptions(event.target.value); return; }
  if (event.target.id.startsWith('history-') && event.target.tagName === 'SELECT') {
    if (event.target.id === 'history-scope') { historyScope = event.target.value; historyRepo = ''; }
    if (event.target.id === 'history-repo') historyRepo = event.target.value;
    if (event.target.id === 'history-role') historyRole = event.target.value;
    if (event.target.id === 'history-archive') historyArchive = event.target.value;
    historyLimit = 50; render(); return;
  }
  if (event.target.id === 'team-scope') { teamScope = event.target.value; render(); return; }
  if (event.target.id === 'review-mode') { loadChanges(sessionId, event.target.value); return; }
  if (event.target.id === 'board-repo') { boardRepo = event.target.value; render(); }
  if (event.target.id === 'board-role') { boardRole = event.target.value; render(); }
  if (event.target.id === 'specialist-filter') { localStorage.setItem(`cr-specialist-filter:${repoId}`, event.target.value); render(); }
  if (event.target.id === 'project-select') selectProject(event.target.value);
  if (event.target.id === 'repo-select') { repoId = event.target.value; sessionId = rememberedConversation(); page = 'workspace'; rememberSelection(); render(); }
  if (event.target.id === 'task-repo') updateTaskWorktree(event.target.value);
  if (event.target.matches('#session-form [name=worktree]')) event.target.dataset.preference = String(event.target.checked);
  if (event.target.id === 'task-account') { $('#task-model').value = ''; modelOptions(event.target.value); }
  if (event.target.id === 'task-role') {
    const role = roleList($('#session-form [name=standalone]') ? '' : projectId).find(role => role.id === event.target.value);
    const accountId = role.requiresAccount ? '' : role.accountId || state.accounts.find(a => a.provider === role.preferredProvider)?.id || state.defaultAccountId;
    $('#task-account').value = accountId; $('#task-model').value = role.model || ''; modelOptions(accountId);
  }
});
document.addEventListener('input', event => {
  if (event.target.id === 'composer') drafts.set(sessionId, event.target.value);
  if (event.target.id === 'chat-search-input' && !event.isComposing) {
    chatSearch.query = event.target.value;
    chatSearch.match = null;
    moveChatMatch(1);
  }
  if (event.target.id === 'history-search') { historyQuery = event.target.value; historyLimit = 50; clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (page === 'history') render(); }, 120); }
});
async function addDraftAttachments(files) {
  if (!files.length) return;
  const current = sessionId;
  if (composerRequests.has(current)) return;
  const images = draftImages.get(current) || [];
  if (images.length + files.length > 4) return toast('Choose up to four attachments per message.');
  if (files.some(file => file.size > 5 * 1024 * 1024)) return toast('Choose files up to 5 MB each.');
  composerRequests.add(current);
  try {
    const added = await Promise.all(files.map(file => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const name = file.name || 'Attachment';
        const url = reader.result;
        resolve(composerImageTypes.includes(file.type)
          ? { name, url }
          : { name, kind: 'file', encoded: url.slice(url.indexOf(',') + 1) });
      };
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    })));
    draftImages.set(current, [...(draftImages.get(current) || []), ...added]);
    render();
  } catch (error) {
    toast(error.message);
  } finally {
    composerRequests.delete(current);
  }
}
document.addEventListener('paste', event => {
  if (event.target.id !== 'composer') return;
  const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
  if (!images.length || !$('#composer-image')) return;
  event.preventDefault();
  addDraftAttachments(images);
});
document.addEventListener('dragover', event => {
  if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = $('#composer-image') && !$('#modal').open ? 'copy' : 'none';
});
document.addEventListener('drop', event => {
  if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
  event.preventDefault();
  if ($('#composer-image') && !$('#modal').open) addDraftAttachments(Array.from(event.dataTransfer.files));
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && !$('#modal').open && $('[data-action="chat-search-open"]')) {
    event.preventDefault();
    openChatSearch();
    return;
  }
  if (event.key === 'Escape' && $('#chat-search-input') && !$('#modal').open) {
    event.preventDefault();
    closeChatSearch();
    return;
  }
  if (event.target.id === 'chat-search-input' && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    moveChatMatch(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === 'Escape') { const menu = document.querySelector('.conversation-menu[open]'); if (menu) { menu.open = false; menu.querySelector('summary').focus(); event.preventDefault(); } }
  if (event.target.id === 'composer' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!active(state.sessions.find(s => s.id === sessionId)) && !state.sessions.find(s => s.id === sessionId)?.queue && !state.sessions.find(s => s.id === sessionId)?.archived) $('#composer-form').requestSubmit(); }
});
document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  // Named controls (such as the hidden profile "id") mask form properties
  // in browsers. Read the attribute to identify the submitted form reliably.
  const formId = form.getAttribute('id');
  const input = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type=submit]');
  if (submit) submit.disabled = true;
  try {
    if (formId === 'queued-message-form') {
      const { sessionId, messageId, command } = form.dataset;
      await request(`sessions/${sessionId}/${command}`, { messageId, text: input.text });
    }
    if (formId === 'imagine-workspace-form') { await request('imagine/workspace', input); toast('ImagineArt workspace selected.'); }
    if (formId === 'account-form') { await request('accounts', input); page = 'accounts'; }
    if (formId === 'project-form') { const project = await request(input.id ? `projects/${input.id}` : 'projects', input); projectId = project.id; repoId = ''; sessionId = ''; page = 'projects'; rememberSelection(); }
    if (formId === 'repo-form' || formId === 'edit-repo-form') { const repo = await request(formId === 'repo-form' ? 'repos' : `repos/${input.id}`, input); projectId = repo.projectId || ''; repoId = repo.id; sessionId = ''; page = formId === 'repo-form' ? 'workspace' : 'projects'; rememberSelection(); }
    if (formId === 'rename-account-form') await request(`accounts/${input.id}/rename`, input);
    if (formId === 'rename-session-form') await request(`sessions/${input.id}/rename`, input);
    if (formId === 'account-handoff-form') {
      const result = await request(`sessions/${input.id}/account-handoff`, { ...input, cancelQueued: true });
      sessionId = result.session.id; repoId = result.session.repoId; projectId = sessionProject(repoId); page = 'workspace';
      drafts.set(sessionId, result.draft); revealSession(result.session); rememberSelection();
    }
    if (formId === 'template-form') { await request(input.id ? `templates/${input.id}` : 'templates', { ...input, worktree: input.worktree === 'on' }); page = 'templates'; toast('Template saved. No task was started.'); }
    if (formId === 'role-form') await request('roles', input);
    if (formId === 'reset-form') { const result = await request(`accounts/${input.id}/reset`, input); toast(`Provider reset result: ${result.outcome}`); }
    if (formId === 'delete-account-form') { await request(`accounts/${input.id}/delete`, input); toast('Signed-out account profile deleted. Conversation history was kept.'); }
    if (formId === 'trust-form') {
      const mode = { trustAll: 'all', scopedTrust: 'scoped' }[event.submitter?.name];
      await request('trust', { ...input, allow: Boolean(mode) || input.allow === 'true', ...(mode ? { mode } : {}) });
      toast('Trust setting saved.');
    }
    if (formId === 'session-form') {
      const session = await request('sessions', { ...input, standalone: input.standalone === 'true', repoId: input.standalone === 'true' ? '' : input.repoId || repoId, worktree: input.worktree === 'on' });
      sessionId = session.id; repoId = session.repoId; projectId = sessionProject(repoId); page = 'workspace'; revealSession(session); rememberSelection();
      if (input.brief.trim()) drafts.set(sessionId, input.brief);
    }
    if (formId === 'composer-form') {
      const current = sessionId;
      if (composerRequests.has(current)) throw new Error('Wait for the current attachment or message to finish.');
      const attachments = draftImages.get(current) || [];
      const queued = event.submitter?.name === 'queue';
      const followup = event.submitter?.name === 'followup';
      if (attachments.length && queued) throw new Error('Use Send for attachments when the conversation is idle, or Queue follow-up during a turn.');
      const text = $('#composer').value;
      composerRequests.add(current);
      try {
        const result = await request(`sessions/${current}/${queued ? 'queue' : followup ? 'followup' : 'send'}`, { text, ...(attachments.length ? { attachments } : {}) });
        if (result.waitingForFolder) toast('Queued for the Control tower when the shared folder is free.');
        draftImages.delete(current);
        if (drafts.get(current) === text) drafts.delete(current);
      } finally {
        composerRequests.delete(current);
      }
    }
    if (formId === 'approval-form') {
      const approval = state.sessions.find(session => session.approval?.id === form.dataset.id)?.approval;
      const content = {};
      for (const [key, value] of Object.entries(input).filter(([key]) => key.startsWith('schema:'))) {
        if (value === '') continue;
        const name = key.slice(7), type = approval?.schema?.properties?.[name]?.type;
        content[name] = type === 'boolean' ? value === 'true' : ['number', 'integer'].includes(type) ? Number(value) : value;
      }
      await request('approvals', { id: form.dataset.id, allow: true, rememberRelayTools: event.submitter?.name === 'rememberRelayTools', rememberCommand: event.submitter?.name === 'rememberCommand', content, answers: Object.fromEntries(Object.entries(input).filter(([key]) => key.startsWith('answer:')).map(([key, value]) => [key.slice(7), value])) });
    }
    if ($('#modal').open && form.closest('dialog')) $('#modal').close();
    await refresh();
  } catch (error) {
    const errorBox = form.querySelector('.modal-error');
    if (errorBox) errorBox.textContent = error.message; else toast(error.message);
  } finally { if (submit) submit.disabled = false; }
});
window.controlRoomDesktop?.onOpenConversation?.(id => {
  notificationConversation = id;
  void refresh();
});
desktopUpdateAvailable = Boolean(await window.controlRoomDesktop?.canInstallUpdate?.().catch(() => false));
await refresh();
const events = new EventSource('/api/events');
events.onopen = refresh;
events.addEventListener('change', refresh);
events.onerror = () => toast('Connection interrupted. Reconnecting to the local service…');
setInterval(() => { if (state && !$('#modal').open && document.activeElement?.id !== 'composer') render(); }, 60000);

setInterval(() => { if (page === "board") updateBoardClocks(); }, 1000);
