'use strict';
// The only bridge between the QR Generator page and the rest of the computer (window.qrgen).
// Each function maps to one handler in main.js; the signing key never reaches the page.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (fn) => {
  const h = (e, data) => fn(data);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('qrgen', {
  info: () => ipcRenderer.invoke('app:info'),
  issue: (fields) => ipcRenderer.invoke('license:issue', fields),
  picture: (id) => ipcRenderer.invoke('license:picture', { id }),
  save: (id) => ipcRenderer.invoke('license:save', { id }),
  history: () => ipcRenderer.invoke('history:list'),
  removeHistory: (id) => ipcRenderer.invoke('history:remove', { id }),
  exportHistory: () => ipcRenderer.invoke('history:export'),
  copy: (text) => ipcRenderer.invoke('clipboard:write', { text }),
  window: (cmd) => ipcRenderer.send('window', cmd),
  onWindowState: listen('window:state')
});
