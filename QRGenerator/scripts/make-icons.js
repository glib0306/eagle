'use strict';
// Builds QR Generator's icons and logos (settings for eagle_IIMS/shared/node/make-icons.js). Run with: electron scripts/make-icons.js
const path = require('path');
const makeIcons = require('../../shared/node/make-icons');

makeIcons({
  root: path.join(__dirname, '..'),
  web: path.join(__dirname, '..', 'web', 'public'),
  icon: { source: 'QRGenerator.png', name: 'qrgenerator' },
  logo: { mark: { x: 40, y: 40, w: 920, h: 720 } } // mark: eagle head and QR code, without the lettering
});
