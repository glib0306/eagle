'use strict';
// How EagleIDE.exe is packaged (settings for eagle_IIMS/shared/node/package-app.js), shared by scripts/package.js
// (dist/, the installed IDE) and scripts/iso.js (the installation image). out: another output folder.
const path = require('path');

module.exports = function settings(ROOT, out) {
  return {
    root: ROOT,
    out,
    name: 'EagleIDE',
    productName: 'Eagle IIMS IDE',
    icon: 'ide.ico',
    description: 'Eagle IIMS IDE - no-code development, administration and build of Windows and web applications, with its built-in Eagle Engine',
    keep: /^\/(package\.json|main\.js|preload\.js|lib(\/.*)?|web(\/dist(\/.*)?)?|assets(\/(?!source)[^/]*)?)$/,
    runtimeModules: [{ name: 'ws' }],
    copy: [['node/eagle-client.js', 'lib/eagle-client.js'], ['node/license.js', 'lib/license.js']],
    buildEngine: true, // Build & Publish: Windows exe, web edition and branded servers (shells/server)
    requires: ['web/dist/index.html', 'build/server/runtime/node.exe', 'build/server/bin/eagle-engine.js'],
    extraResource: [path.join(ROOT, 'build', 'server')]
  };
};
