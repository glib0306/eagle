'use strict';
// Runs a command-line tool (tsc, vite, electron, ...) from the node_modules folder shared by the Eagle IIMS projects
// (eagle_IIMS/node_modules). npm 6, which comes with Node 12, only puts a project's own node_modules/.bin on the PATH,
// so the projects' npm scripts call their tools through this launcher: node ../tools/bin.js tsc -p web/tsconfig.json
// The tool is found through Node's module resolution from the current project folder, then run with this Node.
const path = require('path');
const { spawn } = require('child_process');

const TOOLS = { tsc: ['typescript', 'tsc'], vite: ['vite', 'vite'], electron: ['electron', 'electron'] };
const name = process.argv[2];
const t = TOOLS[name];
if (!t) { console.error('Unknown tool "' + name + '"; known: ' + Object.keys(TOOLS).join(', ')); process.exit(2); }
const pkgFile = require.resolve(t[0] + '/package.json', { paths: [process.cwd()] });
const pkg = require(pkgFile);
const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[t[1]];
const child = spawn(process.execPath, [path.join(path.dirname(pkgFile), rel)].concat(process.argv.slice(3)), { stdio: 'inherit', windowsHide: false });
child.on('exit', (code, signal) => process.exit(signal ? 1 : code));
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => child.kill(s)));
