const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('controlRoomDesktop', {
  pickRepository: () => ipcRenderer.invoke('desktop:pick-repository'),
  canInstallUpdate: () => ipcRenderer.invoke('desktop:update-available'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  ready: () => ipcRenderer.send('desktop:ready'),
  onOpenConversation: callback => {
    ipcRenderer.on('desktop:open-conversation', (_event, sessionId) => callback(sessionId));
  }
});
