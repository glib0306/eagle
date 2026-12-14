'use strict';
// Builds dist/QRGenerator-win32-x64/QRGenerator.exe (settings for eagle_IIMS/shared/node/package-app.js).
// The encrypted signing key (keys/license-signing.pem) goes into the package; it opens only with its passphrase.
const path = require('path');
const packageApp = require('../../shared/node/package-app');

packageApp({
  root: path.join(__dirname, '..'),
  name: 'QRGenerator',
  icon: 'qrgenerator.ico',
  description: 'QR Generator - Eagle IIMS 2.0 license issuer',
  keep: /^\/(package\.json|main\.js|preload\.js|lib(\/.*)?|keys(\/[^/]+\.pem)?|web(\/dist(\/.*)?)?|assets(\/(?!source)[^/]*)?)$/,
  runtimeModules: [{ name: 'qrcode', files: ['package.json', 'lib/core'] }, { name: 'dijkstrajs' }, { name: 'jsqr', files: ['package.json', 'dist'] }],
  copy: [['node/license.js', 'lib/license.js'], ['node/qr-bmp.js', 'lib/qr-bmp.js']],
  requires: ['web/dist/index.html', 'keys/license-signing.pem']
});
