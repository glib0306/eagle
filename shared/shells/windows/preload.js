'use strict';
// What the Windows shell offers the Eagle App Runtime (window.eagleShell).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('eagleShell', {
  platform: 'windows',
  print: (html) => { ipcRenderer.invoke('shell:print', String(html || '')); },
  saveFile: (name, content) => ipcRenderer.invoke('shell:saveFile', { name: String(name || ''), content: String(content || '') })
});
