const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopSettings', {
  progress: () => ipcRenderer.invoke('settings:progress'),
  load: () => ipcRenderer.invoke('settings:load'),
  pick: (kind) => ipcRenderer.invoke('settings:pick', kind),
  test: (values) => ipcRenderer.invoke('settings:test', values),
  install: (values) => ipcRenderer.invoke('settings:install', values),
  save: (values) => ipcRenderer.invoke('settings:save', values),
});
