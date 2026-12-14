'use strict';
// Bridge of the setup window (assets/setup.html) to lib/setup.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  info: () => ipcRenderer.invoke('setup:info'),
  choose: (cur) => ipcRenderer.invoke('setup:choose', cur),
  install: (o) => ipcRenderer.invoke('setup:install', o),
  launch: (exe) => ipcRenderer.invoke('setup:launch', exe),
  close: () => ipcRenderer.invoke('setup:close'),
  onProgress: (f) => ipcRenderer.on('setup:progress', (e, p) => f(p))
});
