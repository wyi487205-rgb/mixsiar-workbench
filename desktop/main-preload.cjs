const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktopApp', {
  openSetup: () => ipcRenderer.invoke('app:setup'),
  getAiInfo: () => ipcRenderer.invoke('app:ai-info'),
  onSetupComplete: callback => { ipcRenderer.on('setup:complete', (_event, id) => callback(id)); },
});
