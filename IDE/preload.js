'use strict';
// The only bridge between the Eagle IIMS IDE page and the rest of the computer (window.eagleide).
// Each function maps to one handler in main.js; nothing else from Electron or Node.js is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

// Errors reach the page as plain messages, without Electron's "Error invoking remote method '…': Error:" prefix.
const invoke = (channel, arg) => ipcRenderer.invoke(channel, arg).catch((e) => {
  throw new Error(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
});
const listen = (channel) => (fn) => {
  const h = (e, data) => fn(data);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('eagleide', {
  getSettings: () => invoke('settings:get'),
  setSettings: (patch) => invoke('settings:set', patch),
  identity: () => invoke('server:identity'),
  discover: (port) => invoke('server:discover', { port }),
  login: (username, password) => invoke('auth:login', { username, password }),
  loginMfa: (mfaToken, code) => invoke('auth:mfa', { mfaToken, code }),
  localLogin: () => invoke('auth:local'),
  setup: (o) => invoke('auth:setup', o),
  logout: () => invoke('auth:logout'),
  authState: () => invoke('auth:state'),
  license: () => invoke('license:status'),
  api: (method, path, body, contentType) => invoke('api', { method, path, body, contentType }),
  saveFile: (opts) => invoke('file:save', opts),
  download: (opts) => invoke('file:download', opts),
  openFile: (opts) => invoke('file:open', opts || {}),
  savePdf: (opts) => invoke('pdf:save', opts),
  modbusRead: (opts) => invoke('modbus:read', opts),
  appBuildInfo: (code) => invoke('app:buildInfo', { code }),
  appChooseDir: () => invoke('app:chooseDir'),
  appBuild: (opts) => invoke('app:build', opts),
  appShowBuild: (p) => invoke('app:showBuild', { path: p }),
  onAppProgress: listen('app:progress'),
  serverBuildInfo: () => invoke('server:buildInfo'),
  serverChooseDist: () => invoke('server:chooseDist'),
  serverBuild: (opts) => invoke('server:build', opts),
  openServerConsole: () => invoke('shell:openServer'),
  copyText: (text) => invoke('clipboard:write', { text }),
  readText: () => invoke('clipboard:read'),
  // Android APK (shared/node/build/android-build.js): import an Android Studio project, build it offline.
  androidToolchain: () => invoke('android:toolchain'),
  androidList: () => invoke('android:list'),
  androidImport: (kind, p) => invoke('android:import', { kind, path: p }),
  androidBuild: (id, variant) => invoke('android:build', { id, variant }),
  androidRemove: (id) => invoke('android:remove', { id }),
  androidShow: (p) => invoke('android:show', { path: p }),
  androidSaveApk: (p) => invoke('android:saveApk', { path: p }),
  onAndroidLog: listen('android:log'),
  onAndroidProgress: listen('android:progress'),
  // Node app (shared/node/build/node-build.js): import a Node.js project, build it offline (website, desktop exe, server exe).
  nodeToolchain: () => invoke('node:toolchain'),
  nodeList: () => invoke('node:list'),
  nodeImport: (kind, p) => invoke('node:import', { kind, path: p }),
  nodeRefresh: (id) => invoke('node:refresh', { id }),
  nodeBuild: (id, o) => invoke('node:build', Object.assign({ id }, o || {})),
  nodePrepare: () => invoke('node:prepare'),
  nodeImportPack: (kind) => invoke('node:importPack', { kind }),
  nodeRemove: (id) => invoke('node:remove', { id }),
  nodeShow: (p) => invoke('node:show', { path: p }),
  nodeOpen: (p) => invoke('node:open', { path: p }),
  onNodeLog: listen('node:log'),
  onNodeProgress: listen('node:progress'),
  // The Eagle Engine of this computer (lib/local-server.js): status, start, stop, restart, log, folder, start with the IDE.
  localServer: () => invoke('local:status'),
  localServerStart: () => invoke('local:start'),
  localServerStop: () => invoke('local:stop'),
  localServerRestart: () => invoke('local:restart'),
  localServerLog: (n) => invoke('local:log', { n }),
  localServerOpen: (what) => invoke('local:open', { what }),
  onLocalServer: listen('local:progress'),
  // Live log lines of one execution (Server › Execution Control).
  watchExecution: (id, on) => invoke('exec:watch', { id, on }),
  pickSerial: (portId) => ipcRenderer.send('serial:pick', portId),
  window: (cmd) => ipcRenderer.send('window', cmd),
  // Editors in windows of their own: open, list, focus; from such a window, back to the main one or open an item there.
  popoutOpen: (tab) => invoke('popout:open', { tab }),
  popoutList: () => invoke('popout:list'),
  popoutFocus: (id) => invoke('popout:focus', { id }),
  popoutDock: () => invoke('popout:dock'),
  popoutOpenInMain: (tab) => invoke('popout:openInMain', { tab }),
  popoutProbe: (o) => invoke('popout:probe', o || {}),
  smokeShot: (o) => invoke('smoke:shot', o || {}),
  onPopoutDocked: listen('popout:docked'),
  onPopoutOpen: listen('popout:open'),
  onWsMessage: listen('ws:message'),
  onConnState: listen('conn:state'),
  onSerialPorts: listen('serial:ports'),
  onWindowState: listen('window:state')
});
