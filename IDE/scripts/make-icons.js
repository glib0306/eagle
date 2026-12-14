'use strict';
// Builds the IDE's icons and logos (settings for eagle_IIMS/shared/node/make-icons.js). Run with: electron scripts/make-icons.js
const path = require('path');
const makeIcons = require('../../shared/node/make-icons');

makeIcons({
  root: path.join(__dirname, '..'),
  web: path.join(__dirname, '..', 'web', 'public'),
  // Artwork: the eagle emblem (1536 x 1024). Icon = the emblem, square; tile = the emblem; mark = the eagle's head (4:3).
  icon: { source: 'IDE.png', name: 'ide', region: { x: 233, y: 0, w: 1024, h: 1024 } },
  logo: { source: 'logo.png', tile: { x: 233, y: 0, w: 1024, h: 1024 }, tileSize: [256, 256], mark: { x: 190, y: 175, w: 960, h: 720 }, markSize: [136, 102] },
  tray: true,
  assetsMark: true
});
