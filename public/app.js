let state;
let page = localStorage.getItem('cr-page') || 'workspace';
let repoId = localStorage.getItem('cr-repo') || '';
let sessionId = localStorage.getItem('cr-session') || '';
const drafts = new Map();
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const active = session => ['starting', 'working', 'approval'].includes(session?.status);
const statusNames = { idle: 'Ready', starting: 'Starting', working: 'Working', approval: 'Needs you', waiting: 'Usage limit', interrupted: 'Stopped', error: 'Attention' };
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
  const paths = { grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>', users: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v3"/>', settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>', plus: '<path d="M12 5v14M5 12h14"/>', folder: '<path d="M3 7V5h7l2 3h9v12H3Z"/>', send: '<path d="m4 4 17 8-17 8 3-8Zm3 8h14"/>', branch: '<circle cx="6" cy="4" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="20" r="2"/><path d="M6 6v12m12-10c0 6-12 2-12 8"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', refresh: '<path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>', check: '<path d="m5 12 4 4L19 6"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>' };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.grid}</svg>`;
};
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
let refreshing = false, refreshAgain = false;
async function refresh() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    state = await request('state');
    if (!state.repos.some(repo => repo.id === repoId)) repoId = state.repos[0]?.id || '';
    if (!state.sessions.some(session => session.id === sessionId)) sessionId = '';
    render();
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
function render() {
  const focus = document.activeElement?.id;
  const selection = document.activeElement?.selectionStart;
  const scroller = $('#messages');
  const atBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
  const oldScroll = scroller?.scrollTop || 0;
  const session = state.sessions.find(item => item.id === sessionId);
  const selectedRepo = state.repos.find(item => item.id === repoId);
  const work = state.sessions.filter(item => item.repoId === repoId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  $('#app').innerHTML = `
    <aside class="rail"><a class="brand" href="#" data-action="page" data-page="workspace" title="Control Room"><img src="/icon.svg" alt="Control Room"></a>
      <nav aria-label="Main navigation">${[['workspace', 'grid', 'Workspace'], ['accounts', 'users', 'Accounts'], ['roles', 'settings', 'Specialists']].map(([key, glyph, title]) => `<button class="rail-button ${page === key ? 'selected' : ''}" title="${title}" aria-label="${title}" data-action="page" data-page="${key}">${icon(glyph)}</button>`).join('')}</nav>
      <span class="rail-bottom" title="Runs on this computer">LOCAL</span>
    </aside>
    <div class="shell"><header class="topbar"><div class="app-name">Control Room <span class="version">PREVIEW</span></div><div class="top-right"><span class="local-label"><i class="dot connected"></i> Local workspace</span><button class="subtle" data-action="page" data-page="accounts">${icon('users', 16)} ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}</button></div></header>
    <div class="body-layout">
      <aside class="sidebar"><div class="sidebar-heading">REPOSITORIES<button class="icon-button" title="Add repository" aria-label="Add repository" data-action="add-repo">${icon('plus', 16)}</button></div>
      <div class="repo-select">${icon('folder', 18)}<select id="repo-select" aria-label="Active repository">${state.repos.length ? state.repos.map(repo => `<option value="${repo.id}" ${repo.id === repoId ? 'selected' : ''}>${esc(repo.name)}</option>`).join('') : '<option value="">Add your first repo</option>'}</select></div>
      <div class="sidebar-heading sessions-heading">SESSIONS <span>${work.length}</span></div>
      <button class="new-session" data-action="new-session">${icon('plus', 17)} New conversation</button>
      <div class="session-list">${work.length ? work.map(item => {
        const role = state.roles.find(role => role.id === item.roleId);
        const account = state.accounts.find(account => account.id === item.accountId);
        return `<button class="session-row ${sessionId === item.id && page === 'workspace' ? 'selected' : ''}" data-action="select-session" data-id="${item.id}"><span class="session-initial ${esc(item.roleId)}">${esc(role?.short)}</span><span class="session-copy"><strong>${esc(item.title)}</strong><small>${esc(account?.name || item.accountLabel)} · ${statusNames[item.status] || item.status}</small></span><i class="dot ${item.status}"></i></button>`;
      }).join('') : '<p class="sidebar-empty">Conversations and specialist tasks will live here.</p>'}</div>
      <div class="sidebar-footer"><div class="sidebar-heading">YOUR TEAM<button class="icon-button" title="Configure specialists" data-action="page" data-page="roles">${icon('settings', 15)}</button></div>${state.roles.map(role => `<button class="team-row" data-action="new-session" data-role="${role.id}"><span class="tiny-initial ${role.id}">${role.short}</span>${esc(role.name)}<span class="team-plus">+</span></button>`).join('')}</div></aside>
      ${page === 'accounts' ? accountsPage() : page === 'roles' ? rolesPage() : `<main class="workspace">${session && session.repoId === repoId ? conversation(session) : welcome(selectedRepo)}</main><aside class="inspector">${inspector(session?.repoId === repoId ? session : null)}</aside>`}
    </div><footer class="statusbar"><span>${state.sessions.filter(active).length} working <span class="separator">/</span> ${state.sessions.filter(item => item.status === 'approval').length} need your attention</span><span>${esc(selectedRepo?.path || 'Add a repository to get started')}<span class="separator">/</span> Europe/Amsterdam</span></footer></div>`;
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
      card.querySelector('.account-actions').append(remove);
    }
  });
  document.querySelectorAll('.role-card').forEach((card, index) => {
    if (state.roles[index].requiresAccount) card.querySelector('.role-routing').textContent = 'Choose a new account — the previous profile was deleted.';
  });
  addPlan($('.active-account'), state.accounts.find(account => account.id === (session?.accountId || state.defaultAccountId)));
  if (session?.accountDeleted && $('#composer')) {
    $('#composer').disabled = true;
    $('#composer').placeholder = 'Account profile deleted. Start a new conversation with another account.';
    $('#composer-form button[type="submit"]').disabled = true;
  }
  if (focus && !$('#modal').open) {
    const element = document.getElementById(focus);
    if (element && element.tagName === 'TEXTAREA') { element.focus(); if (selection != null) element.setSelectionRange(selection, selection); }
  }
  if ($('#messages')) $('#messages').scrollTop = atBottom ? $('#messages').scrollHeight : oldScroll;
}
function welcome(repo) {
  return `<div class="workspace-heading"><div><div class="eyebrow">WORKSPACE</div><h1>${esc(repo?.name || 'Your team. Your repositories.')}</h1></div><span class="pill">${state.sessions.filter(session => session.repoId === repoId).length} sessions</span></div>
    <div class="welcome"><div class="welcome-mark">${icon('grid', 34)}</div><div class="eyebrow">ONE PLACE TO RUN THE WORK</div><h2>Bring your specialists<br>to the same table.</h2><p>Talk to Codex or Claude. Choose who takes each task.<br>Keep the decisions, progress and results together.</p>
    <div class="welcome-actions"><button class="primary" data-action="${!state.accounts.length ? 'add-account' : !repo ? 'add-repo' : 'new-session'}">${icon('plus', 17)} ${!state.accounts.length ? 'Connect your first account' : !repo ? 'Add a repository' : 'Start a conversation'}</button>${!state.accounts.length ? '<button class="subtle" data-action="add-repo">Add a repository</button>' : ''}</div>
    <div class="getting-started">${[['01', 'Connect accounts', 'Separate logins, visible allowances.', state.accounts.some(a => a.status === 'connected')], ['02', 'Choose a repository', 'Each project keeps its own context.', Boolean(repo)], ['03', 'Set your team', 'Choose an account for every specialist.', state.roles.some(r => r.accountId)]].map(([n, title, copy, done]) => `<div><span class="step-number ${done ? 'done' : ''}">${done ? '✓' : n}</span><strong>${title}</strong><small>${copy}</small></div>`).join('')}</div></div>`;
}
function conversation(session) {
  const account = state.accounts.find(account => account.id === session.accountId);
  const role = state.roles.find(role => role.id === session.roleId);
  return `<div class="workspace-heading"><div><div class="eyebrow">${esc(role?.name)} ${session.parentId ? '· SPECIALIST TASK' : ''}</div><h1>${esc(session.title)}</h1><div class="conversation-meta">${badge(session.provider)}<span>${esc(account?.name || session.accountLabel)}</span><span>·</span><span>${esc(session.model || 'Provider default')}</span></div></div><div class="heading-actions"><button class="subtle" data-action="new-session" data-parent="${session.id}">${icon('plus', 16)} Assign task</button><button class="icon-button" title="Open working folder in Branchline" aria-label="Open in Branchline" data-action="branchline" data-id="${session.id}">${icon('branch')}</button></div></div>
    <div class="messages" id="messages">${!session.messages.length ? `<div class="chat-empty"><span class="large-initial ${session.roleId}">${role?.short}</span><h2>${esc(role?.name)} is ready.</h2><p>Connected to ${esc(account?.name)}.<br>Describe the task and what a good result looks like.</p></div>` : session.messages.map(message => messageView(message, session)).join('')}${active(session) ? `<div class="working-indicator"><i class="dot working"></i>${session.status === 'approval' ? 'Waiting for your response below' : `${providerName(session.provider)} is working…`}</div>` : ''}</div>
    ${session.approval ? approvalView(session.approval) : ''}
    <div class="composer-area">${session.parentId ? `<button class="handoff-button" data-action="handoff" data-id="${session.id}">Send latest result to parent session</button>` : ''}<form id="composer-form" class="composer"><textarea id="composer" rows="3" placeholder="${session.status === 'waiting' ? 'Usage limit reached. Refresh your account before retrying.' : `Message ${esc(role?.name)}…`}" aria-label="Message">${esc(drafts.get(session.id) || '')}</textarea><div class="composer-toolbar"><span>${icon('folder', 14)} ${esc(state.repos.find(repo => repo.id === session.repoId)?.name)} ${session.branch ? '· isolated worktree' : '· shared working folder'}</span>${active(session) ? `<button class="stop-button" type="button" data-action="stop" data-id="${session.id}">${icon('stop', 15)} Stop</button>` : `<button class="send-button" type="submit" title="Send message">${icon('send', 18)}<span>Send</span></button>`}</div></form><div class="composer-note">Enter to send · Shift + Enter for a new line · Account is fixed for this conversation</div></div>`;
}
function messageView(message, session) {
  if (message.role === 'tool') return `<details class="tool-message"><summary>${icon('check', 14)} ${esc(message.text)}</summary><pre>${esc(message.detail)}</pre></details>`;
  if (message.role === 'system') return `<div class="system-message">${esc(message.text)}</div>`;
  return `<article class="message ${message.role}"><div class="message-heading"><strong>${message.role === 'user' ? 'You' : message.role === 'handoff' ? 'Specialist result' : providerName(session.provider)}</strong><time>${date(message.at)}</time></div><div class="message-text">${esc(message.text)}</div>${message.sourceSessionId ? `<button class="text-button" data-action="select-session" data-id="${message.sourceSessionId}">View task</button>` : ''}</article>`;
}
function approvalView(approval) {
  const fields = Object.entries(approval.schema?.properties || {}).map(([key, property]) => {
    const values = property.enum || property.oneOf?.map(option => option.const) || (property.type === 'boolean' ? [true, false] : null);
    const required = approval.schema.required?.includes(key) ? 'required' : '';
    return `<label>${esc(property.title || key)}${values ? `<select name="schema:${esc(key)}" ${required}><option value="">Choose…</option>${values.map((value, index) => `<option value="${esc(value)}">${esc(property.oneOf?.[index]?.title || property.enumNames?.[index] || value)}</option>`).join('')}</select>` : `<input name="schema:${esc(key)}" ${required} type="${['number', 'integer'].includes(property.type) ? 'number' : 'text'}">`}</label>`;
  }).join('');
  return `<form class="approval" id="approval-form" data-id="${approval.id}"><div class="eyebrow">NEEDS YOUR ATTENTION</div><h3>${esc(approval.title)}</h3>${approval.questions?.length ? approval.questions.map(question => `<label>${esc(question.question)}<input name="answer:${esc(question.id || question.question)}" required placeholder="Your answer" list="choices-${esc(question.id || question.header)}"><datalist id="choices-${esc(question.id || question.header)}">${(question.options || []).map(option => `<option value="${esc(option.label)}">${esc(option.description)}</option>`).join('')}</datalist></label>`).join('') : fields || `<pre>${esc(JSON.stringify(approval.details, null, 2))}</pre>`}<div class="button-row"><button type="button" class="subtle" data-action="deny" data-id="${approval.id}">Decline</button><button type="submit" class="primary">${approval.questions ? 'Send answer' : esc(approval.approveLabel || 'Approve once')}</button></div></form>`;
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
function inspector(session) {
  const account = state.accounts.find(account => account.id === (session?.accountId || state.defaultAccountId));
  return `<div class="inspector-section"><div class="section-label">ACTIVE ACCOUNT${account ? `<button class="icon-button" title="Refresh account usage" aria-label="Refresh account usage" data-action="refresh-account" data-id="${account.id}">${icon('refresh', 16)}</button>` : ''}</div>${account ? `<div class="active-account">${badge(account.provider)}<h3>${esc(account.name)}</h3><span>${esc(account.identity?.email || 'Not signed in')}</span></div>${usageView(account, true)}<a class="text-link" href="${state.settingsUrls[account.provider]}" target="_blank" rel="noreferrer">Open usage settings</a><p class="fine-print">Check that the browser is signed into this account. Available resets are controlled by the provider.</p>` : '<p class="muted">Connect an account to see its live allowance here.</p><button class="subtle" data-action="add-account">Connect account</button>'}</div>
    <div class="inspector-section"><div class="section-label">ACTIVITY</div>${state.activity.filter(item => !session || item.sessionId === session.id).slice(0, 7).map(item => `<div class="activity-item"><i class="activity-dot"></i><div>${esc(item.text)}<small>${ago(item.at)}</small></div></div>`).join('') || '<p class="muted">Task assignments and results appear here as work happens.</p>'}</div>
    <div class="inspector-section principles"><div class="section-label">WORKING TOGETHER</div><p>One owner per task.<br>Evidence before “done”.<br>Your choice of account.</p><span>Inspired by the company handover.</span></div>`;
}
function accountsPage() {
  return `<main class="settings-page"><div class="page-heading"><div><div class="eyebrow">CONNECTIONS & CAPACITY</div><h1>Your accounts</h1><p>Separate sign-ins. Clear usage. You choose where the work goes.</p></div><button class="primary" data-action="add-account">${icon('plus', 17)} Add account</button></div>
    <div class="account-grid">${state.accounts.length ? state.accounts.map(account => `<article class="account-card"><div class="account-card-top">${badge(account.provider)}<span class="connection-status"><i class="dot ${account.status}"></i>${esc(account.status.replaceAll('-', ' '))}</span></div><h2>${esc(account.name)}</h2><p class="account-email">${esc(account.identity?.email || 'Sign in with the official provider client')}${account.identity?.planType ? ` · ${esc(account.identity.planType)}` : ''}</p>${account.id === state.defaultAccountId ? '<span class="default-label">DEFAULT ACCOUNT</span>' : `<button class="text-button" data-action="make-default" data-id="${account.id}">Set as default</button>`}${usageView(account)}
    ${account.error ? `<p class="error-text">${esc(account.error)}</p>` : ''}${account.login ? `<div class="login-notice">${account.login.url ? `<a href="${esc(account.login.url)}" target="_blank" rel="noreferrer">Continue official sign-in</a>` : esc(account.login.message)}<button class="text-button" data-action="cancel-login" data-id="${account.id}">Cancel sign-in</button></div>` : ''}
    <div class="account-actions">${account.status === 'signing-in' ? '' : account.status === 'connected' ? `<button class="subtle" data-action="refresh-account" data-id="${account.id}">${icon('refresh', 15)} Refresh</button><button class="text-button" data-action="logout" data-id="${account.id}">Sign out</button>` : `<button class="primary" data-action="login" data-id="${account.id}">Sign in</button><button class="subtle" data-action="refresh-account" data-id="${account.id}">Check connection</button>`}<a href="${state.settingsUrls[account.provider]}" target="_blank" rel="noreferrer">Usage settings</a></div></article>`).join('') : '<div class="empty-card"><h2>Bring your own accounts.</h2><p>Add a Codex or Claude profile, then complete the provider’s official sign-in. Credentials stay with the provider client on this computer.</p><button class="primary" data-action="add-account">Add first account</button></div>'}</div>
    <div class="settings-note">Usage is shared by sessions using the same provider account. Account profiles do not create extra allowance. Paid usage settings are managed by the provider; Control Room never automatically switches accounts or billing modes. Browser settings may be signed into a different account.</div></main>`;
}
function rolesPage() {
  return `<main class="settings-page"><div class="page-heading"><div><div class="eyebrow">THE RIGHT PERSON FOR THE JOB</div><h1>Specialist routing</h1><p>Choose an account and model for each role. Override either when creating a task.</p></div></div><div class="roles-grid">${state.roles.map(role => {
    const account = state.accounts.find(account => account.id === role.accountId);
    return `<article class="role-card"><span class="large-initial ${role.id}">${role.short}</span><div><h2>${esc(role.name)}</h2><p>${esc(role.instructions)}</p><div class="role-routing">${account ? `${badge(account.provider)} <strong>${esc(account.name)}</strong>` : '<span>Uses your default account</span>'}<span>${esc(role.model || 'Provider default model')}</span></div></div><button class="subtle" data-action="edit-role" data-id="${role.id}">Configure</button></article>`;
  }).join('')}</div><div class="settings-note">Routing changes apply to new sessions. Existing conversations retain their account, model and instructions. UI & experience suggests Codex when you have a Codex account available.</div></main>`;
}
function modal(title, content, formId) {
  $('#modal').innerHTML = `<form id="${formId}"><div class="modal-heading"><h2>${title}</h2><button type="button" class="icon-button" aria-label="Close dialog" data-action="close-modal">${icon('close')}</button></div>${content}<p class="modal-error" role="alert"></p></form>`;
  $('#modal').showModal();
}
function buttons(label) { return `<div class="modal-actions"><button type="button" class="subtle" data-action="close-modal">Cancel</button><button type="submit" class="primary">${label}</button></div>`; }
function newSession(roleId = 'pm', parentId = '') {
  if (!state.accounts.length) return addAccount();
  if (!repoId) return addRepo();
  const role = state.roles.find(role => role.id === roleId) || state.roles[0];
  const accountId = role.requiresAccount ? '' : role.accountId || (role.preferredProvider ? state.accounts.find(a => a.provider === role.preferredProvider)?.id : null) || state.defaultAccountId;
  modal(parentId ? 'Assign a specialist task' : 'New conversation', `<input type="hidden" name="parentId" value="${parentId}"><label>Title<input name="title" placeholder="${esc(role.name)}" maxlength="160"></label><div class="form-columns"><label>Specialist<select name="roleId" id="task-role">${state.roles.map(item => `<option value="${item.id}" ${role.id === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label><label>Account<select name="accountId" id="task-account" required>${options(state.accounts, accountId)}</select></label></div><label>Model<input name="model" id="task-model" list="model-options" placeholder="Provider default" value="${esc(role.accountId === accountId ? role.model : '')}"><datalist id="model-options"></datalist></label><label>Task brief <span class="optional">optional</span><textarea name="brief" rows="4" placeholder="Goal, scope, done when…"></textarea></label><label class="checkbox-label"><input type="checkbox" name="worktree"> Create an isolated Git worktree for this task</label><p class="field-hint">Starts from committed HEAD. Use a worktree for parallel coding. Existing uncommitted changes stay in the original folder.</p>${buttons(parentId ? 'Create task' : 'Create conversation')}`, 'session-form');
  modelOptions(accountId);
}
function modelOptions(accountId) {
  const account = state.accounts.find(account => account.id === accountId);
  if ($('#model-options')) $('#model-options').innerHTML = (account?.models || []).map(model => `<option value="${esc(model.value)}">${esc(model.label)}</option>`).join('');
}
function addAccount() {
  modal('Add an account', `<p class="modal-description">Create a private profile, then sign in through the official provider. Your existing app logins stay separate.</p><label>Provider<select name="provider"><option value="codex">Codex · ChatGPT subscription</option><option value="claude">Claude · Claude Code subscription</option></select></label><label>Profile name<input name="name" required maxlength="80" placeholder="e.g. Codex personal or Claude work"></label>${buttons('Create account profile')}`, 'account-form');
}
function addRepo() {
  modal('Add a repository', `<p class="modal-description">Choose a local Git checkout. Adding it does not change its files.</p><label>Repository folder<input name="path" required placeholder="R:\\YourProject" spellcheck="false"></label><label>Display name <span class="optional">optional</span><input name="name" maxlength="100" placeholder="Uses the folder name"></label>${buttons('Add repository')}`, 'repo-form');
}
async function action(button) {
  const { action: command, id, role, parent, credit } = button.dataset;
  if (command === 'close-modal') return $('#modal').close();
  if (command === 'page') { page = button.dataset.page; localStorage.setItem('cr-page', page); return render(); }
  if (command === 'add-account') return addAccount();
  if (command === 'add-repo') return addRepo();
  if (command === 'new-session') return newSession(role || (parent ? 'engineering' : 'pm'), parent);
  if (command === 'select-session') { sessionId = id; repoId = state.sessions.find(s => s.id === id).repoId; page = 'workspace'; localStorage.setItem('cr-session', id); localStorage.setItem('cr-repo', repoId); return render(); }
  if (command === 'edit-role') {
    const role = state.roles.find(role => role.id === id);
    modal(`Configure ${esc(role.name)}`, `<input type="hidden" name="id" value="${id}"><label>Default account<select name="accountId" id="task-account">${options(state.accounts, role.accountId, 'Use app default')}</select></label><label>Model<input name="model" id="task-model" list="model-options" value="${esc(role.model)}" placeholder="Provider default"><datalist id="model-options"></datalist></label><label>Responsibilities & instructions<textarea name="instructions" rows="7" required maxlength="6000">${esc(role.instructions)}</textarea></label>${buttons('Save specialist')}`, 'role-form'); modelOptions(role.accountId); return;
  }
  if (command === 'delete-account') {
    const account = state.accounts.find(account => account.id === id);
    modal('Delete account profile', `<input type="hidden" name="id" value="${id}"><p class="modal-description">Remove <strong>${esc(account.name)}</strong> and its local provider data from this computer? Your actual ${providerName(account.provider)} account is not deleted. Control Room conversation history stays readable, but those sessions cannot resume. Specialists using this profile will need a new account selected.</p><label>Type “${esc(account.name)}” to confirm<input name="confirmation" required autocomplete="off"></label>${buttons('Delete profile')}`, 'delete-account-form'); return;
  }
  if (command === 'reset') {
    const account = state.accounts.find(account => account.id === id);
    const reset = account.usage?.resetCredits?.credits?.find(item => item.id === credit);
    modal(account.resetPending ? 'Resolve pending reset' : 'Use a reset credit', `<input type="hidden" name="id" value="${id}"><input type="hidden" name="creditId" value="${esc(credit)}"><p class="modal-description">${esc(reset?.description || 'This asks Codex to redeem the selected reset credit. The provider determines which limits it resets. A used credit cannot be undone.')} ${account.resetPending ? 'This retries the same recorded request, using the same idempotency key.' : ''}</p><p><strong>${esc(account.name)}</strong><br>${esc(account.identity?.email)}</p><label>Type “${esc(account.name)}” to confirm<input name="confirmation" required autocomplete="off"></label>${buttons(account.resetPending ? 'Resolve same reset' : 'Use this reset')}`, 'reset-form'); return;
  }
  button.disabled = true;
  try {
    if (command === 'login') { await request(`accounts/${id}/login`, {}); toast('Complete the official sign-in, then refresh the connection.'); }
    if (command === 'refresh-account') { await request(`accounts/${id}/refresh`, {}); toast('Connection and usage refreshed.'); }
    if (command === 'cancel-login') await request(`accounts/${id}/cancel-login`, {});
    if (command === 'logout') { if (!confirm('Sign out this account profile? Its saved conversations will remain.')) return; await request(`accounts/${id}/logout`, {}); }
    if (command === 'make-default') await request('default-account', { accountId: id });
    if (command === 'stop') await request(`sessions/${id}/stop`, {});
    if (command === 'handoff') { await request(`sessions/${id}/handoff`, {}); toast('Result delivered to the parent conversation.'); }
    if (command === 'branchline') await request(`sessions/${id}/branchline`, {});
    if (command === 'deny') await request('approvals', { id, allow: false });
    await refresh();
  } finally { button.disabled = false; }
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (button) { event.preventDefault(); action(button).catch(error => toast(error.message)); }
});
document.addEventListener('change', event => {
  if (event.target.id === 'repo-select') { repoId = event.target.value; sessionId = ''; page = 'workspace'; localStorage.setItem('cr-repo', repoId); render(); }
  if (event.target.id === 'task-account') { $('#task-model').value = ''; modelOptions(event.target.value); }
  if (event.target.id === 'task-role') {
    const role = state.roles.find(role => role.id === event.target.value);
    const accountId = role.requiresAccount ? '' : role.accountId || state.accounts.find(a => a.provider === role.preferredProvider)?.id || state.defaultAccountId;
    $('#task-account').value = accountId; $('#task-model').value = role.model || ''; modelOptions(accountId);
  }
});
document.addEventListener('input', event => { if (event.target.id === 'composer') drafts.set(sessionId, event.target.value); });
document.addEventListener('keydown', event => {
  if (event.target.id === 'composer' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!active(state.sessions.find(s => s.id === sessionId))) $('#composer-form').requestSubmit(); }
});
document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const input = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type=submit]');
  if (submit) submit.disabled = true;
  try {
    if (form.id === 'account-form') { await request('accounts', input); page = 'accounts'; }
    if (form.id === 'repo-form') { const repo = await request('repos', input); repoId = repo.id; sessionId = ''; page = 'workspace'; localStorage.setItem('cr-repo', repoId); }
    if (form.id === 'role-form') await request('roles', input);
    if (form.id === 'reset-form') { const result = await request(`accounts/${input.id}/reset`, input); toast(`Provider reset result: ${result.outcome}`); }
    if (form.id === 'delete-account-form') { await request(`accounts/${input.id}/delete`, input); toast('Signed-out account profile deleted. Conversation history was kept.'); }
    if (form.id === 'session-form') {
      const session = await request('sessions', { ...input, repoId, worktree: input.worktree === 'on' });
      sessionId = session.id; page = 'workspace'; localStorage.setItem('cr-session', sessionId);
      if (input.brief.trim()) drafts.set(sessionId, input.brief);
    }
    if (form.id === 'composer-form') {
      const current = sessionId;
      await request(`sessions/${current}/send`, { text: $('#composer').value });
      drafts.delete(current);
    }
    if (form.id === 'approval-form') {
      const approval = state.sessions.find(session => session.approval?.id === form.dataset.id)?.approval;
      const content = {};
      for (const [key, value] of Object.entries(input).filter(([key]) => key.startsWith('schema:'))) {
        if (value === '') continue;
        const name = key.slice(7), type = approval?.schema?.properties?.[name]?.type;
        content[name] = type === 'boolean' ? value === 'true' : ['number', 'integer'].includes(type) ? Number(value) : value;
      }
      await request('approvals', { id: form.dataset.id, allow: true, content, answers: Object.fromEntries(Object.entries(input).filter(([key]) => key.startsWith('answer:')).map(([key, value]) => [key.slice(7), value])) });
    }
    if ($('#modal').open && form.closest('dialog')) $('#modal').close();
    await refresh();
  } catch (error) {
    const errorBox = form.querySelector('.modal-error');
    if (errorBox) errorBox.textContent = error.message; else toast(error.message);
  } finally { if (submit) submit.disabled = false; }
});
await refresh();
const events = new EventSource('/api/events');
events.onopen = refresh;
events.addEventListener('change', refresh);
events.onerror = () => toast('Connection interrupted. Reconnecting to the local service…');
setInterval(() => { if (state && !$('#modal').open && document.activeElement?.id !== 'composer') render(); }, 60000);
