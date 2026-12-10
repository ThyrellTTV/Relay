const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('controlRoomDesktop', {
  pickRepository: () => ipcRenderer.invoke('desktop:pick-repository'),
  ready: () => ipcRenderer.send('desktop:ready'),
  onOpenConversation: callback => {
    ipcRenderer.on('desktop:open-conversation', (_event, sessionId) => callback(sessionId));
  }
});
