'use strict';
// Exposes the window controls used by the console title bar (window.eagleDesktop) and the splash progress feed.
// Nothing else from Electron or Node.js is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('eagleDesktop', {
  minimize: () => ipcRenderer.send('window', 'minimize'),
  maximize: () => ipcRenderer.send('window', 'maximize'),
  close: () => ipcRenderer.send('window', 'close'),
  onStatus: (fn) => ipcRenderer.on('status', (e, data) => fn(data))
});
