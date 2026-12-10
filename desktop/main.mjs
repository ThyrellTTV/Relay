import { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, shell, nativeTheme, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';
import { allowedExternal, isTrustedFrame, hasActiveWork, isRelayInstallerName } from './policy.mjs';
import { trackNotifications } from './notifications.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataRoot = path.resolve(process.env.CONTROL_ROOM_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'ControlRoom'));
const smoke = process.argv.includes('--smoke-test');
const canInstallUpdate = process.platform === 'win32' && app.isPackaged && !smoke;
if (smoke && !process.env.CONTROL_ROOM_DATA) throw new Error('Smoke tests require a separate CONTROL_ROOM_DATA directory.');
fs.mkdirSync(path.join(dataRoot, 'desktop'), { recursive: true });
app.setPath('userData', path.join(dataRoot, 'desktop'));
app.setName('Relay');
app.setAppUserModelId('local.branchline.controlroom');
nativeTheme.themeSource = 'dark';
let window, tray, service, origin, quitting = false, quitPending = false, smokeTimer;
let rendererReady = false, notificationPoll, pendingConversation, updatePending = false;
const showWindow = () => { if (!window || window.isDestroyed()) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); };
const diagnostic = message => fs.appendFileSync(path.join(dataRoot, 'desktop.log'), `${new Date().toISOString()} ${message}\n`);

async function connectBackend() {
  const port = smoke ? 0 : Number(process.env.CONTROL_ROOM_PORT || 4317);
  const candidate = `http://127.0.0.1:${port}`;
  let health;
  if (port) {
    try { health = await (await fetch(`${candidate}/api/health`, { signal: AbortSignal.timeout(2000) })).json(); } catch {}
  }
  if (health) {
    if (health.app !== 'control-room' || !health.ok) throw new Error('The local app port is being used by another application.');
    if (health.version !== '0.9.0') throw new Error('An older Relay service is running. Stop it using Stop-ControlRoom.ps1, then reopen the desktop app. Your data will be preserved.');
    // Never open a second Store over an already running service: it would recover
    // in-flight sessions as interrupted. Reuse its authenticated local interface.
    return candidate;
  }
  service = await createApp({ directory: dataRoot });
  service.server.on('shutdown', () => app.quit());
  return service.listen(port);
}
async function stateSnapshot() {
  if (service) return service.store.data;
  return (await fetch(`${origin}/api/state`, { signal: AbortSignal.timeout(3000) })).json();
}
function openNotificationConversation(sessionId) {
  if (!window || window.isDestroyed()) return;
  showWindow();
  if (rendererReady && !window.webContents.isLoadingMainFrame()) {
    window.webContents.send('desktop:open-conversation', sessionId);
  } else {
    pendingConversation = sessionId;
  }
}
async function watchNotifications() {
  if (smoke || process.platform !== 'win32' || !Notification.isSupported()) return;
  const notifications = new Set();
  const observe = trackNotifications(({ title, body, sessionId }) => {
    const notification = new Notification({ title, body, icon: path.join(root, 'build/icon.png') });
    const release = () => notifications.delete(notification);
    notification.once('click', () => { release(); openNotificationConversation(sessionId); });
    notification.once('close', release);
    notification.once('failed', () => { release(); diagnostic('Windows could not show a Relay notification.'); });
    notifications.add(notification);
    notification.show();
  });
  let reading = false;
  async function check() {
    if (reading || quitting) return;
    reading = true;
    try {
      const state = await stateSnapshot();
      if (!quitting) observe(state);
    } catch (error) {
      diagnostic(`Notification check failed: ${error.message}`);
    } finally { reading = false; }
  }
  await check();
  if (service) service.server.on('relay-state-changed', check);
  else notificationPoll = setInterval(check, 5000);
}
function saveBounds() {
  if (!window || window.isDestroyed()) return;
  fs.writeFileSync(path.join(dataRoot, 'desktop-window.json'), JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }));
}
function initialBounds() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(dataRoot, 'desktop-window.json'), 'utf8')); } catch {}
  const area = screen.getPrimaryDisplay().workArea;
  const bounds = { width: Math.min(1480, area.width), height: Math.min(960, area.height) };
  if (Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
    bounds.width = Math.max(1000, Math.min(saved.width, area.width));
    bounds.height = Math.max(700, Math.min(saved.height, area.height));
  }
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y) && screen.getAllDisplays().some(({ workArea: a }) => saved.x >= a.x && saved.y >= a.y && saved.x + 150 < a.x + a.width && saved.y + 100 < a.y + a.height)) {
    bounds.x = saved.x; bounds.y = saved.y;
  }
  return { ...bounds, maximized: saved.maximized === true };
}
function trusted(event) { return event.sender === window?.webContents && isTrustedFrame(event.senderFrame?.url, origin); }
async function openExternal(url) {
  if (allowedExternal(url)) await shell.openExternal(url);
}
async function shutdown() {
  quitting = true; clearTimeout(smokeTimer); clearInterval(notificationPoll); saveBounds();
  if (service) {
    for (const session of service.store.data.sessions.filter(s => ['starting', 'working', 'approval'].includes(s.status))) service.providers.finish(session, 'interrupted', 'Relay was closed. Review the last action before continuing.');
    await service.close();
  }
}
async function quit() {
  if (quitPending) return;
  quitPending = true;
  try {
    if (!smoke && service && hasActiveWork(await stateSnapshot())) {
      const { response } = await dialog.showMessageBox(window, { type: 'question', title: 'Quit Relay?', message: 'Work is active or queued, or sign-in is running.', detail: 'Keep Relay in the tray to continue. Quitting stops active turns and pauses queued messages until you reopen Relay and resume them.', buttons: ['Keep running', 'Stop and quit'], defaultId: 0, cancelId: 0 });
      if (response !== 1) { window.hide(); return; }
    }
    await shutdown();
    tray?.destroy(); app.exit(0);
  } catch (error) { diagnostic(`Shutdown failed: ${error.message}`); quitting = false; }
  finally { quitPending = false; }
}
async function installUpdate() {
  if (!canInstallUpdate || updatePending || quitPending || quitting) return;
  updatePending = true;
  try {
    if (!service) throw new Error('Relay is connected to a separate local service. Stop that service and reopen Relay before installing an update.');
    if (hasActiveWork(await stateSnapshot())) throw new Error('Finish active work, pause waiting queues, and complete sign-in before updating.');
    const selection = await dialog.showOpenDialog(window, {
      title: 'Choose a Relay update installer',
      properties: ['openFile'],
      filters: [{ name: 'Relay installer', extensions: ['exe'] }],
      buttonLabel: 'Select installer'
    });
    if (selection.canceled || quitPending || quitting) return;
    const installer = await fs.promises.realpath(selection.filePaths[0]);
    if (!isRelayInstallerName(path.basename(installer)) || !(await fs.promises.stat(installer)).isFile()) {
      throw new Error('Choose a Relay-Setup-<version>.exe installer.');
    }
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', title: 'Install Relay update?', message: path.basename(installer),
      detail: 'Use an installer from a source you trust. Relay will close. Save any unsent drafts first, then leave Run Relay checked at the end of setup to reopen it.',
      buttons: ['Cancel', 'Close and install'], defaultId: 0, cancelId: 0
    });
    if (response !== 1 || quitPending || quitting) return;
    if (hasActiveWork(await stateSnapshot())) throw new Error('Work or sign-in started while the installer was being selected. Finish it before updating.');
    await shutdown();
    window.hide();
    const error = await shell.openPath(installer);
    if (error) throw new Error(error);
    tray?.destroy();
    app.exit(0);
  } catch (error) {
    if (quitting) {
      diagnostic(`Update handoff failed: ${error.message}`);
      dialog.showErrorBox('Relay update could not start', `${error.message}\n\nRelay will reopen.`);
      app.relaunch();
      app.exit(1);
    } else {
      dialog.showErrorBox('Relay update could not start', error.message);
    }
  } finally { updatePending = false; }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); void quit(); } });
  app.on('window-all-closed', () => { if (!quitting) app.quit(); });
  // Do not await readiness at ESM module scope: Electron waits for module
  // evaluation to finish before emitting ready.
  void app.whenReady().then(async () => {
  try {
    origin = await connectBackend();
    const bounds = initialBounds();
    window = new BrowserWindow({ ...bounds, minWidth: 1000, minHeight: 700, title: 'Relay', icon: path.join(root, 'build/icon.ico'), backgroundColor: '#282828', show: false, autoHideMenuBar: true,
      webPreferences: { preload: path.join(root, 'desktop/preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, spellcheck: false, backgroundThrottling: false } });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.setWindowOpenHandler(({ url }) => { void openExternal(url).catch(() => {}); return { action: 'deny' }; });
    window.webContents.on('will-navigate', (event, url) => { if (!isTrustedFrame(url, origin)) { event.preventDefault(); void openExternal(url).catch(() => {}); } });
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('render-process-gone', (_event, details) => diagnostic(`Renderer ended: ${details.reason}`));
    window.webContents.on('did-start-loading', () => { rendererReady = false; });
    ipcMain.handle('desktop:pick-repository', async event => {
      if (!trusted(event)) throw new Error('Invalid desktop request.');
      const result = await dialog.showOpenDialog(window, { title: 'Choose a workspace folder', properties: ['openDirectory'], buttonLabel: 'Select folder' });
      return result.canceled ? null : result.filePaths[0];
    });
    ipcMain.handle('desktop:update-available', event => trusted(event) && canInstallUpdate);
    ipcMain.handle('desktop:install-update', event => {
      if (!trusted(event)) throw new Error('Invalid desktop request.');
      return installUpdate();
    });
    ipcMain.on('desktop:ready', async event => {
      if (!trusted(event)) return;
      rendererReady = true;
      if (pendingConversation) {
        window.webContents.send('desktop:open-conversation', pendingConversation);
        pendingConversation = undefined;
      }
      diagnostic('Desktop interface ready.');
      if (!smoke) return;
      try {
        const { runSmoke } = await import('./smoke.mjs');
        const result = await runSmoke({ service, origin });
        fs.writeFileSync(path.join(dataRoot, 'smoke-result.json'), JSON.stringify({ ok: true, rendererReady: true, ...result }, null, 2));
        await quit();
      } catch (error) { fs.writeFileSync(path.join(dataRoot, 'smoke-result.json'), JSON.stringify({ ok: false, error: error.message })); app.exit(1); }
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Relay', submenu: [{ label: 'Show window', click: showWindow }, { label: 'Keep running in tray', click: () => window.hide() }, { type: 'separator' }, { label: 'Quit', accelerator: 'Alt+F4', click: () => app.quit() }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : [])] },
      { label: 'Help', submenu: [{ label: 'About Relay', click: () => dialog.showMessageBox(window, { title: 'Relay', message: `Relay ${app.getVersion()}`, detail: 'Branchline companion · Codex & Claude\nProject workspaces, account routing and specialist conversations.' }) }] }
    ]));
    tray = new Tray(path.join(root, 'build/icon.ico'));
    tray.setToolTip('Relay');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Relay', click: showWindow }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('double-click', showWindow);
    window.on('close', event => { if (!quitting) { event.preventDefault(); void stateSnapshot().then(state => { if (hasActiveWork(state)) { window.hide(); tray.displayBalloon({ title: 'Relay is still working', content: 'Active work, queued messages and sign-in continue in the tray. Double-click the icon to return.' }); } else app.quit(); }).catch(() => app.quit()); } });
    window.on('resize', saveBounds); window.on('move', saveBounds);
    window.once('ready-to-show', () => { if (!smoke) { if (bounds.maximized) window.maximize(); window.show(); } });
    if (smoke) smokeTimer = setTimeout(() => { fs.writeFileSync(path.join(dataRoot, 'smoke-result.json'), JSON.stringify({ ok: false, error: 'Desktop renderer did not become ready.' })); app.exit(1); }, 45000);
    await watchNotifications();
    await window.loadURL(origin);
  } catch (error) {
    diagnostic(`Startup failed: ${error.message}`);
    if (!smoke) dialog.showErrorBox('Relay could not start', error.message);
    await service?.close(); app.exit(1);
  }
  });
}
