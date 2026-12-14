'use strict';
// Builds the branded Eagle Engine's icons and logos (settings for eagle_IIMS/shared/node/make-icons.js). Run with: electron scripts/make-icons.js
const path = require('path');
const makeIcons = require('../../../node/make-icons');

makeIcons({
  root: path.join(__dirname, '..'),
  web: path.join(__dirname, '..', '..', '..', '..', 'IDE', 'server', 'web', 'public'),
  icon: { source: 'EagleEngine.png', name: 'eagle' },
  logo: { source: 'logo.png', tile: { x: 528, y: 20, w: 482, h: 468 }, tileSize: [241, 234], mark: { x: 566, y: 36, w: 408, h: 306 }, markSize: [136, 102] }, // Eagle Engine tile of the logo sheet
  tray: true,
  assetsMark: true
});
