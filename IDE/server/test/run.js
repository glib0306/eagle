'use strict';
// Eagle Engine integration tests. Runs an isolated Eagle Engine (ports 3100-3102, database bizdb_test)
// on Eagle Engine's own MySQL, plus a Modbus TCP simulator, and tests it over HTTP and WebSocket.
// The production database (bizdb) is never touched. Usage: npm test
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const assert = require('assert');
const { fork, spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
// Test MySQL port: 3317, or EAGLE_TEST_DB_PORT when another program already uses 3317.
const TEST_DB_PORT = Number(process.env.EAGLE_TEST_DB_PORT) || 3317;
const TEST_CONFIG = path.join(ROOT, 'config', 'test-server.json');
process.env.EAGLE_CONFIG = TEST_CONFIG;
const config = require('../src/core/config');
const mysqlInstance = require('../src/core/mysql-instance');
const sample = require('../tools/build-sample-package');

const API = 3101; const CONSOLE = 3100; const WS = 3102;
// Modbus simulator of the tests: its own port (1502 is the usual simulator port and may be taken by a running solution).
const SIM_PORT = Number(process.env.EAGLE_TEST_MODBUS_PORT) || 1512;
const ADMIN = { username: 'admin', password: 'Eagle#Root2026x' };
const TEST_LICENSE = path.join(ROOT, 'config', 'test-server.license');
const results = [];
let server = null; let sim = null;

function writeTestConfig() {
  const c = config.merge(config.DEFAULTS, {
    general: { serverName: 'Eagle Engine Test', serverId: 'ES-TEST', consolePort: CONSOLE, apiPort: API, wsPort: WS, logLevel: 'info' },
    paths: { projects: 'data/test/projects', packages: 'data/test/packages', data: 'data', logs: 'logs/test', backups: 'data/test/backups', updates: 'data/test/updates' },
    database: { database: 'bizdb_test', port: TEST_DB_PORT }, // own port: tests run beside a running Eagle Engine
    integration: { pollIntervalMs: 300, reconnectMs: 1000, commandTimeoutMs: 3000, measurementLogIntervalMs: 500 },
    security: { maxLoginAttempts: 3, lockoutMinutes: 1 },
    backup: { enabled: false, schedule: '0 2 * * *', keep: 3 }
  });
  fs.writeFileSync(TEST_CONFIG, JSON.stringify(c, null, 2));
  config.load();
}

let startedMysql = false;
async function resetTestDatabase() {
  const secrets = config.ensureSecrets();
  const st = await mysqlInstance.start(); // reuses the running instance or starts it
  startedMysql = !st.reused; // stopped again at the end, so the tests leave no MySQL running
  const conn = await mysqlInstance.rootConnect(secrets.dbRootPassword);
  await conn.query('DROP DATABASE IF EXISTS bizdb_test');
  await conn.end();
  await mysqlInstance.ensureAppDatabase(secrets);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const logFile = fs.openSync(path.join(ROOT, 'logs', 'test-server-output.log'), 'a');
    server = fork(path.join(ROOT, 'src', 'main.js'), [], { env: Object.assign({}, process.env, { EAGLE_CONFIG: TEST_CONFIG }), stdio: ['ignore', logFile, logFile, 'ipc'] });
    const t = setTimeout(() => reject(new Error('Test server did not start in 60 s')), 60000);
    server.on('message', (m) => { if (m && m.type === 'ready') { clearTimeout(t); resolve(); } });
    server.on('exit', (code) => { clearTimeout(t); reject(new Error('Test server exited with ' + code)); });
  });
}

function stopServer(hard) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    const s = server; server = null;
    s.removeAllListeners('exit');
    s.once('exit', () => resolve());
    if (hard) s.kill('SIGKILL'); else s.send({ type: 'shutdown' });
  });
}

// ---- HTTP client ----
function request(method, url, body, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const headers = Object.assign({}, o.headers || {});
    if (data) { headers['Content-Type'] = o.contentType || 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (o.token) headers.Authorization = 'Bearer ' + o.token;
    if (o.cookie) headers.Cookie = o.cookie;
    const req = http.request({ host: o.host || '127.0.0.1', port: o.port || API, method, path: url, headers }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, body: json, text, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// Runs a browser scenario in Electron's Chromium (test/browser.js, hidden window) and returns its result.
function runBrowser(scenario, args) {
  return new Promise((resolve, reject) => {
    const electron = require('electron'); // path of the Electron binary in the shared node_modules
    const env = Object.assign({}, process.env, { EAGLE_SCENARIO_ARGS: JSON.stringify(args) });
    delete env.ELECTRON_RUN_AS_NODE;
    const p = spawn(electron, [path.join(__dirname, 'browser.js'), path.join(__dirname, scenario)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let errText = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { errText += d; });
    const t = setTimeout(() => {
      p.kill();
      const steps = out.match(/@@STEP@@.*/g) || [];
      reject(new Error('Browser scenario did not finish in 5 minutes' + (steps.length ? '; it was at: ' + steps[steps.length - 1].slice(8) : '') + (errText ? '\n' + errText.slice(-600) : '')));
    }, 300000);
    p.on('exit', () => {
      clearTimeout(t);
      const m = /@@RESULT@@(.*)/.exec(out);
      if (!m) return reject(new Error('No result from the browser: ' + (errText || out).slice(-800)));
      resolve(JSON.parse(m[1]));
    });
  });
}

function client(token) {
  const c = {};
  ['get', 'post', 'put', 'delete'].forEach((m) => { c[m] = (url, body, o) => request(m.toUpperCase(), '/api' + url, body, Object.assign({ token }, o || {})); });
  return c;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, ms, what) {
  const until = Date.now() + (ms || 15000);
  let last;
  while (Date.now() < until) {
    last = await fn();
    if (last) return last;
    await sleep(200);
  }
  throw new Error('Timed out waiting for ' + (what || 'condition'));
}

async function runExec(api, type, target, input) {
  const r = await api.post('/executions', { type, target, input: input || {} });
  if (r.status !== 201) return { submitStatus: r.status, error: r.body && r.body.error };
  return waitFor(async () => {
    const e = await api.get('/executions/' + r.body.id);
    return ['completed', 'failed', 'cancelled'].indexOf(e.body.status) >= 0 ? e.body : null;
  }, 30000, type + ' ' + target);
}

async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); process.stdout.write('  PASS  ' + name + '\n'); }
  catch (e) { results.push({ name, ok: false, error: e.message }); process.stdout.write('  FAIL  ' + name + '\n        ' + e.message + '\n'); }
}

async function login(username, password) {
  const r = await request('POST', '/api/auth/login', { username, password, client: 'api' });
  return r;
}

async function main() {
  writeTestConfig();
  try { fs.unlinkSync(TEST_LICENSE); } catch (e) { /* starts unlicensed */ }
  try { fs.rmdirSync(path.join(ROOT, 'data', 'test', 'updates'), { recursive: true }); } catch (e) { /* not there yet */ }
  console.log('Preparing isolated test database bizdb_test');
  await resetTestDatabase();
  sim = fork(path.join(ROOT, 'tools', 'modbus-sim.js'), [String(SIM_PORT)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  await new Promise((r) => sim.once('message', r));
  console.log('Starting test Eagle Engine');
  await startServer();

  let admin; let token;
  const ids = {};

  console.log('\nFoundation');
  await test('health check reports database OK', async () => {
    const r = await request('GET', '/api/health');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.database.ok, true);
  });
  await test('first-run setup creates the System Administrator once', async () => {
    const id = await request('GET', '/api/system/identity');
    assert.strictEqual(id.body.setupRequired, true);
    const weak = await request('POST', '/api/auth/setup', { username: 'admin', password: 'short' });
    assert.strictEqual(weak.status, 400);
    const retired = await request('POST', '/api/auth/setup', { username: 'x3admin', password: ADMIN.password, client: 'termbench' });
    assert.strictEqual(retired.status, 400);
    const r = await request('POST', '/api/auth/setup', { username: ADMIN.username, password: ADMIN.password, displayName: 'Administrator' });
    assert.strictEqual(r.status, 201, r.text);
    const again = await request('POST', '/api/auth/setup', { username: 'x2admin', password: ADMIN.password });
    assert.strictEqual(again.status, 409);
  });
  console.log('\nLicense (QR code license from QR Generator)');
  const issuer = require('../../../QRGenerator/lib/issuer');
  const L = issuer.L;
  const signKey = issuer.openKey();
  const here = L.machineId();
  const lic = (role, extra) => issuer.issue(Object.assign({ machineId: here, role, licensee: 'Test plant' }, extra || {}), signKey);
  // A code issued before the number of users was removed (it carried "users").
  const legacyLic = (users, role) => {
    const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const body = b64u(JSON.stringify({ v: 1, id: 'LEGACY' + users + role.slice(0, 3).toUpperCase(), mid: here, users, role, name: 'Old plant', iat: '2026-12-01', exp: null }));
    return 'EGL1-' + body + '.' + b64u(require('crypto').sign(null, Buffer.from('EGL1.' + body), signKey));
  };
  let licAdmin;
  await test('without a license nobody can sign in; status and machine ID stay available', async () => {
    const s = await request('GET', '/api/license');
    assert.strictEqual(s.status, 200); assert.strictEqual(s.body.licensed, false); assert.strictEqual(s.body.machineId, here);
    const r = await login(ADMIN.username, ADMIN.password);
    assert.strictEqual(r.status, 403); assert.ok(/not licensed/.test(r.body.error), r.text);
    assert.strictEqual((await request('GET', '/api/dashboard', undefined, {})).status, 401);
  });
  await test('changed, foreign-computer and expired license codes are refused', async () => {
    const good = lic('advanced').code;
    const tampered = good.replace(/\.(.)/, (m, c) => '.' + (c === 'A' ? 'B' : 'A'));
    const forged = good.split('.')[0].replace(/^EGL1-/, 'EGL1-') + '.' + Buffer.alloc(64).toString('base64').replace(/=+$/, '');
    const other = lic('advanced', { machineId: 'AAAAA-BBBBB-CCCCC-DDDDD' }).code;
    const expired = lic('advanced', { expires: '2020-01-31' }).code;
    for (const [code, re] of [[tampered, /damaged|not issued/], [forged, /damaged|not issued/], [other, /for computer AAAAA/], [expired, /expired/], ['hello', /not an Eagle/]]) {
      const r = await request('POST', '/api/license', { code });
      assert.strictEqual(r.status, 400, r.text); assert.ok(re.test(r.body.error), r.body.error);
    }
    assert.strictEqual((await request('GET', '/api/license')).body.licensed, false);
  });
  await test('QR code picture (.bmp) license is installed on the server computer', async () => {
    const issued = lic('beginner');
    const file = path.join(ROOT, 'logs', 'test-license.bmp');
    fs.writeFileSync(file, issued.bmp);
    const code = issuer.QR.readQrFile(file); // what the console page does with the picture
    fs.unlinkSync(file);
    assert.strictEqual(code, issued.code);
    const r = await request('POST', '/api/license', { code });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.body.licensed, true); assert.ok(!('users' in r.body.license)); assert.strictEqual(r.body.license.role, 'beginner');
    assert.ok(r.body.features.indexOf('interface') >= 0 && r.body.features.indexOf('script') < 0);
    assert.ok(L.verify(r.body.code, { machineId: here }).ok, 'clients can check the code the server sends');
    // Once licensed, only an administrator may replace the license.
    assert.strictEqual((await request('POST', '/api/license', { code: lic('advanced').code })).status, 401);
    const cli = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'bin', 'eagle-engine.js'), '--license-status'], { env: Object.assign({}, process.env, { EAGLE_CONFIG: TEST_CONFIG }), encoding: 'utf8', windowsHide: true });
    assert.strictEqual(cli.status, 0, cli.stdout + cli.stderr); assert.strictEqual(JSON.parse(cli.stdout).license.role, 'beginner');
    licAdmin = client((await login(ADMIN.username, ADMIN.password)).body.token);
  });
  await test('no limit on users: everyone may be signed in at the same time', async () => {
    const viewer = (await licAdmin.get('/roles')).body.items.find((x) => x.code === 'production_operator');
    for (const u of ['licuser1', 'licuser2']) {
      const c = await licAdmin.post('/users', { username: u, displayName: u, password: 'Licensed#2026x', roleIds: [viewer.id], mustChangePassword: false });
      assert.strictEqual(c.status, 201, c.text);
    }
    const one = await login('licuser1', 'Licensed#2026x');
    assert.strictEqual(one.status, 200, one.text);
    assert.strictEqual((await login('licuser1', 'Licensed#2026x')).status, 200, 'a signed-in user may sign in again');
    const two = await login('licuser2', 'Licensed#2026x');
    assert.strictEqual(two.status, 200, two.text);
    assert.strictEqual((await request('GET', '/api/license')).body.usersOnline, 3, 'administrator, licuser1 and licuser2');
    await request('POST', '/api/auth/logout', {}, { token: two.body.token });
    const sessions = await licAdmin.get('/sessions');
    for (const s of (sessions.body.items || []).filter((x) => x.username === 'licuser1')) await licAdmin.delete('/sessions/' + s.id);
    assert.strictEqual((await request('GET', '/api/license')).body.usersOnline, 1);
  });
  await test('license role limits development functions on the server', async () => {
    const deny = async (p, body) => { const r = await licAdmin.post(p, body); assert.strictEqual(r.status, 403, p + ' ' + r.text); assert.ok(/license role/.test(r.body.error), r.body.error); assert.strictEqual(r.body.details.license, 'role'); };
    const pass = async (p, body) => { const r = await licAdmin.post(p, body); assert.ok(r.status !== 403, p + ' ' + r.text); };
    await deny('/scripts', { code: 'LicScript', name: 'x', source: 'return 1;' });
    await deny('/workflows', { code: 'LicFlow', name: 'x', definition: {} });
    await deny('/activities', { code: 'LicAct', name: 'x', type: 'scripting', script: 'x' });
    await deny('/resources', { kind: 'datamodel', code: 'LicModel', name: 'x' });
    await deny('/packages/build', { projectId: 1 });
    await pass('/activities', { code: 'LicAct', name: '', type: 'simple' }); // reaches validation (400)
    await pass('/resources', { kind: 'form', code: '', name: '' });
    assert.strictEqual((await licAdmin.get('/scripts')).status, 200, 'viewing is not limited');
    // Medium opens scripts and workflows, but not hardware or package building.
    assert.strictEqual((await licAdmin.post('/license', { code: lic('medium').code })).status, 200);
    await pass('/scripts', { code: '', name: '' });
    await deny('/packages/build', { projectId: 1 });
    await deny('/models', { code: 'LicModel', name: 'x' });
    await deny('/models-plugins', { name: 'x', files: [] });
    await pass('/models/AnyModel/predict', { row: {} }); // using a deployed model is open to every role (404 here)
  });
  await test('a license issued for 1 user (before) is accepted and no longer limits users or computers', async () => {
    assert.strictEqual((await licAdmin.post('/license', { code: legacyLic(1, 'advanced') })).status, 200);
    const cur = (await licAdmin.get('/license')).body.license;
    assert.ok(cur.role === 'advanced' && !('users' in cur) && !('localOnly' in cur), JSON.stringify(cur));
    // installation details name the license in force (the license itself stays on /license)
    const inst = (await licAdmin.get('/installation')).body;
    assert.ok(/^Advanced role · Old plant$/.test(inst.license) && inst.usage && Array.isArray(inst.thirdParty), JSON.stringify(inst));
    const lan =require('../src/core/netutil').primaryLanAddress();
    if (lan) {
      const r = await new Promise((resolve, reject) => {
        http.get({ host: lan, port: API, path: '/api/health', localAddress: lan }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); }).on('error', reject);
      });
      assert.ok(!/own computer only/.test(r.text), r.text); // 200, or 403 only when the address is outside the allowed networks
    }
    assert.strictEqual((await request('GET', '/api/health')).status, 200, 'this computer is allowed');
    const other = await login('licuser2', 'Licensed#2026x');
    assert.strictEqual(other.status, 200, 'a second user signs in: the old number is not used');
    await request('POST', '/api/auth/logout', {}, { token: other.body.token });
    // Full license for the rest of the tests; removing it needs settings.manage.
    assert.strictEqual((await request('DELETE', '/api/license')).status, 401);
    const full = await licAdmin.post('/license', { code: lic('advanced').code });
    assert.strictEqual(full.status, 200); assert.strictEqual(full.body.license.role, 'advanced');
  });

  await test('login issues a session token; wrong password is rejected', async () => {
    assert.strictEqual((await login('admin', 'wrong-password')).status, 401);
    const r = await login(ADMIN.username, ADMIN.password);
    assert.strictEqual(r.status, 200); assert.ok(r.body.token);
    token = r.body.token; admin = client(token);
  });
  await test('API requires authentication', async () => {
    assert.strictEqual((await request('GET', '/api/dashboard')).status, 401);
    assert.strictEqual((await request('GET', '/api/dashboard', undefined, { token: 'deadbeef' })).status, 401);
  });
  await test('console cookie session needs the anti-CSRF header for changes', async () => {
    const r = await request('POST', '/api/auth/login', ADMIN, { port: CONSOLE });
    const cookie = String(r.headers['set-cookie'][0]).split(';')[0];
    assert.ok(/HttpOnly/.test(r.headers['set-cookie'][0]));
    assert.strictEqual((await request('GET', '/api/dashboard', undefined, { port: CONSOLE, cookie })).status, 200);
    assert.strictEqual((await request('POST', '/api/ecu/pause', {}, { port: CONSOLE, cookie })).status, 403);
    assert.strictEqual((await request('POST', '/api/ecu/start', {}, { port: CONSOLE, cookie, headers: { 'X-Requested-With': 'EagleIIMS' } })).status, 200);
  });
  await test('only known clients sign in: retired or unknown programs are refused', async () => {
    for (const client of ['retired-workbench', 'old-admin-tool', 'unknown-terminal']) {
      const r = await request('POST', '/api/auth/login', Object.assign({ client }, ADMIN));
      assert.strictEqual(r.status, 400, client + ': ' + r.status);
    }
    const r = await request('POST', '/api/auth/login', Object.assign({ client: 'ide' }, ADMIN));
    assert.strictEqual(r.status, 200); assert.ok(r.body.token, 'the IDE gets a token, not a cookie');
  });
  await test('the web port opens the App Runtime; there is no browser console', async () => {
    const r = await request('GET', '/', undefined, { port: CONSOLE });
    assert.strictEqual(r.status, 302); assert.ok(/\/run\/$/.test(r.headers.location), r.headers.location);
    assert.strictEqual((await request('GET', '/settings', undefined, { port: CONSOLE })).status, 404);
  });
  await test('dashboard, system status and runtime environment', async () => {
    const d = await admin.get('/dashboard');
    assert.strictEqual(d.status, 200); assert.strictEqual(d.body.counts.activities, 0); assert.strictEqual(d.body.ecu.status, 'running');
    const s = await admin.get('/system/status');
    assert.ok(s.body.env.some((e) => e.id === 'mysql' && /5\.6\.51/.test(e.version)));
    assert.ok(s.body.env.some((e) => e.id === 'node' && e.ok));
  });

  console.log('\nPackages');
  const v100 = JSON.stringify(sample.build('1.0.0'));
  const v110 = JSON.stringify(sample.build('1.1.0'));
  await test('import validates checksum and registers the package', async () => {
    const tampered = JSON.parse(v100); tampered.contents.scripts[0].source += '\n// changed';
    const bad = await admin.post('/packages/import', JSON.stringify(tampered), { contentType: 'text/plain' });
    assert.strictEqual(bad.status, 400); assert.ok(bad.body.details.some((d) => /Checksum/.test(d)));
    const r = await admin.post('/packages/import', v100, { contentType: 'text/plain' });
    assert.strictEqual(r.status, 201, r.text); ids.pkg100 = r.body.id;
    const again = await admin.post('/packages/import', v100, { contentType: 'text/plain' });
    assert.strictEqual(again.status, 200); assert.strictEqual(again.body.alreadyRegistered, true);
  });
  await test('incompatible package is rejected', async () => {
    const doc = sample.build('9.0.0'); doc.manifest.requires.eagleEngine = '>=3.0.0';
    doc.checksum = require('../src/packages/manager').checksum(doc.manifest, doc.contents);
    const r = await admin.post('/packages/import', JSON.stringify(doc), { contentType: 'text/plain' });
    assert.strictEqual(r.status, 400); assert.ok(/requires Eagle Engine/.test(r.body.details.join(' ')));
  });
  await test('install package and deploy its project', async () => {
    const r = await admin.post('/packages/' + ids.pkg100 + '/install');
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.body.status, 'installed');
    const notDeployed = await admin.post('/executions', { type: 'activity', target: 'BA_Echo', input: {} });
    assert.strictEqual(notDeployed.status, 409);
    const p = (await admin.get('/projects')).body.items.find((x) => x.code === 'EagleSamples');
    ids.sampleProject = p.id;
    const d = await admin.post('/projects/' + p.id + '/deploy');
    assert.strictEqual(d.body.status, 'deployed');
  });

  console.log('\nBusiness Activities, Scripts and Workflows');
  await test('simple activity executes', async () => {
    const e = await runExec(admin, 'activity', 'BA_Echo', { hello: 'world' });
    assert.strictEqual(e.status, 'completed'); assert.strictEqual(e.output.hello, 'world');
  });
  await test('scripting activity validates input and output', async () => {
    const e = await runExec(admin, 'activity', 'BA_CalculateQuality', { good: 98, reject: 2 });
    assert.strictEqual(e.status, 'completed', e.error); assert.strictEqual(e.output.quality, 98); assert.strictEqual(e.output.passed, true);
    const bad = await admin.post('/executions', { type: 'activity', target: 'BA_CalculateQuality', input: { reject: 1 } });
    assert.strictEqual(bad.status, 400); assert.ok(/good is required/.test(bad.body.error));
    const typeErr = await admin.post('/executions', { type: 'activity', target: 'BA_CalculateQuality', input: { good: 'many' } });
    assert.strictEqual(typeErr.status, 400);
  });
  await test('process activity runs a conditional + parallel workflow', async () => {
    const e = await runExec(admin, 'activity', 'BA_QualityCheck', { good: 90, reject: 10 });
    assert.strictEqual(e.status, 'completed', e.error); assert.strictEqual(e.output.decision, 'rejected');
    const w = await runExec(admin, 'workflow', 'WF_QualityCheck', { good: 99, reject: 1 });
    assert.strictEqual(w.status, 'completed', w.error); assert.strictEqual(w.output.decision, 'accepted');
    assert.ok(w.logs.some((l) => /Parallel join/.test(l.message)), 'parallel join logged');
    assert.ok(w.logs.some((l) => /Lot accepted/.test(l.message)), 'activity in branch ran');
  });
  await test('workflow fails cleanly when a script throws', async () => {
    const e = await runExec(admin, 'workflow', 'WF_QualityCheck', { good: 0, reject: 0 });
    assert.strictEqual(e.status, 'failed'); assert.ok(/No quantities reported/.test(e.error));
  });

  // Project with test scripts and workflows created through the catalogue API.
  const proj = await admin.post('/projects', { code: 'TestScripts', name: 'Test scripts', domain: 'common' });
  ids.testProject = proj.body.id;
  async function script(code, source, timeoutMs) {
    const r = await admin.post('/scripts', { code, name: code, source, projectId: ids.testProject, timeoutMs });
    assert.strictEqual(r.status, 201, r.text);
  }
  await test('script validation rejects syntax errors', async () => {
    const r = await admin.post('/scripts', { code: 'BS_Bad', name: 'bad', source: 'return {', projectId: ids.testProject });
    assert.strictEqual(r.status, 400);
    const v = await admin.post('/scripts/validate', { source: 'let x = ;' });
    assert.strictEqual(v.body.ok, false);
  });
  await test('sandbox hides require/process and blocks code generation', async () => {
    await script('BS_Probe', "return { r: typeof require, p: typeof process, m: typeof module, t: typeof setTimeout, g: typeof globalThis.process };");
    await script('BS_Escape', "return this.constructor.constructor('return process')().env;");
    await script('BS_Eval', "return eval('1 + 1');");
    await script('BS_BridgeEscape', "const f = eagle.log.constructor; return f('return process')().pid;");
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const probe = await runExec(admin, 'script', 'BS_Probe');
    assert.deepStrictEqual(probe.output, { r: 'undefined', p: 'undefined', m: 'undefined', t: 'undefined', g: 'undefined' });
    for (const code of ['BS_Escape', 'BS_Eval', 'BS_BridgeEscape']) {
      const e = await runExec(admin, 'script', code);
      assert.strictEqual(e.status, 'failed', code + ' must fail but returned ' + JSON.stringify(e.output));
    }
  });
  await test('script timeout and memory limit are enforced', async () => {
    await script('BS_Loop', 'while (true) {}', 2000);
    await script('BS_Memory', 'const a = []; while (true) a.push(new Array(1e6).fill(7));', 20000);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const t = Date.now();
    const loop = await runExec(admin, 'script', 'BS_Loop');
    assert.strictEqual(loop.status, 'failed'); assert.ok(/timed out/.test(loop.error), loop.error); assert.ok(Date.now() - t < 10000);
    const mem = await runExec(admin, 'script', 'BS_Memory');
    assert.strictEqual(mem.status, 'failed'); assert.ok(/memory|exited/i.test(mem.error), mem.error);
  });
  await test('scripts call activities through eagle.call', async () => {
    await script('BS_Caller', "const r = await eagle.call('BA_CalculateQuality', { good: 50, reject: 50 }); eagle.progress(100); return { q: r.quality };");
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const e = await runExec(admin, 'script', 'BS_Caller');
    assert.strictEqual(e.status, 'completed', e.error); assert.strictEqual(e.output.q, 50);
  });

  console.log('\nExecution control');
  const twoTimers = { nodes: [{ id: 's', type: 'start' }, { id: 't1', type: 'timer', duration: 1500 }, { id: 't2', type: 'timer', duration: 1500 }, { id: 't3', type: 'timer', duration: 1500 }, { id: 'a', type: 'assign', assign: { done: 'true' } }, { id: 'e', type: 'end' }],
    flows: [{ from: 's', to: 't1' }, { from: 't1', to: 't2' }, { from: 't2', to: 't3' }, { from: 't3', to: 'a' }, { from: 'a', to: 'e' }] };
  await test('invalid workflow definitions are rejected', async () => {
    const r = await admin.post('/workflows', { code: 'WF_Bad', name: 'bad', projectId: ids.testProject, definition: { nodes: [{ id: 'x', type: 'start' }], flows: [] } });
    assert.strictEqual(r.status, 400); assert.ok(r.body.details.length);
  });
  await test('cancel a running activity', async () => {
    const r = await admin.post('/executions', { type: 'activity', target: 'BA_Delay', input: { ms: 20000 } });
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'running', 5000, 'running');
    const c = await admin.post('/executions/' + r.body.id + '/cancel');
    assert.strictEqual(c.status, 200);
    const e = await waitFor(async () => { const x = await admin.get('/executions/' + r.body.id); return x.body.status === 'cancelled' ? x.body : null; }, 5000, 'cancelled');
    assert.ok(/Cancelled/.test(e.error));
  });
  await test('workflow steps: a loop over a list and a while loop, a notification with variables, an error path and an error end', async () => {
    const N = (id, type, o) => Object.assign({ id, type, name: id }, o || {});
    const F = (from, to, o) => Object.assign({ id: from + '_' + to, from, to }, o || {});
    const loop = { nodes: [N('s', 'start'), N('init', 'assign', { assign: { total: '0', n: '0' } }), N('each', 'loop', { mode: 'each', items: 'vars.list', as: 'x' }),
      N('add', 'assign', { assign: { total: 'total + x' } }), N('again', 'loop', { mode: 'while', condition: 'n < 3', max: 5 }), N('inc', 'assign', { assign: { n: 'n + 1' } }),
      N('tell', 'notify', { recipients: ['user:{{who}}'], title: 'Loop total {{total}}', body: 'Rounds {{n}} for {{list}}', output: 'told' }), N('e', 'end')],
    flows: [F('s', 'init'), F('init', 'each'), F('each', 'add'), F('add', 'each'), F('each', 'again', { isDefault: true }), F('again', 'inc'), F('inc', 'again'), F('again', 'tell', { isDefault: true }), F('tell', 'e')] };
    const w = await admin.post('/workflows', { code: 'WF_Loops', name: 'Loops', projectId: ids.testProject, definition: loop });
    assert.strictEqual(w.status, 201, w.text);
    // An error path: the failing activity goes to a notification and then an error end with the message.
    const errs = { nodes: [N('s', 'start'), N('calc', 'activity', { ref: 'BA_CalculateQuality', input: { good: "'many'" }, onError: 'path' }), N('ok', 'end'),
      N('warn', 'notify', { recipients: ['role:system_admin'], title: 'Quality failed', body: '{{lastError}}' }), N('stop', 'error', { message: 'Stopped: {{lastError}}' })],
    flows: [F('s', 'calc'), F('calc', 'ok'), F('calc', 'warn', { isError: true }), F('warn', 'stop')] };
    assert.strictEqual((await admin.post('/workflows', { code: 'WF_ErrPath', name: 'Error path', projectId: ids.testProject, definition: errs })).status, 201);
    // Checked when saved
    const bad = await admin.post('/workflows', { code: 'WF_BadLoop', name: 'bad', projectId: ids.testProject, definition: { nodes: [N('s', 'start'), N('l', 'loop', { items: 'vars.list' }), N('n', 'notify', { recipients: ['admin'], title: '' }), N('e', 'end')], flows: [F('s', 'l'), F('l', 'n'), F('n', 'e')] } });
    assert.strictEqual(bad.status, 400);
    const d = bad.body.details.join(' | ');
    assert.ok(/one body flow and one default flow/.test(d) && /must be user:<name> or role:<code>/.test(d) && /needs a title/.test(d), d);
    await admin.post('/projects/' + ids.testProject + '/deploy');

    const e = await runExec(admin, 'workflow', 'WF_Loops', { list: [4, 5, 6], who: 'admin' });
    assert.strictEqual(e.status, 'completed', e.error);
    assert.strictEqual(e.output.total, 15); assert.strictEqual(e.output.n, 3); assert.strictEqual(e.output.told, 1); assert.strictEqual(e.output.xIndex, 2);
    assert.ok(e.logs.some((l) => /Loop each done after 3 round/.test(l.message)) && e.logs.some((l) => /Notification tell sent to 1 user/.test(l.message)), e.logs.map((l) => l.message).join(' / '));
    const msg = (await admin.get('/messages')).body.items.find((m) => m.title === 'Loop total 15');
    assert.ok(msg && msg.body === 'Rounds 3 for [4,5,6]' && msg.category === 'process', JSON.stringify(msg));
    const notList = await runExec(admin, 'workflow', 'WF_Loops', { list: 'abc', who: 'admin' });
    assert.strictEqual(notList.status, 'failed'); assert.ok(/is not a list/.test(notList.error), notList.error);
    const nobody = await runExec(admin, 'workflow', 'WF_Loops', { list: [], who: 'nobody_here' });
    assert.strictEqual(nobody.status, 'failed'); assert.ok(/No active user among the recipients user:nobody_here/.test(nobody.error), nobody.error);

    const f = await runExec(admin, 'workflow', 'WF_ErrPath', {});
    assert.strictEqual(f.status, 'failed');
    assert.ok(/^Stopped: /.test(f.error) && /good/.test(f.error), f.error);
    assert.ok(f.logs.some((l) => /taking the error path/.test(l.message)), 'error path logged');
    assert.ok((await admin.get('/messages')).body.items.some((m) => m.title === 'Quality failed'), 'error path notification');
  });
  await test('pause and resume a workflow', async () => {
    const w = await admin.post('/workflows', { code: 'WF_Timers', name: 'Timers', projectId: ids.testProject, definition: twoTimers });
    assert.strictEqual(w.status, 201, w.text);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const r = await admin.post('/executions', { type: 'workflow', target: 'WF_Timers' });
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'running', 5000);
    await admin.post('/executions/' + r.body.id + '/pause');
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'paused', 6000, 'paused');
    await admin.post('/executions/' + r.body.id + '/resume');
    const e = await waitFor(async () => { const x = await admin.get('/executions/' + r.body.id); return x.body.status === 'completed' ? x.body : null; }, 15000, 'completed');
    assert.strictEqual(e.output.done, true);
  });
  await test('workflow is recovered after a server crash', async () => {
    const r = await admin.post('/executions', { type: 'workflow', target: 'WF_Timers' });
    await waitFor(async () => { const x = await admin.get('/executions/' + r.body.id); return x.body.status === 'running' && x.body.hasState; }, 8000, 'saved state');
    await stopServer(true);
    await startServer();
    const e = await waitFor(async () => { const x = await admin.get('/executions/' + r.body.id); return x.body.status === 'completed' ? x.body : null; }, 20000, 'recovered completion');
    assert.ok(e.logs.some((l) => /resuming from the last saved step/.test(l.message)));
    const interrupted = await admin.get('/executions?status=failed&q=BA_Delay');
    assert.strictEqual(interrupted.status, 200);
  });
  await test('idempotency key prevents duplicate executions', async () => {
    const a = await admin.post('/executions', { type: 'activity', target: 'BA_Echo', input: { n: 1 }, idempotencyKey: 'order-1001' });
    const b = await admin.post('/executions', { type: 'activity', target: 'BA_Echo', input: { n: 1 }, idempotencyKey: 'order-1001' });
    assert.strictEqual(a.status, 201); assert.strictEqual(b.status, 200); assert.strictEqual(a.body.id, b.body.id); assert.strictEqual(b.body.duplicate, true);
  });
  await test('stopped domain service blocks its activities', async () => {
    await admin.post('/services/mes/stop');
    const r = await admin.post('/executions', { type: 'activity', target: 'BA_CalculateQuality', input: { good: 1 } });
    assert.strictEqual(r.status, 503);
    assert.strictEqual((await admin.post('/executions', { type: 'activity', target: 'BA_Echo' })).status, 201);
    await admin.post('/services/mes/start');
    assert.strictEqual((await admin.post('/executions', { type: 'activity', target: 'BA_CalculateQuality', input: { good: 1 } })).status, 201);
  });
  await test('ECU pause holds queued executions until resumed', async () => {
    await admin.post('/ecu/pause');
    const r = await admin.post('/executions', { type: 'activity', target: 'BA_Echo' });
    await sleep(800);
    assert.strictEqual((await admin.get('/executions/' + r.body.id)).body.status, 'queued');
    await admin.post('/ecu/resume');
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'completed', 5000);
  });

  console.log('\nScheduler and Business Events');
  await test('schedule trigger fires', async () => {
    const t = await admin.post('/triggers', { name: 'Every 2 s', kind: 'schedule', scheduleExpr: '@every 2s', targetType: 'activity', targetCode: 'BA_Echo', input: { from: 'schedule' } });
    assert.strictEqual(t.status, 201, t.text);
    await waitFor(async () => (await admin.get('/triggers')).body.items.find((x) => x.id === t.body.id).fireCount >= 1, 6000, 'fire');
    await admin.delete('/triggers/' + t.body.id);
    assert.strictEqual((await admin.post('/triggers', { name: 'bad', kind: 'schedule', scheduleExpr: '61 * * * *', targetType: 'activity', targetCode: 'BA_Echo' })).status, 400);
  });
  await test('event subscription with filter, duplicate detection', async () => {
    const t = await admin.post('/triggers', { name: 'On quality', kind: 'event', eventCode: 'sample.quality.checked', filterExpr: 'event.ok == true', targetType: 'activity', targetCode: 'BA_Echo' });
    assert.strictEqual(t.status, 201, t.text);
    const p1 = await admin.post('/events/publish', { code: 'sample.quality.checked', payload: { ok: true, lot: 'L1' }, eventUid: 'lot-L1' });
    assert.strictEqual(p1.body.triggered, 1);
    const dup = await admin.post('/events/publish', { code: 'sample.quality.checked', payload: { ok: true, lot: 'L1' }, eventUid: 'lot-L1' });
    assert.strictEqual(dup.body.duplicate, true);
    const p2 = await admin.post('/events/publish', { code: 'sample.quality.checked', payload: { ok: false } });
    assert.strictEqual(p2.body.triggered, 0);
    const sys = await admin.post('/events/publish', { code: 'device.alarm', payload: {} });
    assert.strictEqual(sys.status, 403);
    const ex = await waitFor(async () => (await admin.get('/executions?q=BA_Echo&limit=5')).body.items.find((x) => x.triggerType === 'event' && x.status === 'completed'), 5000, 'event execution');
    assert.strictEqual(ex.input.event.lot, 'L1');
  });

  console.log('\nCPS devices');
  await test('register simulated device; readings, alarms and verified commands', async () => {
    const d = await admin.post('/devices', { code: 'SIM-01', name: 'Simulated line sensor', type: 'sensor', protocol: 'sim', config: { spikeEvery: 4 } });
    assert.strictEqual(d.status, 201, d.text); ids.sim = d.body.id;
    const temp = await admin.post('/devices/' + ids.sim + '/channels', { code: 'TEMP', name: 'Temperature', direction: 'in', unit: 'C', minValue: 0, maxValue: 100, lowLimit: 5, highLimit: 98 });
    assert.strictEqual(temp.status, 201, temp.text); ids.temp = temp.body.id;
    const noLimits = await admin.post('/devices/' + ids.sim + '/channels', { code: 'V2', name: 'Valve 2', direction: 'out' });
    assert.strictEqual(noLimits.status, 400);
    const valve = await admin.post('/devices/' + ids.sim + '/channels', { code: 'VALVE', name: 'Valve', direction: 'out', minValue: 0, maxValue: 100, unit: '%' });
    ids.valve = valve.body.id;
    await waitFor(async () => { const x = await admin.get('/devices/' + ids.sim); return ['online', 'warning'].indexOf(x.body.status) >= 0 && x.body.channels.find((c) => c.code === 'TEMP').value !== null; }, 10000, 'online with values');
    await waitFor(async () => (await admin.get('/cps/events?deviceId=' + ids.sim)).body.items.some((e) => e.eventType === 'alarm'), 10000, 'alarm event');
    const ok = await admin.post('/channels/' + ids.valve + '/command', { value: 42, reason: 'Open valve for test' });
    assert.strictEqual(ok.status, 200, ok.text); assert.strictEqual(ok.body.status, 'verified'); assert.strictEqual(ok.body.verified_value, 42);
    assert.strictEqual((await admin.post('/channels/' + ids.valve + '/command', { value: 150, reason: 'too high' })).status, 409);
    assert.strictEqual((await admin.post('/channels/' + ids.temp + '/command', { value: 1, reason: 'input write' })).status, 409);
    assert.strictEqual((await admin.post('/channels/' + ids.valve + '/command', { value: 10 })).status, 400);
  });
  await test('Modbus TCP device: read input register, write and verify holding register', async () => {
    const d = await admin.post('/devices', { code: 'MB-01', name: 'Modbus test PLC', type: 'plc', protocol: 'modbus-tcp', host: '127.0.0.1', port: SIM_PORT, unitId: 1 });
    assert.strictEqual(d.status, 201, d.text);
    const badAddr = await admin.post('/devices/' + d.body.id + '/channels', { code: 'X', name: 'x', address: 'ZZ:1' });
    assert.strictEqual(badAddr.status, 400);
    await admin.post('/devices/' + d.body.id + '/channels', { code: 'TEMP', name: 'Temperature', address: 'IR:0', dataType: 'int16', scale: 0.1, unit: 'C' });
    const sp = await admin.post('/devices/' + d.body.id + '/channels', { code: 'SP', name: 'Speed setpoint', direction: 'out', address: 'HR:10', dataType: 'uint16', minValue: 0, maxValue: 1000 });
    const dev = await waitFor(async () => { const x = await admin.get('/devices/' + d.body.id); return x.body.status === 'online' && x.body.channels.find((c) => c.code === 'TEMP').value !== null ? x.body : null; }, 10000, 'modbus online');
    const t = dev.channels.find((c) => c.code === 'TEMP').value;
    assert.ok(t > 15 && t < 35, 'temperature ' + t);
    const cmd = await admin.post('/channels/' + sp.body.id + '/command', { value: 500, reason: 'Set speed' });
    assert.strictEqual(cmd.body.status, 'verified', cmd.text);
  });
  await test('unreachable device is reported offline', async () => {
    const d = await admin.post('/devices', { code: 'MB-DOWN', name: 'Unreachable PLC', type: 'plc', protocol: 'modbus-tcp', host: '127.0.0.1', port: 1599 });
    await admin.post('/devices/' + d.body.id + '/channels', { code: 'A', name: 'A', address: 'HR:0', dataType: 'uint16' });
    await sleep(2500);
    const x = await admin.get('/devices/' + d.body.id);
    assert.strictEqual(x.body.status, 'offline'); assert.ok(x.body.statusMessage);
    const unsupported = await admin.post('/devices', { code: 'USB-01', name: 'USB device', type: 'other', protocol: 'usb' });
    assert.strictEqual(unsupported.status, 201, unsupported.text);
    await waitFor(async () => (await admin.get('/devices/' + unsupported.body.id)).body.status === 'unsupported', 5000, 'unsupported');
  });

  console.log('\nMore protocols: Modbus RTU, serial text devices, MQTT, HTTP/JSON, cameras');
  {
    const procs = [];
    const startTool = async (file, args) => { const p = fork(path.join(ROOT, 'tools', file), args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }); procs.push(p); await new Promise((r) => p.once('message', r)); return p; };
    const jpeg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, n), Buffer.from([0xff, 0xd9])]);
    const plant = { temp: 21.5, tank: { level: 40 }, pump: 0 };
    let pic = 0;
    const web = http.createServer((req, res) => {
      if (req.url === '/api/status') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(plant)); }
      if (req.url === '/api/pump' && req.method === 'PUT') { let b = ''; req.on('data', (d) => { b += d; }); return req.on('end', () => { plant.pump = JSON.parse(b).pump; res.end('{}'); }); }
      if (req.url === '/cam/snap.jpg') {
        if (req.headers.authorization !== 'Basic ' + Buffer.from('viewer:Cam#2026').toString('base64')) { res.statusCode = 401; return res.end(); }
        res.setHeader('Content-Type', 'image/jpeg'); return res.end(jpeg(pic++ % 3));
      }
      res.statusCode = 404; res.end();
    });
    let sp = 12;
    const lineDev = net.createServer((sock) => {
      const t = setInterval(() => sock.write('TEMP:24.5 HUM=61\r\nSP:' + sp + '\r\n'), 200);
      sock.on('data', (d) => { const m = /SP=(-?\d+(?:\.\d+)?)/.exec(String(d)); if (m) sp = Number(m[1]); });
      sock.on('close', () => clearInterval(t)); sock.on('error', () => {});
    });
    const dev = async (body, channels) => {
      const d = await admin.post('/devices', body);
      assert.strictEqual(d.status, 201, d.text);
      for (const c of channels) { const r = await admin.post('/devices/' + d.body.id + '/channels', c); assert.strictEqual(r.status, 201, c.code + ': ' + r.text); }
      return d.body.id;
    };
    const online = (id, codes, ms) => waitFor(async () => { const x = (await admin.get('/devices/' + id)).body; return x.status === 'online' && codes.every((c) => { const ch = x.channels.find((y) => y.code === c); return ch && ch.value !== null && ch.quality === 'good'; }) ? x : null; }, ms || 20000, 'device online with values');
    const command = async (id, code, value) => { const ch = (await admin.get('/devices/' + id)).body.channels.find((c) => c.code === code); return admin.post('/channels/' + ch.id + '/command', { value, reason: 'Protocol test' }); };
    try {
      await new Promise((r) => web.listen(1887, '127.0.0.1', r));
      await new Promise((r) => lineDev.listen(1888, '127.0.0.1', r));
      await startTool('modbus-sim.js', ['1522', 'rtu', '5']);
      await startTool('mqtt-broker.js', ['1886', 'eagle:Mq#Test2026', '--device']);
      const opcSim = await startTool('opcua-sim.js', ['1889', '3000']);
      await startTool('s7-sim.js', ['1890', '1']);
      await test('protocol catalogue and settings are checked when devices and channels are registered', async () => {
        const protos = (await admin.get('/cps/protocols')).body.items;
        ['modbus-rtu', 'serial', 'mqtt', 'http', 'camera', 'opcua'].forEach((p) => assert.ok(protos.find((x) => x.code === p).available, p));
        assert.strictEqual(protos.find((x) => x.code === 'plc-s7').available, true);
        assert.strictEqual(protos.find((x) => x.code === 'usb').available, false);
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-OPC', name: 'x', type: 'plc', protocol: 'opcua' })).status, 400, 'OPC UA needs the server host');
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-OPC', name: 'x', type: 'plc', protocol: 'opcua', host: '127.0.0.1', config: { path: 'a b' } })).status, 400, 'endpoint path');
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-MQ', name: 'x', type: 'sensor', protocol: 'mqtt' })).status, 400, 'MQTT needs the broker host');
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-SER', name: 'x', type: 'sensor', protocol: 'serial', config: { port: 'LPT1' } })).status, 400);
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-RTU', name: 'x', type: 'plc', protocol: 'modbus-rtu', config: { port: 'COM3', parity: 'sometimes' } })).status, 400);
        const cam = await admin.post('/devices', { code: 'BAD-CAM', name: 'x', type: 'camera', protocol: 'camera', host: '127.0.0.1', port: 1899 });
        assert.strictEqual((await admin.post('/devices/' + cam.body.id + '/channels', { code: 'X', name: 'x', address: 'zoom' })).status, 400);
        assert.strictEqual((await admin.post('/devices/' + cam.body.id + '/channels', { code: 'X', name: 'x', address: 'online', direction: 'out', minValue: 0, maxValue: 1 })).status, 400);
        await admin.delete('/devices/' + cam.body.id);
      });
      await test('Modbus RTU through a serial device server and through the serial bridge; a missing COM port is reported', async () => {
        const gw = await dev({ code: 'RTU-GW', name: 'RTU via gateway', type: 'plc', protocol: 'modbus-rtu', host: '127.0.0.1', port: 1522, unitId: 5 },
          [{ code: 'TEMP', name: 'Temperature', address: 'IR:0', dataType: 'int16', scale: 0.1, unit: 'C' }, { code: 'SP', name: 'Setpoint', direction: 'out', address: 'HR:4', dataType: 'uint16', minValue: 0, maxValue: 500 }]);
        const x = await online(gw, ['TEMP']);
        const t = x.channels.find((c) => c.code === 'TEMP').value;
        assert.ok(t > 15 && t < 35, 'temperature ' + t);
        const cmd = await command(gw, 'SP', 321);
        assert.strictEqual(cmd.body.status, 'verified', cmd.text);
        const ser = await dev({ code: 'RTU-SER', name: 'RTU on a serial line', type: 'plc', protocol: 'modbus-rtu', unitId: 5, config: { port: 'TCP:127.0.0.1:1522', baudRate: 19200, parity: 'even' } },
          [{ code: 'SP', name: 'Setpoint', direction: 'out', address: 'HR:4', dataType: 'uint16', minValue: 0, maxValue: 500 }]);
        const y = await online(ser, ['SP'], 30000);
        assert.strictEqual(y.channels[0].value, 321, 'reads what the gateway wrote');
        assert.strictEqual((await command(ser, 'SP', 123)).body.status, 'verified');
        const wrongUnit = await dev({ code: 'RTU-U9', name: 'Wrong unit', type: 'plc', protocol: 'modbus-rtu', host: '127.0.0.1', port: 1522, unitId: 9 }, [{ code: 'A', name: 'a', address: 'HR:0', dataType: 'uint16' }]);
        await waitFor(async () => { const z = (await admin.get('/devices/' + wrongUnit)).body; return z.status === 'offline' && /timed out/.test(z.statusMessage || '') ? z : null; }, 15000, 'unit 9 does not answer');
        const com = await dev({ code: 'RTU-COM', name: 'Missing port', type: 'plc', protocol: 'modbus-rtu', unitId: 1, config: { port: 'COM250' } }, []);
        const z = await waitFor(async () => { const d = (await admin.get('/devices/' + com)).body; return d.status === 'offline' && /COM250/.test(d.statusMessage || '') ? d : null; }, 30000, 'COM250 reported');
        assert.ok(/does not exist/.test(z.statusMessage), z.statusMessage);
        for (const id of [wrongUnit, com]) await admin.delete('/devices/' + id);
      });
      await test('serial text device: readings from its lines, a verified setpoint write', async () => {
        const id = await dev({ code: 'LINE-01', name: 'Text sensor', type: 'sensor', protocol: 'serial', config: { port: 'TCP:127.0.0.1:1888', baudRate: 9600 } },
          [{ code: 'TEMP', name: 'Temperature', address: 'TEMP' }, { code: 'HUM', name: 'Humidity', address: 'hum' }, { code: 'SP', name: 'Setpoint', address: 'SP', direction: 'out', minValue: 0, maxValue: 50 }]);
        const x = await online(id, ['TEMP', 'HUM', 'SP'], 30000);
        assert.deepStrictEqual(['TEMP', 'HUM', 'SP'].map((c) => x.channels.find((y) => y.code === c).value), [24.5, 61, 12]);
        const cmd = await command(id, 'SP', 30);
        assert.strictEqual(cmd.body.status, 'verified', cmd.text); assert.strictEqual(sp, 30);
      });
      await test('Siemens S7: data block, merker and input reads; verified writes of a word, a bit and a merker; wrong slot refused; addresses checked', async () => {
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-S7', name: 'x', type: 'plc', protocol: 'plc-s7' })).status, 400, 'S7 needs the PLC host');
        assert.strictEqual((await admin.post('/devices', { code: 'BAD-S7', name: 'x', type: 'plc', protocol: 'plc-s7', host: '127.0.0.1', config: { slot: 99 } })).status, 400, 'slot range');
        const id = await dev({ code: 'S7-01', name: 'Line PLC (S7-1200)', type: 'plc', protocol: 'plc-s7', host: '127.0.0.1', port: 1890, config: { rack: 0, slot: 1 } },
          [{ code: 'TEMP', name: 'Temperature', address: 'DB1.DBD0', dataType: 'float', unit: 'C' }, { code: 'SP', name: 'Setpoint', address: 'DB1.DBW4', dataType: 'int16', direction: 'out', minValue: 0, maxValue: 1000 },
            { code: 'PUMP', name: 'Pump', address: 'DB1.DBX6.0', dataType: 'bool', direction: 'out', minValue: 0, maxValue: 1 }, { code: 'RUN', name: 'Running', address: 'I0.0', dataType: 'bool' },
            { code: 'CNT', name: 'Merker word', address: 'MW10', dataType: 'uint16', direction: 'out', minValue: 0, maxValue: 65535 }]);
        for (const [address, dataType, direction] of [['DB1.DBX0', 'bool', 'in'], ['DB1.DBW0', 'float', 'in'], ['I0.1', 'bool', 'out'], ['DB0.DBW0', 'int16', 'in'], ['XY12', 'int16', 'in']]) {
          const r = await admin.post('/devices/' + id + '/channels', { code: 'BAD', name: 'bad', address, dataType, direction, minValue: 0, maxValue: 1 });
          assert.strictEqual(r.status, 400, address + ' ' + dataType + ' ' + direction + ' accepted');
        }
        const x = await online(id, ['TEMP', 'SP', 'PUMP', 'RUN', 'CNT'], 20000);
        const val = (c) => x.channels.find((y) => y.code === c).value;
        assert.ok(val('TEMP') > 20 && val('TEMP') < 23, 'temperature ' + val('TEMP'));
        assert.deepStrictEqual([val('SP'), val('PUMP'), val('RUN'), val('CNT')], [300, 0, 1, 0]);
        for (const [code, v] of [['SP', 450], ['PUMP', 1], ['CNT', 4321]]) {
          const cmd = await command(id, code, v);
          assert.strictEqual(cmd.body.status, 'verified', code + ': ' + cmd.text);
        }
        await waitFor(async () => { const y = (await admin.get('/devices/' + id)).body; return ['SP', 'PUMP', 'CNT'].map((c) => y.channels.find((z) => z.code === c).value).join() === '450,1,4321' ? y : null; }, 10000, 'written values read back');
        const wrong = await dev({ code: 'S7-SLOT', name: 'Wrong slot', type: 'plc', protocol: 'plc-s7', host: '127.0.0.1', port: 1890, config: { rack: 0, slot: 2 } }, [{ code: 'A', name: 'a', address: 'DB1.DBW4', dataType: 'int16' }]);
        await waitFor(async () => { const z = (await admin.get('/devices/' + wrong)).body; return z.status === 'offline' && /rack 0, slot 2/.test(z.statusMessage || '') ? z : null; }, 15000, 'the CPU in slot 2 does not exist');
        for (const d of [id, wrong]) await admin.delete('/devices/' + d);
      });
      await test('serial formats: a weighing scale, a GPS receiver (NMEA, checksums checked) and an RFID / barcode scanner whose codes become events (HW-001)', async () => {
        const nmea = (s) => { let x = 0; for (let i = 0; i < s.length; i++) x ^= s.charCodeAt(i); return '$' + s + '*' + ('0' + x.toString(16).toUpperCase()).slice(-2); };
        const feeds = {
          1892: 'ST,GS,+0012.345kg\r\n',
          1893: nmea('GPGGA,123519,3113.824,N,12128.422,E,1,08,0.9,12.5,M,0.0,M,,') + '\r\n' + nmea('GPRMC,123519,A,3113.824,N,12128.422,E,10.0,84.4,230394,,') + '\r\n' + '$GPGGA,123520,8959.000,N,00000.000,E,1,99,0.9,1.0,M,,,,*00\r\n'
        };
        const servers = [];
        for (const p of Object.keys(feeds)) {
          const s = net.createServer((sock) => { const t = setInterval(() => sock.write(feeds[p]), 200); sock.on('close', () => clearInterval(t)); sock.on('error', () => {}); });
          await new Promise((r) => s.listen(Number(p), '127.0.0.1', r)); servers.push(s);
        }
        const scanner = net.createServer((sock) => { sock.on('error', () => {}); setTimeout(() => sock.write('4006381333931\r\nE200 3412 0123 4567\r\n'), 800); });
        await new Promise((r) => scanner.listen(1894, '127.0.0.1', r)); servers.push(scanner);
        const made = [];
        try {
          assert.strictEqual((await admin.post('/devices', { code: 'BAD-FMT', name: 'x', type: 'sensor', protocol: 'serial', config: { port: 'TCP:127.0.0.1:1892', format: 'morse' } })).status, 400, 'unknown format');
          const scale = await dev({ code: 'SCALE-01', name: 'Platform scale', type: 'meter', protocol: 'serial', config: { port: 'TCP:127.0.0.1:1892', baudRate: 9600, format: 'scale' } },
            [{ code: 'W', name: 'Weight', address: 'WEIGHT', unit: 'kg' }, { code: 'ST', name: 'Stable', address: 'STABLE', dataType: 'bool' }]);
          made.push(scale);
          const s = await online(scale, ['W', 'ST'], 30000);
          assert.deepStrictEqual(['W', 'ST'].map((c) => s.channels.find((y) => y.code === c).value), [12.345, 1]);
          const gps = await dev({ code: 'GPS-01', name: 'Truck GPS', type: 'sensor', protocol: 'serial', config: { port: 'TCP:127.0.0.1:1893', baudRate: 4800, format: 'nmea' } },
            ['LAT', 'LON', 'ALT', 'SATS', 'SPEED'].map((a) => ({ code: a, name: a, address: a })));
          made.push(gps);
          const g = await online(gps, ['LAT', 'LON', 'ALT', 'SATS', 'SPEED'], 30000);
          const gv = (c) => g.channels.find((y) => y.code === c).value;
          assert.ok(Math.abs(gv('LAT') - 31.2304) < 1e-4 && Math.abs(gv('LON') - 121.4737) < 1e-4, 'position ' + gv('LAT') + ', ' + gv('LON'));
          assert.deepStrictEqual([gv('ALT'), gv('SATS'), gv('SPEED')], [12.5, 8, 18.52], 'a sentence with a wrong checksum is ignored');
          const sc = await dev({ code: 'SCAN-01', name: 'Dock RFID reader', type: 'other', protocol: 'serial', config: { port: 'TCP:127.0.0.1:1894', baudRate: 9600, format: 'scanner' } },
            [{ code: 'N', name: 'Scans', address: 'SCANS' }]);
          made.push(sc);
          const ev = await waitFor(async () => { const d = (await admin.get('/devices/' + sc)).body; const msgs = (d.events || []).map((e) => e.message); return msgs.indexOf('Scanned 4006381333931') >= 0 && msgs.indexOf('Scanned E200 3412 0123 4567') >= 0 ? d : null; }, 20000, 'scanned codes as device events');
          await waitFor(async () => { const d = (await admin.get('/devices/' + sc)).body; return d.channels[0].value === 2 ? d : null; }, 10000, 'two scans counted');
          assert.ok(ev.events.some((e) => e.eventType === 'scan'), 'event type scan');
        } finally {
          servers.forEach((x) => x.close());
          for (const id of made) await admin.delete('/devices/' + id);
        }
      });
      await test('MQTT: wrong password refused; JSON and plain topics read; a command verified by the device state', async () => {
        const bad = await dev({ code: 'MQ-BAD', name: 'bad login', type: 'gateway', protocol: 'mqtt', host: '127.0.0.1', port: 1886, config: { username: 'eagle', password: 'nope' } }, [{ code: 'T', name: 't', address: 'farm/sim/hum' }]);
        await waitFor(async () => /bad user name or password/.test((await admin.get('/devices/' + bad)).body.statusMessage || ''), 15000, 'refused login');
        await admin.delete('/devices/' + bad);
        const id = await dev({ code: 'MQ-01', name: 'Greenhouse', type: 'gateway', protocol: 'mqtt', host: '127.0.0.1', port: 1886, config: { username: 'eagle', password: 'Mq#Test2026', qos: 1 } },
          [{ code: 'TEMP', name: 'Temperature', address: 'farm/sim/temp#t', unit: 'C' }, { code: 'HUM', name: 'Humidity', address: 'farm/sim/hum', unit: '%' }, { code: 'FAN', name: 'Fan', address: 'farm/sim/fan > farm/sim/fan/set', direction: 'out', dataType: 'bool', minValue: 0, maxValue: 1 }]);
        const x = await online(id, ['TEMP', 'HUM', 'FAN']);
        const t = x.channels.find((c) => c.code === 'TEMP').value;
        assert.ok(t >= 19 && t <= 25, 'temp ' + t);
        assert.strictEqual(x.channels.find((c) => c.code === 'FAN').value, 0);
        const cmd = await command(id, 'FAN', 1);
        assert.strictEqual(cmd.body.status, 'verified', cmd.text);
        assert.strictEqual((await admin.post('/devices/' + id + '/channels', { code: 'X', name: 'x', address: 'farm/+/temp' })).status, 400, 'no wildcards');
      });
      await test('OPC UA: browse, typed reads, verified writes in the node type, a read-only node refused, channel renewed', async () => {
        const id = await dev({ code: 'OPC-01', name: 'Tank PLC (OPC UA)', type: 'plc', protocol: 'opcua', host: '127.0.0.1', port: 1889, config: { path: 'eagle' } },
          [{ code: 'LEVEL', name: 'Tank level', address: 'ns=1;s=Tank1.Level', unit: '%' }, { code: 'COUNT', name: 'Counter', address: 'ns=1;i=1001' },
            { code: 'PUMP', name: 'Pump', address: 'ns=1;s=Tank1.Pump', direction: 'out', dataType: 'bool', minValue: 0, maxValue: 1 },
            { code: 'SPEED', name: 'Motor speed', address: 'ns=1;s=Motor.Speed', direction: 'out', scale: 0.1, minValue: 0, maxValue: 300, unit: 'rpm' },
            { code: 'FIXED', name: 'Read-only value', address: 'ns=1;s=Fixed', direction: 'out', minValue: 0, maxValue: 10 }]);
        assert.strictEqual((await admin.post('/devices/' + id + '/channels', { code: 'X', name: 'x', address: 'Tank1.Level' })).status, 400, 'node id syntax');
        assert.strictEqual((await admin.post('/devices/' + id + '/channels', { code: 'X', name: 'x', address: 'ns=1;g=not-a-guid' })).status, 400);
        const top = await admin.get('/devices/' + id + '/browse');
        assert.strictEqual(top.status, 200, top.text);
        const plantNode = top.body.items.find((x) => x.displayName === 'Plant');
        assert.ok(plantNode && plantNode.nodeClass === 'Object', JSON.stringify(top.body));
        const vars = (await admin.get('/devices/' + id + '/browse?node=' + encodeURIComponent(plantNode.nodeId))).body.items;
        assert.deepStrictEqual(vars.filter((x) => x.nodeId === 'ns=1;s=Tank1.Level' || x.nodeId === 'ns=1;s=Tank1.Pump').map((x) => x.dataType), ['Double', 'Boolean']);
        assert.strictEqual((await admin.get('/devices/' + id + '/browse?node=bogus')).status, 400);
        assert.strictEqual((await admin.get('/devices/' + ids.sim + '/browse')).status, 400, 'only OPC UA devices');
        const x = await online(id, ['LEVEL', 'COUNT', 'PUMP', 'SPEED', 'FIXED']);
        const lv = x.channels.find((c) => c.code === 'LEVEL').value;
        assert.ok(lv >= 40 && lv <= 60, 'level ' + lv);
        assert.strictEqual(x.channels.find((c) => c.code === 'SPEED').value, 120, 'Int16 1200 x 0.1');
        const pump = await command(id, 'PUMP', 1);
        assert.strictEqual(pump.body.status, 'verified', pump.text); assert.strictEqual(pump.body.verified_value, 1);
        const speed = await command(id, 'SPEED', 250);
        assert.strictEqual(speed.body.status, 'verified', speed.text); assert.strictEqual(speed.body.verified_value, 250);
        const fixed = await command(id, 'FIXED', 5);
        assert.notStrictEqual(fixed.body.status, 'verified', fixed.text);
        assert.ok(/BadNotWritable/.test(fixed.text), fixed.text);
        await sleep(4000); // the simulator's channel lifetime is 3 s: the client renews it at 2.25 s and keeps reading
        const stats = await new Promise((r) => { opcSim.once('message', r); opcSim.send('stats'); });
        assert.ok(stats.stats.renewals >= 1, JSON.stringify(stats));
        const later = await online(id, ['LEVEL', 'COUNT'], 5000);
        assert.ok(later.channels.find((c) => c.code === 'COUNT').value > x.channels.find((c) => c.code === 'COUNT').value, 'still reading after renewal');
      });
      await test('HTTP/JSON device and an IP camera: values, a verified PUT, the latest picture, a refused login', async () => {
        const id = await dev({ code: 'HTTP-01', name: 'Pump controller', type: 'machine', protocol: 'http', host: '127.0.0.1', port: 1887 },
          [{ code: 'TEMP', name: 'Temperature', address: '/api/status#temp' }, { code: 'LEVEL', name: 'Tank level', address: '/api/status#tank.level' },
            { code: 'PUMP', name: 'Pump', address: '/api/status#pump > PUT /api/pump', direction: 'out', dataType: 'bool', minValue: 0, maxValue: 1 }]);
        const x = await online(id, ['TEMP', 'LEVEL', 'PUMP']);
        assert.deepStrictEqual(['TEMP', 'LEVEL', 'PUMP'].map((c) => x.channels.find((y) => y.code === c).value), [21.5, 40, 0]);
        const cmd = await command(id, 'PUMP', 1);
        assert.strictEqual(cmd.body.status, 'verified', cmd.text); assert.strictEqual(plant.pump, 1);
        const cam = await dev({ code: 'CAM-01', name: 'Hall camera', type: 'camera', protocol: 'camera', host: '127.0.0.1', port: 1887, config: { snapshotPath: '/cam/snap.jpg', username: 'viewer', password: 'Cam#2026' } },
          [{ code: 'ONLINE', name: 'Online', address: 'online', dataType: 'bool' }, { code: 'CHANGED', name: 'Picture change', address: 'changed', unit: '%' }]);
        const c = await online(cam, ['ONLINE', 'CHANGED']);
        assert.strictEqual(c.channels.find((y) => y.code === 'ONLINE').value, 1);
        const snap = await request('GET', '/api/devices/' + cam + '/snapshot', undefined, { token, raw: true });
        assert.strictEqual(snap.status, 200); assert.ok(/image\/jpeg/.test(snap.headers['content-type']), JSON.stringify(snap.headers));
        assert.strictEqual((await request('GET', '/api/devices/' + id + '/snapshot', undefined, { token })).status, 404, 'not a camera');
        const nope = await dev({ code: 'CAM-02', name: 'Locked camera', type: 'camera', protocol: 'camera', host: '127.0.0.1', port: 1887, config: { snapshotPath: '/cam/snap.jpg' } }, [{ code: 'ONLINE', name: 'Online', address: 'online' }]);
        const n = await waitFor(async () => { const d = (await admin.get('/devices/' + nope)).body; const o = d.channels[0]; return o.value === 0 ? d : null; }, 15000, 'camera without login reads offline');
        assert.ok(n);
      });
    } finally {
      // The devices go with their simulators (a serial device keeps trying to reopen its port otherwise).
      const left = (await admin.get('/devices')).body.items.filter((d) => ['RTU-GW', 'RTU-SER', 'LINE-01', 'MQ-01', 'HTTP-01', 'CAM-01', 'CAM-02'].indexOf(d.code) >= 0);
      for (const d of left) await admin.delete('/devices/' + d.id);
      procs.forEach((p) => { try { p.kill(); } catch (e) { /* gone */ } });
      web.close(); lineDev.close();
    }
  }
  console.log('\nSecurity');
  let op;
  await test('operator cannot command equipment directly or through activities', async () => {
    const roles = (await admin.get('/roles')).body.items;
    const opRole = roles.find((x) => x.code === 'production_operator');
    const c = await admin.post('/users', { username: 'operator1', displayName: 'Operator One', password: 'Operator#2026x', roleIds: [opRole.id], mustChangePassword: false });
    assert.strictEqual(c.status, 201, c.text);
    op = client((await login('operator1', 'Operator#2026x')).body.token);
    assert.strictEqual((await op.post('/channels/' + ids.valve + '/command', { value: 5, reason: 'try' })).status, 403);
    const act = await admin.post('/activities', { code: 'BA_SetValve', name: 'Set valve', type: 'simple', domain: 'cps', handler: 'cps.writeChannel', projectId: ids.testProject, config: { device: 'SIM-01', channel: 'VALVE' }, inputArgs: [{ name: 'value', type: 'number', required: true }] });
    assert.strictEqual(act.status, 201, act.text);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const e = await runExec(op, 'activity', 'BA_SetValve', { value: 7 });
    assert.strictEqual(e.status, 'failed'); assert.ok(/devices\.command/.test(e.error), e.error);
    const viaScript = await admin.post('/scripts', { code: 'BS_SneakyValve', name: 'sneaky', source: "return await eagle.call('BA_SetValve', { value: 9 });", projectId: ids.testProject });
    assert.strictEqual(viaScript.status, 201);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const s = await runExec(op, 'script', 'BS_SneakyValve');
    assert.strictEqual(s.status, 'failed'); assert.ok(/devices\.command/.test(s.error), s.error);
    const adminRun = await runExec(admin, 'activity', 'BA_SetValve', { value: 7 });
    assert.strictEqual(adminRun.status, 'completed', adminRun.error);
  });
  await test('operator cannot manage users, settings or packages', async () => {
    assert.strictEqual((await op.get('/users')).status, 403);
    assert.strictEqual((await op.put('/settings', { general: {} })).status, 403);
    assert.strictEqual((await op.post('/packages/' + ids.pkg100 + '/uninstall')).status, 403);
    assert.strictEqual((await op.post('/ecu/stop')).status, 403);
    assert.strictEqual((await op.get('/dashboard')).status, 200);
  });
  await test('privilege escalation is blocked', async () => {
    const perms = ['users.view', 'users.manage'];
    const role = await admin.post('/roles', { code: 'user_admin', name: 'User admin', permissions: perms });
    assert.strictEqual(role.status, 201, role.text);
    await admin.post('/users', { username: 'ua1', displayName: 'User Admin', password: 'UserAdmin#2026', roleIds: [role.body.id], mustChangePassword: false });
    const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
    const roles = (await admin.get('/roles')).body.items;
    const sysAdmin = roles.find((x) => x.code === 'system_admin'); const dev = roles.find((x) => x.code === 'developer');
    assert.strictEqual((await ua.post('/users', { username: 'evil1', displayName: 'Evil', password: 'Evil#Pass2026', roleIds: [sysAdmin.id] })).status, 403);
    assert.strictEqual((await ua.post('/users', { username: 'evil2', displayName: 'Evil', password: 'Evil#Pass2026', roleIds: [dev.id] })).status, 403);
    const me = (await ua.get('/users')).body.items.find((x) => x.username === 'ua1');
    assert.strictEqual((await ua.put('/users/' + me.id, { displayName: 'UA', roleIds: [role.body.id, sysAdmin.id] })).status, 403);
    const adminUser = (await ua.get('/users')).body.items.find((x) => x.username === 'admin');
    assert.strictEqual((await ua.post('/users/' + adminUser.id + '/deactivate')).status, 403);
    assert.strictEqual((await ua.post('/roles', { code: 'r2', name: 'r2', permissions: ['server.control'] })).status, 403);
    assert.strictEqual((await ua.post('/users', { username: 'okuser', displayName: 'Ok', password: 'Plain#Member2026', roleIds: [] })).status, 201);
    const self = (await admin.get('/users')).body.items.find((x) => x.username === 'admin');
    assert.strictEqual((await admin.post('/users/' + self.id + '/deactivate')).status, 409);
  });
  await test('user groups: the roles of a group reach its members at once, group messages, and the rules of giving roles hold', async () => {
    const roles = (await admin.get('/roles')).body.items;
    const rid = (c) => roles.find((x) => x.code === c).id;
    const dev = rid('developer'); const sys = rid('system_admin');
    const devPerms = roles.find((x) => x.code === 'developer').permissions;
    const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
    assert.strictEqual((await admin.post('/users', { username: 'grp1', displayName: 'Group member', password: 'GroupMember#2026', roleIds: [], mustChangePassword: false })).status, 201);
    const users = (await admin.get('/users')).body.items;
    const uid = (n) => users.find((x) => x.username === n).id;
    const g1 = client((await login('grp1', 'GroupMember#2026')).body.token);
    const me = async () => (await g1.get('/auth/me')).body.user;
    assert.deepStrictEqual((await me()).permissions, []);
    const c = await admin.post('/user-groups', { code: 'line_engineers', name: 'Line engineers', description: 'Engineers of line 1', roleIds: [dev], memberIds: [uid('grp1')] });
    assert.strictEqual(c.status, 201, c.text);
    const m1 = await me();
    assert.ok(m1.roles.some((x) => x.code === 'developer') && devPerms.every((p) => m1.permissions.indexOf(p) >= 0), JSON.stringify(m1));
    const listed = (await admin.get('/user-groups')).body.items.find((g) => g.code === 'line_engineers');
    assert.deepStrictEqual([listed.name, listed.roles.map((x) => x.code), listed.members.map((x) => x.username)], ['Line engineers', ['developer'], ['grp1']]);
    assert.ok((await admin.get('/users')).body.items.find((x) => x.username === 'grp1').groups.some((g) => g.code === 'line_engineers'), 'groups of a user');
    assert.strictEqual((await admin.post('/user-groups', { code: 'line_engineers', name: 'Again' })).status, 409);
    assert.strictEqual((await admin.post('/user-groups', { code: '1bad code', name: 'Bad' })).status, 400);
    // A message to the group reaches its members.
    const sent = await admin.post('/messages', { group: 'line_engineers', title: 'Group note' });
    assert.strictEqual(sent.body.sent, 1, sent.text);
    assert.ok((await g1.get('/messages')).body.items.some((m) => m.title === 'Group note'));
    assert.strictEqual((await admin.post('/messages', { group: 'no_such_group', title: 'x' })).status, 400);
    // ua1 (users.view and users.manage only) cannot give more than it holds through a group, nor change its own roles.
    assert.strictEqual((await ua.post('/user-groups', { code: 'ua_devs', name: 'Devs', roleIds: [dev] })).status, 403, 'cannot give developer');
    assert.strictEqual((await ua.post('/user-groups', { code: 'ua_admins', name: 'Admins', roleIds: [sys] })).status, 403, 'cannot give System Administrator');
    assert.strictEqual((await ua.put('/user-groups/' + c.body.id, { name: 'Line engineers', roleIds: [dev], memberIds: [uid('grp1'), uid('okuser')] })).status, 403, 'adding a member gives developer');
    const plain = await ua.post('/user-groups', { code: 'ua_plain', name: 'Plain', roleIds: [], memberIds: [uid('grp1'), uid('ua1')] });
    assert.strictEqual(plain.status, 201, 'a group without roles: ' + plain.text);
    const uaRole = (await admin.get('/users')).body.items.find((x) => x.username === 'ua1').roles[0].id;
    assert.strictEqual((await ua.put('/user-groups/' + plain.body.id, { name: 'Plain', roleIds: [uaRole], memberIds: [uid('grp1'), uid('ua1')] })).status, 403, 'own roles');
    // Taking a member out takes the group's roles away at once.
    assert.strictEqual((await ua.put('/user-groups/' + c.body.id, { name: 'Line engineers', roleIds: [dev], memberIds: [] })).status, 200);
    assert.deepStrictEqual((await me()).permissions, []);
    // System Administrator through a group: only a System Administrator changes that group.
    const adm = await admin.post('/user-groups', { code: 'root_admins', name: 'Administrators', roleIds: [sys], memberIds: [uid('grp1')] });
    assert.strictEqual(adm.status, 201, adm.text);
    assert.strictEqual((await me()).isSystemAdmin, true);
    assert.ok((await admin.get('/roles')).body.items.find((x) => x.code === 'system_admin').users >= 2, 'counted with group members');
    assert.strictEqual((await ua.put('/user-groups/' + adm.body.id, { name: 'Administrators', roleIds: [sys], memberIds: [] })).status, 403);
    assert.strictEqual((await ua.put('/user-groups/' + plain.body.id, { name: 'Plain', roleIds: [], memberIds: [uid('ua1')] })).status, 200, 'a group without roles changes no roles');
    assert.strictEqual((await admin.delete('/user-groups/' + adm.body.id)).status, 200);
    assert.strictEqual((await me()).isSystemAdmin, false);
    assert.strictEqual((await admin.get('/user-groups/' + adm.body.id)).status, 404);
    assert.ok((await admin.get('/logs/audit?action=group.update&limit=5')).body.items.length >= 1 && (await admin.get('/logs/audit?action=group.delete&limit=5')).body.items.length >= 1, 'audited');
    for (const g of [c.body.id, plain.body.id]) assert.strictEqual((await admin.delete('/user-groups/' + g)).status, 200);
  });
  await test('login lockout and administrator unlock', async () => {
    for (let i = 0; i < 3; i++) assert.strictEqual((await login('operator1', 'bad-password-' + i)).status, 401);
    const locked = await login('operator1', 'Operator#2026x');
    assert.strictEqual(locked.status, 401); assert.ok(/locked/.test(locked.body.error));
    const u = (await admin.get('/users')).body.items.find((x) => x.username === 'operator1');
    assert.strictEqual(u.locked, true);
    await admin.post('/users/' + u.id + '/unlock');
    assert.strictEqual((await login('operator1', 'Operator#2026x')).status, 200);
  });
  await test('deactivated user loses access immediately', async () => {
    const u = (await admin.get('/users')).body.items.find((x) => x.username === 'operator1');
    await admin.post('/users/' + u.id + '/deactivate');
    assert.strictEqual((await op.get('/dashboard')).status, 401);
    assert.strictEqual((await login('operator1', 'Operator#2026x')).status, 401);
  });

  await test('the IDE on this computer signs in without a password (one-time challenge, installation key); nothing else can', async () => {
    const crypto = require('crypto');
    const ls = require('../src/security/local-signin');
    const k = crypto.createHmac('sha256', config.loadSecrets().masterKey).update(ls.CONTEXT).digest();
    const proof = (nonce) => crypto.createHmac('sha256', k).update(nonce).digest('hex');
    const challenge = async () => { const c = await request('GET', '/api/auth/local'); assert.strictEqual(c.status, 200, c.text); return c.body; };
    const c1 = await challenge();
    assert.ok(c1.enabled && /^[0-9a-f]{48}$/.test(c1.nonce), JSON.stringify(c1));
    const wrong = await request('POST', '/api/auth/local', { nonce: c1.nonce, proof: proof('other') });
    assert.strictEqual(wrong.status, 401, 'a wrong proof is refused');
    assert.strictEqual((await request('POST', '/api/auth/local', { nonce: c1.nonce, proof: proof(c1.nonce) })).status, 401, 'a challenge is used once, even after a wrong answer');
    const c2 = await challenge();
    const ok = await request('POST', '/api/auth/local', { nonce: c2.nonce, proof: proof(c2.nonce) });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual(ok.body.user.username, 'admin', 'default: the first active system administrator');
    assert.ok(ok.body.user.isSystemAdmin && ok.body.token);
    assert.strictEqual((await client(ok.body.token).get('/users')).status, 200, 'the session works with the account\'s roles');
    assert.strictEqual((await request('POST', '/api/auth/local', { nonce: c2.nonce, proof: proof(c2.nonce) })).status, 401, 'no replay');
    const sessions = (await admin.get('/sessions')).body.items.filter((x) => x.username === 'admin' && x.client === 'ide');
    assert.ok(sessions.length >= 1, 'an IDE session is listed');
    const setPolicy = async (sec) => { const r = await admin.put('/security/policy', { security: sec }); assert.strictEqual(r.status, 200, r.text); };
    try {
      await setPolicy({ ideLocalUser: 'operator1' }); // deactivated in the test above
      let c = await challenge();
      let r = await request('POST', '/api/auth/local', { nonce: c.nonce, proof: proof(c.nonce) });
      assert.ok(r.status === 403 && /deactivated/.test(r.body.error), r.text);
      await setPolicy({ ideLocalUser: 'nobody' });
      c = await challenge();
      r = await request('POST', '/api/auth/local', { nonce: c.nonce, proof: proof(c.nonce) });
      assert.ok(r.status === 403 && /does not exist/.test(r.body.error), r.text);
      assert.strictEqual((await admin.put('/security/policy', { security: { ideLocalUser: 'x'.repeat(65) } })).status, 400, 'a username is checked');
      await setPolicy({ ideLocalSignIn: false, ideLocalUser: '' });
      assert.strictEqual((await challenge()).enabled, false, 'turned off: not offered');
      r = await request('POST', '/api/auth/local', { nonce: c2.nonce, proof: proof(c2.nonce) });
      assert.strictEqual(r.status, 403, 'turned off: refused');
    } finally { await setPolicy({ ideLocalSignIn: true, ideLocalUser: '' }); }
    // Another computer (here: this computer's network address instead of 127.0.0.1) is never offered it.
    assert.deepStrictEqual(ls.challenge({ socket: { remoteAddress: '192.168.1.5' } }), { enabled: false }, 'a LAN address inside the allowed networks is not offered it');
    assert.ok(ls.challenge({ socket: { remoteAddress: '::ffff:127.0.0.1' } }).enabled, 'IPv4 loopback written as IPv6');
    const nic = [].concat.apply([], Object.values(require('os').networkInterfaces())).find((x) => x.family === 'IPv4' && !x.internal);
    if (nic) {
      const far = await request('GET', '/api/auth/local', undefined, { host: nic.address });
      assert.ok(far.status === 403 || (far.status === 200 && far.body.enabled === false), far.status + ' ' + far.text); // 403: outside the allowed networks
      const c = await challenge();
      const r = await request('POST', '/api/auth/local', { nonce: c.nonce, proof: proof(c.nonce) }, { host: nic.address });
      assert.strictEqual(r.status, 403, 'a correct answer from the network is still refused');
    }
    const aud = (await admin.get('/logs/audit?q=auth.login.local&limit=20')).body;
    assert.ok(aud && JSON.stringify(aud).indexOf('auth.login.local') >= 0, 'refusals are in the audit log');
  });

  console.log('\nPackage lifecycle');
  await test('upgrade, rollback, export and uninstall', async () => {
    const r = await admin.post('/packages/import', v110, { contentType: 'text/plain' });
    assert.strictEqual(r.status, 201);
    const up = await admin.post('/packages/' + r.body.id + '/install');
    assert.strictEqual(up.status, 200, up.text);
    let acts = (await admin.get('/activities?projectId=' + ids.sampleProject)).body.items.map((a) => a.code);
    assert.ok(acts.indexOf('BA_Hello') >= 0);
    const summary = await admin.get('/projects/summary');
    assert.strictEqual(summary.body.updates, 0);
    const rb = await admin.post('/packages/rollback', { name: 'EagleSamples' });
    assert.strictEqual(rb.status, 200, rb.text); assert.strictEqual(rb.body.version, '1.0.0');
    acts = (await admin.get('/activities?projectId=' + ids.sampleProject)).body.items.map((a) => a.code);
    assert.ok(acts.indexOf('BA_Hello') < 0, 'BA_Hello removed by rollback');
    assert.strictEqual((await admin.get('/projects/summary')).body.updates, 1);
    const ex = await admin.get('/packages/' + ids.pkg100 + '/export');
    assert.strictEqual(JSON.parse(ex.text).checksum, JSON.parse(v100).checksum);
    const edit = await admin.put('/activities/' + (await admin.get('/activities?q=BA_Echo')).body.items[0].id, { name: 'x', type: 'simple', handler: 'common.echo' });
    assert.strictEqual(edit.status, 409);
    const un = await admin.post('/packages/' + ids.pkg100 + '/uninstall');
    assert.strictEqual(un.status, 200, un.text);
    acts = (await admin.get('/activities?projectId=' + ids.sampleProject)).body.items;
    assert.strictEqual(acts.length, 0);
  });
  await test('build a package from a project with dependency checks', async () => {
    const b = await admin.post('/packages/build', { projectId: ids.testProject, version: '1.0.0', dependencies: { EagleSamples: '>=1.0.0' } });
    assert.strictEqual(b.status, 201, b.text);
    assert.ok(b.body.summary.scripts >= 5);
    const lower = await admin.post('/packages/build', { projectId: ids.testProject, version: '0.9.0' });
    assert.strictEqual(lower.status, 409);
    const inst = await admin.post('/packages/' + b.body.id + '/install');
    assert.strictEqual(inst.status, 409); assert.ok(/EagleSamples/.test(JSON.stringify(inst.body)), 'missing dependency reported');
  });

  console.log('\nIDE resources, data models, business data and application API');
  const model = {
    tables: [
      { name: 'customer', label: 'Customers', columns: [
        { name: 'id', type: 'int', primary: true, autoIncrement: true },
        { name: 'name', type: 'varchar', length: 100 },
        { name: 'city', type: 'varchar', length: 60, nullable: true }] },
      { name: 'sales_order', columns: [
        { name: 'id', type: 'int', primary: true, autoIncrement: true },
        { name: 'customer_id', type: 'int' },
        { name: 'amount', type: 'decimal', precision: 12, scale: 2, default: 0 }] }],
    relations: [{ id: 'r1', from: { table: 'sales_order', column: 'customer_id' }, to: { table: 'customer', column: 'id' } }]
  };
  await test('data model: validation, SQL preview, versions and non-destructive apply', async () => {
    const bad = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Bad', name: 'Bad', content: { tables: [{ name: 'Users', columns: [] }] } });
    assert.strictEqual(bad.status, 400);
    const sql = await admin.post('/datamodels/sql', { content: model });
    assert.ok(/CREATE TABLE IF NOT EXISTS `app_customer`/.test(sql.body.sql) && /FOREIGN KEY/.test(sql.body.sql), sql.text);
    const c = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Sales', name: 'Sales', projectId: ids.testProject, content: model });
    assert.strictEqual(c.status, 201, c.text); ids.dm = c.body.id;
    const a = await admin.post('/resources/' + ids.dm + '/apply');
    assert.strictEqual(a.status, 200, a.text); assert.strictEqual(a.body.applied, 3);
    const again = await admin.post('/resources/' + ids.dm + '/apply');
    assert.strictEqual(again.body.applied, 0, 'nothing left to apply');
    await admin.post('/data/tables/customer/rows', { values: { name: 'Kept', city: 'Old' } });
    const m2 = JSON.parse(JSON.stringify(model));
    m2.tables[0].columns.splice(1, 1); // a column removed in the model is kept in BizDB
    m2.tables[0].columns.push({ name: 'phone', type: 'varchar', length: 30 });
    const stale = await admin.put('/resources/' + ids.dm, { content: m2, baseVersion: 0 });
    assert.strictEqual(stale.status, 409, 'stale version rejected');
    const u = await admin.put('/resources/' + ids.dm, { content: m2, baseVersion: 1 });
    assert.strictEqual(u.body.version, 2);
    const plan = await admin.post('/datamodels/plan', { content: m2 });
    assert.ok(plan.body.statements.some((s) => /ADD COLUMN `phone`/.test(s)), plan.text);
    assert.ok(plan.body.warnings.some((w) => /app_customer\.name exists in BizDB/.test(w)), plan.text);
    assert.ok(!plan.body.statements.some((s) => /DROP/i.test(s)));
    assert.strictEqual((await admin.post('/resources/' + ids.dm + '/apply')).body.applied, 1);
    const d = (await admin.get('/data/tables/customer')).body;
    assert.deepStrictEqual(d.columns.map((x) => x.name), ['id', 'name', 'city', 'phone']);
    const rows = (await admin.get('/data/tables/customer/rows')).body;
    assert.strictEqual(rows.items[0].name, 'Kept', 'existing data preserved');
    const v = (await admin.get('/resources/' + ids.dm + '/versions')).body.items;
    assert.deepStrictEqual(v.map((x) => x.version), [2, 1]);
    assert.strictEqual((await admin.get('/resources/' + ids.dm + '/versions/1')).body.content.tables[0].columns[1].name, 'name');
  });
  let dataOp;
  await test('business data: CRUD, aggregates and protected system tables', async () => {
    const opRole = (await admin.get('/roles')).body.items.find((x) => x.code === 'production_operator');
    assert.strictEqual((await admin.post('/users', { username: 'operator2', displayName: 'Operator Two', password: 'Operator#2026y', roleIds: [opRole.id], mustChangePassword: false })).status, 201);
    dataOp = client((await login('operator2', 'Operator#2026y')).body.token);
    const ins = await admin.post('/data/tables/customer/rows', { values: { name: 'ACME', city: 'Berlin', phone: '1' } });
    assert.strictEqual(ins.status, 201, ins.text); const cid = ins.body.insertId;
    for (const amt of [10, 20.5]) assert.strictEqual((await admin.post('/data/tables/sales_order/rows', { values: { customer_id: cid, amount: amt } })).status, 201);
    assert.strictEqual((await admin.post('/data/tables/sales_order/rows', { values: { customer_id: 99999, amount: 1 } })).status, 409, 'foreign key enforced');
    const q = await admin.post('/data/query', { table: 'sales_order', groupBy: ['customer_id'], aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }, { fn: 'count', column: '*', as: 'n' }] });
    assert.strictEqual(q.status, 200, q.text); assert.strictEqual(Number(q.body.items[0].total), 30.5); assert.strictEqual(q.body.items[0].n, 2);
    assert.strictEqual((await admin.put('/data/tables/customer/rows', { key: cid, values: { city: 'Paris' } })).status, 200);
    const f = await admin.get('/data/tables/customer/rows?filters=' + encodeURIComponent(JSON.stringify([{ column: 'city', op: 'eq', value: 'Paris' }])));
    assert.strictEqual(f.body.total, 1);
    assert.strictEqual((await admin.delete('/data/tables/customer/rows', { key: cid })).status, 409, 'referenced row cannot be deleted');
    assert.strictEqual((await admin.get('/data/tables/users/rows')).status, 404, 'system tables unreachable');
    assert.strictEqual((await admin.get('/data/tables/' + encodeURIComponent('x`;drop') + '/rows')).status, 400);
    assert.strictEqual((await admin.post('/data/query', { table: 'customer', fields: ['password_hash'] })).status, 400);
    assert.strictEqual((await dataOp.get('/data/tables')).status, 403, 'operator cannot read business data');
    assert.ok((await admin.get('/data/tables')).body.items.some((t) => t.name === 'sales_order'));
  });
  await test('data model migrations: safe changes, checked changes, renames, backup first; lossy changes refused', async () => {
    const m1 = { tables: [{ name: 'inv_item', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true },
      { name: 'code', type: 'varchar', length: 10 },
      { name: 'qty', type: 'int' },
      { name: 'price', type: 'decimal', precision: 8, scale: 2 },
      { name: 'note', type: 'varchar', length: 20, nullable: true },
      { name: 'made', type: 'varchar', length: 20, nullable: true }] }] };
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Migr', name: 'Migrations', content: m1 });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    for (const v of [{ code: 'A1', qty: 5, price: 12.5, note: 'short', made: '2026-01-02' }, { code: 'B22', qty: 7, price: 3, note: null, made: '2026-02-03' }]) {
      assert.strictEqual((await admin.post('/data/tables/inv_item/rows', { values: v })).status, 201);
    }
    // Wider types, a renamed table and column, a required column filled with its default, text -> date, a unique key.
    const m2 = { tables: [{ name: 'stock_item', renamedFrom: 'inv_item', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true },
      { name: 'code', type: 'varchar', length: 40, unique: true, label: 'Item code' },
      { name: 'quantity', type: 'bigint', renamedFrom: 'qty' },
      { name: 'price', type: 'decimal', precision: 12, scale: 3 },
      { name: 'note', type: 'varchar', length: 5, default: 'n/a' },
      { name: 'made', type: 'date', nullable: true }] }] };
    const p = (await admin.post('/datamodels/plan', { content: m2 })).body;
    assert.deepStrictEqual(p.errors, []); assert.deepStrictEqual(p.warnings, [], JSON.stringify(p.warnings));
    assert.strictEqual(p.statements[0], 'RENAME TABLE `app_inv_item` TO `app_stock_item`;');
    assert.ok(p.statements.some((s) => /CHANGE COLUMN `qty` `quantity` BIGINT\(20\) NOT NULL/.test(s)), p.statements.join('\n'));
    const fill = p.statements.findIndex((s) => /^UPDATE `app_stock_item` SET `note` = 'n\/a' WHERE `note` IS NULL/.test(s));
    const req = p.statements.findIndex((s) => /MODIFY COLUMN `note` VARCHAR\(5\) NOT NULL DEFAULT 'n\/a'/.test(s));
    assert.ok(fill >= 0 && req > fill, 'empty rows are filled before the column becomes required');
    assert.ok(p.statements.some((s) => /MODIFY COLUMN `made` DATE NULL/.test(s)) && p.statements.some((s) => /ADD UNIQUE KEY `uq_code`/.test(s)));
    assert.ok(p.backupNeeded && !p.statements.some((s) => /DROP/i.test(s)));
    assert.ok(p.changes.some((c) => c.column === 'note' && c.checked.some((x) => /no row has values longer than 5/.test(x))), JSON.stringify(p.changes));
    assert.strictEqual((await admin.put('/resources/' + dm.body.id, { content: m2, baseVersion: 1 })).status, 200);
    const a = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(a.status, 200, a.text); assert.strictEqual(a.body.applied, p.statements.length);
    assert.ok(a.body.backup && a.body.backup.trigger_type === 'pre-migration' && a.body.backup.status === 'completed', 'backup taken first');
    const rows = (await admin.post('/data/query', { table: 'stock_item', orderBy: 'code' })).body.items;
    assert.deepStrictEqual(rows.map((x) => [x.code, Number(x.quantity), Number(x.price), x.note]), [['A1', 5, 12.5, 'short'], ['B22', 7, 3, 'n/a']]);
    assert.strictEqual(String(rows[0].made).slice(0, 10) === '2026-01-02' || new Date(rows[0].made).toISOString().slice(0, 10) === '2026-01-02', true);
    assert.strictEqual((await admin.get('/data/tables/inv_item')).status, 404, 'old name gone');
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).body.applied, 0, 'nothing left');
    // Changes that would lose values are checked against the rows and refused with the reason.
    const m3 = JSON.parse(JSON.stringify(m2));
    const col = (n) => m3.tables[0].columns.find((c) => c.name === n);
    col('code').length = 2; col('price').type = 'int'; col('note').type = 'int'; col('made').type = 'datetime';
    const p3 = (await admin.post('/datamodels/plan', { content: m3 })).body;
    assert.ok(p3.warnings.some((w) => /app_stock_item\.code is not changed .*1 row\(s\) have values longer than 2/.test(w)), JSON.stringify(p3.warnings));
    assert.ok(p3.warnings.some((w) => /app_stock_item\.price is not changed .*1 row\(s\) have values with decimals/.test(w)), JSON.stringify(p3.warnings));
    assert.ok(p3.warnings.some((w) => /app_stock_item\.note is not changed .*2 row\(s\) have texts that are not whole numbers/.test(w)), JSON.stringify(p3.warnings));
    assert.deepStrictEqual(p3.statements.filter((s) => /`(code|price|note)`/.test(s)), [], 'lossy changes are not planned');
    assert.ok(p3.statements.some((s) => /MODIFY COLUMN `made` DATETIME NULL/.test(s)), 'date -> datetime is safe');
    // NULL -> NOT NULL without a default is refused while rows have no value.
    const m4 = JSON.parse(JSON.stringify(m2)); m4.tables[0].columns.push({ name: 'batch', type: 'varchar', length: 10, nullable: true });
    assert.strictEqual((await admin.put('/resources/' + dm.body.id, { content: m4, baseVersion: 2 })).status, 200);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).body.applied, 1);
    m4.tables[0].columns[6].nullable = false;
    const p4 = (await admin.post('/datamodels/plan', { content: m4 })).body;
    assert.ok(p4.warnings.some((w) => /batch is not changed \(required\): 2 row\(s\) have no value/.test(w)), JSON.stringify(p4.warnings));
  });
  await test('data model views: joins and totals as read-only tables, rebuilt when changed', async () => {
    const model = { tables: [
      { name: 'wh', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 40 }] },
      { name: 'wh_stock', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'wh_id', type: 'int' }, { name: 'item', type: 'varchar', length: 20 }, { name: 'qty', type: 'int' }] }],
    relations: [{ id: 'r', from: { table: 'wh_stock', column: 'wh_id' }, to: { table: 'wh', column: 'id' } }],
    views: [
      { name: 'wh_totals', label: 'Stock per warehouse', from: 'wh_stock', as: 's', joins: [{ table: 'wh', as: 'w', type: 'inner', on: [{ left: 's.wh_id', right: 'w.id' }] }],
        columns: [{ name: 'warehouse', source: 'w.name' }, { name: 'lines', fn: 'count', source: '*' }, { name: 'total', fn: 'sum', source: 's.qty' }] },
      { name: 'wh_lines', from: 'wh_stock', joins: [{ table: 'wh', type: 'left', on: [{ left: 'wh_stock.wh_id', right: 'wh.id' }] }], key: ['id'],
        columns: [{ name: 'id', source: 'wh_stock.id' }, { name: 'item', source: 'wh_stock.item' }, { name: 'warehouse', source: 'wh.name' }],
        filters: [{ source: 'wh_stock.qty', op: 'gt', value: 0 }] }] };
    const badView = JSON.parse(JSON.stringify(model)); badView.views[0].columns[0].source = 'w.nope'; badView.views[1].joins[0].on[0].left = 'users.id';
    const bad = await admin.post('/datamodels/sql', { content: badView });
    assert.ok(bad.body.errors.some((e) => /w\.nope is not a column/.test(e)) && bad.body.errors.some((e) => /users\.id must be/.test(e)), bad.text);
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Views', name: 'Views', content: model });
    const a = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(a.status, 200, a.text);
    assert.ok(a.body.statements.some((s) => /^CREATE OR REPLACE SQL SECURITY INVOKER VIEW `app_wh_totals` AS SELECT `w`\.`name` AS `warehouse`, COUNT\(\*\) AS `lines`, SUM\(`s`\.`qty`\) AS `total` FROM `app_wh_stock` `s` JOIN `app_wh` `w`/.test(s)), a.text);
    const w1 = (await admin.post('/data/tables/wh/rows', { values: { name: 'North' } })).body.insertId;
    const w2 = (await admin.post('/data/tables/wh/rows', { values: { name: 'South' } })).body.insertId;
    for (const r of [[w1, 'bolt', 10], [w1, 'nut', 5], [w2, 'bolt', 0]]) await admin.post('/data/tables/wh_stock/rows', { values: { wh_id: r[0], item: r[1], qty: r[2] } });
    const tot = await admin.post('/data/query', { table: 'wh_totals', orderBy: 'warehouse' });
    assert.strictEqual(tot.status, 200, tot.text);
    assert.deepStrictEqual(tot.body.items.map((x) => [x.warehouse, Number(x.lines), Number(x.total)]), [['North', 2, 15], ['South', 1, 0]]);
    const lines = await admin.get('/data/tables/wh_lines');
    assert.ok(lines.body.view && lines.body.primaryKey[0] === 'id', 'declared key');
    assert.strictEqual((await admin.get('/data/tables/wh_lines/rows')).body.total, 2, 'filter qty > 0');
    const listed = (await admin.get('/data/tables')).body.items.find((t) => t.name === 'wh_totals');
    assert.ok(listed && listed.view && listed.label === 'Stock per warehouse', JSON.stringify(listed));
    assert.strictEqual((await admin.post('/data/tables/wh_totals/rows', { values: { warehouse: 'x' } })).status, 409, 'views are read-only');
    assert.strictEqual((await admin.put('/data/tables/wh_lines/rows', { key: 1, values: { item: 'x' } })).status, 409);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).body.applied, 0, 'unchanged views are kept');
    const m2 = JSON.parse(JSON.stringify(model)); m2.views[1].filters = [];
    const p2 = (await admin.post('/datamodels/plan', { content: m2 })).body;
    assert.strictEqual(p2.statements.length, 1, p2.statements.join('\n')); assert.ok(/VIEW `app_wh_lines` AS /.test(p2.statements[0]));
    // A view never replaces a table of the same name.
    const clash = JSON.parse(JSON.stringify(model)); clash.views[0].name = 'customer';
    assert.ok((await admin.post('/datamodels/plan', { content: clash })).body.warnings.some((w) => /app_customer is a table in BizDB/.test(w)));
  });
  await test('relationship types: one-to-one, many-to-many through a link table, self-referencing (SRS DB-001.3)', async () => {
    const id = (extra) => Object.assign({ name: 'id', type: 'int', unsigned: true, primary: true, autoIncrement: true }, extra || {});
    const fk = (name, extra) => Object.assign({ name, type: 'int', unsigned: true }, extra || {});
    const model = { tables: [
      { name: 'rt9_emp', columns: [id(), { name: 'name', type: 'varchar', length: 80 }, fk('manager_id', { nullable: true })] },
      { name: 'rt9_badge', columns: [id(), fk('emp_id', { unique: true }), { name: 'code', type: 'varchar', length: 20 }] },
      { name: 'rt9_course', columns: [id(), { name: 'title', type: 'varchar', length: 80 }] },
      { name: 'rt9_emp_course', junction: true, columns: [fk('emp_id', { primary: true }), fk('course_id', { primary: true })] }
    ], relations: [
      { id: 'r1', from: { table: 'rt9_emp', column: 'manager_id' }, to: { table: 'rt9_emp', column: 'id' } },
      { id: 'r2', kind: 'one-to-one', from: { table: 'rt9_badge', column: 'emp_id' }, to: { table: 'rt9_emp', column: 'id' } },
      { id: 'r3', onDelete: 'cascade', from: { table: 'rt9_emp_course', column: 'emp_id' }, to: { table: 'rt9_emp', column: 'id' } },
      { id: 'r4', onDelete: 'cascade', from: { table: 'rt9_emp_course', column: 'course_id' }, to: { table: 'rt9_course', column: 'id' } }
    ] };
    const errs = async (m) => (await admin.post('/datamodels/sql', { content: m })).body.errors || [];
    const notUnique = JSON.parse(JSON.stringify(model)); delete notUnique.tables[1].columns[1].unique;
    assert.ok((await errs(notUnique)).some((e) => /one-to-one needs rt9_badge\.emp_id to be unique/.test(e)), 'one-to-one needs a unique key');
    const oneSide = JSON.parse(JSON.stringify(model)); oneSide.relations.pop();
    assert.ok((await errs(oneSide)).some((e) => /rt9_emp_course links two tables/.test(e)), 'a link table needs both relationships');
    const badKind = JSON.parse(JSON.stringify(model)); badKind.relations[0].kind = 'many-to-few'; badKind.relations[2].onDelete = 'explode';
    const bk = await errs(badKind);
    assert.ok(bk.some((e) => /relationship type must be/.test(e)) && bk.some((e) => /on delete must be/.test(e)), JSON.stringify(bk));
    assert.deepStrictEqual(await errs(model), []);
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_RelTypes', name: 'Relationship types', content: model });
    assert.strictEqual(dm.status, 201, dm.text);
    const a = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(a.status, 200, a.text);
    assert.ok(a.body.statements.some((s) => /`fk_rt9_emp_course_emp_id` FOREIGN KEY \(`emp_id`\) REFERENCES `app_rt9_emp` \(`id`\) ON DELETE CASCADE/.test(s)), a.text);
    assert.ok(a.body.statements.some((s) => /`fk_rt9_emp_manager_id` FOREIGN KEY \(`manager_id`\) REFERENCES `app_rt9_emp` \(`id`\) ON DELETE RESTRICT/.test(s)), a.text);
    const add = async (t, v) => { const r = await admin.post('/data/tables/' + t + '/rows', { values: v }); return r; };
    const boss = (await add('rt9_emp', { name: 'Boss' })).body.insertId;
    const ann = (await add('rt9_emp', { name: 'Ann', manager_id: boss })).body.insertId;
    assert.ok((await add('rt9_emp', { name: 'Nobody', manager_id: 999999 })).status >= 400, 'self-reference checked');
    assert.strictEqual((await add('rt9_badge', { emp_id: ann, code: 'B-1' })).status, 201);
    assert.ok((await add('rt9_badge', { emp_id: ann, code: 'B-2' })).status >= 400, 'one badge per employee');
    const c1 = (await add('rt9_course', { title: 'Safety' })).body.insertId;
    const c2 = (await add('rt9_course', { title: 'Welding' })).body.insertId;
    for (const l of [[ann, c1], [ann, c2], [boss, c1]]) assert.strictEqual((await add('rt9_emp_course', { emp_id: l[0], course_id: l[1] })).status, 201);
    assert.ok((await add('rt9_emp_course', { emp_id: ann, course_id: c1 })).status >= 400, 'a link is kept once');
    assert.strictEqual((await admin.post('/data/query', { table: 'rt9_emp_course', filters: [{ column: 'emp_id', value: ann }] })).body.items.length, 2);
    // Deleting a course removes its links (cascade); an employee with a badge cannot be deleted (restrict).
    assert.strictEqual((await admin.delete('/data/tables/rt9_course/rows', { key: c2 })).status, 200);
    assert.strictEqual((await admin.post('/data/query', { table: 'rt9_emp_course', filters: [{ column: 'emp_id', value: ann }] })).body.items.length, 1);
    assert.ok((await admin.delete('/data/tables/rt9_emp/rows', { key: ann })).status >= 400, 'restricted by the badge');
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).body.applied, 0, 'nothing left to change');
  });

  await test('data model migration history: every apply with what ran, its backup and the outcome; an earlier version can be loaded again (DB-001.5)', async () => {
    const v1 = { tables: [{ name: 'mh_item', columns: [{ name: 'id', type: 'int', unsigned: true, primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 60 }] }], relations: [] };
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_MigHist', name: 'Migration history', content: v1 });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const cur = (await admin.get('/resources/' + dm.body.id)).body;
    const v2 = JSON.parse(JSON.stringify(v1)); v2.tables[0].columns.push({ name: 'qty', type: 'int', nullable: true });
    const saved = await admin.put('/resources/' + dm.body.id, { name: cur.name, content: v2, baseVersion: cur.version });
    assert.strictEqual(saved.status, 200, saved.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const h = await admin.get('/resources/' + dm.body.id + '/migrations');
    assert.strictEqual(h.status, 200, h.text);
    assert.deepStrictEqual(h.body.items.map((m) => [m.version, m.status]), [[2, 'unchanged'], [2, 'applied'], [1, 'applied']], JSON.stringify(h.body.items));
    const added = h.body.items[1];
    assert.ok(added.statements.some((s) => /ADD COLUMN `qty`/.test(s)) && added.username === 'admin' && added.durationMs >= 0, JSON.stringify(added));
    assert.ok(h.body.items[2].statements.some((s) => /CREATE TABLE IF NOT EXISTS `app_mh_item`/.test(s)));
    const old = await admin.get('/resources/' + dm.body.id + '/versions/1');
    assert.strictEqual(old.status, 200, old.text);
    assert.strictEqual(old.body.content.tables[0].columns.length, 2, 'version 1 can be loaded again');
    const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
    assert.strictEqual((await ua.get('/resources/' + dm.body.id + '/migrations')).status, 403, 'database.view needed');
  });
  await test('API definition publishes activities at /api/app/<project>/...', async () => {
    const proj = (await admin.get('/projects/' + ids.testProject)).body;
    const a1 = await admin.post('/activities', { code: 'BA_ListCustomers', name: 'List customers', type: 'simple', handler: 'data.query', projectId: ids.testProject, config: { table: 'customer', orderBy: 'id' } });
    assert.strictEqual(a1.status, 201, a1.text);
    const s = await admin.post('/scripts', { code: 'BS_AddCustomer', name: 'Add customer', projectId: ids.testProject,
      source: "const r = await eagle.call('BA_InsertCustomer', { values: { name: input.name, city: input.city || null } }); return { id: r.insertId };" });
    assert.strictEqual(s.status, 201, s.text);
    const s2 = await admin.put('/scripts/' + s.body.id, Object.assign({}, s.body, { source: s.body.source + '\n// v2' }));
    assert.strictEqual(s2.body.version, 2, s2.text);
    const sv = (await admin.get('/scripts/' + s.body.id + '/versions')).body.items;
    assert.deepStrictEqual(sv.map((x) => x.version), [2, 1]);
    assert.ok(!/v2/.test((await admin.get('/scripts/' + s.body.id + '/versions/1')).body.content.source), 'version 1 kept');
    await admin.post('/activities', { code: 'BA_InsertCustomer', name: 'Insert customer', type: 'simple', handler: 'data.insert', projectId: ids.testProject, config: { table: 'customer' } });
    const a2 = await admin.post('/activities', { code: 'BA_AddCustomer', name: 'Add customer', type: 'scripting', script: 'BS_AddCustomer', projectId: ids.testProject, inputArgs: [{ name: 'name', type: 'string', required: true }] });
    assert.strictEqual(a2.status, 201, a2.text);
    const badApi = await admin.post('/resources', { kind: 'api', code: 'API_Bad', name: 'bad', content: { endpoints: [{ method: 'GET', path: 'nope', activity: 'BA_ListCustomers' }] } });
    assert.strictEqual(badApi.status, 400);
    const api = await admin.post('/resources', { kind: 'api', code: 'API_Sales', name: 'Sales API', projectId: ids.testProject, content: { endpoints: [
      { method: 'GET', path: '/customers', activity: 'BA_ListCustomers' }, { method: 'POST', path: '/customers', activity: 'BA_AddCustomer' }] } });
    assert.strictEqual(api.status, 201, api.text);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const add = await admin.post('/app/' + proj.code + '/customers', { name: 'Globex', city: 'Rome' });
    assert.strictEqual(add.status, 200, add.text); assert.ok(add.body.id > 0); assert.ok(add.headers['x-execution-id']);
    const list = await admin.get('/app/' + proj.code + '/customers');
    assert.strictEqual(list.status, 200, list.text); assert.ok(list.body.items.some((x) => x.name === 'Globex'));
    const invalid = await admin.post('/app/' + proj.code + '/customers', {});
    assert.strictEqual(invalid.status, 400, 'activity input validated');
    assert.strictEqual((await admin.get('/app/' + proj.code + '/nothing')).status, 404);
    const opList = await dataOp.get('/app/' + proj.code + '/customers');
    assert.strictEqual(opList.status, 422); assert.ok(/database\.view/.test(opList.body.error), opList.text);
  });
  await test('form resources are packaged and installed with their project', async () => {
    const f = await admin.post('/resources', { kind: 'form', code: 'FORM_Customer', name: 'Customer form', projectId: ids.testProject, content: { title: 'Customer', fields: [{ id: 'f1', type: 'text', label: 'Name', bind: 'name' }], submit: { activity: 'BA_AddCustomer' } } });
    assert.strictEqual(f.status, 201, f.text);
    assert.strictEqual((await admin.post('/resources', { kind: 'form', code: 'FORM_Customer', name: 'dup', content: {} })).status, 409);
    const b = await admin.post('/packages/build', { projectId: ids.testProject, name: 'DevResources', version: '1.0.0' });
    assert.strictEqual(b.status, 201, b.text);
    assert.strictEqual(b.body.summary.resources, 3);
    assert.ok(b.body.contents.resources.some((x) => x.code === 'FORM_Customer'));
    const exp = await admin.get('/packages/' + b.body.id + '/export');
    const doc = JSON.parse(exp.text);
    doc.contents.resources[0].content = { endpoints: 'broken' };
    const tampered = await request('POST', '/api/packages/import', JSON.stringify(doc), { token, contentType: 'text/plain' });
    assert.strictEqual(tampered.status, 400);
  });

  console.log('\nEngine: dates, caller identity, grants, transactions, sequences');
  const engModel = { tables: [
    { name: 'eng_doc', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'doc_no', type: 'varchar', length: 30, nullable: true },
      { name: 'doc_date', type: 'date', nullable: true }, { name: 'due_at', type: 'datetime', nullable: true },
      { name: 'status', type: 'varchar', length: 20, nullable: true }, { name: 'created_by', type: 'varchar', length: 64, nullable: true },
      { name: 'updated_by', type: 'varchar', length: 64, nullable: true }, { name: 'updated_at', type: 'datetime', nullable: true }] },
    { name: 'eng_line', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'doc_id', type: 'int' },
      { name: 'item', type: 'varchar', length: 40 }, { name: 'created_by', type: 'varchar', length: 64, nullable: true }] }],
  relations: [{ id: 'r1', from: { table: 'eng_line', column: 'doc_id' }, to: { table: 'eng_doc', column: 'id' } }] };
  const mk = async (kind, body) => {
    const r = await admin.post('/' + kind, Object.assign({ projectId: ids.testProject }, body));
    assert.strictEqual(r.status, 201, kind + ' ' + body.code + ': ' + r.text);
    return r.body;
  };
  const deployTest = () => admin.post('/projects/' + ids.testProject + '/deploy');
  await test('engine: calendar dates stay dates; DATE and DATETIME columns accept ISO timestamps', async () => {
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Engine', name: 'Engine', projectId: ids.testProject, content: engModel });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    await mk('scripts', { code: 'BS_EngEcho', name: 'echo', source: 'return { d: input.d };' });
    await mk('activities', { code: 'BA_EngDate', name: 'Date echo', type: 'scripting', script: 'BS_EngEcho', inputArgs: [{ name: 'd', type: 'date', required: true }] });
    await deployTest();
    assert.strictEqual((await runExec(admin, 'activity', 'BA_EngDate', { d: '2026-12-09' })).output.d, '2026-12-09');
    assert.strictEqual((await runExec(admin, 'activity', 'BA_EngDate', { d: '2026-12-09T10:00:00+02:00' })).output.d, '2026-12-09T08:00:00.000Z');
    assert.strictEqual((await runExec(admin, 'activity', 'BA_EngDate', { d: '2026-02-30' })).submitStatus, 400, 'impossible date rejected');
    const ins = await admin.post('/data/tables/eng_doc/rows', { values: { doc_no: 'D-ISO', doc_date: '2026-12-09T00:00:00.000Z', due_at: '2026-12-09T08:30:00.000Z', created_by: 'mallory' } });
    assert.strictEqual(ins.status, 201, ins.text);
    const row = (await admin.get('/data/tables/eng_doc/rows?filters=' + encodeURIComponent(JSON.stringify([{ column: 'doc_no', value: 'D-ISO' }])))).body.items[0];
    assert.strictEqual(String(row.doc_date).slice(0, 10), '2026-12-09');
    assert.strictEqual(row.due_at, '2026-12-09T08:30:00.000Z');
    assert.strictEqual(row.created_by, 'admin', 'audit column written by the server, not the caller');
    const between = await admin.post('/data/query', { table: 'eng_doc', filters: [{ column: 'due_at', op: 'between', value: ['2026-12-09T08:00:00Z', '2026-12-09T09:00:00Z'] }] });
    assert.strictEqual(between.body.count, 1, between.text);
  });
  await test('engine: scripts and workflows know the user they run for (eagle.user, currentUser)', async () => {
    await mk('scripts', { code: 'BS_EngWho', name: 'who', source: "try { eagle.user.username = 'x'; } catch (e) { /* frozen */ }\n" +
      "return { user: eagle.user.username, roles: eagle.user.roles, run: eagle.can('executions.run'), cmd: eagle.can('devices.command'), hasPassword: 'password' in eagle.user };" });
    await mk('activities', { code: 'BA_EngWho', name: 'Who am I', type: 'scripting', script: 'BS_EngWho' });
    await mk('workflows', { code: 'WF_EngWho', name: 'who wf', definition: { nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'assign', assign: { who: 'currentUser.username' } }, { id: 'e', type: 'end' }],
      flows: [{ from: 's', to: 'a' }, { from: 'a', to: 'e' }], output: ['who'] } });
    await deployTest();
    const op = await runExec(dataOp, 'activity', 'BA_EngWho');
    assert.strictEqual(op.status, 'completed', op.error);
    assert.deepStrictEqual(op.output, { user: 'operator2', roles: ['production_operator'], run: true, cmd: false, hasPassword: false });
    assert.strictEqual((await runExec(admin, 'activity', 'BA_EngWho')).output.cmd, true);
    const wf = await runExec(admin, 'workflow', 'WF_EngWho');
    assert.strictEqual(wf.status, 'completed', wf.error); assert.strictEqual(wf.output.who, 'admin');
  });
  await test('decision tables (DMN): validation, evaluation, workflow decision node, activity handler, DMN and BPMN files', async () => {
    const table = { hitPolicy: 'FIRST', inputs: [{ label: 'Amount', expression: 'amount', type: 'number' }, { label: 'Customer', expression: 'tier' }],
      outputs: [{ name: 'discount', type: 'number' }, { name: 'approval' }],
      rules: [{ inputEntries: ['>= 10000', '"gold","platinum"'], outputEntries: ['0.15', '"manager"'] }, { inputEntries: ['[1000..10000)', '-'], outputEntries: ['amount * 0.0001', '"none"'] },
        { inputEntries: ['< 1000', 'not("blocked")'], outputEntries: ['0', '"none"'] }, { inputEntries: ['-', '-'], outputEntries: ['0', '"review"'] }] };
    const bad = await admin.post('/resources', { kind: 'decision', code: 'DC_Bad', name: 'bad', projectId: ids.testProject, content: { hitPolicy: 'X', inputs: [], outputs: [], rules: [] } });
    assert.strictEqual(bad.status, 400, bad.text); assert.ok(/Hit policy/.test(JSON.stringify(bad.body)), bad.text);
    const dc = await admin.post('/resources', { kind: 'decision', code: 'DC_Discount', name: 'Discount', projectId: ids.testProject, content: table });
    assert.strictEqual(dc.status, 201, dc.text);
    const ev = await admin.post('/decisions/DC_Discount/evaluate', { context: { amount: 20000, tier: 'gold' } });
    assert.strictEqual(ev.status, 200, ev.text);
    assert.deepStrictEqual(ev.body.result, { discount: 0.15, approval: 'manager' }); assert.deepStrictEqual(ev.body.matched, [1]);
    assert.strictEqual((await admin.post('/decisions/DC_Discount/evaluate', { context: { amount: 5000, tier: 'x' } })).body.result.discount, 0.5);
    assert.strictEqual((await admin.post('/decisions/DC_None/evaluate', { context: {} })).status, 404);
    const draft = await admin.post('/decisions/evaluate', { content: Object.assign({}, table, { hitPolicy: 'UNIQUE' }), context: { amount: 20000, tier: 'gold' } });
    assert.strictEqual(draft.status, 400); assert.ok(/UNIQUE: rules 1, 4/.test(draft.body.error), draft.text);
    // DMN 1.3 file out and back in.
    const file = await admin.get('/resources/' + dc.body.id + '/dmn');
    assert.strictEqual(file.status, 200); assert.ok(/<decisionTable[^>]*hitPolicy="FIRST"/.test(file.text), file.text.slice(0, 400));
    const back = await admin.post('/decisions/from-dmn', { xml: file.text });
    assert.strictEqual(back.status, 200, back.text); assert.deepStrictEqual(back.body.errors, []);
    assert.strictEqual(back.body.content.rules.length, 4); assert.strictEqual(back.body.content.rules[1].inputEntries[0], '[1000..10000)');
    assert.strictEqual((await admin.post('/decisions/from-dmn', { xml: '<!DOCTYPE x><x/>' })).status, 400);
    const draftDmn = await admin.post('/decisions/to-dmn', { content: table, code: 'DT_Draft', name: 'Draft' });
    assert.strictEqual(draftDmn.status, 200, draftDmn.text); assert.ok(/<decision[^>]*id="DT_Draft"/.test(draftDmn.body.xml), draftDmn.body.xml.slice(0, 300));
    assert.strictEqual((await admin.post('/decisions/to-dmn', { content: { inputs: [], outputs: [], rules: [] } })).status, 400);
    // Workflow node "decision" routes on the table's result; the handler decision.evaluate runs it as an activity.
    const def = { nodes: [{ id: 's', type: 'start', x: 40, y: 80 }, { id: 'd', type: 'decision', name: 'Discount', ref: 'DC_Discount', input: { amount: 'amount', tier: 'tier' }, output: 'deal', x: 160, y: 80 },
      { id: 'g', type: 'exclusive', x: 300, y: 80 }, { id: 'm', type: 'assign', assign: { route: '"manager"' }, x: 420, y: 20 }, { id: 'a', type: 'assign', assign: { route: '"auto"' }, x: 420, y: 140 },
      { id: 'e', type: 'end', x: 560, y: 80 }],
    flows: [{ id: 'f1', from: 's', to: 'd' }, { id: 'f2', from: 'd', to: 'g' }, { id: 'f3', from: 'g', to: 'm', condition: 'deal.approval == "manager"' }, { id: 'f4', from: 'g', to: 'a', isDefault: true },
      { id: 'f5', from: 'm', to: 'e' }, { id: 'f6', from: 'a', to: 'e' }], output: ['deal', 'route'] };
    const noRef = await admin.post('/workflows', { code: 'WF_EngNoRef', name: 'x', projectId: ids.testProject, definition: { nodes: [{ id: 's', type: 'start' }, { id: 'd', type: 'decision' }, { id: 'e', type: 'end' }], flows: [{ from: 's', to: 'd' }, { from: 'd', to: 'e' }] } });
    assert.strictEqual(noRef.status, 400); assert.ok(/needs a reference/.test(JSON.stringify(noRef.body)), noRef.text);
    const wf = await mk('workflows', { code: 'WF_EngDecide', name: 'Decide discount', definition: def });
    await mk('activities', { code: 'BA_EngDecide', name: 'Decide', type: 'simple', handler: 'decision.evaluate' });
    await deployTest();
    const big = await runExec(admin, 'workflow', 'WF_EngDecide', { amount: 20000, tier: 'platinum' });
    assert.strictEqual(big.status, 'completed', big.error);
    assert.deepStrictEqual(big.output, { deal: { discount: 0.15, approval: 'manager' }, route: 'manager' });
    const small = await runExec(admin, 'workflow', 'WF_EngDecide', { amount: 50, tier: 'blocked' });
    assert.strictEqual(small.output.route, 'auto'); assert.strictEqual(small.output.deal.approval, 'review');
    const act = await runExec(admin, 'activity', 'BA_EngDecide', { decision: 'DC_Discount', context: { amount: 3000, tier: 'x' } });
    assert.strictEqual(act.status, 'completed', act.error); assert.deepStrictEqual(act.output.result, { discount: 0.3, approval: 'none' });
    // BPMN 2.0: the decision node is a businessRuleTask; the file comes back as the same workflow.
    const bp = await admin.get('/workflows/' + wf.id + '/bpmn');
    assert.strictEqual(bp.status, 200); assert.ok(/<(bpmn:)?businessRuleTask[^>]*id="d"/.test(bp.text), bp.text.slice(0, 600)); assert.ok(/BPMNDiagram/.test(bp.text));
    const imp = await admin.post('/workflows/from-bpmn', { xml: bp.text });
    assert.strictEqual(imp.status, 200, imp.text); assert.deepStrictEqual(imp.body.errors, []);
    const dn = imp.body.definition.nodes.find((n) => n.id === 'd');
    assert.strictEqual(dn.type, 'decision'); assert.strictEqual(dn.ref, 'DC_Discount'); assert.deepStrictEqual(dn.input, { amount: 'amount', tier: 'tier' }); assert.strictEqual(dn.output, 'deal');
    assert.strictEqual(imp.body.definition.flows.find((f) => f.id === 'f3').condition, 'deal.approval == "manager"');
    assert.ok(imp.body.definition.flows.find((f) => f.id === 'f4').isDefault); assert.deepStrictEqual(imp.body.definition.output, ['deal', 'route']);
    const out = await admin.post('/workflows/to-bpmn', { code: 'WF_Draft', name: 'Draft', definition: imp.body.definition });
    assert.strictEqual(out.status, 200, out.text); assert.ok(/<(bpmn:)?process[^>]*id="WF_Draft"/.test(out.body.xml));
    assert.strictEqual((await admin.post('/workflows/from-bpmn', { xml: 'not xml' })).status, 400);
  });
  await test('plugins: handlers written in JavaScript are registered on save, run sandboxed with the user\'s rights, change on edit and go on delete', async () => {
    const plugin = (src2) => ({ prefix: 'acme', description: 'Acme labels', handlers: [
      { name: 'acme.label', description: 'Lot label', inputs: [{ name: 'lot', type: 'string', required: true }], source: src2 || "return { text: 'LOT ' + input.lot, user: eagle.user.username };" },
      { name: 'acme.secret', description: 'Needs a permission', permission: 'devices.command', source: 'return { ok: true };' }] });
    const bad = await admin.post('/resources', { kind: 'plugin', code: 'PLG_Bad', name: 'bad', projectId: ids.testProject, content: { prefix: 'common', handlers: [{ name: 'common.x', source: 'return (;' }] } });
    assert.strictEqual(bad.status, 400); assert.ok(/built-in handlers/.test(JSON.stringify(bad.body)) && /Unexpected token/.test(JSON.stringify(bad.body)), bad.text);
    const pl = await admin.post('/resources', { kind: 'plugin', code: 'PLG_Acme', name: 'Acme', projectId: ids.testProject, content: plugin() });
    assert.strictEqual(pl.status, 201, pl.text);
    const listed = (await admin.get('/handlers')).body.items.find((h) => h.name === 'acme.label');
    assert.ok(listed && listed.plugin === 'PLG_Acme' && listed.inputs[0].name === 'lot', JSON.stringify(listed));
    const twin = await admin.post('/resources', { kind: 'plugin', code: 'PLG_Twin', name: 'twin', projectId: ids.testProject, content: plugin() });
    assert.strictEqual(twin.status, 409); assert.ok(/belongs to plugin PLG_Acme/.test(twin.body.error), twin.text);
    await mk('activities', { code: 'BA_EngLabel', name: 'Label', type: 'simple', handler: 'acme.label' });
    await mk('activities', { code: 'BA_EngSecret', name: 'Secret', type: 'simple', handler: 'acme.secret' });
    await deployTest();
    const run1 = await runExec(admin, 'activity', 'BA_EngLabel', { lot: 'L1' });
    assert.strictEqual(run1.status, 'completed', run1.error); assert.deepStrictEqual(run1.output, { text: 'LOT L1', user: 'admin' });
    const noLot = await runExec(admin, 'activity', 'BA_EngLabel', {});
    assert.strictEqual(noLot.status, 'failed'); assert.ok(/lot/.test(noLot.error), noLot.error);
    const denied = await runExec(dataOp, 'activity', 'BA_EngSecret');
    assert.strictEqual(denied.status, 'failed'); assert.ok(/requires permission devices.command/.test(denied.error), denied.error);
    assert.strictEqual((await runExec(admin, 'activity', 'BA_EngSecret')).output.ok, true);
    // Edit: the new source serves the next run.
    const up = await admin.put('/resources/' + pl.body.id, { content: plugin("return { text: 'Lot #' + input.lot };") });
    assert.strictEqual(up.status, 200, up.text);
    assert.deepStrictEqual((await runExec(admin, 'activity', 'BA_EngLabel', { lot: 'L2' })).output, { text: 'Lot #L2' });
    // Delete: the handlers are gone and the activity says so.
    assert.strictEqual((await admin.delete('/resources/' + pl.body.id)).status, 200);
    assert.ok(!(await admin.get('/handlers')).body.items.some((h) => /^acme\./.test(h.name)));
    const gone = await runExec(admin, 'activity', 'BA_EngLabel', { lot: 'L3' });
    assert.strictEqual(gone.status, 'failed'); assert.ok(/acme.label is not available/.test(gone.error), gone.error);
  });
  await test('row access: a user limited to company ACME reads, totals, writes and runs activities only on its rows', async () => {
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_RowAcc', name: 'Row access', projectId: ids.testProject, content: { tables: [
      { name: 'ra_company', columns: [{ name: 'code', type: 'varchar', length: 10, primary: true }, { name: 'name', type: 'varchar', length: 40 }] },
      { name: 'ra_order', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'ra_company', type: 'varchar', length: 10, nullable: true }, { name: 'amount', type: 'decimal', precision: 10, scale: 2 }] },
      { name: 'ra_note', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'ra_company', type: 'varchar', length: 10 }, { name: 'text', type: 'varchar', length: 40 }] },
      { name: 'ra_visit', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'ra_company_id', type: 'varchar', length: 10 }, { name: 'note', type: 'varchar', length: 40 }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    for (const c of ['ACME', 'BOLT', 'CORE']) await admin.post('/data/tables/ra_company/rows', { values: { code: c, name: c + ' Ltd' } });
    const orderIds = {};
    for (const [c, a] of [['ACME', 10], ['ACME', 20], ['BOLT', 30], [null, 5]]) {
      const r = await admin.post('/data/tables/ra_order/rows', { values: { ra_company: c, amount: a } });
      assert.strictEqual(r.status, 201, r.text); orderIds[(c || 'none') + a] = r.body.insertId;
    }
    for (const c of ['ACME', 'BOLT']) await admin.post('/data/tables/ra_note/rows', { values: { ra_company: c, text: 'note of ' + c } });
    for (const c of ['ACME', 'CORE']) await admin.post('/data/tables/ra_visit/rows', { values: { ra_company_id: c, note: 'visit ' + c } });

    const role = await admin.post('/roles', { code: 'ra_clerk', name: 'Row access clerk', permissions: ['database.view', 'database.manage', 'executions.run', 'executions.view'] });
    const cu = await admin.post('/users', { username: 'ra1', displayName: 'Clerk ACME', password: 'RowAcc#2026x', roleIds: [role.body.id], mustChangePassword: false });
    assert.strictEqual(cu.status, 201, cu.text);
    const uid = cu.body.id;
    const me = (await admin.get('/users')).body.items.find((x) => x.username === 'admin');
    // Rules for changing it: like roles, nobody changes their own; columns and values are checked.
    assert.strictEqual((await admin.put('/users/' + me.id + '/row-access', { items: [{ column: 'ra_company', value: 'ACME' }] })).status, 403, 'own row access');
    assert.strictEqual((await admin.put('/users/' + uid + '/row-access', { items: [{ column: 'bad col', value: 'x' }] })).status, 400);
    assert.strictEqual((await admin.put('/users/' + uid + '/row-access', { items: [{ column: 'ra_company', value: 'ACME' }, { column: 'ra_company', value: 'ACME' }] })).status, 400, 'twice');
    const set = await admin.put('/users/' + uid + '/row-access', { items: [{ column: 'ra_company', value: 'ACME' }] });
    assert.strictEqual(set.status, 200, set.text); assert.deepStrictEqual(set.body.items.map((x) => x.value), ['ACME']);
    assert.deepStrictEqual((await admin.get('/users/' + uid + '/row-access')).body.items.map((x) => [x.column, x.value]), [['ra_company', 'ACME']]);
    const cols = (await admin.get('/row-access/columns')).body.items.find((x) => x.column === 'ra_company');
    assert.ok(cols && cols.tables.indexOf('ra_order') >= 0 && cols.tables.indexOf('ra_note') >= 0, JSON.stringify(cols));
    assert.deepStrictEqual((await admin.get('/row-access/values?column=ra_company')).body.values, ['ACME', 'BOLT', 'CORE'], 'values from the ra_company table');

    const ra = client((await login('ra1', 'RowAcc#2026x')).body.token);
    // Reads: rows, totals and the ra_company table itself (its key); rows with an empty ra_company are hidden too.
    const rows = (await ra.get('/data/tables/ra_order/rows')).body;
    assert.strictEqual(rows.total, 2, JSON.stringify(rows.items)); assert.ok(rows.items.every((x) => x.ra_company === 'ACME'));
    const tot = (await ra.post('/data/query', { table: 'ra_order', aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }, { fn: 'count', column: '*', as: 'n' }] })).body.items[0];
    assert.strictEqual(Number(tot.total), 30); assert.strictEqual(tot.n, 2);
    const tryOr = await ra.post('/data/query', { table: 'ra_order', filters: [{ or: [{ column: 'ra_company', value: 'BOLT' }, { column: 'amount', op: 'gt', value: 0 }] }] });
    assert.strictEqual(tryOr.body.items.length, 2, 'an OR filter cannot widen the rows');
    assert.deepStrictEqual((await ra.get('/data/tables/ra_company/rows')).body.items.map((x) => x.code), ['ACME']);
    assert.strictEqual((await admin.get('/data/tables/ra_order/rows')).body.total, 4, 'the administrator is not limited');
    // Writes: new and changed rows must stay inside; rows outside cannot be changed or deleted.
    const okIns = await ra.post('/data/tables/ra_order/rows', { values: { ra_company: 'ACME', amount: 1 } });
    assert.strictEqual(okIns.status, 201, okIns.text);
    const outIns = await ra.post('/data/tables/ra_order/rows', { values: { ra_company: 'BOLT', amount: 1 } });
    assert.strictEqual(outIns.status, 403, outIns.text); assert.ok(/ra_company must be ACME/.test(outIns.body.error), outIns.text);
    assert.strictEqual((await ra.post('/data/tables/ra_order/rows', { values: { amount: 1 } })).status, 403, 'empty ra_company');
    assert.strictEqual((await ra.put('/data/tables/ra_order/rows', { key: orderIds.ACME10, values: { amount: 11 } })).status, 200);
    assert.strictEqual((await ra.put('/data/tables/ra_order/rows', { key: orderIds.ACME10, values: { ra_company: 'BOLT' } })).status, 403, 'moved outside');
    assert.strictEqual((await ra.put('/data/tables/ra_order/rows', { key: orderIds.BOLT30, values: { amount: 1 } })).status, 403, 'row outside');
    assert.strictEqual((await ra.delete('/data/tables/ra_order/rows', { key: orderIds.BOLT30 })).status, 403);
    assert.strictEqual(Number((await admin.post('/data/query', { table: 'ra_order', filters: [{ column: 'id', value: orderIds.BOLT30 }] })).body.items[0].amount), 30, 'BOLT untouched');
    // Activities read for the user who runs them.
    await mk('activities', { code: 'BA_RaOrders', name: 'Orders', type: 'simple', handler: 'data.query', config: { table: 'ra_order', orderBy: 'id' } });
    await deployTest();
    const mine = await runExec(ra, 'activity', 'BA_RaOrders');
    assert.strictEqual(mine.status, 'completed', mine.error); assert.strictEqual(mine.output.count, 3);
    assert.strictEqual((await runExec(admin, 'activity', 'BA_RaOrders')).output.count, 5);
    // A second value only for orders: BOLT orders become visible, BOLT notes and the BOLT ra_company do not.
    await admin.put('/users/' + uid + '/row-access', { items: [{ column: 'ra_company', value: 'ACME' }, { column: 'ra_company', value: 'BOLT', tables: ['ra_order'] }] });
    assert.strictEqual((await ra.get('/data/tables/ra_order/rows')).body.total, 4);
    assert.deepStrictEqual((await ra.get('/data/tables/ra_note/rows')).body.items.map((x) => x.ra_company), ['ACME']);
    assert.deepStrictEqual((await ra.get('/data/tables/ra_company/rows')).body.items.map((x) => x.code), ['ACME']);
    // A link column (ra_company_id) limits the rows that have it and the table it links to, on its key.
    const lk = (await admin.get('/row-access/columns')).body.items.find((x) => x.column === 'ra_company_id');
    assert.ok(lk && lk.tables.join() === 'ra_visit', JSON.stringify(lk));
    assert.deepStrictEqual((await admin.get('/row-access/values?column=ra_company_id')).body.values, ['ACME', 'BOLT', 'CORE'], 'values from the linked table');
    await admin.put('/users/' + uid + '/row-access', { items: [{ column: 'ra_company_id', value: 'CORE' }] });
    assert.deepStrictEqual((await ra.get('/data/tables/ra_visit/rows')).body.items.map((x) => x.ra_company_id), ['CORE']);
    assert.deepStrictEqual((await ra.get('/data/tables/ra_company/rows')).body.items.map((x) => x.code), ['CORE']);
    assert.strictEqual((await ra.get('/data/tables/ra_order/rows')).body.total, 5, 'tables without the column are not limited by it');
    // Without restrictions the user sees every row again.
    await admin.put('/users/' + uid + '/row-access', { items: [] });
    assert.strictEqual((await ra.get('/data/tables/ra_order/rows')).body.total, 5);
    const aud = (await admin.get('/logs/audit?resourceType=user&resourceId=ra1')).body.items;
    assert.ok(aud.filter((x) => x.action === 'user.row_access').length >= 3, 'changes are audited');
  });
  await test('two-step sign-in: TOTP set-up, code after the password, replay refused, recovery codes, lockout, admin reset', async () => {
    const mfa = require('../src/security/mfa');
    const otherCode = (secret) => { const ok = [-30000, 0, 30000].map((d) => mfa.totp(secret, Date.now() + d)); let c; do { c = String(Math.floor(Math.random() * 1e6)).padStart(6, '0'); } while (ok.indexOf(c) >= 0); return c; };
    const PW = 'MfaUser#2026x';
    const cu = await admin.post('/users', { username: 'mfa1', displayName: 'Two-step user', password: PW, roleIds: [], mustChangePassword: false });
    assert.strictEqual(cu.status, 201, cu.text);
    const uid = cu.body.id;
    const first = await login('mfa1', PW);
    assert.strictEqual(first.status, 200, first.text);
    const u = client(first.body.token);
    assert.strictEqual((await u.get('/auth/mfa')).body.enabled, false);
    // Set-up needs the password; turning on needs a code from the app (computed here as the app would).
    assert.strictEqual((await u.post('/auth/mfa/setup', { password: 'wrong' })).status, 400);
    const su = await u.post('/auth/mfa/setup', { password: PW });
    assert.strictEqual(su.status, 200, su.text);
    assert.ok(/^[A-Z2-7]{32}$/.test(su.body.secret), su.body.secret);
    assert.ok(su.body.uri.indexOf('otpauth://totp/Eagle%20Engine%20Test:mfa1?secret=' + su.body.secret) === 0, su.body.uri);
    const secret = su.body.secret;
    assert.strictEqual((await u.post('/auth/mfa/enable', { code: otherCode(secret) })).status, 400, 'wrong code');
    const c0 = mfa.totp(secret);
    const en = await u.post('/auth/mfa/enable', { code: c0 });
    assert.strictEqual(en.status, 200, en.text);
    assert.strictEqual(en.body.recoveryCodes.length, 10);
    assert.ok(/^[a-z2-7]{4}-[a-z2-7]{4}$/.test(en.body.recoveryCodes[0]), en.body.recoveryCodes[0]);
    const row = (await admin.get('/users')).body.items.find((x) => x.username === 'mfa1');
    assert.strictEqual(row.mfaEnabled, true);
    assert.ok(!JSON.stringify(row).includes(secret), 'the secret is never listed');

    // The password alone gives no session, only a challenge.
    const p1 = await login('mfa1', PW);
    assert.strictEqual(p1.status, 200, p1.text);
    assert.strictEqual(p1.body.mfaRequired, true);
    assert.ok(p1.body.mfaToken && !p1.body.token && !p1.body.user, 'no token before the code');
    assert.strictEqual((await request('POST', '/api/auth/mfa', { mfaToken: 'nonsense', code: '123456' })).status, 401, 'unknown challenge');
    // The code that turned it on was used already: refused (no replay). A newer code signs in.
    const replay = await request('POST', '/api/auth/mfa', { mfaToken: p1.body.mfaToken, code: c0 });
    assert.strictEqual(replay.status, 401, 'replayed code');
    const ok1 = await request('POST', '/api/auth/mfa', { mfaToken: p1.body.mfaToken, code: mfa.totp(secret, Date.now() + 30000) });
    assert.strictEqual(ok1.status, 200, ok1.text);
    assert.ok(ok1.body.token, 'api client gets a token');
    const me = await client(ok1.body.token).get('/auth/me');
    assert.strictEqual(me.body.user.username, 'mfa1');
    assert.strictEqual(me.body.user.mfaEnabled, true);
    assert.strictEqual((await request('POST', '/api/auth/mfa', { mfaToken: p1.body.mfaToken, code: mfa.totp(secret, Date.now() + 30000) })).status, 401, 'a challenge is used once');

    // Browser (console) sign-in: the cookie comes with the second step. A recovery code works once.
    const p2 = await request('POST', '/api/auth/login', { username: 'mfa1', password: PW });
    assert.strictEqual(p2.body.mfaRequired, true);
    assert.ok(!p2.headers['set-cookie'], 'no cookie before the code');
    const rc = en.body.recoveryCodes[0];
    const ok2 = await request('POST', '/api/auth/mfa', { mfaToken: p2.body.mfaToken, code: rc.toUpperCase() });
    assert.strictEqual(ok2.status, 200, ok2.text);
    assert.ok(!ok2.body.token && /eagle_session=/.test(String(ok2.headers['set-cookie'])), 'console client gets the cookie');
    assert.strictEqual((await client(ok1.body.token).get('/auth/mfa')).body.recoveryLeft, 9);

    // Wrong codes count like wrong passwords: the third locks the account (test policy: 3 attempts).
    const p3 = await login('mfa1', PW);
    assert.strictEqual((await request('POST', '/api/auth/mfa', { mfaToken: p3.body.mfaToken, code: rc })).status, 401, 'recovery code used twice');
    assert.strictEqual((await request('POST', '/api/auth/mfa', { mfaToken: p3.body.mfaToken, code: otherCode(secret) })).status, 401);
    const third = await request('POST', '/api/auth/mfa', { mfaToken: p3.body.mfaToken, code: otherCode(secret) });
    assert.strictEqual(third.status, 401);
    const locked = await login('mfa1', PW);
    assert.strictEqual(locked.status, 401);
    assert.ok(/locked/i.test(locked.body.error), locked.text);
    assert.strictEqual((await admin.post('/users/' + uid + '/unlock')).status, 200);

    // Recovery codes can be renewed (password needed); the administrator can turn it off for a lost phone, not their own.
    assert.strictEqual((await u.post('/auth/mfa/recovery', { password: 'wrong' })).status, 400);
    const nr = await u.post('/auth/mfa/recovery', { password: PW });
    assert.strictEqual(nr.status, 200, nr.text);
    assert.strictEqual((await u.get('/auth/mfa')).body.recoveryLeft, 10);
    const adminRow = (await admin.get('/users')).body.items.find((x) => x.username === 'admin');
    assert.strictEqual((await admin.delete('/users/' + adminRow.id + '/mfa')).status, 403, 'not their own');
    assert.strictEqual((await admin.delete('/users/' + uid + '/mfa')).status, 200);
    const plain = await login('mfa1', PW);
    assert.strictEqual(plain.status, 200, plain.text);
    assert.ok(plain.body.token && !plain.body.mfaRequired, 'password alone again');

    // The user turns it on again and off again (off needs the password).
    const t2 = client(plain.body.token);
    const su2 = await t2.post('/auth/mfa/setup', { password: PW });
    assert.notStrictEqual(su2.body.secret, secret, 'a new key');
    assert.strictEqual((await t2.post('/auth/mfa/enable', { code: mfa.totp(su2.body.secret) })).status, 200);
    assert.strictEqual((await t2.post('/auth/mfa/setup', { password: PW })).status, 409, 'already on');
    assert.strictEqual((await t2.post('/auth/mfa/disable', { password: 'wrong' })).status, 400);
    assert.strictEqual((await t2.post('/auth/mfa/disable', { password: PW })).status, 200);
    assert.strictEqual((await t2.get('/auth/mfa')).body.enabled, false);
    const aud = (await admin.get('/logs/audit?resourceType=user&limit=200')).body.items.map((x) => x.action);
    for (const a of ['auth.mfa.enable', 'auth.mfa.disable', 'auth.mfa.recovery_codes', 'user.mfa.reset', 'auth.mfa.recovery_used']) assert.ok(aud.indexOf(a) >= 0, 'audited: ' + a);
  });
  await test('column types: choice list, time, UUID, binary data and place are created, checked, returned and changed safely', async () => {
    const model = (cols) => ({ tables: [{ name: 'ty_asset', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 40 }].concat(cols) }] });
    const badPlan = await admin.post('/datamodels/plan', { content: model([{ name: 'grade', type: 'enum', values: ['a', 'A'] }, { name: 'ref', type: 'uuid', default: 'x' }, { name: 'kind', type: 'enum', values: [] }]) });
    assert.strictEqual(badPlan.status, 200, badPlan.text);
    const errs = badPlan.body.errors.join(' | ');
    assert.ok(/choices must be different/.test(errs) && /uuid column has no default/.test(errs) && /needs 1 to 100 values/.test(errs), errs);

    const cols = [{ name: 'grade', type: 'enum', values: ['low', 'mid', 'high'], default: 'mid' }, { name: 'shift_start', type: 'time', nullable: true },
      { name: 'ref', type: 'uuid' }, { name: 'photo', type: 'binary', nullable: true }, { name: 'place', type: 'geopoint', nullable: true }, { name: 'code', type: 'varchar', length: 20, nullable: true }];
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Types', name: 'Types', projectId: ids.testProject, content: model(cols) });
    assert.strictEqual(dm.status, 201, dm.text);
    const ap = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(ap.status, 200, ap.text);
    const d = (await admin.get('/data/tables/ty_asset')).body;
    const col = (n) => d.columns.find((c) => c.name === n);
    assert.strictEqual(col('grade').columnType, "enum('low','mid','high')");
    assert.strictEqual(col('shift_start').type, 'time');
    assert.strictEqual(col('ref').columnType, 'char(36)'); assert.strictEqual(col('ref').semantic, 'uuid');
    assert.strictEqual(col('photo').type, 'mediumblob');
    assert.strictEqual(col('place').semantic, 'geopoint');

    // A new row gets its UUID; the choice keeps its spelling; the place is normalised; binary data goes in and out as base64.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 250, 251]).toString('base64');
    const ins = await admin.post('/data/tables/ty_asset/rows', { values: { name: 'Pump', grade: 'HIGH', shift_start: '07:30', photo: 'data:image/png;base64,' + png, place: ' 31.23040 , 121.4737 ' } });
    assert.strictEqual(ins.status, 201, ins.text);
    const row = (await admin.get('/data/tables/ty_asset/rows?limit=5')).body.items.find((r) => r.name === 'Pump');
    assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.ref), row.ref);
    assert.strictEqual(row.grade, 'high');
    assert.strictEqual(row.shift_start, '07:30:00');
    assert.strictEqual(row.photo, png, 'binary as base64');
    assert.strictEqual(row.place, '31.2304,121.4737');
    const two = await admin.post('/data/tables/ty_asset/rows', { values: { name: 'Fan', place: { lat: -33.8688, lng: 151.2093 } } });
    assert.strictEqual(two.status, 201, two.text);
    const fan = (await admin.get('/data/tables/ty_asset/rows?limit=5')).body.items.find((r) => r.name === 'Fan');
    assert.notStrictEqual(fan.ref, row.ref, 'each row its own UUID');
    assert.strictEqual(fan.grade, 'mid', 'default choice');
    assert.strictEqual(fan.place, '-33.8688,151.2093');
    // Wrong values are refused with the column's name.
    for (const [values, re] of [[{ grade: 'max' }, /not one of the choices/], [{ shift_start: '7h30' }, /a time is HH:MM/], [{ ref: 'not-a-uuid' }, /not a UUID/], [{ place: '95,10' }, /latitude must be/], [{ place: 'here' }, /latitude, longitude/], [{ photo: '***' }, /base64/]]) {
      const r = await admin.post('/data/tables/ty_asset/rows', { values: Object.assign({ name: 'Bad' }, values) });
      assert.strictEqual(r.status, 400, JSON.stringify(values) + ' ' + r.text);
      assert.ok(re.test(r.body.error), r.body.error);
    }
    const big = await admin.post('/data/tables/ty_asset/rows', { values: { name: 'Big', photo: Buffer.alloc(2 * 1024 * 1024 + 10, 7).toString('base64') } });
    assert.strictEqual(big.status, 413, big.text.slice(0, 200));
    // Queries (totals by choice) return the same values.
    const qr = await admin.post('/data/query', { table: 'ty_asset', groupBy: ['grade'], aggregates: [{ fn: 'count', column: '*', as: 'n' }] });
    assert.strictEqual(qr.status, 200, qr.text);
    assert.deepStrictEqual(qr.body.items.map((x) => x.grade + ':' + x.n).sort(), ['high:1', 'mid:1']);

    // Changing types: a text column becomes a choice list only when its values fit; adding a choice is safe.
    await admin.put('/data/tables/ty_asset/rows', { key: row.id, values: { code: 'red' } });
    const next = (over) => model(cols.map((c) => (over[c.name] ? Object.assign({}, c, over[c.name]) : c)));
    const pl = await admin.post('/datamodels/plan', { content: next({ code: { type: 'enum', values: ['green', 'blue'] }, grade: { values: ['low', 'mid', 'high', 'top'] } }) });
    assert.strictEqual(pl.status, 200, pl.text);
    assert.ok(pl.body.statements.some((s) => /`grade` ENUM\('low','mid','high','top'\)/.test(s)), pl.text);
    assert.ok(pl.body.warnings.some((w) => /code is not changed.*1 row\(s\) have values that are not one of the choices/.test(w)), 'red does not fit: ' + JSON.stringify(pl.body.warnings));
    const pl2 = await admin.post('/datamodels/plan', { content: next({ code: { type: 'enum', values: ['red', 'green'] } }) });
    assert.ok(pl2.body.statements.some((s) => /MODIFY COLUMN `code` ENUM\('red','green'\) NULL/.test(s)) && !pl2.body.warnings.some((w) => /code is not changed/.test(w)), pl2.text);
    // The model's types come back when the table is read into a model again (reverse engineering keeps uuid/geopoint).
    const plain = (await admin.get('/data/tables/ty_asset')).body.columns.filter((c) => c.semantic).map((c) => c.name + ':' + c.semantic).sort();
    assert.deepStrictEqual(plain, ['place:geopoint', 'ref:uuid']);
  });
  await test('documents: folders, upload, versions, search, download, row attachments with row access, trash and delete; content stays in BizDB', async () => {
    const b64 = (s) => Buffer.from(s).toString('base64');
    const f = await admin.post('/doc-folders', { name: 'Quality' });
    assert.strictEqual(f.status, 201, f.text);
    assert.strictEqual((await admin.post('/doc-folders', { name: 'Quality' })).status, 409, 'same name twice');
    const sub = await admin.post('/doc-folders', { name: 'Procedures', parentId: f.body.id });
    assert.strictEqual(sub.status, 201, sub.text);
    const up = await admin.post('/documents', { name: 'SOP-12 welding.txt', data: b64('Welding procedure: preheat the flange to 120 C.\n'), folderId: sub.body.id, title: 'Welding SOP', tags: 'sop, welding', comment: 'first issue' });
    assert.strictEqual(up.status, 201, up.text);
    const doc = up.body;
    assert.strictEqual(doc.mime, 'text/plain'); assert.strictEqual(doc.version, 1); assert.deepStrictEqual(doc.tags, ['sop', 'welding']);
    // Search finds names, metadata and the words inside text files.
    assert.ok((await admin.get('/documents?q=preheat')).body.items.some((x) => x.id === doc.id), 'text inside the file');
    assert.ok((await admin.get('/documents?tag=welding')).body.items.some((x) => x.id === doc.id), 'by tag');
    assert.deepStrictEqual((await admin.get('/documents?folder=' + sub.body.id)).body.items.map((x) => x.id), [doc.id]);
    // A new version; both versions can be downloaded; the same file again is refused.
    const v2 = await admin.post('/documents/' + doc.id + '/versions', { data: b64('Welding procedure: preheat the flange to 150 C.\n'), comment: 'higher preheat' });
    assert.strictEqual(v2.status, 201, v2.text);
    assert.strictEqual(v2.body.version, 2); assert.strictEqual(v2.body.versions.length, 2);
    assert.strictEqual((await admin.post('/documents/' + doc.id + '/versions', { data: b64('Welding procedure: preheat the flange to 150 C.\n') })).status, 409);
    const cur = await request('GET', '/api/documents/' + doc.id + '/content', undefined, { token });
    assert.strictEqual(cur.status, 200); assert.ok(/150 C/.test(cur.text), cur.text);
    assert.ok(/attachment; filename="SOP-12 welding.txt"/.test(cur.headers['content-disposition']), cur.headers['content-disposition']);
    assert.strictEqual(cur.headers['x-content-type-options'], 'nosniff');
    const old = await admin.get('/documents/' + doc.id + '/content?version=1&format=base64');
    assert.ok(/120 C/.test(Buffer.from(old.body.data, 'base64').toString()), 'first version kept');
    // Binary content round-trips exactly (a 1.2 MB file spans three chunks); the same content is stored once.
    const bin = Buffer.alloc(1200 * 1024); for (let i = 0; i < bin.length; i++) bin[i] = (i * 7 + 3) & 255;
    const pic = await admin.post('/documents', { name: 'drawing.png', data: bin.toString('base64'), folderId: f.body.id });
    assert.strictEqual(pic.status, 201, pic.text); assert.strictEqual(pic.body.mime, 'image/png');
    const back = await admin.get('/documents/' + pic.body.id + '/content?format=base64');
    assert.ok(Buffer.from(back.body.data, 'base64').equals(bin), 'binary content exact');
    const copy = await admin.post('/documents', { name: 'drawing copy.png', data: bin.toString('base64') });
    assert.strictEqual(copy.body.sha256, pic.body.sha256);
    assert.strictEqual((await admin.post('/documents', { name: 'x.bin', data: '***' })).status, 400);
    assert.strictEqual((await admin.post('/documents', { name: 'big.bin', data: Buffer.alloc(25 * 1024 * 1024 + 1).toString('base64') })).status, 413);
    // Changing details and moving; a folder with documents is not deleted.
    const ch = await admin.put('/documents/' + pic.body.id, { title: 'Flange drawing', folderId: sub.body.id, tags: ['drawing'] });
    assert.strictEqual(ch.status, 200, ch.text); assert.strictEqual(ch.body.folderId, sub.body.id);
    assert.strictEqual((await admin.delete('/doc-folders/' + sub.body.id)).status, 409);

    // Attached to rows: the clerk limited to ACME (row access test) sees ACME's documents only.
    const acme = (await admin.post('/data/query', { table: 'ra_order', filters: [{ column: 'ra_company', op: 'eq', value: 'ACME' }], limit: 1 })).body.items[0];
    const bolt = (await admin.post('/data/query', { table: 'ra_order', filters: [{ column: 'ra_company', op: 'eq', value: 'BOLT' }], limit: 1 })).body.items[0];
    const att1 = await admin.post('/documents', { name: 'acme-po.txt', data: b64('ACME purchase order'), table: 'ra_order', key: acme.id });
    const att2 = await admin.post('/documents', { name: 'bolt-po.txt', data: b64('BOLT purchase order'), table: 'ra_order', key: bolt.id });
    assert.strictEqual(att1.status, 201, att1.text); assert.strictEqual(att2.status, 201, att2.text);
    assert.deepStrictEqual(att1.body.record, { table: 'ra_order', key: String(acme.id) });
    assert.strictEqual((await admin.post('/documents', { name: 'x.txt', data: b64('x'), table: 'ra_order', key: 999999 })).status, 404, 'no such row');
    const rau = (await admin.get('/users')).body.items.find((x) => x.username === 'ra1');
    const ruid = rau.id;
    await admin.put('/users/' + ruid + '/row-access', { items: [{ column: 'ra_company', value: 'ACME' }] });
    const docRole = await admin.post('/roles', { code: 'doc_reader', name: 'Document reader', permissions: ['documents.view'] });
    const ur = await admin.put('/users/' + ruid, { displayName: rau.displayName, email: rau.email, roleIds: rau.roles.map((x) => x.id).concat([docRole.body.id]) });
    assert.strictEqual(ur.status, 200, ur.text);
    const ra = client((await login('ra1', 'RowAcc#2026x')).body.token);
    assert.strictEqual((await ra.get('/documents?table=ra_order&key=' + acme.id)).body.items.length, 1);
    assert.strictEqual((await ra.get('/documents?table=ra_order&key=' + bolt.id)).status, 404, 'row outside access');
    const seen = (await ra.get('/documents?q=purchase')).body.items.map((x) => x.name);
    assert.deepStrictEqual(seen, ['acme-po.txt'], 'search keeps to readable rows');
    assert.strictEqual((await ra.get('/documents/' + att2.body.id + '/content')).status, 404);
    assert.strictEqual((await ra.post('/documents', { name: 'y.txt', data: b64('y') })).status, 403, 'documents.manage needed');
    await admin.put('/users/' + ruid + '/row-access', { items: [] });

    // Trash, restore, delete for good (only from the trash); content nothing else uses goes with it.
    assert.strictEqual((await admin.delete('/documents/' + copy.body.id)).status, 409, 'not from outside the trash');
    assert.strictEqual((await admin.post('/documents/' + copy.body.id + '/trash')).status, 200);
    assert.ok(!(await admin.get('/documents?q=drawing')).body.items.some((x) => x.id === copy.body.id), 'trashed documents are not listed');
    assert.ok((await admin.get('/documents?trash=1')).body.items.some((x) => x.id === copy.body.id));
    assert.strictEqual((await admin.delete('/documents/' + copy.body.id)).status, 200);
    assert.strictEqual((await admin.get('/documents/' + pic.body.id + '/content?format=base64')).status, 200, 'shared content kept');
    assert.strictEqual((await admin.post('/documents/' + pic.body.id + '/trash')).status, 200);
    assert.strictEqual((await admin.post('/documents/' + pic.body.id + '/restore')).status, 200);
    assert.ok((await admin.get('/documents?folder=' + sub.body.id)).body.items.some((x) => x.id === pic.body.id), 'restored');
    const aud = (await admin.get('/logs/audit?resourceType=document&limit=100')).body.items.map((x) => x.action);
    for (const a of ['document.upload', 'document.version', 'document.update', 'document.trash', 'document.restore', 'document.delete']) assert.ok(aud.indexOf(a) >= 0, 'audited: ' + a);

    // A "file" column refers to a document.
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_DocRef', name: 'Doc refs', projectId: ids.testProject, content: { tables: [{ name: 'ty_cert', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'cert', type: 'file', nullable: true }] }] } });
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    assert.strictEqual((await admin.get('/data/tables/ty_cert')).body.columns.find((c) => c.name === 'cert').semantic, 'file');
    assert.strictEqual((await admin.post('/data/tables/ty_cert/rows', { values: { cert: doc.id } })).status, 201);
    assert.strictEqual((await admin.post('/data/tables/ty_cert/rows', { values: { cert: 'abc' } })).status, 400);
  });
  // Reads a zip (xlsx) made by Eagle Engine: { name: text } of every entry, CRC checked.
  const unzipText = (buf) => {
    const zlib = require('zlib');
    const out = {};
    let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
    assert.ok(e >= 0, 'zip end record');
    let p = buf.readUInt32LE(e + 16); const n = buf.readUInt16LE(e + 10);
    for (let i = 0; i < n; i++) {
      assert.strictEqual(buf.readUInt32LE(p), 0x02014b50, 'central directory entry');
      const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const nlen = buf.readUInt16LE(p + 28);
      const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const off = buf.readUInt32LE(p + 42);
      const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const raw = buf.slice(start, start + csize);
      const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
      assert.strictEqual(require('../src/reports/xlsx').crc32(data), buf.readUInt32LE(p + 16), 'CRC of ' + name);
      out[name] = data.toString('utf8');
      p += 46 + nlen + xlen + clen;
    }
    return out;
  };
  await test('AI knowledge base: documentation, applications, tables, rules, templates and approved documents indexed; search follows access; chat answers with sources', async () => {
    const http = require('http');
    const seen = [];
    const fake = http.createServer((req, res) => {
      let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
        const b = JSON.parse(body || '{}'); seen.push(b);
        const kb = (b.messages || []).find((m) => m.role === 'system' && /local knowledge base/.test(m.content));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ model: 'local-test', choices: [{ index: 0, message: { role: 'assistant', content: kb ? 'Every 90 days [1].' : 'I do not know.' } }] }));
      });
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    try {
      // Technical documentation and industry templates are there from the start.
      const s1 = await admin.get('/ai/knowledge/search?q=' + encodeURIComponent('approval workflow'));
      assert.strictEqual(s1.status, 200, s1.text);
      assert.ok(s1.body.items.some((x) => x.source === 'docs' && x.ref === 'guide:workflow'), JSON.stringify(s1.body.items.map((x) => x.ref)));
      assert.ok(s1.body.status.counts.docs > 20 && s1.body.status.counts.template >= 9, JSON.stringify(s1.body.status));
      assert.ok((await admin.get('/ai/knowledge/search?q=' + encodeURIComponent('expression round decimals'))).body.items.some((x) => x.ref === 'expressions'), 'expression reference');
      assert.ok((await admin.get('/ai/knowledge/search?q=' + encodeURIComponent('documents upload'))).body.items.some((x) => /^api:documents/.test(x.ref) || x.ref === 'guide:documents'), 'API reference');
      // A data model's tables, rules and a decision table are indexed when it is built again.
      const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_KbTools', name: 'Tool crib', content: { tables: [{ name: 'kb_torque_tool', label: 'Torque tools', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'serial', type: 'varchar', length: 40 }, { name: 'calibrated_on', type: 'date' }], checks: [{ expr: 'serial != null', message: 'A tool needs its serial number' }] }], relations: [] } });
      assert.strictEqual(dm.status, 201, dm.text);
      const dt = await admin.post('/resources', { kind: 'decision', code: 'DT_KbTorque', name: 'Torque class', content: { hitPolicy: 'FIRST', inputs: [{ label: 'Torque', expression: 'torque', type: 'number' }], outputs: [{ name: 'torqueclass', type: 'string' }], rules: [{ inputEntries: ['>= 200'], outputEntries: ['"heavy"'] }, { inputEntries: ['-'], outputEntries: ['"light"'] }] } });
      assert.strictEqual(dt.status, 201, dt.text);
      const re = await admin.post('/ai/knowledge/reindex');
      assert.strictEqual(re.status, 200, re.text); assert.ok(re.body.items > 50 && re.body.builtAt, JSON.stringify(re.body));
      const tools = (await admin.get('/ai/knowledge/search?q=kb_torque_tool')).body.items;
      assert.ok(tools.some((x) => x.source === 'database' && /calibrated_on/.test(x.text)), JSON.stringify(tools));
      assert.ok(tools.some((x) => x.source === 'rule' && /serial number/.test(x.text)), 'data model check indexed as a rule');
      assert.ok((await admin.get('/ai/knowledge/search?q=torqueclass&source=rule')).body.items.some((x) => x.ref === 'resource:' + dt.body.id && /heavy/.test(x.text)), 'decision table');
      // A document is indexed only once someone marks it for AI answers, and found only by users who may open it.
      const roles = (await admin.get('/roles')).body.items;
      const kbRole = await admin.post('/roles', { code: 'kb_reader', name: 'KB reader', permissions: ['ai.use', 'projects.view', 'documents.view'] });
      assert.strictEqual(kbRole.status, 201, kbRole.text);
      assert.strictEqual((await admin.post('/users', { username: 'kb_user', displayName: 'KB user', password: 'KbReader#2026x', roleIds: [kbRole.body.id], mustChangePassword: false })).status, 201);
      const kbu = client((await login('kb_user', 'KbReader#2026x')).body.token);
      const folder = await admin.post('/doc-folders', { name: 'KB quality' });
      assert.strictEqual(folder.status, 201, folder.text);
      const inspector = roles.find((x) => x.code === 'quality_inspector') || roles.find((x) => x.code === 'developer');
      assert.strictEqual((await admin.put('/doc-folders/' + folder.body.id + '/access', { roles: [inspector.code] })).status, 200);
      const doc = await admin.post('/documents', { name: 'wrench-calibration.txt', data: Buffer.from('Torque wrench calibration: the interval is 90 days, checked against the reference transducer.\n').toString('base64'), folderId: folder.body.id, title: 'Wrench calibration' });
      assert.strictEqual(doc.status, 201, doc.text);
      const q = '/ai/knowledge/search?q=' + encodeURIComponent('wrench calibration interval');
      assert.ok(!(await admin.get(q)).body.items.some((x) => x.source === 'document'), 'not approved: not indexed');
      const ap = await admin.put('/documents/' + doc.body.id, { aiApproved: true });
      assert.strictEqual(ap.status, 200, ap.text); assert.strictEqual(ap.body.aiApproved, true);
      assert.ok((await admin.get(q)).body.items.some((x) => x.source === 'document' && x.ref === 'document:' + doc.body.id), 'approved: indexed');
      assert.ok(!(await kbu.get(q)).body.items.some((x) => x.source === 'document'), 'a user outside the folder roles does not find it');
      assert.ok((await kbu.get('/ai/knowledge/search?q=kb_torque_tool')).body.items.length > 0, 'but finds the design items');
      assert.strictEqual((await admin.put('/doc-folders/' + folder.body.id + '/access', { roles: [] })).status, 200);
      assert.ok((await kbu.get(q)).body.items.some((x) => x.source === 'document'), 'folder opened: found');
      const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
      assert.strictEqual((await ua.get(q)).status, 403, 'needs ai.use');
      // The assistant's question gets the passages; the answer lists its sources.
      await admin.put('/settings', { ai: { enabled: true, endpoint: 'http://127.0.0.1:' + fake.address().port, model: 'local-test', timeoutMs: 10000, maxTokens: 200, temperature: 0.2 } });
      const c = await kbu.post('/ai/chat', { messages: [{ role: 'system', content: 'Be short.' }, { role: 'user', content: 'What is the wrench calibration interval?' }], knowledge: true });
      assert.strictEqual(c.status, 200, c.text);
      assert.strictEqual(c.body.text, 'Every 90 days [1].');
      assert.ok(c.body.sources.length && c.body.sources[0].source === 'document', JSON.stringify(c.body.sources));
      const sent = seen[seen.length - 1].messages;
      assert.deepStrictEqual(sent.map((m) => m.role), ['system', 'system', 'user']);
      assert.ok(/\[1\] Document Wrench calibration/.test(sent[1].content) && /90 days/.test(sent[1].content), sent[1].content.slice(0, 300));
      const plain = await kbu.post('/ai/chat', { messages: [{ role: 'user', content: 'What is the wrench calibration interval?' }] });
      assert.strictEqual(plain.body.text, 'I do not know.'); assert.strictEqual(plain.body.sources, undefined);
      assert.ok((await admin.get('/logs/audit?action=ai.knowledge.reindex&limit=5')).body.items.length >= 1, 'rebuild audited');
    } finally {
      await admin.put('/settings', { ai: { enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2 } });
      fake.close();
    }
  });

  await test('documents: text of Word, Excel and PDF files found by search, previews, reindex, folders limited to roles (inherited by subfolders)', async () => {
    const zlib = require('zlib');
    const X = require('../src/reports/xlsx');
    const b64 = (b) => Buffer.from(b).toString('base64');
    const docx = X.zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>Hydraulic press manual</w:t></w:r></w:p><w:p><w:r><w:t>Check the zephyrine valve weekly</w:t></w:r></w:p></w:body></w:document>' }]);
    const xlsx = X.build([{ name: 'Lots', columns: [{ label: 'Lot' }], rows: [['quasarlot 88']] }]);
    const stream = zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 712 Td (Calibration of gauge xylophonic-7 passed) Tj ET'));
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Length ' + stream.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'), stream, Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')]);
    const up = async (name, data, extra) => { const r = await admin.post('/documents', Object.assign({ name, data: b64(data) }, extra || {})); assert.strictEqual(r.status, 201, r.text); return r.body; };
    const d1 = await up('press-manual.docx', docx); const d2 = await up('lots.xlsx', xlsx); const d3 = await up('calibration.pdf', pdf);
    const found = async (q) => (await admin.get('/documents?q=' + encodeURIComponent(q))).body.items.map((x) => x.id);
    assert.ok((await found('zephyrine')).indexOf(d1.id) >= 0, 'word text found');
    assert.ok((await found('quasarlot')).indexOf(d2.id) >= 0, 'excel text found');
    assert.ok((await found('xylophonic-7')).indexOf(d3.id) >= 0, 'pdf text found');
    const pv = (await admin.get('/documents/' + d3.id + '/preview')).body;
    assert.strictEqual(pv.kind, 'text'); assert.ok(/Calibration of gauge xylophonic-7 passed/.test(pv.text), pv.text);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const img = await up('dot.png', png);
    const ip = (await admin.get('/documents/' + img.id + '/preview')).body;
    assert.strictEqual(ip.kind, 'image'); assert.strictEqual(Buffer.from(ip.data, 'base64').length, png.length);
    // Documents stored before their text was read are indexed again.
    await (async () => { const conn = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword); try { await conn.query('UPDATE bizdb_test.documents SET content_text = NULL WHERE id = ?', [d1.id]); } finally { await conn.end(); } })();
    assert.ok((await found('zephyrine')).indexOf(d1.id) < 0);
    const ri = await admin.post('/documents/reindex');
    assert.strictEqual(ri.status, 200, ri.text); assert.ok(ri.body.indexed >= 1, JSON.stringify(ri.body));
    assert.ok((await found('zephyrine')).indexOf(d1.id) >= 0, 'found again after reindex');
    // Folder permissions: a folder for quality inspectors; its subfolder inherits the limit.
    const roles = (await admin.get('/roles')).body.items;
    const mk = async (u, code) => { const r = roles.find((x) => x.code === code); assert.strictEqual((await admin.post('/users', { username: u, displayName: u, password: 'Folder#Docs2026x', roleIds: [r.id], mustChangePassword: false })).status, 201); return client((await login(u, 'Folder#Docs2026x')).body.token); };
    const dev = await mk('fold_dev', 'developer'); const qi = await mk('fold_qi', 'quality_inspector');
    const f = (await admin.post('/doc-folders', { name: 'QA only' })).body; const sub = (await admin.post('/doc-folders', { name: 'Audits', parentId: f.id })).body;
    const secret = await up('audit-2026.txt', 'Internal audit findings: nebulous gasket', { folderId: sub.id });
    assert.strictEqual((await dev.put('/doc-folders/' + f.id + '/access', { roles: ['quality_inspector'] })).status, 200, 'documents.manage may set it while it is open');
    assert.strictEqual((await admin.put('/doc-folders/' + f.id + '/access', { roles: ['Bad Role'] })).status, 400);
    const folders = (await admin.get('/doc-folders')).body.items;
    assert.deepStrictEqual(folders.find((x) => x.id === sub.id).limitedBy, ['quality_inspector'], 'inherited by the subfolder');
    assert.ok(!(await dev.get('/doc-folders')).body.items.some((x) => x.id === f.id || x.id === sub.id), 'hidden from other roles');
    assert.ok(!(await dev.get('/documents?q=nebulous')).body.items.some((x) => x.id === secret.id), 'not found by others');
    assert.strictEqual((await dev.get('/documents/' + secret.id)).status, 404);
    assert.strictEqual((await dev.get('/documents/' + secret.id + '/preview')).status, 404);
    assert.strictEqual((await dev.post('/documents', { name: 'x.txt', data: b64('x'), folderId: sub.id })).status, 403, 'no uploads into it');
    assert.strictEqual((await dev.put('/doc-folders/' + f.id + '/access', { roles: [] })).status, 403, 'nor opening it again');
    assert.ok((await qi.get('/documents?q=nebulous')).body.items.some((x) => x.id === secret.id), 'the role finds it');
    assert.strictEqual((await qi.get('/documents/' + secret.id)).status, 200);
    assert.ok((await admin.get('/documents?q=nebulous')).body.items.some((x) => x.id === secret.id), 'system administrators always');
    assert.strictEqual((await admin.put('/doc-folders/' + f.id + '/access', { roles: [] })).status, 200);
    assert.strictEqual((await dev.get('/documents/' + secret.id)).status, 200, 'open again');
    assert.ok((await admin.get('/logs/audit?action=document.folder.access&limit=5')).body.items.length >= 2, 'audited');
  });
  await test('reports: Excel and CSV files with groups, totals and a pivot; scheduled reports save the file in Documents and notify', async () => {
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Rpt', name: 'Report data', projectId: ids.testProject, content: { tables: [{ name: 'rpt_sale', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'region', type: 'varchar', length: 40 }, { name: 'product', type: 'varchar', length: 40 },
      { name: 'qty', type: 'int' }, { name: 'amount', type: 'decimal', precision: 12, scale: 2 }, { name: 'day', type: 'date' }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const sales = [['North', 'Bolt', 5, 50, '2026-12-01'], ['North', 'Nut', 2, 8.5, '2026-12-02'], ['South', 'Bolt', 3, 30, '2026-12-03'], ['South', 'Bolt', 1, 10, '2026-12-04'], ['East & <West>', 'Nut', 4, 16, '2026-12-05'], ['North', 'Bolt', 1, 10, '2026-12-06']];
    for (const s of sales) assert.strictEqual((await admin.post('/data/tables/rpt_sale/rows', { values: { region: s[0], product: s[1], qty: s[2], amount: s[3], day: s[4] } })).status, 201);
    const content = {
      title: 'Sales by region', source: { table: 'rpt_sale', fields: ['region', 'product', 'qty', 'amount', 'day'], filters: [{ column: 'qty', op: 'gte', value: '{{minQty}}' }], groupBy: [], aggregates: [], orderBy: 'region', desc: false, limit: 1000 },
      columns: [{ field: 'region', label: 'Region' }, { field: 'product', label: 'Product' }, { field: 'qty', label: 'Qty', format: 'number' }, { field: 'amount', label: 'Amount', format: 'money' }, { field: 'day', label: 'Day', format: 'date' }],
      totals: ['qty', 'amount'], group: { field: 'region', subtotals: true }, params: [{ name: 'minQty', label: 'Min qty', type: 'number', default: '1' }],
      pivot: { rows: 'region', cols: 'product', value: 'amount', fn: 'sum', totals: true }
    };
    const rep = await admin.post('/resources', { kind: 'report', code: 'RPT_Sales', name: 'Sales report', projectId: ids.testProject, content });
    assert.strictEqual(rep.status, 201, rep.text);

    // Excel: the report sheet (group rows, subtotals, total, real numbers and dates) and the pivot sheet.
    const x = await admin.post('/reports/export', { reportId: rep.body.id, format: 'xlsx', params: { minQty: '2' } });
    assert.strictEqual(x.status, 200, x.text);
    assert.ok(/^Sales by region \d{4}-\d{2}-\d{2} \d{4}\.xlsx$/.test(x.body.name), x.body.name);
    assert.strictEqual(x.body.rows, 4, 'parameter filter qty >= 2');
    const files = unzipText(Buffer.from(x.body.base64, 'base64'));
    assert.ok(files['[Content_Types].xml'] && files['xl/workbook.xml'] && files['xl/styles.xml'], Object.keys(files).join(','));
    assert.ok(/<sheet name="Sales by region"[^>]*\/><sheet name="Pivot"/.test(files['xl/workbook.xml']), files['xl/workbook.xml']);
    const s1 = files['xl/worksheets/sheet1.xml'];
    assert.ok(s1.indexOf('<t xml:space="preserve">region: East &amp; &lt;West&gt; (1)</t>') > 0, 'group heading, escaped');
    assert.ok(s1.indexOf('>Subtotal<') > 0 && s1.indexOf('>Total<') > 0, 'subtotal and total rows');
    assert.ok(/<c r="D\d+" s="\d+"><v>50<\/v><\/c>/.test(s1), 'amount is a number');
    assert.ok(/<c r="E\d+" s="\d+"><v>4\d{4}<\/v><\/c>/.test(s1), 'day is an Excel date');
    assert.ok(/<v>104.5<\/v>/.test(s1), 'grand total of amount (50 + 8.5 + 30 + 16)');
    const s2 = files['xl/worksheets/sheet2.xml'];
    assert.ok(s2.indexOf('>region / product<') > 0 && s2.indexOf('>Bolt<') > 0 && s2.indexOf('>Nut<') > 0, 'pivot headings');
    assert.ok(/<v>80<\/v>/.test(s2) && /<v>58.5<\/v>/.test(s2) && /<v>104.5<\/v>/.test(s2), 'pivot: Bolt column total 80, North row total 58.5, grand total');
    // The report being designed (content instead of reportId) and CSV.
    const c = await admin.post('/reports/export', { content: Object.assign({}, content, { pivot: undefined }), title: 'Draft', format: 'csv' });
    assert.strictEqual(c.status, 200, c.text);
    const csv = Buffer.from(c.body.base64, 'base64').toString('utf8');
    assert.strictEqual(csv.charCodeAt(0), 0xfeff, 'BOM for Excel');
    const lines = csv.slice(1).trim().split('\r\n');
    assert.strictEqual(lines[0], 'Region,Product,Qty,Amount,Day'); assert.strictEqual(lines.length, 7, 'default parameter qty >= 1: all six rows');
    assert.strictEqual((await admin.post('/reports/export', { content: { title: 'x', source: {} } })).status, 400);
    assert.strictEqual((await admin.post('/reports/export', { content: { source: { table: 'rpt_sale', fields: ['nope'] } } })).status, 400, 'unknown column');

    // Scheduled reports
    const opRole = (await admin.get('/roles')).body.items.find((x) => x.code === 'production_operator');
    assert.strictEqual((await admin.post('/users', { username: 'rpt_operator', displayName: 'Report operator', password: 'RptOperator#2026x', roleIds: [opRole.id], mustChangePassword: false })).status, 201);
    const rop = client((await login('rpt_operator', 'RptOperator#2026x')).body.token);
    assert.strictEqual((await rop.get('/report-schedules')).status, 403, 'needs reports.manage');
    assert.strictEqual((await rop.post('/reports/export', { content: { source: { table: 'rpt_sale' } } })).status, 403, 'export needs database.view');
    assert.ok((await admin.get('/report-schedules/reports')).body.items.some((r) => r.id === rep.body.id && r.table === 'rpt_sale'));
    assert.strictEqual((await admin.post('/report-schedules', { name: 'Daily sales', reportId: rep.body.id, schedule: 'every day' })).status, 400, 'bad cron');
    assert.strictEqual((await admin.post('/report-schedules', { name: 'Daily sales', reportId: rep.body.id, schedule: '@every 10s' })).status, 400, 'at most once a minute');
    assert.strictEqual((await admin.post('/report-schedules', { name: 'Daily sales', reportId: rep.body.id, schedule: '0 6 * * *', recipients: ['admin'] })).status, 400, 'recipient form');
    const sc = await admin.post('/report-schedules', { name: 'Daily sales', reportId: rep.body.id, schedule: '0 6 * * *', format: 'xlsx', params: { minQty: '3' }, recipients: ['user:admin'] });
    assert.strictEqual(sc.status, 201, sc.text);
    assert.ok(sc.body.nextRun && sc.body.runAs === 'admin' && sc.body.report === 'RPT_Sales', JSON.stringify(sc.body));
    assert.strictEqual((await admin.post('/report-schedules', { name: 'Daily sales', reportId: rep.body.id, schedule: '0 6 * * *' })).status, 409);
    const run = await admin.post('/report-schedules/' + sc.body.id + '/run');
    assert.strictEqual(run.body.status, 'completed', run.text); assert.strictEqual(run.body.rows, 3, 'schedule parameter qty >= 3 (5, 3, 4)'); assert.strictEqual(run.body.recipients, 1);
    const doc = (await admin.get('/documents/' + run.body.documentId)).body;
    assert.strictEqual(doc.mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.ok(doc.tags.indexOf('report') >= 0 && doc.tags.indexOf('RPT_Sales') >= 0, doc.tags.join(','));
    const folders = (await admin.get('/doc-folders')).body.items;
    assert.strictEqual((folders.find((f) => f.id === doc.folderId) || {}).name, 'Reports', 'saved in Reports');
    const saved = await admin.get('/documents/' + doc.id + '/content?format=base64');
    assert.ok(unzipText(Buffer.from(saved.body.data, 'base64'))['xl/worksheets/sheet2.xml'], 'the stored workbook opens');
    assert.ok((await admin.get('/messages')).body.items.some((m) => m.title === 'Report Sales by region is ready' && m.data && m.data.document === doc.id), 'recipient notified');
    // The scheduler runs a due schedule by itself.
    const conn = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword);
    try { await conn.query('UPDATE bizdb_test.report_schedules SET next_run_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE id = ?', [sc.body.id]); } finally { await conn.end(); }
    const after = await waitFor(async () => { const g = (await admin.get('/report-schedules/' + sc.body.id)).body; return g.runs >= 2 ? g : null; }, 45000, 'scheduled run');
    assert.strictEqual(after.lastStatus, 'completed', after.lastError); assert.notStrictEqual(after.lastDocumentId, doc.id);
    assert.ok(new Date(after.nextRun).getTime() > Date.now(), 'next run moved on');
    // CSV, disabled, a failing run, delete.
    const upd = await admin.put('/report-schedules/' + sc.body.id, { format: 'csv', enabled: false });
    assert.strictEqual(upd.status, 200, upd.text); assert.strictEqual(upd.body.enabled, false); assert.strictEqual(upd.body.nextRun, null);
    const csvRun = (await admin.post('/report-schedules/' + sc.body.id + '/run')).body;
    assert.strictEqual(csvRun.status, 'completed'); assert.ok(/\.csv$/.test(csvRun.name));
    const broken = Object.assign({}, content, { source: Object.assign({}, content.source, { fields: ['region', 'gone'] }) });
    assert.strictEqual((await admin.put('/resources/' + rep.body.id, { content: broken, name: 'Sales report' })).status, 200);
    const bad = (await admin.post('/report-schedules/' + sc.body.id + '/run')).body;
    assert.strictEqual(bad.status, 'failed'); assert.ok(/gone/.test(bad.error), bad.error);
    assert.strictEqual((await admin.get('/report-schedules/' + sc.body.id)).body.lastStatus, 'failed');
    assert.ok((await admin.get('/logs/audit?action=report.schedule.run&limit=10')).body.items.length >= 3, 'runs audited');
    assert.strictEqual((await admin.delete('/report-schedules/' + sc.body.id)).status, 200);
    assert.strictEqual((await admin.get('/report-schedules/' + sc.body.id)).status, 404);
  });
  await test('access policies (ABAC): rows limited by the user\'s enterprise and unit tree; isolation of enterprises; strict without the attribute; admins exempt', async () => {
    const mk = async (code) => { const e = await admin.post('/enterprises', { code, name: 'Enterprise ' + code }); assert.strictEqual(e.status, 201, e.text); return e.body; };
    const ea = await mk('ABA'); const eb = await mk('ABB');
    const unit = async (ent, code, parentId) => { const u = await admin.post('/org-units', { enterpriseId: ent.id, code, name: 'Unit ' + code, type: 'department', parentId }); assert.strictEqual(u.status, 201, u.text); return u.body.id; };
    const u1 = await unit(ea, 'AB-U1'); await unit(ea, 'AB-U2', u1); const u9 = await unit(eb, 'AB-U9');
    const dev = (await admin.get('/roles')).body.items.find((x) => x.code === 'developer');
    const person = async (username, ent, unitId, no) => {
      const c = await admin.post('/users', { username, displayName: username, password: 'Abac#User2026x', roleIds: [dev.id], mustChangePassword: false });
      assert.strictEqual(c.status, 201, c.text);
      if (ent) assert.strictEqual((await admin.post('/personnel', { enterpriseId: ent.id, employeeNo: no, name: username, unitId, userId: c.body.id })).status, 201);
      return client((await login(username, 'Abac#User2026x')).body.token);
    };
    const ua = await person('abac_a', ea, u1, 'AB01'); const ub = await person('abac_b', eb, u9, 'AB09'); const uc = await person('abac_c', null, null, null);
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Abac', name: 'ABAC orders', projectId: ids.testProject, content: { tables: [{ name: 'abac_order', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'enterprise', type: 'varchar', length: 32 }, { name: 'unit', type: 'varchar', length: 64 }, { name: 'amount', type: 'int' }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    for (const [e, u, a] of [['ABA', 'AB-U1', 1], ['ABA', 'AB-U2', 2], ['ABA', 'AB-OTHER', 3], ['ABB', 'AB-U9', 9]]) assert.strictEqual((await admin.post('/data/tables/abac_order/rows', { values: { enterprise: e, unit: u, amount: a } })).status, 201);
    const amounts = async (c) => { const r = await c.post('/data/query', { table: 'abac_order', orderBy: 'amount' }); assert.strictEqual(r.status, 200, r.text); return r.body.items.map((x) => x.amount); };
    assert.deepStrictEqual(await amounts(ua), [1, 2, 3, 9], 'no policy yet: all rows');

    // Organisation isolation: every user sees only their enterprise's rows.
    assert.strictEqual((await admin.post('/access-policies', { name: 'Iso', column: 'enterprise', attribute: 'nope' })).status, 400);
    assert.strictEqual((await ua.post('/access-policies', { name: 'Iso', column: 'enterprise', attribute: 'enterprise' })).status, 403, 'needs security.manage');
    const iso = await admin.post('/access-policies', { name: 'Enterprise isolation', column: 'enterprise', attribute: 'enterprise', tables: ['abac_order'] });
    assert.strictEqual(iso.status, 201, iso.text);
    assert.deepStrictEqual(await amounts(ua), [1, 2, 3]); assert.deepStrictEqual(await amounts(ub), [9]);
    assert.deepStrictEqual(await amounts(uc), [], 'no Personnel record: no rows');
    assert.deepStrictEqual(await amounts(admin), [1, 2, 3, 9], 'system administrators are not limited');
    // Writes stay inside too.
    const out = await ua.post('/data/tables/abac_order/rows', { values: { enterprise: 'ABB', unit: 'AB-U1', amount: 5 } });
    assert.strictEqual(out.status, 403); assert.ok(/access policy Enterprise isolation/.test(out.body.error), out.text);
    assert.strictEqual((await ua.post('/data/tables/abac_order/rows', { values: { enterprise: 'ABA', unit: 'AB-U1', amount: 4 } })).status, 201);

    // A unit and every unit below it, for developers only.
    const tree = await admin.post('/access-policies', { name: 'Own units', column: 'unit', attribute: 'org_unit_tree', roles: ['developer'] });
    assert.strictEqual(tree.status, 201, tree.text);
    assert.deepStrictEqual(await amounts(ua), [1, 2, 4], 'AB-U1 and its child AB-U2; AB-OTHER is hidden');
    const ex = (await admin.get('/access-policies/explain?username=abac_a')).body;
    assert.strictEqual(ex.attributes.enterprise, 'ABA'); assert.deepStrictEqual(ex.attributes.org_unit_tree.sort(), ['AB-U1', 'AB-U2']);
    assert.deepStrictEqual(ex.restrictions.map((r) => r.policy).sort(), ['Enterprise isolation', 'Own units']);
    assert.strictEqual((await admin.get('/access-policies/explain?username=admin')).body.exempt, true);

    // Turned off: no effect; deleted: gone; audited.
    assert.strictEqual((await admin.put('/access-policies/' + tree.body.id, { enabled: false })).status, 200);
    assert.deepStrictEqual(await amounts(ua), [1, 2, 3, 4]);
    assert.strictEqual((await admin.delete('/access-policies/' + iso.body.id)).status, 200);
    assert.strictEqual((await admin.delete('/access-policies/' + tree.body.id)).status, 200);
    assert.deepStrictEqual(await amounts(ub), [1, 2, 3, 4, 9]);
    assert.ok((await admin.get('/logs/audit?action=access_policy.create&limit=10')).body.items.length >= 2, 'policy changes audited');
  });
  await test('external local database: connect, allowed tables, queries with filters and totals, activities, encrypted password, disable and delete', async () => {
    // A second database on the test MySQL with a read-only user, as a legacy system of the site would be.
    const root = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword);
    await root.query('DROP DATABASE IF EXISTS ext_legacy_test');
    await root.query('CREATE DATABASE ext_legacy_test CHARACTER SET utf8mb4');
    await root.query('CREATE TABLE ext_legacy_test.orders (id INT PRIMARY KEY, customer VARCHAR(40), amount DECIMAL(10,2), placed DATE)');
    await root.query("INSERT INTO ext_legacy_test.orders VALUES (1,'Acme',120.50,'2026-12-01'),(2,'Acme',80,'2026-12-02'),(3,'Bolt',300,'2026-12-03')");
    await root.query('CREATE TABLE ext_legacy_test.secret_pay (id INT PRIMARY KEY, salary INT)');
    await root.query('CREATE VIEW ext_legacy_test.v_big AS SELECT id, customer, amount FROM ext_legacy_test.orders WHERE amount > 100');
    for (const h of ['127.0.0.1', 'localhost']) await root.query("GRANT SELECT ON ext_legacy_test.* TO 'ext_reader'@'" + h + "' IDENTIFIED BY 'Rd#2026ext'");
    await root.end();
    const base = { host: '127.0.0.1', port: TEST_DB_PORT, database: 'ext_legacy_test', username: 'ext_reader' };
    const wrong = await admin.post('/datasources/test', Object.assign({ password: 'nope' }, base));
    assert.strictEqual(wrong.body.ok, false, wrong.text); assert.ok(/Access denied/.test(wrong.body.error), wrong.text);
    const tried = await admin.post('/datasources/test', Object.assign({ password: 'Rd#2026ext' }, base));
    assert.strictEqual(tried.body.ok, true, tried.text); assert.deepStrictEqual(tried.body.tables.map((t) => t.name), ['orders', 'secret_pay', 'v_big']);
    assert.strictEqual((await dataOp.post('/datasources', Object.assign({ code: 'Legacy', name: 'x', password: 'Rd#2026ext' }, base))).status, 403);
    const badSrc = await admin.post('/datasources', Object.assign({}, base, { code: '1x', name: '', port: 0 }));
    assert.strictEqual(badSrc.status, 400); assert.ok(badSrc.body.details.length >= 3, badSrc.text);
    const src = await admin.post('/datasources', Object.assign({ code: 'Legacy', name: 'Legacy orders', password: 'Rd#2026ext', tables: ['orders', 'v_big'] }, base));
    assert.strictEqual(src.status, 201, src.text); assert.strictEqual(src.body.hasPassword, true);
    const listed = await admin.get('/datasources');
    assert.ok(!/Rd#2026ext/.test(listed.text) && listed.body.items.some((s) => s.code === 'Legacy'), 'the password is never returned');
    const tables = (await admin.get('/datasources/Legacy/tables')).body.items;
    assert.deepStrictEqual(tables.map((t) => t.name), ['ext:Legacy.orders', 'ext:Legacy.v_big']); assert.deepStrictEqual(tables[0].primaryKey, ['id']);
    const q = await admin.post('/data/query', { table: 'ext:Legacy.orders', filters: [{ column: 'amount', op: 'gt', value: 100 }], orderBy: 'id' });
    assert.strictEqual(q.status, 200, q.text); assert.deepStrictEqual(q.body.items.map((x) => x.id), [1, 3]); assert.strictEqual(q.body.items[0].placed, '2026-12-01');
    const tot = await admin.post('/data/query', { table: 'ext:Legacy.orders', groupBy: ['customer'], aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }], orderBy: 'customer' });
    assert.deepStrictEqual(tot.body.items.map((x) => [x.customer, Number(x.total)]), [['Acme', 200.5], ['Bolt', 300]]);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.v_big' })).body.count, 2);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.secret_pay' })).status, 404, 'a table the source does not allow');
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders', fields: ['nope'] })).status, 400);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders; DROP TABLE x' })).status, 400);
    // Activities read it through data.query like any table.
    await mk('activities', { code: 'BA_EngLegacy', name: 'Legacy orders', type: 'simple', handler: 'data.query', config: { table: 'ext:Legacy.orders', orderBy: 'id' } });
    await deployTest();
    const act = await runExec(admin, 'activity', 'BA_EngLegacy');
    assert.strictEqual(act.status, 'completed', act.error); assert.strictEqual(act.output.count, 3);
    // The password is stored encrypted.
    const root2 = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword);
    const [[stored]] = await root2.query("SELECT password_enc FROM bizdb_test.external_sources WHERE code = 'Legacy'");
    await root2.end();
    assert.ok(/^v1:/.test(stored.password_enc) && stored.password_enc.indexOf('Rd#2026ext') < 0);
    // A wrong password after an edit fails the read; disabled and deleted sources are refused.
    assert.strictEqual((await admin.put('/datasources/Legacy', { password: 'changed' })).status, 200);
    assert.strictEqual((await admin.post('/datasources/Legacy/test')).body.ok, false);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders' })).status, 502);
    assert.strictEqual((await admin.put('/datasources/Legacy', { password: 'Rd#2026ext', enabled: false })).body.enabled, false);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders' })).status, 409);
    assert.strictEqual((await admin.put('/datasources/Legacy', { enabled: true })).status, 200);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders' })).body.count, 3, 'the kept password works again');
    assert.strictEqual((await admin.delete('/datasources/Legacy')).status, 200);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:Legacy.orders' })).status, 404);
  });
  await test('external SQLite file: tried, connected, queried with filters and totals, never written, read again when the file changes', async () => {
    // A machine's own SQLite log, as an HMI or a test bench keeps it.
    const SQL = await require('sql.js')();
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'eagle-sqlite-'));
    const file = path.join(dir, 'press.db');
    const write = (extra) => {
      const d = new SQL.Database();
      d.run('CREATE TABLE cycles (id INTEGER PRIMARY KEY, press TEXT NOT NULL, force_kn REAL, ok INTEGER, at TEXT)');
      d.run("INSERT INTO cycles VALUES (1,'P1',120.5,1,'2026-12-01 08:00'),(2,'P1',99,0,'2026-12-01 08:01'),(3,'P2',130,1,'2026-12-01 08:02')" + (extra || ''));
      d.run('CREATE VIEW bad_cycles AS SELECT id, press, force_kn FROM cycles WHERE ok = 0');
      d.run('CREATE TABLE secret (id INTEGER PRIMARY KEY, pin TEXT)');
      fs.writeFileSync(file, Buffer.from(d.export())); d.close();
    };
    write();
    const tried = await admin.post('/datasources/test', { kind: 'sqlite', database: file });
    assert.strictEqual(tried.body.ok, true, tried.text); assert.ok(/^SQLite 3\./.test(tried.body.version), tried.text);
    assert.deepStrictEqual(tried.body.tables.map((t) => [t.name, t.view, t.rows]), [['bad_cycles', true, null], ['cycles', false, 3], ['secret', false, 0]]);
    assert.strictEqual((await admin.post('/datasources/test', { kind: 'sqlite', database: path.join(dir, 'missing.db') })).body.ok, false);
    fs.writeFileSync(path.join(dir, 'notes.db'), 'not a database');
    assert.ok(/not a SQLite 3 database/.test((await admin.post('/datasources/test', { kind: 'sqlite', database: path.join(dir, 'notes.db') })).body.error));
    const rel = await admin.post('/datasources', { code: 'PressLog', name: 'Press log', kind: 'sqlite', database: 'press.db' });
    assert.strictEqual(rel.status, 400, 'a relative path is refused'); assert.ok(/full path/.test(JSON.stringify(rel.body)), rel.text);
    const txt = await admin.post('/datasources', { code: 'PressLog', name: 'Press log', kind: 'sqlite', database: path.join(dir, 'press.txt') });
    assert.strictEqual(txt.status, 400, 'only SQLite file names');
    const c = await admin.post('/datasources', { code: 'PressLog', name: 'Press log', kind: 'sqlite', database: file, tables: ['cycles', 'bad_cycles'] });
    assert.strictEqual(c.status, 201, c.text); assert.strictEqual(c.body.kind, 'sqlite'); assert.strictEqual(c.body.database, file); assert.strictEqual(c.body.hasPassword, false);
    const tables = (await admin.get('/datasources/PressLog/tables')).body.items;
    assert.deepStrictEqual(tables.map((t) => t.name), ['ext:PressLog.bad_cycles', 'ext:PressLog.cycles'], 'only the chosen tables');
    const cyc = tables.find((t) => t.table === 'cycles');
    assert.deepStrictEqual(cyc.primaryKey, ['id']); assert.deepStrictEqual(cyc.columns.map((x) => x.name + ':' + x.type), ['id:integer', 'press:text', 'force_kn:real', 'ok:integer', 'at:text']);
    const q = await admin.post('/data/query', { table: 'ext:PressLog.cycles', groupBy: ['press'], aggregates: [{ fn: 'count', column: '*', as: 'n' }, { fn: 'max', column: 'force_kn', as: 'top' }], orderBy: 'press' });
    assert.strictEqual(q.status, 200, q.text); assert.deepStrictEqual(q.body.items, [{ press: 'P1', n: 2, top: 120.5 }, { press: 'P2', n: 1, top: 130 }]);
    const f = await admin.post('/data/query', { table: 'ext:PressLog.cycles', filters: [{ column: 'press', op: 'in', value: ['P2', 'P9'] }, { column: 'force_kn', op: 'between', value: [100, 200] }] });
    assert.deepStrictEqual(f.body.items.map((x) => x.id), [3]);
    assert.deepStrictEqual((await admin.post('/data/query', { table: 'ext:PressLog.bad_cycles' })).body.items.map((x) => x.id), [2], 'a view');
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:PressLog.secret' })).status, 404, 'a table not chosen');
    assert.strictEqual((await dataOp.post('/datasources', { code: 'X1', name: 'x', kind: 'sqlite', database: file })).status, 403);
    // An activity reads it like any table.
    await mk('activities', { code: 'BA_EngPress', name: 'Press cycles', type: 'simple', handler: 'data.query', config: { table: 'ext:PressLog.cycles', orderBy: 'id' } });
    await deployTest();
    const act = await runExec(admin, 'activity', 'BA_EngPress');
    assert.strictEqual(act.status, 'completed', act.error); assert.strictEqual(act.output.count, 3);
    // The file is never written: still the same bytes after all the reading.
    const before = fs.readFileSync(file);
    await admin.post('/data/query', { table: 'ext:PressLog.cycles' });
    assert.ok(before.equals(fs.readFileSync(file)), 'file unchanged');
    // The machine adds cycles: the changed file is read again.
    await sleep(1100);
    write(",(4,'P2',101,1,'2026-12-01 08:03')");
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:PressLog.cycles' })).body.items.length, 4);
    // Moving the file away is a clear error; the source can be pointed at its new place.
    const moved = path.join(dir, 'press-2026.sqlite');
    fs.renameSync(file, moved);
    const gone = await admin.post('/data/query', { table: 'ext:PressLog.cycles' });
    assert.strictEqual(gone.status, 502, gone.text); assert.ok(/does not exist/.test(gone.body.error), gone.text);
    assert.strictEqual((await admin.put('/datasources/PressLog', { database: moved })).status, 200);
    assert.strictEqual((await admin.post('/data/query', { table: 'ext:PressLog.cycles' })).body.items.length, 4);
    assert.strictEqual((await admin.delete('/datasources/PressLog')).status, 200);
    fs.rmdirSync(dir, { recursive: true });
  });
  await test('project check: every item and its references (activities, decision tables, roles, tables, forms, API) in one error list', async () => {
    const pr = await admin.post('/projects', { code: 'PRJ_Check', name: 'Check', domain: 'common', version: '1.0.0' });
    assert.strictEqual(pr.status, 201, pr.text);
    const pid = pr.body.id;
    const empty = await admin.get('/projects/' + pid + '/check');
    assert.strictEqual(empty.status, 200, empty.text); assert.deepStrictEqual([empty.body.errors, empty.body.warnings], [0, 0]);
    const wf = await admin.post('/workflows', { code: 'WF_Chk', name: 'chk', projectId: pid, definition: { nodes: [{ id: 's', type: 'start' },
      { id: 'a', type: 'activity', name: 'Post', ref: 'BA_ChkGone' }, { id: 'd', type: 'decision', name: 'Price', ref: 'DT_ChkGone' },
      { id: 't', type: 'task', name: 'Approve', kind: 'approval', assignee: 'role:chk_no_role' }, { id: 'e', type: 'end' }],
    flows: [{ from: 's', to: 'a' }, { from: 'a', to: 'd' }, { from: 'd', to: 't' }, { from: 't', to: 'e' }] } });
    assert.strictEqual(wf.status, 201, wf.text);
    const res = (kind, code, content) => admin.post('/resources', { kind, code, name: code, projectId: pid, content }).then((r) => { assert.strictEqual(r.status, 201, code + ': ' + r.text); return r.body; });
    await res('form', 'FRM_Chk', { title: 'x', controls: [], submit: { activity: 'BA_ChkGone' } });
    await res('report', 'RPT_Chk', { title: 'x', source: { table: 'chk_no_table', fields: [] }, columns: [] });
    await res('api', 'API_Chk', { endpoints: [{ method: 'GET', path: '/x', activity: 'BA_ChkGone' }] });
    const dm = await res('datamodel', 'DM_Chk', { tables: [{ name: 'chk_item', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }] }], relations: [] });
    await res('report', 'RPT_ChkOk', { title: 'x', source: { table: 'chk_item', fields: [] }, columns: [] });
    const c = (await admin.get('/projects/' + pid + '/check')).body;
    const has = (sev, code, re) => c.problems.some((p) => p.severity === sev && p.code === code && re.test(p.message));
    assert.ok(has('error', 'WF_Chk', /Step Post: activity BA_ChkGone does not exist/), JSON.stringify(c.problems));
    assert.ok(has('error', 'WF_Chk', /Step Price: decision table DT_ChkGone does not exist/));
    assert.ok(has('error', 'WF_Chk', /Step Approve: role chk_no_role does not exist/));
    assert.ok(has('error', 'FRM_Chk', /Submit: activity BA_ChkGone/)); assert.ok(has('error', 'API_Chk', /GET \/x: activity BA_ChkGone/));
    assert.ok(has('error', 'RPT_Chk', /table chk_no_table is not in any data model/));
    assert.ok(has('warning', 'DM_Chk', /Not applied to BizDB/)); assert.ok(has('warning', 'RPT_ChkOk', /chk_item is not applied/));
    assert.strictEqual(c.errors, 6, JSON.stringify(c.problems)); assert.strictEqual(c.warnings, 2);
    assert.strictEqual(c.problems[0].severity, 'error'); assert.ok(c.problems.every((p) => p.id > 0));
    // Applying the model removes both warnings.
    assert.strictEqual((await admin.post('/resources/' + dm.id + '/apply')).status, 200);
    const c2 = (await admin.get('/projects/' + pid + '/check')).body;
    assert.deepStrictEqual([c2.errors, c2.warnings], [6, 0], JSON.stringify(c2.problems));
    assert.strictEqual((await admin.get('/projects/999999/check')).status, 404);
  });
  await test('engine: activity grants let users change data only through that activity', async () => {
    await mk('scripts', { code: 'BS_EngCreate', name: 'create doc', source:
      "const r = await eagle.data.batch([{ op: 'sequence', name: 'ENG.DOC', prefix: 'DOC-', pad: 4 }," +
      " { op: 'insert', table: 'eng_doc', values: { doc_no: '$0.code', doc_date: input.date, status: 'new', created_by: 'forged' } }," +
      " { op: 'insert', table: 'eng_line', values: { doc_id: '$1.insertId', item: 'seed' } }, { op: 'insert', table: 'eng_line', values: { doc_id: '$1.insertId', item: 'water' } }]);\n" +
      "const lines = await eagle.data.rows('eng_line', [{ column: 'doc_id', value: r.results[1].insertId }]);\n" +
      "return { id: r.results[1].insertId, docNo: r.results[0].code, lines: lines.length };" });
    await mk('activities', { code: 'BA_EngCreate', name: 'Create document', type: 'scripting', script: 'BS_EngCreate',
      inputArgs: [{ name: 'date', type: 'date', required: true }], grants: ['database.manage:eng_*', 'database.view:eng_*'] });
    await mk('scripts', { code: 'BS_EngSneaky', name: 'sneaky', source: "return eagle.data.insert('customer', { name: 'Sneaky' });" });
    await mk('activities', { code: 'BA_EngSneaky', name: 'Sneaky', type: 'scripting', script: 'BS_EngSneaky', grants: ['database.manage:eng_*'] });
    await mk('activities', { code: 'BA_EngInsertRaw', name: 'Raw insert', type: 'simple', handler: 'data.insert', config: { table: 'eng_doc' } });
    await mk('activities', { code: 'BA_EngList', name: 'List documents', type: 'simple', handler: 'data.query', config: { table: 'eng_doc', orderBy: 'id' }, grants: ['database.view:eng_doc'] });
    await mk('activities', { code: 'BA_EngGated', name: 'Gated', type: 'scripting', script: 'BS_EngWho', requiredPermission: 'database.manage', grants: ['database.manage'] });
    const bad = await admin.post('/activities', { code: 'BA_EngBad', name: 'bad', type: 'simple', handler: 'cps.writeChannel', projectId: ids.testProject, grants: ['devices.command'] });
    assert.strictEqual(bad.status, 400); assert.ok(/cannot be granted/.test(bad.body.error), bad.text);
    assert.deepStrictEqual((await admin.get('/activities?q=BA_EngCreate')).body.items[0].grants, ['database.manage:eng_*', 'database.view:eng_*']);
    await deployTest();
    const c = await runExec(dataOp, 'activity', 'BA_EngCreate', { date: '2026-12-10' });
    assert.strictEqual(c.status, 'completed', c.error);
    assert.ok(/^DOC-\d{4}$/.test(c.output.docNo), c.output.docNo); assert.strictEqual(c.output.lines, 2);
    const doc = (await admin.get('/data/tables/eng_doc/rows?filters=' + encodeURIComponent(JSON.stringify([{ column: 'id', value: c.output.id }])))).body.items[0];
    assert.strictEqual(doc.created_by, 'operator2'); assert.strictEqual(String(doc.doc_date).slice(0, 10), '2026-12-10');
    const raw = await runExec(dataOp, 'activity', 'BA_EngInsertRaw', { values: { doc_no: 'raw' } });
    assert.strictEqual(raw.status, 'failed'); assert.ok(/database\.manage/.test(raw.error), raw.error);
    assert.strictEqual((await dataOp.post('/data/tables/eng_doc/rows', { values: { doc_no: 'direct' } })).status, 403, 'no direct table access');
    const sneaky = await runExec(dataOp, 'activity', 'BA_EngSneaky');
    assert.strictEqual(sneaky.status, 'failed'); assert.ok(/database\.manage for customer/.test(sneaky.error), sneaky.error);
    const list = await runExec(dataOp, 'activity', 'BA_EngList', { table: 'customer' });
    assert.strictEqual(list.status, 'completed', list.error); assert.strictEqual(list.output.table, 'eng_doc', 'locked configuration wins over input');
    const gated = await runExec(dataOp, 'activity', 'BA_EngGated');
    assert.ok(gated.submitStatus === 403 || gated.status === 'failed', 'grants never open the activity itself');
  });
  await test('engine: transactions are all-or-nothing; sequences are atomic; OR filters and paging', async () => {
    await mk('activities', { code: 'BA_EngBatch', name: 'Batch', type: 'simple', handler: 'data.batch' });
    await mk('scripts', { code: 'BS_EngSeq', name: 'seq', source:
      "const all = await Promise.all(Array.from({ length: 20 }, () => eagle.data.sequence('ENG.PAR', { prefix: 'P-', pad: 3 })));\n" +
      "const y = await eagle.data.sequence('ENG.YEAR', { prefix: 'Y', period: 'year', pad: 2 });\nreturn { values: all.map((x) => x.value), code: all[0].code, year: y.code };" });
    await mk('activities', { code: 'BA_EngSeq', name: 'Sequence', type: 'scripting', script: 'BS_EngSeq' });
    await deployTest();
    const count = async () => (await admin.post('/data/query', { table: 'eng_doc', aggregates: [{ fn: 'count', column: '*', as: 'n' }] })).body.items[0].n;
    const before = await count();
    const fail = await runExec(admin, 'activity', 'BA_EngBatch', { ops: [{ op: 'insert', table: 'eng_doc', values: { doc_no: 'TX-1' } },
      { op: 'insert', table: 'eng_line', values: { doc_id: '$0.insertId', item: 'ok' } }, { op: 'insert', table: 'eng_line', values: { doc_id: 999999, item: 'orphan' } }] });
    assert.strictEqual(fail.status, 'failed'); assert.ok(/Change #2 .*nothing was saved/.test(fail.error), fail.error);
    assert.strictEqual(await count(), before, 'rolled back');
    const ok = await runExec(admin, 'activity', 'BA_EngBatch', { ops: [{ op: 'insert', table: 'eng_doc', values: { doc_no: 'TX-2', status: 'a' } }, { op: 'insert', table: 'eng_doc', values: { doc_no: 'TX-3', status: 'b' } },
      { op: 'update', table: 'eng_doc', key: '$0.insertId', values: { status: 'a2' } }] });
    assert.strictEqual(ok.status, 'completed', ok.error); assert.strictEqual(await count(), before + 2);
    const upd = (await admin.post('/data/query', { table: 'eng_doc', filters: [{ column: 'doc_no', value: 'TX-2' }] })).body.items[0];
    assert.strictEqual(upd.status, 'a2'); assert.strictEqual(upd.updated_by, 'admin'); assert.ok(upd.updated_at, 'updated_at stamped');
    const seq = await runExec(admin, 'activity', 'BA_EngSeq');
    assert.strictEqual(seq.status, 'completed', seq.error);
    assert.deepStrictEqual(seq.output.values.slice().sort((a, b) => a - b), Array.from({ length: 20 }, (x, i) => i + 1), 'no number twice');
    assert.ok(/^P-0\d\d$/.test(seq.output.code)); assert.strictEqual(seq.output.year, 'Y' + new Date().getFullYear() + '-01');
    const or = await admin.post('/data/query', { table: 'eng_doc', fields: ['doc_no'], filters: [{ or: [{ column: 'status', value: 'a2' }, { column: 'status', value: 'b' }] }], orderBy: 'doc_no' });
    assert.deepStrictEqual(or.body.items.map((x) => x.doc_no), ['TX-2', 'TX-3'], or.text);
    const nin = await admin.post('/data/query', { table: 'eng_doc', filters: [{ column: 'doc_no', op: 'nin', value: ['TX-2', 'TX-3'] }, { column: 'doc_no', op: 'notnull' }] });
    assert.ok(nin.body.items.every((x) => ['TX-2', 'TX-3'].indexOf(x.doc_no) < 0));
    const all = (await admin.post('/data/query', { table: 'eng_doc', fields: ['id'], limit: 100 })).body.items.map((x) => x.id);
    const p1 = await admin.post('/data/query', { table: 'eng_doc', fields: ['id'], limit: 2 });
    const p2 = await admin.post('/data/query', { table: 'eng_doc', fields: ['id'], limit: 2, offset: 2 });
    assert.deepStrictEqual(p1.body.items.concat(p2.body.items).map((x) => x.id), all.slice(0, 4)); assert.strictEqual(p2.body.offset, 2);
  });
  const { checksum: pkgChecksum } = require('../src/packages/manager');
  const setupPkg = (version, extraCats, formatVersion) => {
    const manifest = { name: 'SetupDemo', version, description: 'Package setup demo', project: { code: 'SETUP_DEMO', name: 'Setup demo', domain: 'common' }, requires: { eagleEngine: '*' }, dependencies: {} };
    const contents = {
      scripts: [{ code: 'BS_SetupNote', name: 'Add note', domain: 'common', language: 'javascript', source:
        "const r = await eagle.data.insert('setup_note', { cat_id: (await eagle.data.rows('setup_cat', [{ column: 'code', value: input.cat }]))[0].id, text: input.text });\n" +
        "await eagle.publish('setup.note.added', { note_id: r.insertId, text: input.text });\nreturn { id: r.insertId };" },
      { code: 'BS_SetupBadEvent', name: 'Bad event', domain: 'common', language: 'javascript', source: "return eagle.publish('setup.note.added', { note_id: 'abc' });" }],
      workflows: [],
      activities: [
        { code: 'BA_SetupNote', name: 'Add note', type: 'scripting', domain: 'common', script: 'BS_SetupNote', inputArgs: [{ name: 'cat', type: 'string', required: true }, { name: 'text', type: 'string', required: true }],
          grants: ['database.manage:setup_*', 'database.view:setup_*', 'events.publish'] },
        { code: 'BA_SetupBadEvent', name: 'Bad event', type: 'scripting', domain: 'common', script: 'BS_SetupBadEvent' },
        { code: 'BA_SetupEcho', name: 'Echo', type: 'simple', domain: 'common', handler: 'common.echo' }],
      events: [{ code: 'setup.note.added', name: 'Note added', domain: 'common', payloadSchema: { note_id: 'integer!', text: 'string' } }],
      resources: [{ kind: 'datamodel', code: 'DM_Setup', name: 'Setup demo data', domain: 'common', content: { tables: [
        { name: 'setup_cat', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'code', type: 'varchar', length: 20, unique: true }, { name: 'name', type: 'varchar', length: 60 }] },
        { name: 'setup_note', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'cat_id', type: 'int' }, { name: 'text', type: 'varchar', length: 100 },
          { name: 'created_by', type: 'varchar', length: 64, nullable: true }] }],
      relations: [{ id: 'r1', from: { table: 'setup_note', column: 'cat_id' }, to: { table: 'setup_cat', column: 'id' } }] } }],
      setup: {
        applyDataModels: true, deploy: true,
        roles: [{ code: 'setup_clerk', name: 'Setup clerk', permissions: ['executions.run', 'executions.view'] }],
        business: [{ code: 'SETUP_BIZ', name: 'Setup business', accessRoles: ['setup_clerk'] }],
        seed: [{ table: 'setup_cat', key: 'code', rows: [{ code: 'A', name: 'Alpha' }, { code: 'B', name: 'Beta' }].concat(extraCats || []) },
          { table: 'setup_note', key: 'text', rows: [{ cat_id: '@setup_cat:B', text: 'first' }] }],
        devices: [{ code: 'SETUP-SIM', name: 'Setup simulator', type: 'sensor', protocol: 'sim', channels: [{ code: 'T', name: 'Temperature', direction: 'in', dataType: 'float', minValue: 0, maxValue: 50 }] }],
        triggers: [{ name: 'Setup note echo', kind: 'event', eventCode: 'setup.note.added', targetType: 'activity', targetCode: 'BA_SetupEcho', input: {} }]
      }
    };
    return JSON.stringify({ format: 'eagle-package', formatVersion: formatVersion || 2, manifest, contents, checksum: pkgChecksum(manifest, contents) });
  };
  await test('package setup: one install applies data, roles, access, seed rows, devices and triggers', async () => {
    assert.strictEqual((await admin.post('/packages/import', setupPkg('1.0.0', null, 1), { contentType: 'text/plain' })).status, 400, 'setup needs format 2');
    const imp = await admin.post('/packages/import', setupPkg('1.0.0'), { contentType: 'text/plain' });
    assert.strictEqual(imp.status, 201, imp.text); assert.deepStrictEqual(imp.body.setup.roles, ['setup_clerk']);
    // Installing needs every permission the setup uses: a package deployer cannot create roles or devices through a package.
    const dr = await admin.post('/roles', { code: 'pkg_deployer', name: 'Package deployer', permissions: ['packages.view', 'packages.manage', 'packages.deploy'] });
    await admin.post('/users', { username: 'deployer1', displayName: 'Deployer', password: 'Deploy#Pack2026', roleIds: [dr.body.id], mustChangePassword: false });
    const deployer = client((await login('deployer1', 'Deploy#Pack2026')).body.token);
    const denied = await deployer.post('/packages/' + imp.body.id + '/install');
    assert.strictEqual(denied.status, 403, denied.text); assert.ok(JSON.stringify(denied.body).indexOf('roles.manage') >= 0, denied.text);
    const inst = await admin.post('/packages/' + imp.body.id + '/install');
    assert.strictEqual(inst.status, 200, inst.text);
    const s = inst.body.setupResult;
    assert.strictEqual(s.error, null, s.error); assert.strictEqual(s.deployed, true); assert.strictEqual(s.dataModels[0].code, 'DM_Setup');
    ['role setup_clerk', 'business SETUP_BIZ', 'device SETUP-SIM', 'channel SETUP-SIM/T', 'trigger Setup note echo'].forEach((x) => assert.ok(s.created.indexOf(x) >= 0, x + ' in ' + JSON.stringify(s.created)));
    assert.deepStrictEqual(s.seeded, { setup_cat: 2, setup_note: 1 });
    const note = (await admin.post('/data/query', { table: 'setup_note' })).body.items[0];
    const b = (await admin.post('/data/query', { table: 'setup_cat', filters: [{ column: 'code', value: 'B' }] })).body.items[0];
    assert.strictEqual(note.cat_id, b.id, '@setup_cat:B resolved'); assert.strictEqual(note.created_by, 'admin');
    // A user with only the packaged role works through the granted activity.
    const roleId = (await admin.get('/roles')).body.items.find((x) => x.code === 'setup_clerk').id;
    await admin.post('/users', { username: 'clerk1', displayName: 'Clerk', password: 'Clerk#Setup2026', roleIds: [roleId], mustChangePassword: false });
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    const add = await runExec(clerk, 'activity', 'BA_SetupNote', { cat: 'A', text: 'from clerk' });
    assert.strictEqual(add.status, 'completed', add.error);
    await waitFor(async () => (await admin.get('/executions?limit=20&q=BA_SetupEcho')).body.items.some((e) => e.status === 'completed' && e.input && e.input.event && e.input.event.note_id === add.output.id), 10000, 'packaged trigger fired');
    const bad = await runExec(admin, 'activity', 'BA_SetupBadEvent');
    assert.strictEqual(bad.status, 'failed'); assert.ok(/payload: note_id must be of type integer/.test(bad.error), bad.error);
    assert.strictEqual((await admin.post('/events/publish', { code: 'setup.note.added', payload: { text: 'no id' } })).status, 400, 'required payload field');
  });
  await test('package setup: upgrading creates only what is missing and keeps changes made since', async () => {
    const a = (await admin.post('/data/query', { table: 'setup_cat', filters: [{ column: 'code', value: 'A' }] })).body.items[0];
    await admin.put('/data/tables/setup_cat/rows', { key: a.id, values: { name: 'Alpha (renamed on site)' } });
    const imp = await admin.post('/packages/import', setupPkg('1.0.1', [{ code: 'C', name: 'Gamma' }]), { contentType: 'text/plain' });
    const up = await admin.post('/packages/' + imp.body.id + '/install');
    assert.strictEqual(up.status, 200, up.text);
    assert.strictEqual(up.body.setupResult.error, null); assert.deepStrictEqual(up.body.setupResult.created, []);
    assert.deepStrictEqual(up.body.setupResult.seeded, { setup_cat: 1, setup_note: 0 });
    const cats = (await admin.post('/data/query', { table: 'setup_cat', orderBy: 'code' })).body.items;
    assert.deepStrictEqual(cats.map((x) => x.name), ['Alpha (renamed on site)', 'Beta', 'Gamma']);
    assert.strictEqual((await admin.get('/triggers')).body.items.filter((t) => t.name === 'Setup note echo').length, 1);
  });

  console.log('\nModules (extensions, dependencies, module store)');
  const modPkg = (name, version, deps, contents) => {
    const manifest = { name, version, description: name + ' module', category: 'Test', summary: name + ' for the module tests', author: 'Eagle tests',
      project: { code: name.toUpperCase(), name, domain: 'common' }, requires: { eagleEngine: '*' }, dependencies: deps || {} };
    return JSON.stringify({ format: 'eagle-package', formatVersion: 2, manifest, contents, checksum: pkgChecksum(manifest, contents) });
  };
  const itemCols = (extra) => [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'code', type: 'varchar', length: 20, unique: true }, { name: 'name', type: 'varchar', length: 60 }].concat(extra || []);
  const modBase = (version, extraCols, withApp) => modPkg('ModBase', version, {}, {
    resources: [{ kind: 'datamodel', code: 'DM_ModBase', name: 'Module base data', domain: 'common', content: { tables: [{ name: 'mod_item', columns: itemCols(extraCols) }] } }]
      .concat(withApp === false ? [] : [{ kind: 'app', code: 'APP_ModBase', name: 'Items', domain: 'common', content: { title: 'Items', domain: 'common', home: 'items', screens: [{ id: 'items', type: 'table', table: 'mod_item', title: 'Items' }] } }]),
    setup: { applyDataModels: true, deploy: true } });
  const modExt = (version, extensions) => modPkg('ModExt', version, { ModBase: '^1.0.0' }, { extensions: extensions || [
    { kind: 'datamodel', code: 'DM_ModBase', description: 'Weight and notes', ops: [
      { op: 'append', at: 'tables[name=mod_item]/columns', value: { name: 'weight_kg', type: 'decimal', precision: 10, scale: 2, nullable: true } },
      { op: 'append', at: 'tables', value: { name: 'mod_note', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'item_id', type: 'int' }, { name: 'text', type: 'varchar', length: 100 }] } },
      { op: 'append', at: 'relations', value: { id: 'mod_note_item', from: { table: 'mod_note', column: 'item_id' }, to: { table: 'mod_item', column: 'id' } } }] },
    { kind: 'app', code: 'APP_ModBase', description: 'Notes screen', ops: [
      { op: 'insertAfter', at: 'screens[id=items]', value: { id: 'notes', type: 'table', table: 'mod_note', title: 'Notes' } },
      { op: 'merge', at: '', value: { title: 'Items and notes' } }] }] });
  const storeDir = path.join(__dirname, '..', 'data', 'test', 'packages');
  fs.mkdirSync(storeDir, { recursive: true });
  fs.readdirSync(storeDir).forEach((f) => fs.unlinkSync(path.join(storeDir, f)));
  const imp = async (text) => admin.post('/packages/import', text, { contentType: 'text/plain' });
  let extId;

  await test('modules: extensions are checked when imported', async () => {
    const rm = await imp(modExt('0.1.0', [{ kind: 'datamodel', code: 'DM_ModBase', ops: [{ op: 'remove', at: 'tables[name=mod_item]' }] }]));
    assert.strictEqual(rm.status, 400); assert.ok(/remove is not allowed in data models/.test(rm.text), rm.text);
    const path1 = await imp(modExt('0.1.1', [{ kind: 'app', code: 'APP_ModBase', ops: [{ op: 'append', at: 'screens[id=', value: 1 }] }]));
    assert.strictEqual(path1.status, 400); assert.ok(/not a valid path segment/.test(path1.text), path1.text);
    const nodep = await admin.post('/packages/import', (() => { const d = JSON.parse(modExt('0.1.2')); d.manifest.dependencies = {}; d.checksum = pkgChecksum(d.manifest, d.contents); return JSON.stringify(d); })(), { contentType: 'text/plain' });
    assert.strictEqual(nodep.status, 400); assert.ok(/must depend on the packages/.test(nodep.text), nodep.text);
  });

  await test('modules: a missing dependency is taken from the module store and installed first', async () => {
    const e = await imp(modExt('1.0.0'));
    assert.strictEqual(e.status, 201, e.text); extId = e.body.id;
    assert.strictEqual(e.body.summary.extensions, 2); assert.strictEqual(e.body.category, 'Test');
    const p0 = (await admin.get('/packages/' + extId + '/plan')).body;
    assert.ok(/needs ModBase \^1\.0\.0, which is neither registered nor in the module store/.test(p0.problems.join()), JSON.stringify(p0));
    assert.strictEqual((await admin.post('/packages/' + extId + '/install-all')).status, 409);
    fs.writeFileSync(path.join(storeDir, 'ModBase-1.0.0.epkg'), modBase('1.0.0'));
    fs.writeFileSync(path.join(storeDir, 'broken.epkg'), '{ not json');
    const store = (await admin.get('/packages/store')).body;
    const sb = store.items.find((x) => x.name === 'ModBase');
    assert.ok(sb && sb.valid && !sb.registered && sb.category === 'Test', JSON.stringify(store.items));
    assert.ok(store.items.some((x) => x.file === 'broken.epkg' && !x.valid));
    const p1 = (await admin.get('/packages/' + extId + '/plan')).body;
    assert.deepStrictEqual(p1.problems, []);
    assert.deepStrictEqual(p1.steps.map((s) => [s.name, s.version, s.file]), [['ModBase', '1.0.0', 'ModBase-1.0.0.epkg'], ['ModExt', '1.0.0', null]]);
    const r = await admin.post('/packages/' + extId + '/install-all');
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.body.installed.map((x) => x.name + ' ' + x.action), ['ModBase install', 'ModExt install']);
    const ext = r.body.installed[1].extensionResult;
    assert.deepStrictEqual(ext.rebuilt.map((x) => x.kind + ' ' + x.code).sort(), ['app APP_ModBase', 'datamodel DM_ModBase']);
    assert.strictEqual(ext.dataModels[0].code, 'DM_ModBase'); assert.ok(!ext.dataModels[0].failed && !ext.dataModels[0].errors, JSON.stringify(ext.dataModels));
    assert.ok((await admin.get('/packages/store')).body.items.find((x) => x.name === 'ModBase').installedVersion === '1.0.0');
  });

  await test('modules: the extended resources work everywhere, while the IDE edits their own content', async () => {
    const cols = (await admin.get('/data/tables/mod_item')).body.columns.map((c) => c.name);
    assert.ok(cols.indexOf('weight_kg') >= 0, cols.join());
    const it = await admin.post('/data/tables/mod_item/rows', { values: { code: 'I1', name: 'Item 1', weight_kg: 12.5 } });
    assert.strictEqual(it.status, 201, it.text);
    assert.strictEqual((await admin.post('/data/tables/mod_note/rows', { values: { item_id: it.body.key.id || it.body.key, text: 'checked' } })).status, 201);
    const def = (await admin.get('/apps/APP_ModBase')).body;
    assert.deepStrictEqual(def.screens.map((s) => s.id), ['items', 'notes']); assert.strictEqual(def.title, 'Items and notes');
    const list = (await admin.get('/resources?kind=datamodel')).body.items.find((x) => x.code === 'DM_ModBase');
    const res = (await admin.get('/resources/' + list.id)).body;
    assert.strictEqual(res.extended, true); assert.deepStrictEqual(res.extensions.map((x) => x.packageName), ['ModExt']);
    assert.deepStrictEqual(res.content.tables.map((t) => t.name), ['mod_item'], 'own content');
    assert.deepStrictEqual(res.effectiveContent.tables.map((t) => t.name), ['mod_item', 'mod_note']);
    // Saving the own content keeps the extensions applied.
    const c2 = JSON.parse(JSON.stringify(res.content)); c2.tables[0].label = 'Items (edited)';
    const put = await admin.put('/resources/' + list.id, { content: c2 });
    assert.strictEqual(put.status, 200, put.text);
    assert.strictEqual(put.body.content.tables[0].label, 'Items (edited)'); assert.strictEqual(put.body.content.tables.length, 1);
    assert.deepStrictEqual(put.body.effectiveContent.tables[0].columns.map((c) => c.name), ['id', 'code', 'name', 'weight_kg']);
    // An own change that breaks an extension is refused.
    const appRes = (await admin.get('/resources?kind=app')).body.items.find((x) => x.code === 'APP_ModBase');
    const own = (await admin.get('/resources/' + appRes.id)).body.content;
    own.screens[0].id = 'things'; own.home = 'things';
    const broke = await admin.put('/resources/' + appRes.id, { content: own });
    assert.strictEqual(broke.status, 409, broke.text); assert.ok(/screens\[id=items\] was not found/.test(broke.text), broke.text);
    const ex = (await admin.get('/packages/extensions')).body.items;
    assert.ok(ex.some((x) => x.code === 'APP_ModBase' && x.owner === 'ModBase' && x.packageName === 'ModExt'));
  });

  await test('modules: upgrading the base keeps its extensions; a version that drops an extended resource is refused', async () => {
    const up = await imp(modBase('1.1.0', [{ name: 'unit', type: 'varchar', length: 10, nullable: true }]));
    const r = await admin.post('/packages/' + up.body.id + '/install');
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual((await admin.get('/data/tables/mod_item')).body.columns.map((c) => c.name), ['id', 'code', 'name', 'unit', 'weight_kg'], 'columns follow the model');
    const eff = (await admin.get('/resources?kind=datamodel&content=1')).body.items.find((x) => x.code === 'DM_ModBase').content;
    assert.deepStrictEqual(eff.tables[0].columns.map((c) => c.name), ['id', 'code', 'name', 'unit', 'weight_kg'], 'new base, then the extension');
    assert.deepStrictEqual((await admin.get('/apps/APP_ModBase')).body.screens.map((s) => s.id), ['items', 'notes']);
    const drop = await imp(modBase('1.2.0', [], false));
    const d = await admin.post('/packages/' + drop.body.id + '/install');
    assert.strictEqual(d.status, 409, d.text); assert.ok(/app APP_ModBase is extended by package ModExt/.test(d.text), d.text);
  });

  await test('modules: an extension must fit and may only change what its dependencies own', async () => {
    const bad = await imp(modPkg('ModBad', '1.0.0', { ModBase: '^1.0.0' }, { extensions: [{ kind: 'app', code: 'APP_ModBase', ops: [{ op: 'insertAfter', at: 'screens[id=nope]', value: { id: 'x', type: 'tasks', title: 'X' } }] }] }));
    const r1 = await admin.post('/packages/' + bad.body.id + '/install');
    assert.strictEqual(r1.status, 409, r1.text); assert.ok(/screens\[id=nope\] was not found/.test(r1.text), r1.text);
    const foreign = await imp(modPkg('ModForeign', '1.0.0', { ModBase: '^1.0.0' }, { extensions: [{ kind: 'datamodel', code: 'DM_Setup', ops: [{ op: 'merge', at: 'tables[name=setup_cat]', value: { label: 'hijacked' } }] }] }));
    const r2 = await admin.post('/packages/' + foreign.body.id + '/install');
    assert.strictEqual(r2.status, 409, r2.text); assert.ok(/does not depend on/.test(r2.text), r2.text);
    const dm = (await admin.get('/resources?kind=datamodel&content=1')).body.items.find((x) => x.code === 'DM_Setup');
    assert.ok(!dm.extended && dm.content.tables[0].label !== 'hijacked');
  });

  await test('modules: uninstalling an extension restores the base, keeping the data its columns hold', async () => {
    const base = (await admin.get('/packages?status=installed')).body.items.find((x) => x.name === 'ModBase');
    assert.strictEqual((await admin.post('/packages/' + base.id + '/uninstall')).status, 409, 'ModExt depends on it');
    const extNow = (await admin.get('/packages?status=installed')).body.items.find((x) => x.name === 'ModExt');
    const u = await admin.post('/packages/' + extNow.id + '/uninstall');
    assert.strictEqual(u.status, 200, u.text); assert.ok(/stay in BizDB/.test(u.body.extensionResult.note));
    assert.deepStrictEqual((await admin.get('/apps/APP_ModBase')).body.screens.map((s) => s.id), ['items']);
    const list = (await admin.get('/resources?kind=datamodel')).body.items.find((x) => x.code === 'DM_ModBase');
    const res = (await admin.get('/resources/' + list.id)).body;
    assert.ok(!res.extended && !res.effectiveContent, 'no longer extended');
    const row = (await admin.post('/data/query', { table: 'mod_item' })).body.items.find((x) => x.code === 'I1');
    assert.strictEqual(Number(row.weight_kg), 12.5, 'data kept');
    fs.readdirSync(storeDir).forEach((f) => fs.unlinkSync(path.join(storeDir, f)));
  });

  console.log('\nDocuments with lines');
  const docModel = (withRelation) => ({ tables: [
    { name: 'doc_order', label: 'Order', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'code', type: 'varchar', length: 20, unique: true },
      { name: 'status', type: 'varchar', length: 20 },
      { name: 'total', type: 'decimal', precision: 12, scale: 2, nullable: true, rollup: { table: 'doc_line', fn: 'sum', column: 'amount' } },
      { name: 'line_count', type: 'int', nullable: true, rollup: { table: 'doc_line', fn: 'count' } },
      { name: 'grand', type: 'decimal', precision: 12, scale: 2, nullable: true, formula: 'total * 1.1' }],
      states: { column: 'status', initial: 'draft', states: [{ name: 'draft' }, { name: 'submitted', locked: true }], transitions: [{ name: 'submit', from: ['draft'], to: 'submitted' }] } },
    { name: 'doc_line', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'order_id', type: 'int' }, { name: 'item', type: 'varchar', length: 40 },
      { name: 'qty', type: 'decimal', precision: 10, scale: 2 }, { name: 'price', type: 'decimal', precision: 10, scale: 2 },
      { name: 'amount', type: 'decimal', precision: 12, scale: 2, nullable: true, formula: 'qty * price' }],
      childOf: { table: 'doc_order', column: 'order_id', label: 'Items' }, checks: [{ expr: 'qty > 0', message: 'Quantity must be above zero' }] }],
    relations: withRelation ? [{ id: 'dl_o', from: { table: 'doc_line', column: 'order_id' }, to: { table: 'doc_order', column: 'id' } }] : [] });
  let docRes; let projDemo;
  const orderOf = async (code) => (await admin.post('/data/query', { table: 'doc_order', filters: [{ column: 'code', value: code }] })).body.items[0];
  const linesOf = async (id) => (await admin.post('/data/query', { table: 'doc_line', filters: [{ column: 'order_id', value: id }], orderBy: 'id' })).body.items;

  await test('lines: a lines table needs its relation; a rollup needs a lines table', async () => {
    projDemo = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    const bad = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Doc', name: 'Orders', projectId: projDemo.id, content: docModel(false) });
    assert.strictEqual(bad.status, 400); assert.ok(/add the relation doc_line\.order_id → doc_order\.id/.test(bad.text), bad.text);
    const m2 = docModel(true); m2.tables[0].columns[3].rollup.table = 'doc_order';
    const bad2 = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Doc', name: 'Orders', projectId: projDemo.id, content: m2 });
    assert.strictEqual(bad2.status, 400); assert.ok(/must be a lines table of doc_order/.test(bad2.text), bad2.text);
    docRes = (await admin.post('/resources', { kind: 'datamodel', code: 'DM_Doc', name: 'Orders', projectId: projDemo.id, content: docModel(true) })).body;
    const ap = await admin.post('/resources/' + docRes.id + '/apply');
    assert.strictEqual(ap.status, 200, ap.text);
  });

  await test('lines: a document and its lines are saved together; the server keeps the totals', async () => {
    const r = await admin.post('/data/tables/doc_order/document', { values: { code: 'SO-1', total: 999 }, lines: { doc_line: { insert: [{ item: 'Bolt', qty: 10, price: 0.5 }, { item: 'Nut', qty: 4, price: 0.25 }] } } });
    assert.strictEqual(r.status, 201, r.text);
    const o = await orderOf('SO-1');
    assert.deepStrictEqual([Number(o.total), o.line_count, Number(o.grand), o.status], [6, 2, 6.6, 'draft'], JSON.stringify(o));
    const ls = await linesOf(o.id);
    assert.deepStrictEqual(ls.map((l) => [l.item, Number(l.amount)]), [['Bolt', 5], ['Nut', 1]]);
    // Change one line, delete one, add one: one save.
    const u = await admin.post('/data/tables/doc_order/document', { key: { id: o.id }, values: {}, lines: { doc_line: { update: [{ key: { id: ls[0].id }, values: { qty: 20 } }], delete: [{ id: ls[1].id }], insert: [{ item: 'Washer', qty: 100, price: 0.01 }] } } });
    assert.strictEqual(u.status, 200, u.text);
    const o2 = await orderOf('SO-1');
    assert.deepStrictEqual([Number(o2.total), o2.line_count], [11, 2], JSON.stringify(o2));
    // A single line written on its own updates the document too; totals cannot be typed.
    assert.strictEqual((await admin.post('/data/tables/doc_line/rows', { values: { order_id: o.id, item: 'Pin', qty: 1, price: 4 } })).status, 201);
    await admin.put('/data/tables/doc_order/rows', { key: { id: o.id }, values: { total: 1 } });
    assert.strictEqual(Number((await orderOf('SO-1')).total), 15);
  });

  await test('lines: one bad line saves nothing; a line belongs to its own document', async () => {
    const r = await admin.post('/data/tables/doc_order/document', { values: { code: 'SO-2' }, lines: { doc_line: { insert: [{ item: 'Good', qty: 1, price: 1 }, { item: 'Bad', qty: 0, price: 1 }] } } });
    assert.strictEqual(r.status, 400); assert.ok(/Quantity must be above zero/.test(r.text), r.text);
    assert.ok(!(await orderOf('SO-2')), 'no document saved');
    const a = await orderOf('SO-1');
    const other = await admin.post('/data/tables/doc_order/document', { values: { code: 'SO-3' }, lines: { doc_line: { insert: [{ item: 'X', qty: 1, price: 1 }] } } });
    const xl = (await linesOf((await orderOf('SO-3')).id))[0];
    const steal = await admin.post('/data/tables/doc_order/document', { key: { id: a.id }, values: {}, lines: { doc_line: { delete: [{ id: xl.id }] } } });
    assert.strictEqual(steal.status, 400); assert.ok(/does not belong to this doc_order/.test(steal.text), steal.text);
    assert.strictEqual(other.status, 201);
  });

  await test('lines: a submitted document keeps its lines; deleting a draft deletes its lines', async () => {
    const o = await orderOf('SO-1');
    assert.strictEqual((await admin.post('/data/tables/doc_order/transition', { key: { id: o.id }, transition: 'submit' })).status, 200);
    const ls = await linesOf(o.id);
    const ch = await admin.put('/data/tables/doc_line/rows', { key: { id: ls[0].id }, values: { qty: 1 } });
    assert.strictEqual(ch.status, 409); assert.ok(/is submitted: its lines cannot be changed/.test(ch.text), ch.text);
    assert.strictEqual((await admin.post('/data/tables/doc_line/rows', { values: { order_id: o.id, item: 'Late', qty: 1, price: 1 } })).status, 409);
    assert.strictEqual((await admin.delete('/data/tables/doc_line/rows', { key: { id: ls[0].id } })).status, 409);
    const d = await orderOf('SO-3');
    assert.strictEqual((await admin.delete('/data/tables/doc_order/rows', { key: { id: d.id } })).status, 200);
    assert.deepStrictEqual(await linesOf(d.id), [], 'lines deleted with their document');
  });

  await test('lines: applications edit a document with its lines; the definition carries the lines table', async () => {
    const app = await admin.post('/resources', { kind: 'app', code: 'APP_DocOrders', name: 'Sales documents', projectId: projDemo.id, content: { title: 'Sales documents', domain: 'common', home: 'orders',
      screens: [{ id: 'orders', type: 'table', table: 'doc_order', title: 'Orders', create: true, edit: true }] } });
    assert.strictEqual(app.status, 201, app.text);
    const def = (await admin.get('/apps/APP_DocOrders')).body;
    const m = def.screens[0].meta;
    assert.deepStrictEqual(m.lines.map((l) => [l.table, l.column, l.label]), [['doc_line', 'order_id', 'Items']]);
    assert.ok(m.behaviour.formulas.indexOf('total') >= 0 && m.behaviour.formulas.indexOf('line_count') >= 0, 'rollups are kept columns');
    assert.ok(def.rights.edit.indexOf('doc_line') >= 0 && def.rights.read.indexOf('doc_line') >= 0, JSON.stringify(def.rights));
    const r = await admin.post('/apps/APP_DocOrders/doc/doc_order', { values: { code: 'SO-APP' }, lines: { doc_line: { insert: [{ item: 'Gear', qty: 2, price: 3.5 }] } } });
    assert.strictEqual(r.status, 201, r.text);
    assert.strictEqual(Number((await orderOf('SO-APP')).total), 7);
    const rows = (await admin.get('/apps/APP_DocOrders/data/doc_line?filters=' + encodeURIComponent(JSON.stringify([{ column: 'order_id', value: r.body.key.id }])))).body;
    assert.strictEqual(rows.items.length, 1);
  });

  await test('lines in Chromium: the document form edits its lines and saves them with it', async () => {
    const id = (await orderOf('SO-APP')).id;
    const out = await runBrowser('runtime-docs.js', { api: API, adminToken: token, user: 'clerk1', password: 'Clerk#Setup2026', docId: id });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? (x.detail ? '\n          ' + x.detail : '') : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
    assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
  });

  await test('cancel and amend: a cancelled document is copied with its lines into a new draft that names the original', async () => {
    const cur = (await admin.get('/resources/' + docRes.id)).body;
    const m = docModel(true); const T = m.tables[0];
    T.columns.push({ name: 'amended_from', type: 'int', nullable: true });
    T.states.states.push({ name: 'cancelled', label: 'Cancelled', locked: true });
    T.states.transitions.push({ name: 'cancel', from: ['submitted'], to: 'cancelled' });
    T.states.amend = { from: ['gone'] };
    const bad = await admin.put('/resources/' + docRes.id, { content: m, baseVersion: cur.version });
    assert.strictEqual(bad.status, 400); assert.ok(/amend: from must list states/.test(bad.text), bad.text);
    T.states.amend = { from: ['cancelled'], column: 'amended_from' };
    // The print layout: its columns must be columns of the document and of its lines tables.
    T.print = { title: 'Sales order {code}', fields: ['code', 'status', 'amended_from'], columns: { doc_order: ['code'] }, totals: ['total', 'line_count'], note: 'Thanks, clerk. Order {code}' };
    const badPrint = await admin.put('/resources/' + docRes.id, { content: m, baseVersion: cur.version });
    assert.strictEqual(badPrint.status, 400); assert.ok(/print: doc_order is not a lines table of doc_order/.test(badPrint.text), badPrint.text);
    T.print.columns = { doc_line: ['item', 'qty', 'price', 'amount'] };
    const up = await admin.put('/resources/' + docRes.id, { content: m, baseVersion: cur.version });
    assert.strictEqual(up.status, 200, up.text);
    assert.strictEqual((await admin.post('/resources/' + docRes.id + '/apply')).status, 200);
    const o = await orderOf('SO-1');
    const early = await admin.post('/data/tables/doc_order/amend', { key: { id: o.id } });
    assert.strictEqual(early.status, 409); assert.ok(/Only a cancelled doc_order can be amended \(this one is submitted\)/.test(early.text), early.text);
    assert.strictEqual((await admin.post('/data/tables/doc_order/transition', { key: { id: o.id }, transition: 'cancel' })).status, 200);
    const r = await admin.post('/data/tables/doc_order/amend', { key: { id: o.id } });
    assert.strictEqual(r.status, 201, r.text);
    const a1 = await orderOf('SO-1-1');
    assert.deepStrictEqual([a1.id, a1.status, a1.amended_from, Number(a1.total), a1.line_count], [r.body.key.id, 'draft', o.id, 15, 3], JSON.stringify(a1));
    assert.deepStrictEqual((await linesOf(a1.id)).map((l) => [l.item, Number(l.qty), Number(l.amount)]), (await linesOf(o.id)).map((l) => [l.item, Number(l.qty), Number(l.amount)]));
    assert.strictEqual((await orderOf('SO-1')).status, 'cancelled');
    // The amendment is a draft: its lines change; amending the original again gives the next number.
    assert.strictEqual((await admin.post('/data/tables/doc_order/document', { key: { id: a1.id }, values: {}, lines: { doc_line: { insert: [{ item: 'Extra', qty: 1, price: 5 }] } } })).status, 200);
    assert.strictEqual(Number((await orderOf('SO-1-1')).total), 20);
    assert.strictEqual((await admin.post('/data/tables/doc_order/amend', { key: { id: o.id } })).status, 201);
    assert.ok(await orderOf('SO-1-2'), 'second amendment numbered SO-1-2');
    const hist = (await admin.get('/apps/APP_DocOrders/data/doc_order/history?key=' + encodeURIComponent(JSON.stringify({ id: o.id })))).body.items;
    assert.ok(hist.some((h) => h.transition === 'amend' && /^Amended as /.test(h.note || '')), JSON.stringify(hist));
    // Applications see the amend button where they may create the document.
    const meta = (await admin.get('/apps/APP_DocOrders')).body.screens[0].meta;
    assert.deepStrictEqual(meta.behaviour.states.amend, { from: ['cancelled'], column: 'amended_from', label: '', allowed: true });
    assert.deepStrictEqual([meta.behaviour.print.title, meta.behaviour.totals], ['Sales order {code}', ['total', 'line_count']]);
  });

  await test('amend and print in Chromium: a cancelled document is amended from its form; the new draft prints with its layout', async () => {
    const id = (await orderOf('SO-APP')).id;
    assert.strictEqual((await admin.post('/data/tables/doc_order/transition', { key: { id }, transition: 'submit' })).status, 200);
    assert.strictEqual((await admin.post('/data/tables/doc_order/transition', { key: { id }, transition: 'cancel' })).status, 200);
    const out = await runBrowser('runtime-docs.js', { api: API, adminToken: token, user: 'clerk1', password: 'Clerk#Setup2026', docId: id, amend: true });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? (x.detail ? '\n          ' + x.detail : '') : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
    assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
  });

  console.log('\nStandard ERP modules (accounts, stock, selling, buying)');
  const erpRow = async (table, filters) => (await admin.post('/data/query', { table, filters })).body.items[0];
  const acct = async (code) => Number((await erpRow('erp_account', [{ column: 'code', value: code }])).balance);
  const binOf = async (item, wh) => erpRow('erp_bin', [{ column: 'item_id', value: item }, { column: 'warehouse_id', value: wh }]);
  const submitDoc = async (table, key) => admin.post('/data/tables/' + table + '/transition', { key, transition: 'submit' });
  let erp = {};

  await test('standard modules: the module store offers them; installing Selling installs what it needs first', async () => {
    const store = (await admin.get('/packages/store')).body.items.filter((x) => x.standard);
    assert.deepStrictEqual(store.map((x) => x.name).sort(), ['ERP_Accounts', 'ERP_Base', 'ERP_Buying', 'ERP_HR', 'ERP_Manufacturing', 'ERP_Selling', 'ERP_Stock']);
    assert.ok(store.every((x) => x.valid && x.category === 'ERP'), JSON.stringify(store.filter((x) => !x.valid)));
    const imp = await admin.post('/packages/store/import', { file: 'ERP_Selling-1.0.0.epkg' });
    assert.strictEqual(imp.status, 201, imp.text);
    const plan = (await admin.get('/packages/' + imp.body.id + '/plan')).body;
    assert.deepStrictEqual(plan.steps.map((x) => x.name), ['ERP_Base', 'ERP_Accounts', 'ERP_Stock', 'ERP_Selling'], JSON.stringify(plan));
    const r = await admin.post('/packages/' + imp.body.id + '/install-all');
    assert.strictEqual(r.status, 200, r.text);
    const b = await admin.post('/packages/store/import', { file: 'ERP_Buying-1.0.0.epkg' });
    const rb = await admin.post('/packages/' + b.body.id + '/install-all');
    assert.strictEqual(rb.status, 200, rb.text);
    assert.deepStrictEqual(rb.body.installed.map((x) => x.name), ['ERP_Buying']);
    // One data model, extended by four modules (Odoo-style); the chart of accounts and the warehouses are seeded.
    const dm = (await admin.get('/resources?kind=datamodel')).body.items;
    const erpDm = dm.find((x) => x.code === 'DM_Erp');
    const full = (await admin.get('/resources/' + erpDm.id)).body;
    const names = full.effectiveContent.tables.map((t) => t.name);
    ['erp_party', 'erp_account', 'erp_gl_entry', 'erp_bin', 'erp_stock_entry', 'erp_sales_invoice', 'erp_purchase_invoice'].forEach((n) => assert.ok(names.indexOf(n) >= 0, n + ' in ' + names.join()));
    assert.strictEqual(full.extensions.length, 4, JSON.stringify(full.extensions.map((x) => x.packageName)));
    assert.strictEqual(await acct('1100'), 0);
    erp.main = (await erpRow('erp_warehouse', [{ column: 'code', value: 'MAIN' }])).id;
    erp.fg = (await erpRow('erp_warehouse', [{ column: 'code', value: 'FG' }])).id;
  });

  await test('standard modules: buying receives stock at cost and posts payables and tax; numbers and prices come by themselves', async () => {
    erp.item = (await admin.post('/data/tables/erp_item/rows', { values: { code: 'WIDGET', name: 'Widget', sale_price: 25, purchase_price: 10 } })).body.key.id;
    erp.sup = (await admin.post('/data/tables/erp_party/rows', { values: { name: 'Steel Supplies', kind: 'supplier' } })).body.key.id;
    erp.cust = (await admin.post('/data/tables/erp_party/rows', { values: { name: 'Acme Retail', kind: 'customer' } })).body.key.id;
    assert.ok(/^P-\d{4}$/.test((await erpRow('erp_party', [{ column: 'id', value: erp.sup }])).code), 'party numbered');
    const p1 = await admin.post('/data/tables/erp_purchase_invoice/document', { values: { supplier_id: erp.sup, warehouse_id: erp.main, tax_rate: 10 },
      lines: { erp_purchase_invoice_line: { insert: [{ item_id: erp.item, qty: 10 }] } } });
    assert.strictEqual(p1.status, 201, p1.text);
    const pi = await erpRow('erp_purchase_invoice', [{ column: 'id', value: p1.body.key.id }]);
    assert.ok(/^PINV-\d{5}$/.test(pi.code), pi.code);
    assert.deepStrictEqual([Number(pi.net_total), Number(pi.tax), Number(pi.grand_total)], [100, 10, 110], 'rate fetched from the item: ' + JSON.stringify(pi));
    assert.strictEqual((await submitDoc('erp_purchase_invoice', p1.body.key)).status, 200);
    const p2 = await admin.post('/data/tables/erp_purchase_invoice/document', { values: { supplier_id: erp.sup, warehouse_id: erp.main },
      lines: { erp_purchase_invoice_line: { insert: [{ item_id: erp.item, qty: 10, rate: 13 }] } } });
    assert.strictEqual((await submitDoc('erp_purchase_invoice', p2.body.key)).status, 200);
    const bin = await binOf(erp.item, erp.main);
    assert.deepStrictEqual([Number(bin.qty), Number(bin.value), Number(bin.valuation_rate)], [20, 230, 11.5], JSON.stringify(bin));
    assert.deepStrictEqual([await acct('1400'), await acct('1500'), await acct('2100')], [230, 10, -240]);
    assert.strictEqual(Number((await erpRow('erp_party', [{ column: 'id', value: erp.sup }])).balance), -240);
  });

  await test('standard modules: selling delivers at the moving-average cost; payments settle the customer; stock never goes below zero', async () => {
    const s1 = await admin.post('/data/tables/erp_sales_invoice/document', { values: { customer_id: erp.cust, warehouse_id: erp.main },
      lines: { erp_sales_invoice_line: { insert: [{ item_id: erp.item, qty: 4 }] } } });
    assert.strictEqual(s1.status, 201, s1.text); erp.sinv = s1.body.key;
    const sub = await submitDoc('erp_sales_invoice', erp.sinv);
    assert.strictEqual(sub.status, 200, sub.text);
    assert.deepStrictEqual([await acct('1300'), await acct('4000'), await acct('5000'), await acct('1400')], [100, -100, 46, 184]);
    const bin = await binOf(erp.item, erp.main);
    assert.deepStrictEqual([Number(bin.qty), Number(bin.value)], [16, 184]);
    const pay = await admin.post('/data/tables/erp_payment/rows', { values: { payment_type: 'receive', party_id: erp.cust, amount: 60 } });
    assert.strictEqual(pay.status, 201, pay.text);
    assert.strictEqual((await submitDoc('erp_payment', pay.body.key)).status, 200);
    assert.deepStrictEqual([await acct('1100'), await acct('1300'), Number((await erpRow('erp_party', [{ column: 'id', value: erp.cust }])).balance)], [60, 40, 40]);
    const big = await admin.post('/data/tables/erp_sales_invoice/document', { values: { customer_id: erp.cust, warehouse_id: erp.main },
      lines: { erp_sales_invoice_line: { insert: [{ item_id: erp.item, qty: 100 }] } } });
    const nope = await submitDoc('erp_sales_invoice', big.body.key);
    assert.strictEqual(nope.status, 409); assert.ok(/Not enough qty/.test(nope.text), nope.text);
    assert.strictEqual((await erpRow('erp_sales_invoice', [{ column: 'id', value: big.body.key.id }])).status, 'draft', 'nothing posted');
    assert.strictEqual(await acct('1300'), 40);
  });

  await test('standard modules: a transfer moves value at cost; cancelling an invoice reverses exactly what it posted; amend makes a new draft', async () => {
    const t = await admin.post('/data/tables/erp_stock_entry/document', { values: { purpose: 'transfer', from_warehouse_id: erp.main, to_warehouse_id: erp.fg },
      lines: { erp_stock_entry_line: { insert: [{ item_id: erp.item, qty: 6 }] } } });
    assert.strictEqual(t.status, 201, t.text);
    assert.strictEqual((await submitDoc('erp_stock_entry', t.body.key)).status, 200);
    const fg = await binOf(erp.item, erp.fg); const main = await binOf(erp.item, erp.main);
    assert.deepStrictEqual([Number(fg.qty), Number(fg.value), Number(main.qty), Number(main.value)], [6, 69, 10, 115]);
    const c = await admin.post('/data/tables/erp_sales_invoice/transition', { key: erp.sinv, transition: 'cancel' });
    assert.strictEqual(c.status, 200, c.text);
    const main2 = await binOf(erp.item, erp.main);
    assert.deepStrictEqual([Number(main2.qty), Number(main2.value)], [14, 161]);
    assert.deepStrictEqual([await acct('4000'), await acct('5000'), await acct('1300')], [0, 0, -60]);
    const am = await admin.post('/data/tables/erp_sales_invoice/amend', { key: erp.sinv });
    assert.strictEqual(am.status, 201, am.text);
    const draft = await erpRow('erp_sales_invoice', [{ column: 'id', value: am.body.key.id }]);
    assert.ok(/^SINV-\d{5}-1$/.test(draft.code) && draft.status === 'draft' && Number(draft.net_total) === 100, JSON.stringify(draft));
  });

  await test('standard modules: a journal entry must balance; the books always balance; the applications carry documents with lines', async () => {
    const j = await admin.post('/data/tables/erp_journal/document', { values: { remark: 'Owner capital' },
      lines: { erp_journal_line: { insert: [{ account: '1200', debit: 1000 }, { account: '3000', credit: 900 }] } } });
    assert.strictEqual(j.status, 201, j.text);
    const bad = await submitDoc('erp_journal', j.body.key);
    assert.strictEqual(bad.status, 409); assert.ok(/must be equal/.test(bad.text), bad.text);
    const ln = (await admin.post('/data/query', { table: 'erp_journal_line', filters: [{ column: 'account', value: '3000' }] })).body.items[0];
    assert.strictEqual((await admin.post('/data/tables/erp_journal/document', { key: j.body.key, values: {}, lines: { erp_journal_line: { update: [{ key: { id: ln.id }, values: { credit: 1000 } }] } } })).status, 200);
    assert.strictEqual((await submitDoc('erp_journal', j.body.key)).status, 200);
    assert.deepStrictEqual([await acct('1200'), await acct('3000')], [1000, -1000]);
    const all = (await admin.post('/data/query', { table: 'erp_account', limit: 100 })).body.items;
    assert.strictEqual(Math.round(all.reduce((x, r) => x + Number(r.balance), 0) * 100), 0, 'debits equal credits: ' + JSON.stringify(all.map((r) => [r.code, r.balance])));
    const def = (await admin.get('/apps/APP_ErpSelling')).body;
    assert.deepStrictEqual(def.screens[0].meta.lines.map((l) => l.table), ['erp_sales_invoice_line']);
    assert.ok(def.screens[0].meta.behaviour.states.amend && def.screens[0].meta.behaviour.print.title === 'Sales Invoice {code}', JSON.stringify(def.screens[0].meta.behaviour));
  });

  await test('manufacturing: a work order consumes its bill of materials at valuation and makes the product at that cost; cancel puts it back', async () => {
    const imp = await admin.post('/packages/store/import', { file: 'ERP_Manufacturing-1.0.0.epkg' });
    const r = await admin.post('/packages/' + imp.body.id + '/install-all');
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.body.installed.map((x) => x.name), ['ERP_Manufacturing']);
    const gadget = (await admin.post('/data/tables/erp_item/rows', { values: { code: 'GADGET', name: 'Gadget', sale_price: 60 } })).body.key.id;
    const b = await admin.post('/data/tables/erp_bom/document', { values: { item_id: gadget, quantity: 1 }, lines: { erp_bom_item: { insert: [{ item_id: erp.item, qty: 2 }] } } });
    assert.strictEqual(b.status, 201, b.text);
    const bomRow = await erpRow('erp_bom', [{ column: 'id', value: b.body.key.id }]);
    assert.deepStrictEqual([Number(bomRow.material_cost), Number(bomRow.unit_cost)], [20, 20], 'standard cost from the buying price: ' + JSON.stringify(bomRow));
    assert.strictEqual((await submitDoc('erp_bom', b.body.key)).status, 200);
    const order = async (q) => admin.post('/data/tables/erp_work_order/document', { values: { item_id: gadget, bom_id: b.body.key.id, qty: q, source_warehouse_id: erp.main, target_warehouse_id: erp.fg } });
    const before = await binOf(erp.item, erp.main);
    assert.deepStrictEqual([Number(before.qty), Number(before.value)], [14, 161]);
    const w1 = await order(3);
    assert.strictEqual(w1.status, 201, w1.text);
    const s1 = await submitDoc('erp_work_order', w1.body.key);
    assert.strictEqual(s1.status, 200, s1.text);
    const m1 = await binOf(erp.item, erp.main); const g1 = await binOf(gadget, erp.fg);
    assert.deepStrictEqual([Number(m1.qty), Number(m1.value), Number(g1.qty), Number(g1.value), Number(g1.valuation_rate)], [8, 92, 3, 69, 23]);
    assert.strictEqual(Number((await erpRow('erp_wip', [{ column: 'work_order_id', value: w1.body.key.id }])).value), 0, 'work in progress cleared');
    const big = await order(10);
    const no = await submitDoc('erp_work_order', big.body.key);
    assert.strictEqual(no.status, 409); assert.ok(/Not enough qty/.test(no.text), no.text);
    // The same bill of materials in a second order (its postings are told apart by the order's number).
    const w2 = await order(1);
    assert.strictEqual((await submitDoc('erp_work_order', w2.body.key)).status, 200);
    assert.deepStrictEqual([Number((await binOf(erp.item, erp.main)).qty), Number((await binOf(gadget, erp.fg)).qty)], [6, 4]);
    const c = await admin.post('/data/tables/erp_work_order/transition', { key: w1.body.key, transition: 'cancel' });
    assert.strictEqual(c.status, 200, c.text);
    const m2 = await binOf(erp.item, erp.main); const g2 = await binOf(gadget, erp.fg);
    assert.deepStrictEqual([Number(m2.qty), Number(m2.value), Number(g2.qty), Number(g2.value)], [12, 138, 1, 23]);
  });

  await test('HR and payroll: a salary slip adds earnings and deductions to the base salary and posts the payroll; attendance is once a day', async () => {
    const imp = await admin.post('/packages/store/import', { file: 'ERP_HR-1.0.0.epkg' });
    const r = await admin.post('/packages/' + imp.body.id + '/install-all');
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(await acct('2300'), 0, 'payroll accounts seeded');
    const emp = await admin.post('/data/tables/erp_employee/rows', { values: { name: 'Ada Lovelace', department: 'Engineering', base_salary: 3000 } });
    assert.strictEqual(emp.status, 201, emp.text);
    assert.ok(/^EMP-\d{4}$/.test((await erpRow('erp_employee', [{ column: 'id', value: emp.body.key.id }])).code));
    assert.strictEqual((await admin.post('/data/tables/erp_attendance/rows', { values: { employee_id: emp.body.key.id, attendance_date: '2026-12-14' } })).status, 201);
    assert.notStrictEqual((await admin.post('/data/tables/erp_attendance/rows', { values: { employee_id: emp.body.key.id, attendance_date: '2026-12-14' } })).status, 201, 'one attendance a day');
    const slip = await admin.post('/data/tables/erp_salary_slip/document', { values: { employee_id: emp.body.key.id, period: '2026-12' },
      lines: { erp_salary_component: { insert: [{ component: 'Overtime', kind: 'earning', amount: 200 }, { component: 'Income tax', kind: 'deduction', amount: 320 }] } } });
    assert.strictEqual(slip.status, 201, slip.text);
    const sr = await erpRow('erp_salary_slip', [{ column: 'id', value: slip.body.key.id }]);
    assert.deepStrictEqual([Number(sr.base_salary), Number(sr.earnings), Number(sr.deductions), Number(sr.gross_pay), Number(sr.net_pay)], [3000, 200, 320, 3200, 2880], JSON.stringify(sr));
    assert.strictEqual((await submitDoc('erp_salary_slip', slip.body.key)).status, 200);
    assert.deepStrictEqual([await acct('5200'), await acct('2400'), await acct('2300')], [3200, -320, -2880]);
    const all = (await admin.post('/data/query', { table: 'erp_account', limit: 100 })).body.items;
    assert.strictEqual(Math.round(all.reduce((x, q) => x + Number(q.balance), 0) * 100), 0, 'the books still balance');
    const def = (await admin.get('/apps/APP_ErpHr')).body;
    assert.deepStrictEqual(def.screens.map((x) => x.id), ['employees', 'attendance', 'slips']);
  });

  console.log('\nApplications (Eagle App Runtime)');
  const appContent = { title: 'Setup desk', domain: 'common', branding: { color: '#1f6fb2' }, home: 'cats',
    screens: [{ id: 'cats', type: 'table', table: 'setup_cat', title: 'Categories', create: true, edit: true }, { id: 'notes', type: 'table', table: 'setup_note', title: 'Notes' },
      { id: 'add', type: 'activity', activity: 'BA_SetupNote', title: 'Add note' }, { id: 'inbox', type: 'tasks', title: 'My tasks' }],
    offline: { enabled: true, tables: [{ table: 'setup_cat' }, { table: 'setup_note' }] } };
  await test('applications: definitions are validated and cannot lend rights their author lacks', async () => {
    const proj = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    const bad = await admin.post('/resources', { kind: 'app', code: 'APP_Bad', name: 'bad', projectId: proj.id, content: { title: 'x', screens: [{ id: 'a', type: 'table' }], home: 'zz' } });
    assert.strictEqual(bad.status, 400); assert.ok(/choose a data model table/.test(JSON.stringify(bad.body)) && /Home screen zz/.test(JSON.stringify(bad.body)), bad.text);
    const ar = await admin.post('/roles', { code: 'app_author', name: 'App author', permissions: ['projects.view', 'projects.manage'] });
    await admin.post('/users', { username: 'author1', displayName: 'Author', password: 'Author#Apps2026', roleIds: [ar.body.id], mustChangePassword: false });
    const author = client((await login('author1', 'Author#Apps2026')).body.token);
    const esc = await author.post('/resources', { kind: 'app', code: 'APP_Esc', name: 'esc', projectId: proj.id, content: appContent });
    assert.strictEqual(esc.status, 403); assert.ok(/database\.manage/.test(esc.body.error), esc.text);
    const ok = await admin.post('/resources', { kind: 'app', code: 'APP_SETUP', name: 'Setup desk', projectId: proj.id, content: appContent });
    assert.strictEqual(ok.status, 201, ok.text);
  });
  await test('applications: users with the access role open them and work only on the declared tables', async () => {
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    assert.ok((await clerk.get('/apps')).body.items.some((a) => a.code === 'APP_SETUP' && a.offline && a.color === '#1f6fb2'));
    assert.ok(!(await dataOp.get('/apps')).body.items.some((a) => a.code === 'APP_SETUP'), 'not listed without the access role');
    assert.strictEqual((await dataOp.get('/apps/APP_SETUP')).status, 403);
    const def = (await clerk.get('/apps/APP_SETUP')).body;
    assert.deepStrictEqual(def.screens.map((s) => s.id), ['cats', 'notes', 'add', 'inbox']); assert.deepStrictEqual(def.problems, []);
    assert.strictEqual(def.home, 'cats'); assert.deepStrictEqual(def.menu.map((g) => g.label), ['Data', 'Actions', 'Work']);
    assert.deepStrictEqual(def.screens[0].meta.columns.map((c) => c.name), ['id', 'code', 'name']);
    assert.deepStrictEqual(def.screens[1].meta.foreignKeys, [{ column: 'cat_id', table: 'setup_cat', refColumn: 'id' }]);
    assert.deepStrictEqual(def.screens[2].activityMeta.inputArgs.map((x) => x.name), ['cat', 'text']);
    assert.deepStrictEqual(def.rights, { read: ['setup_cat', 'setup_note'], create: ['setup_cat'], edit: ['setup_cat'], delete: [] });
    const found = await clerk.get('/apps/APP_SETUP/data/setup_cat?q=' + encodeURIComponent('Gam'));
    assert.strictEqual(found.status, 200, found.text); assert.deepStrictEqual(found.body.items.map((x) => x.code), ['C']);
    const ins = await clerk.post('/apps/APP_SETUP/data/setup_cat', { values: { code: 'D', name: 'Delta' } });
    assert.strictEqual(ins.status, 201, ins.text);
    assert.strictEqual((await clerk.put('/apps/APP_SETUP/data/setup_cat', { key: ins.body.insertId, values: { name: 'Delta 2' } })).status, 200);
    assert.strictEqual((await clerk.delete('/apps/APP_SETUP/data/setup_cat', { key: ins.body.insertId })).status, 403, 'delete not declared');
    assert.strictEqual((await clerk.post('/apps/APP_SETUP/data/setup_note', { values: { cat_id: 1, text: 'x' } })).status, 403, 'notes are read-only in this app');
    assert.strictEqual((await clerk.get('/apps/APP_SETUP/data/customer')).status, 403, 'undeclared table');
    assert.strictEqual((await clerk.get('/data/tables/setup_cat/rows')).status, 403, 'no database permission of its own');
    const audit = (await admin.get('/logs/audit?limit=20')).body.items || [];
    assert.ok(audit.some((x) => x.action === 'app.data.insert' && x.username === 'clerk1'), 'changes through applications are audited');
    const agg = await clerk.post('/apps/APP_SETUP/query', { table: 'setup_note', aggregates: [{ fn: 'count', column: '*', as: 'n' }] });
    assert.strictEqual(agg.status, 200, agg.text); assert.ok(Number(agg.body.items[0].n) >= 2);
    assert.strictEqual((await clerk.post('/apps/APP_SETUP/query', { table: 'customer', aggregates: [{ fn: 'count', column: '*' }] })).status, 403);
  });
  await test('conflict assistant (runtime/src/conflict.ts): columns sorted by who changed them; numbers can add both changes', async () => {
    const ts = require('typescript');
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'src', 'conflict.ts'), 'utf8');
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText;
    const mod = { exports: {} }; new Function('module', 'exports', js)(mod, mod.exports);
    const { analyse, merge } = mod.exports;
    // stock row: the device moved 3 out (10 -> 7) and renamed the bin; the office moved 2 in (10 -> 12) and set a note
    const base = { id: 5, qty: 10, bin: 'A1', note: null, owner: 'kim' };
    const mine = { qty: 7, bin: 'B2', owner: 'kim' };
    const server = { id: 5, qty: 12, bin: 'A1', note: 'counted', owner: 'kim' };
    const v = analyse(base, mine, server, ['id']);
    const by = (c) => v.find((x) => x.column === c);
    assert.strictEqual(by('qty').kind, 'clash'); assert.deepStrictEqual(by('qty').options, ['mine', 'server', 'both', 'custom']); assert.strictEqual(by('qty').combined, 9);
    assert.strictEqual(by('bin').kind, 'mine'); assert.strictEqual(by('note').kind, 'server'); assert.strictEqual(by('owner').kind, 'same');
    assert.strictEqual(by('id'), undefined, 'key columns are skipped');
    assert.deepStrictEqual(merge(v, { qty: 'both' }, {}), { values: { qty: 9, bin: 'B2' }, differs: true });
    assert.deepStrictEqual(merge(v, {}, {}).values, { qty: 7, bin: 'B2' }, 'mine is suggested for clashes');
    assert.deepStrictEqual(merge(v, { qty: 'custom' }, { qty: '11' }).values, { qty: 11, bin: 'B2' }, 'typed numbers stay numbers');
    // text clash: no "both" option; taking the server's for the only changed column leaves nothing to send
    const t = analyse({ name: 'Beta' }, { name: 'Beta (phone)' }, { name: 'Beta (office)' });
    assert.deepStrictEqual(t[0].options, ['mine', 'server', 'custom']);
    assert.deepStrictEqual(merge(t, { name: 'server' }, {}), { values: {}, differs: false });
    // both made the same change: nothing to decide
    assert.strictEqual(analyse({ n: 1 }, { n: 2 }, { n: 2 })[0].kind, 'same');
  });
  await test('applications offline: snapshot, changes applied once, conflicts and rights; devices monitored', async () => {
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    const dev = 'deviceId=dev-test-0001&platform=windows&runtimeVersion=2.0.0';
    assert.strictEqual((await clerk.get('/apps/APP_SETUP/sync/snapshot?deviceId=x')).status, 400, 'device id checked');
    const snap = await clerk.get('/apps/APP_SETUP/sync/snapshot?' + dev);
    assert.strictEqual(snap.status, 200, snap.text);
    const cat = snap.body.tables.setup_cat;
    assert.ok(cat.complete && cat.create && cat.edit && !cat.delete && cat.primaryKey[0] === 'id');
    assert.deepStrictEqual(snap.body.tables.setup_note.foreignKeys, [{ column: 'cat_id', table: 'setup_cat', refColumn: 'id' }]);
    assert.ok(!snap.body.tables.setup_note.create, 'notes are read-only offline');
    const beta = cat.rows.find((x) => x.code === 'B');
    const push = (changes) => clerk.post('/apps/APP_SETUP/sync/push', { deviceId: 'dev-test-0001', platform: 'windows', changes });
    const first = await push([{ id: 'chg-ins-0001', table: 'setup_cat', op: 'insert', values: { code: 'E', name: 'Echo' } }]);
    assert.strictEqual(first.status, 200, first.text); assert.strictEqual(first.body.results[0].status, 'applied', first.text);
    assert.strictEqual(first.body.results[0].row.name, 'Echo');
    const again = await push([{ id: 'chg-ins-0001', table: 'setup_cat', op: 'insert', values: { code: 'E', name: 'Echo' } }]);
    assert.ok(again.body.results[0].repeated && again.body.results[0].key.id === first.body.results[0].key.id, 'a resent change is applied once');
    await admin.put('/data/tables/setup_cat/rows', { key: beta.id, values: { name: 'Beta (server)' } });
    const clash = await push([{ id: 'chg-upd-0001', table: 'setup_cat', op: 'update', key: { id: beta.id }, base: beta, values: { name: 'Beta (device)' } }]);
    const c0 = clash.body.results[0];
    assert.strictEqual(c0.status, 'conflict', clash.text); assert.deepStrictEqual(c0.columns, ['name']); assert.strictEqual(c0.row.name, 'Beta (server)');
    const kept = await push([{ id: 'chg-upd-0002', table: 'setup_cat', op: 'update', key: { id: beta.id }, base: c0.row, values: { name: 'Beta (device)' } }]);
    assert.strictEqual(kept.body.results[0].status, 'applied'); assert.strictEqual(kept.body.results[0].row.name, 'Beta (device)');
    const refused = await push([{ id: 'chg-del-0001', table: 'setup_cat', op: 'delete', key: { id: beta.id } }, { id: 'chg-upd-0003', table: 'setup_note', op: 'update', key: { id: 1 }, values: { text: 'x' } }]);
    assert.deepStrictEqual(refused.body.results.map((x) => x.status), ['rejected', 'rejected']);
    assert.strictEqual((await admin.post('/data/query', { table: 'setup_cat', filters: [{ column: 'code', value: 'E' }] })).body.items.length, 1);
    assert.strictEqual((await dataOp.get('/apps/APP_SETUP/sync/snapshot?' + dev)).status, 403);
    assert.strictEqual((await clerk.get('/app-devices')).status, 403, 'monitoring is for administrators');
    const devs = (await admin.get('/app-devices?app=APP_SETUP')).body.items;
    const d = devs.find((x) => x.deviceId === 'dev-test-0001');
    assert.ok(d && d.platform === 'windows' && d.username === 'clerk1' && d.lastSnapshotAt && d.lastPushAt, JSON.stringify(devs));
    assert.deepStrictEqual([d.applied, d.conflicts, d.rejected], [2, 1, 2]);
    assert.strictEqual((await admin.get('/data/tables/devices')).status, 404, 'runtime tables are not business data');
    assert.ok(!(await admin.get('/data/tables')).body.items.some((t) => /^(devices|sync_changes)$/.test(t.name)));
    // The retired offline client: its permission is gone (offline work is the App Runtime's), its tables have neutral names.
    assert.ok(!(await admin.get('/permissions')).body.items.some((p) => /\.sync$/.test(p.code)), 'offline client permission removed');
  });
  await test('offline conflict policies: the server wins, the device wins, or both are merged by column, for the application or one table (CLI-001)', async () => {
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    const appRes = (await admin.get('/resources?kind=app')).body.items.find((x) => x.code === 'APP_SETUP');
    const full = (await admin.get('/resources/' + appRes.id)).body;
    const original = JSON.parse(JSON.stringify(full.content));
    const setPolicy = async (app, table) => {
      const cur = (await admin.get('/resources/' + appRes.id)).body;
      const c = JSON.parse(JSON.stringify(cur.content));
      c.offline.conflict = app; c.offline.tables = c.offline.tables.map((t) => (t.table === 'setup_cat' ? Object.assign({}, t, { conflict: table }) : t));
      const r = await admin.put('/resources/' + appRes.id, { name: cur.name, content: c, baseVersion: cur.version });
      assert.strictEqual(r.status, 200, r.text);
    };
    const bad = JSON.parse(JSON.stringify(full.content)); bad.offline.conflict = 'coin-toss';
    assert.ok(((await admin.post('/resources/validate', { kind: 'app', content: bad })).body.errors || []).some((e) => /offline.conflict must be/.test(e)) ||
      (await admin.put('/resources/' + appRes.id, { name: full.name, content: bad, baseVersion: full.version })).status === 400, 'unknown policy refused');
    const ins = await admin.post('/data/tables/setup_cat/rows', { values: { code: 'CP', name: 'Conflict' } });
    const id = ins.body.insertId;
    const row = async () => (await admin.post('/data/query', { table: 'setup_cat', filters: [{ column: 'id', value: id }] })).body.items[0];
    let n = 0;
    const clash = async (serverValues, deviceValues) => {
      const base = await row();
      await admin.put('/data/tables/setup_cat/rows', { key: id, values: serverValues });
      const r = await clerk.post('/apps/APP_SETUP/sync/push', { deviceId: 'dev-test-0001', platform: 'windows', changes: [{ id: 'chg-pol-000' + (++n), table: 'setup_cat', op: 'update', key: { id }, base, values: deviceValues }] });
      assert.strictEqual(r.status, 200, r.text);
      return r.body.results[0];
    };
    try {
      await setPolicy('server', undefined);
      const s = await clash({ name: 'Server 1' }, { name: 'Device 1' });
      assert.deepStrictEqual([s.status, s.resolved, s.row.name], ['applied', 'server', 'Server 1'], JSON.stringify(s));
      assert.strictEqual((await row()).name, 'Server 1');
      await setPolicy('server', 'device');
      const d = await clash({ name: 'Server 2' }, { name: 'Device 2' });
      assert.deepStrictEqual([d.status, d.resolved, d.row.name], ['applied', 'device', 'Device 2'], 'the table overrides the application: ' + JSON.stringify(d));
      await setPolicy('ask', 'merge');
      const m = await clash({ name: 'Server 3' }, { name: 'Device 3', code: 'CP2' });
      assert.deepStrictEqual([m.status, m.resolved, m.columns], ['applied', 'merge', ['name']], JSON.stringify(m));
      const after = await row();
      assert.deepStrictEqual([after.code, after.name], ['CP2', 'Server 3'], 'the device column is applied, the server one kept');
      await setPolicy('ask', undefined);
      const a = await clash({ name: 'Server 4' }, { name: 'Device 4' });
      assert.strictEqual(a.status, 'conflict', 'ask: the user decides');
    } finally {
      const cur = (await admin.get('/resources/' + appRes.id)).body;
      await admin.put('/resources/' + appRes.id, { name: cur.name, content: original, baseVersion: cur.version });
    }
  });
  await test('devices: new devices wait for approval when it is on, a blocked device is refused (its offline copy goes), and can be let back', async () => {
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    const snap = (id) => clerk.get('/apps/APP_SETUP/sync/snapshot?deviceId=' + id + '&platform=web&runtimeVersion=2.0.0');
    assert.strictEqual((await admin.put('/settings', { security: { deviceApproval: true } })).status, 200);
    try {
      assert.strictEqual((await snap('dev-test-0001')).status, 200, 'a device already in use keeps working');
      const p = await snap('dev-new-00002');
      assert.strictEqual(p.status, 403, p.text); assert.strictEqual(p.body.details.code, 'DEVICE_PENDING', p.text);
      assert.strictEqual((await clerk.post('/apps/APP_SETUP/sync/push', { deviceId: 'dev-new-00002', platform: 'web', changes: [] })).status, 403, 'nothing is sent either');
      const listed = await admin.get('/app-devices?app=APP_SETUP');
      assert.strictEqual(listed.body.approval, true);
      assert.strictEqual(listed.body.items.find((x) => x.deviceId === 'dev-new-00002').status, 'pending');
      assert.strictEqual((await clerk.post('/app-devices/dev-new-00002/approve')).status, 403, 'users.manage is needed');
      const ok = await admin.post('/app-devices/dev-new-00002/approve');
      assert.strictEqual(ok.status, 200, ok.text); assert.strictEqual(ok.body.status, 'active');
      assert.strictEqual((await snap('dev-new-00002')).status, 200, 'approved');
    } finally { await admin.put('/settings', { security: { deviceApproval: false } }); }
    // Blocked: refused for every application and user, whatever the approval setting; the runtime then removes its copy.
    assert.strictEqual((await admin.post('/app-devices/dev-new-00002/revoke')).status, 200);
    const r = await snap('dev-new-00002');
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.details.code, 'DEVICE_REVOKED', r.text);
    const d = (await admin.get('/app-devices?app=APP_SETUP')).body.items.find((x) => x.deviceId === 'dev-new-00002');
    assert.ok(d.status === 'revoked' && d.statusBy === 'admin' && d.statusAt, JSON.stringify(d));
    assert.strictEqual((await admin.post('/app-devices/dev-unknown-0009/revoke')).status, 404);
    assert.strictEqual((await admin.post('/app-devices/x/revoke')).status, 400);
    assert.strictEqual((await admin.post('/app-devices/dev-new-00002/restore')).status, 200);
    assert.strictEqual((await snap('dev-new-00002')).status, 200, 'let back');
    assert.ok((await admin.get('/logs/audit?action=app.device.revoke&limit=5')).body.items.length >= 1, 'audited');
  });
  await test('package permissions: declared by a package, held by its roles, guarding screens and activities; views stay read-only', async () => {
    const permPkg = (version, perms) => {
      const manifest = { name: 'PermDemo', version, description: 'Package permissions demo', project: { code: 'PERM_DEMO', name: 'Permissions demo', domain: 'common' }, requires: { eagleEngine: '*' }, dependencies: {} };
      const contents = { scripts: [], workflows: [], events: [],
        activities: [{ code: 'BA_PermAudit', name: 'Audit stock', type: 'simple', domain: 'common', handler: 'common.echo', requiredPermission: 'permdemo.audit' }],
        resources: [
          { kind: 'datamodel', code: 'DM_Perm', name: 'Permission demo data', domain: 'common', content: {
            tables: [{ name: 'perm_item', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 40 }, { name: 'qty', type: 'int', default: 0 }] }],
            views: [{ name: 'perm_total', from: 'perm_item', columns: [{ name: 'items', fn: 'count', source: '*' }, { name: 'qty', fn: 'sum', source: 'perm_item.qty' }] }] } },
          { kind: 'app', code: 'APP_PERM', name: 'Stock desk', domain: 'common', content: { title: 'Stock desk', screens: [
            { id: 'items', type: 'table', table: 'perm_item', title: 'Items', create: true, edit: true },
            { id: 'totals', type: 'table', table: 'perm_total', title: 'Totals', create: true, permission: 'permdemo.audit' },
            { id: 'audit', type: 'activity', activity: 'BA_PermAudit', title: 'Audit' }] } }],
        setup: { applyDataModels: true, deploy: true, permissions: perms,
          roles: [{ code: 'perm_clerk', name: 'Stock clerk', permissions: ['executions.view', 'executions.run'] }, { code: 'perm_auditor', name: 'Stock auditor', permissions: ['executions.view', 'executions.run', 'permdemo.audit'] }],
          business: [{ code: 'PERM_BIZ', name: 'Stock desk', accessRoles: ['perm_clerk', 'perm_auditor'] }],
          seed: [{ table: 'perm_item', key: 'name', rows: [{ name: 'bolt', qty: 4 }, { name: 'nut', qty: 6 }] }] } };
      return JSON.stringify({ format: 'eagle-package', formatVersion: 2, manifest, contents, checksum: pkgChecksum(manifest, contents) });
    };
    const sysNs = await admin.post('/packages/import', permPkg('1.0.0', [{ code: 'devices.reboot', description: 'x' }]), { contentType: 'text/plain' });
    assert.strictEqual(sysNs.status, 400); assert.ok(/devices\.\* belongs to Eagle Engine/.test(sysNs.text), sysNs.text);
    const imp = await admin.post('/packages/import', permPkg('1.0.0', [{ code: 'permdemo.audit', description: 'See stock totals and run audits' }]), { contentType: 'text/plain' });
    assert.strictEqual(imp.status, 201, imp.text);
    const inst = await admin.post('/packages/' + imp.body.id + '/install');
    assert.strictEqual(inst.status, 200, inst.text); assert.strictEqual(inst.body.setupResult.error, null, inst.body.setupResult.error);
    assert.ok(inst.body.setupResult.created.indexOf('permission permdemo.audit') >= 0);
    const perm = (await admin.get('/permissions')).body.items.find((p) => p.code === 'permdemo.audit');
    assert.ok(perm && perm.packageName === 'PermDemo' && perm.module === 'PermDemo', JSON.stringify(perm));
    const roles = (await admin.get('/roles')).body.items;
    const roleId = (c) => roles.find((x) => x.code === c).id;
    await admin.post('/users', { username: 'stockc1', displayName: 'Stock clerk', password: 'Stock#Clerk2026', roleIds: [roleId('perm_clerk')], mustChangePassword: false });
    await admin.post('/users', { username: 'stocka1', displayName: 'Stock auditor', password: 'Stock#Audit2026', roleIds: [roleId('perm_auditor')], mustChangePassword: false });
    const sc = client((await login('stockc1', 'Stock#Clerk2026')).body.token);
    const sa = client((await login('stocka1', 'Stock#Audit2026')).body.token);
    const dc = (await sc.get('/apps/APP_PERM')).body;
    assert.deepStrictEqual(dc.screens.map((s) => s.id), ['items'], 'screen and activity need permdemo.audit');
    assert.deepStrictEqual(dc.rights.read, ['perm_item']);
    assert.strictEqual((await sc.get('/apps/APP_PERM/data/perm_total')).status, 403);
    const da = (await sa.get('/apps/APP_PERM')).body;
    assert.deepStrictEqual(da.screens.map((s) => s.id), ['items', 'totals', 'audit']);
    assert.ok(da.screens[1].meta.view, 'view flagged for the runtime');
    assert.deepStrictEqual(da.rights.create, ['perm_item'], 'a view is never writable, whatever the screen says');
    const tot = await sa.get('/apps/APP_PERM/data/perm_total');
    assert.strictEqual(tot.status, 200, tot.text); assert.deepStrictEqual([Number(tot.body.items[0].items), Number(tot.body.items[0].qty)], [2, 10]);
    assert.strictEqual((await sa.post('/apps/APP_PERM/data/perm_total', { values: { qty: 1 } })).status, 403);
    assert.strictEqual((await runExec(sa, 'activity', 'BA_PermAudit', {})).status, 'completed');
    const denied = await runExec(sc, 'activity', 'BA_PermAudit', {});
    assert.ok(/permdemo\.audit/.test(denied.error || ''), JSON.stringify(denied));
    // The permission belongs to PermDemo: another package cannot take it over.
    const other = JSON.parse(permPkg('1.0.0', [{ code: 'permdemo.audit', description: 'mine' }]));
    other.manifest.name = 'PermThief'; other.manifest.project.code = 'PERM_THIEF'; other.contents.activities = []; other.contents.resources = [];
    other.contents.setup = { permissions: [{ code: 'permdemo.audit', description: 'mine' }] };
    other.checksum = pkgChecksum(other.manifest, other.contents);
    const ti = await admin.post('/packages/import', JSON.stringify(other), { contentType: 'text/plain' });
    assert.strictEqual(ti.status, 201, ti.text);
    const tr = await admin.post('/packages/' + ti.body.id + '/install');
    assert.ok(/already belongs to package PermDemo/.test(tr.body.setupResult.error), tr.text);
    // The IDE builds packages with a setup section (format 2); it is validated like an imported one.
    const projId = (await admin.get('/projects')).body.items.find((p) => p.code === 'PERM_DEMO').id;
    const badB = await admin.post('/packages/build', { projectId: projId, name: 'PermBuilt', version: '1.0.0', setup: { permissions: [{ code: 'users.peek', description: 'x' }] } });
    assert.strictEqual(badB.status, 400, badB.text);
    const built = await admin.post('/packages/build', { projectId: projId, name: 'PermBuilt', version: '1.0.0', setup: { deploy: true, permissions: [{ code: 'permbuilt.view', description: 'View' }] } });
    assert.strictEqual(built.status, 201, built.text);
    const doc = JSON.parse((await admin.get('/packages/' + built.body.id + '/export')).text);
    assert.strictEqual(doc.formatVersion, 2); assert.deepStrictEqual(doc.contents.setup.permissions, [{ code: 'permbuilt.view', description: 'View' }]);
  });
  await test('Eagle App Runtime in Chromium: sign in, online and offline work, reload offline, sync, conflict, activity, report, dashboard, phone', async () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'runtime', 'dist', 'index.html')), 'Build the runtime first: npm run build:runtime');
    const proj = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    const rep = await admin.post('/resources', { kind: 'report', code: 'RP_SetupCats', name: 'Category list', projectId: proj.id, content: { title: 'Categories', source: { table: 'setup_cat', fields: ['code', 'name'], orderBy: 'code' }, columns: [{ field: 'code', label: 'Code' }, { field: 'name', label: 'Name' }] } });
    assert.strictEqual(rep.status, 201, rep.text);
    const dash = await admin.post('/resources', { kind: 'dashboard', code: 'DB_Setup', name: 'Overview', projectId: proj.id, content: { title: 'Overview', width: 700, height: 300, controls: [
      { id: 'k1', type: 'kpi', x: 10, y: 10, w: 200, h: 100, label: 'Notes', table: 'setup_note', agg: 'count' },
      { id: 'c1', type: 'chart', x: 230, y: 10, w: 420, h: 260, label: 'Notes by category', table: 'setup_note', xField: 'cat_id', agg: 'count', chart: 'bar' }] } });
    assert.strictEqual(dash.status, 201, dash.text);
    const appRow = (await admin.get('/resources?kind=app')).body.items.find((x) => x.code === 'APP_SETUP');
    const screens = appContent.screens.concat([{ id: 'rep', type: 'report', resource: 'RP_SetupCats', title: 'Category list' }, { id: 'dash', type: 'dashboard', resource: 'DB_Setup', title: 'Overview' },
      { id: 'allacts', type: 'catalog', title: 'All activities' }, { id: 'runs', type: 'history', title: 'My runs' }]);
    const upd = await admin.put('/resources/' + appRow.id, { content: Object.assign({}, appContent, { screens }) });
    assert.strictEqual(upd.status, 200, upd.text);
    const out = await runBrowser('runtime-ui.js', { api: API, adminToken: token, user: 'clerk1', password: 'Clerk#Setup2026' });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((r) => console.log('        ' + (r.ok ? 'ok   ' : 'FAIL ') + r.name + ' (' + (r.ms || 0) + ' ms)' + (r.ok ? '' : '\n          ' + r.error + '\n          screen: ' + String(r.screen).replace(/\s+/g, ' '))));
    assert.deepStrictEqual(out.results.filter((r) => !r.ok).map((r) => r.name), []);
    assert.strictEqual(out.results.length, 12);
    // the administrator's sync log (IDE › Administer › Applications): the clerk's offline changes; conflicts are counted per device
    const log = await admin.get('/app-sync-changes?app=APP_SETUP');
    assert.strictEqual(log.status, 200, log.text);
    assert.ok(log.body.items.some((c) => c.status === 'applied' && c.username === 'clerk1' && c.table === 'setup_cat'), JSON.stringify(log.body.items.slice(0, 5)));
    const devs = (await admin.get('/app-devices?app=APP_SETUP')).body.items;
    assert.ok(devs.some((d) => d.username === 'clerk1' && d.applied > 0 && d.conflicts > 0), JSON.stringify(devs));
    assert.strictEqual((await client((await login('clerk1', 'Clerk#Setup2026')).body.token).get('/app-sync-changes')).status, 403);
  });
  await test('board, calendar and signature: a table screen in the App Runtime groups cards by status, shows a month by date and takes a signature', async () => {
    const proj = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Board', name: 'Tasks', projectId: proj.id, content: { tables: [{ name: 'board_task', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'title', type: 'varchar', length: 60 },
      { name: 'status', type: 'enum', values: ['todo', 'doing', 'done'] }, { name: 'due', type: 'date', nullable: true }, { name: 'sign', type: 'signature', nullable: true }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    const ap = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(ap.status, 200, ap.text);
    // Signature columns take PNG images only.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const notPng = await admin.post('/data/tables/board_task/rows', { values: { title: 'Bad', status: 'todo', sign: Buffer.from('GIF89a not a png').toString('base64') } });
    assert.strictEqual(notPng.status, 400); assert.ok(/must be a PNG image/.test(notPng.body.error), notPng.text);
    const signed = await admin.post('/data/tables/board_task/rows', { values: { title: 'Signed already', status: 'done', sign: 'data:image/png;base64,' + png } });
    assert.strictEqual(signed.status, 201, signed.text);
    const back = (await admin.post('/data/query', { table: 'board_task', filters: [{ column: 'title', value: 'Signed already' }] })).body.items[0];
    assert.strictEqual(back.sign, png, 'kept as the PNG bytes, read back as base64');
    const now = new Date(); const p2 = (n) => (n < 10 ? '0' : '') + n; const day = (d) => now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(d);
    for (const [t, s, d] of [['Write manual', 'todo', 3], ['Check stock', 'todo', 12], ['Order bolts', 'doing', 12]]) {
      assert.strictEqual((await admin.post('/data/tables/board_task/rows', { values: { title: t, status: s, due: day(d) } })).status, 201);
    }
    // The screen: board by status, calendar by due date; settings are checked.
    const appRow = (await admin.get('/resources?kind=app')).body.items.find((x) => x.code === 'APP_SETUP');
    const cur = (await admin.get('/resources/' + appRow.id)).body.content;
    const bad = await admin.put('/resources/' + appRow.id, { content: Object.assign({}, cur, { screens: cur.screens.concat([{ id: 'tasks', type: 'table', table: 'board_task', title: 'Tasks', board: { column: '' } }]) }) });
    assert.strictEqual(bad.status, 400); assert.ok(/Board needs the column/.test(JSON.stringify(bad.body)), bad.text);
    const screens = cur.screens.concat([{ id: 'tasks', type: 'table', table: 'board_task', title: 'Tasks', edit: true, columns: ['title', 'status', 'due', 'sign'], board: { column: 'status', title: 'title' }, calendar: { column: 'due', title: 'title' } }]);
    const upd = await admin.put('/resources/' + appRow.id, { content: Object.assign({}, cur, { screens }) });
    assert.strictEqual(upd.status, 200, upd.text);
    const out = await runBrowser('runtime-board.js', { api: API, adminToken: token, user: 'clerk1', password: 'Clerk#Setup2026', dueDay: day(12) });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((r) => console.log('        ' + (r.ok ? 'ok   ' : 'FAIL ') + r.name + ' (' + (r.ms || 0) + ' ms)' + (r.ok ? '' : '\n          ' + r.error + '\n          screen: ' + String(r.screen).replace(/\s+/g, ' ').slice(0, 300))));
    assert.deepStrictEqual(out.results.filter((r) => !r.ok).map((r) => r.name), []);
    assert.strictEqual(out.results.length, 4);
  });
  console.log('\nData model behaviour: formulas, checks, states, ledgers, rules');
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const todayLocal = (() => { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); })();
  const ruleModel = { tables: [
    { name: 'rl_item', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'code', type: 'varchar', length: 20, unique: true }, { name: 'name', type: 'varchar', length: 60 },
      { name: 'stock', type: 'decimal', precision: 12, scale: 3, default: 0 }, { name: 'created_on', type: 'date', nullable: true, defaultExpr: 'today()' }] },
    { name: 'rl_move', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'item_id', type: 'int' }, { name: 'qty', type: 'decimal', precision: 12, scale: 3 },
      { name: 'note', type: 'varchar', length: 60, nullable: true }],
    ledger: { amount: 'qty', balance: { table: 'rl_item', column: 'stock', keys: [{ from: 'item_id', to: 'id' }] }, nonNegative: true } },
    { name: 'rl_order', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'order_no', type: 'varchar', length: 20, nullable: true, defaultExpr: "concat('PO-', today())" },
      { name: 'item_id', type: 'int' }, { name: 'qty', type: 'decimal', precision: 12, scale: 3 }, { name: 'price', type: 'decimal', precision: 10, scale: 2 },
      { name: 'total', type: 'decimal', precision: 14, scale: 2, nullable: true, formula: 'qty * price' },
      { name: 'status', type: 'varchar', length: 20, nullable: true }, { name: 'approved_by', type: 'varchar', length: 64, nullable: true }],
    checks: [{ expr: 'qty > 0', message: 'Quantity must be positive' }],
    states: { column: 'status', initial: 'draft', states: [{ name: 'draft' }, { name: 'submitted' }, { name: 'approved', locked: true }, { name: 'shipped', locked: true }, { name: 'cancelled', locked: true }],
      transitions: [
        { name: 'submit', label: 'Submit', from: ['draft'], to: 'submitted', guard: 'qty <= 1000', message: 'Orders above 1000 need a split' },
        { name: 'approve', label: 'Approve', from: ['submitted'], to: 'approved', permission: 'packages.deploy', set: { approved_by: 'user' } },
        { name: 'ship', label: 'Ship', from: ['approved'], to: 'shipped' },
        { name: 'cancel', label: 'Cancel order', from: ['draft', 'submitted'], to: 'cancelled' }] },
    rules: [
      { name: 'Big order', on: 'insert', when: 'total >= 1000', actions: [{ type: 'notify', to: ['user:admin'], title: 'Big order {{ order_no }}', text: 'Total {{ total }}' }] },
      { name: 'Ship stock', on: 'transition', transition: 'ship', actions: [
        { type: 'insert', table: 'rl_move', values: { item_id: 'item_id', qty: '-qty', note: "concat('order ', id)" } },
        { type: 'event', code: 'rules.order.shipped', payload: { order: 'id', qty: 'qty' } },
        { type: 'activity', code: 'BA_RuleEcho', input: { order: 'id' } }] },
      { name: 'Cancelled', on: 'transition', transition: 'cancel', actions: [{ type: 'activity', code: 'BA_NoSuchThing', input: {} }] }] },
    { name: 'rl_loop', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'n', type: 'int' }],
      rules: [{ name: 'Again', on: 'update', actions: [{ type: 'update', table: 'rl_loop', key: { id: 'id' }, values: { n: 'n + 1' } }] }] }] };
  const rl = {};
  await test('behaviour: the model is checked (expressions, states, ledger, rules) and applied with its tables', async () => {
    const bad = JSON.parse(JSON.stringify(ruleModel));
    const tb = (n) => bad.tables.find((x) => x.name === n);
    tb('rl_order').columns[5].formula = 'qty * nope';
    tb('rl_order').states.transitions[0].to = 'nowhere';
    tb('rl_move').ledger.balance.column = 'name';
    tb('rl_loop').rules[0].actions[0].table = 'ghost';
    tb('rl_item').columns[4].defaultExpr = 'today(';
    const e = (await admin.post('/datamodels/sql', { content: bad })).body.errors;
    ['formula total: unknown name nope', 'transition submit: to must be a state', 'balance column must be a number column of rl_item', 'ghost is not a table of the model', 'default of created_on']
      .forEach((x) => assert.ok(e.some((m) => m.indexOf(x) >= 0), x + ' in ' + JSON.stringify(e)));
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Rules', name: 'Rules', content: ruleModel });
    assert.strictEqual(dm.status, 201, dm.text);
    rl.dm = dm.body.id;
    const a = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(a.status, 200, a.text);
    assert.deepStrictEqual(a.body.rules.map((x) => x.table + ':' + x.change).sort(), ['app_rl_item:rules added', 'app_rl_loop:rules added', 'app_rl_move:rules added', 'app_rl_order:rules added']);
    const again = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(again.body.applied, 0); assert.deepStrictEqual(again.body.rules, [], 'unchanged behaviour is not saved again');
    assert.strictEqual((await admin.post('/events', { code: 'rules.order.shipped', name: 'Order shipped' })).status, 201);
    await mk('activities', { code: 'BA_RuleEcho', name: 'Rule echo', type: 'simple', handler: 'common.echo' });
    await deployTest();
  });
  await test('behaviour: formulas computed, expression defaults filled, checks refuse bad rows', async () => {
    const it = await admin.post('/data/tables/rl_item/rows', { values: { code: 'BOLT', name: 'Bolt' } });
    assert.strictEqual(it.status, 201, it.text); rl.item = it.body.insertId;
    const item = (await admin.post('/data/query', { table: 'rl_item', filters: [{ column: 'id', value: rl.item }] })).body.items[0];
    assert.strictEqual(String(item.created_on).slice(0, 10) === todayLocal || new Date(item.created_on).toISOString().slice(0, 10) === todayLocal, true, 'today() default: ' + item.created_on);
    const o = await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 10, price: 2.5, total: 999 } });
    assert.strictEqual(o.status, 201, o.text); rl.order = o.body.insertId;
    const row = async (id) => (await admin.post('/data/query', { table: 'rl_order', filters: [{ column: 'id', value: id }] })).body.items[0];
    let r = await row(rl.order);
    assert.deepStrictEqual([Number(r.total), r.status, r.order_no], [25, 'draft', 'PO-' + todayLocal], JSON.stringify(r));
    assert.strictEqual((await admin.put('/data/tables/rl_order/rows', { key: rl.order, values: { qty: 12, total: 1 } })).status, 200);
    r = await row(rl.order); assert.strictEqual(Number(r.total), 30, 'formula follows the row, sent value ignored');
    const zero = await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 0, price: 1 } });
    assert.strictEqual(zero.status, 400); assert.ok(/Quantity must be positive/.test(zero.body.error), zero.text);
    assert.strictEqual((await admin.put('/data/tables/rl_order/rows', { key: rl.order, values: { qty: -1 } })).status, 400);
    assert.strictEqual(Number((await row(rl.order)).qty), 12, 'refused change not saved');
  });
  await test('behaviour: ledger postings keep balances in the same transaction; balances only change by posting', async () => {
    const mv = (qty, note) => admin.post('/data/tables/rl_move/rows', { values: { item_id: rl.item, qty, note } });
    const stock = async () => Number((await admin.post('/data/query', { table: 'rl_item', filters: [{ column: 'id', value: rl.item }] })).body.items[0].stock);
    assert.strictEqual((await mv(100, 'receipt')).status, 201);
    assert.strictEqual((await mv(-30.5, 'issue')).status, 201);
    assert.strictEqual(await stock(), 69.5);
    const over = await mv(-70, 'too much');
    assert.strictEqual(over.status, 409); assert.ok(/Not enough stock .*69\.5 available, 70 needed/.test(over.body.error), over.text);
    assert.strictEqual(await stock(), 69.5);
    assert.strictEqual((await admin.post('/data/query', { table: 'rl_move', filters: [{ column: 'note', value: 'too much' }] })).body.items.length, 0, 'refused posting not saved');
    const first = (await admin.post('/data/query', { table: 'rl_move', orderBy: 'id' })).body.items[0];
    assert.strictEqual((await admin.put('/data/tables/rl_move/rows', { key: first.id, values: { qty: 1000 } })).status, 409, 'postings are never changed');
    assert.strictEqual((await admin.delete('/data/tables/rl_move/rows', { key: first.id })).status, 409, 'postings are never deleted');
    const direct = await admin.put('/data/tables/rl_item/rows', { key: rl.item, values: { stock: 5000 } });
    assert.strictEqual(direct.status, 400); assert.ok(/kept by the ledger rl_move/.test(direct.body.error), direct.text);
    assert.strictEqual((await admin.put('/data/tables/rl_item/rows', { key: rl.item, values: { name: 'Bolt M8', stock: 69.5 } })).status, 200, 'unchanged balance may be sent back');
    assert.strictEqual((await admin.post('/data/tables/rl_item/rows', { values: { code: 'NUT', name: 'Nut', stock: 7 } })).status, 400, 'no opening balance by hand');
    assert.strictEqual((await admin.delete('/data/tables/rl_item/rows', { key: rl.item })).status, 409, 'a row holding a balance stays');
    assert.strictEqual(await stock(), 69.5);
  });
  await test('behaviour: states change only through transitions (from-state, permission, guard), locked states, history', async () => {
    const row = async (id) => (await admin.post('/data/query', { table: 'rl_order', filters: [{ column: 'id', value: id }] })).body.items[0];
    const tr = (id, name, note) => admin.post('/data/tables/rl_order/transition', { key: id, transition: name, note });
    const st = await admin.put('/data/tables/rl_order/rows', { key: rl.order, values: { status: 'approved' } });
    assert.strictEqual(st.status, 400); assert.ok(/only through transitions \(from draft: submit, cancel\)/.test(st.body.error), st.text);
    assert.strictEqual((await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 1, price: 1, status: 'shipped' } })).status, 400, 'new rows start in the initial state');
    assert.strictEqual((await tr(rl.order, 'ship')).status, 409, 'not from draft');
    assert.strictEqual((await tr(rl.order, 'fly')).status, 404);
    const s1 = await tr(rl.order, 'submit', 'ready');
    assert.strictEqual(s1.status, 200, s1.text); assert.deepStrictEqual([s1.body.from, s1.body.to, s1.body.row.status], ['draft', 'submitted', 'submitted']);
    assert.strictEqual((await admin.put('/data/tables/rl_order/rows', { key: rl.order, values: { price: 3 } })).status, 200, 'submitted is not locked');
    const big = await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 2000, price: 1 } });
    const g = await tr(big.body.insertId, 'submit');
    assert.strictEqual(g.status, 409); assert.ok(/Orders above 1000 need a split/.test(g.body.error), g.text);
    assert.strictEqual((await row(big.body.insertId)).status, 'draft');
    const ap = await tr(rl.order, 'approve');
    assert.strictEqual(ap.status, 200, ap.text); assert.strictEqual(ap.body.row.approved_by, 'admin', 'set by the transition');
    const locked = await admin.put('/data/tables/rl_order/rows', { key: rl.order, values: { price: 4 } });
    assert.strictEqual(locked.status, 409); assert.ok(/is approved/.test(locked.body.error), locked.text);
    assert.strictEqual((await admin.delete('/data/tables/rl_order/rows', { key: rl.order })).status, 409);
    const h = (await admin.get('/data/tables/rl_order/history?key=' + rl.order)).body.items;
    assert.deepStrictEqual(h.map((x) => [x.transition, x.from, x.to, x.user]), [['approve', 'submitted', 'approved', 'admin'], ['submit', 'draft', 'submitted', 'admin']]);
    assert.strictEqual(h[1].note, 'ready');
  });
  await test('behaviour: rules change other tables in the same transaction; events, activities and messages after the commit', async () => {
    const stock = async () => Number((await admin.post('/data/query', { table: 'rl_item', filters: [{ column: 'id', value: rl.item }] })).body.items[0].stock);
    const big = await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 500, price: 2.5 } });
    assert.strictEqual(big.status, 201, big.text);
    const msg = (await admin.get('/messages')).body.items.find((m) => m.title === 'Big order PO-' + todayLocal && m.body === 'Total 1250');
    assert.ok(msg && msg.body === 'Total 1250' && msg.data.table === 'rl_order' && msg.data.key.id === big.body.insertId, JSON.stringify(msg));
    // Shipping more than the stock: the posting the rule makes is refused, so the order stays approved.
    const tr = (id, name) => admin.post('/data/tables/rl_order/transition', { key: id, transition: name });
    const o2 = (await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 80, price: 1 } })).body.insertId;
    await tr(o2, 'submit'); await tr(o2, 'approve');
    const short = await tr(o2, 'ship');
    assert.strictEqual(short.status, 409); assert.ok(/Not enough stock/.test(short.body.error), short.text);
    assert.strictEqual((await admin.post('/data/query', { table: 'rl_order', filters: [{ column: 'id', value: o2 }] })).body.items[0].status, 'approved', 'all or nothing');
    assert.strictEqual(await stock(), 69.5);
    const runsBefore = (await admin.get('/data/rule-runs?table=rl_order')).body.items.length;
    const ship = await tr(rl.order, 'ship');
    assert.strictEqual(ship.status, 200, ship.text); assert.strictEqual(ship.body.to, 'shipped');
    assert.strictEqual(await stock(), 57.5, 'posting made by the rule');
    const mv = (await admin.post('/data/query', { table: 'rl_move', filters: [{ column: 'note', value: 'order ' + rl.order }] })).body.items;
    assert.deepStrictEqual(mv.map((x) => Number(x.qty)), [-12]);
    const runs = (await admin.get('/data/rule-runs?table=rl_order')).body.items;
    assert.strictEqual(runs.length - runsBefore, 2, JSON.stringify(runs.slice(0, 3)));
    assert.deepStrictEqual(runs.slice(0, 2).map((x) => [x.rule, x.action, x.status]).sort(), [['Ship stock', 'activity', 'ok'], ['Ship stock', 'event', 'ok']], JSON.stringify(runs.slice(0, 2)));
    const ev = (await admin.get('/events/log?limit=20')).body.items.find((x) => (x.code || x.eventCode) === 'rules.order.shipped');
    assert.ok(ev && /rule:rl_order/.test(ev.source), JSON.stringify(ev));
    const ex = await waitFor(async () => (await admin.get('/executions?q=BA_RuleEcho&limit=10')).body.items.find((x) => x.triggerType === 'rule' && x.status === 'completed'), 8000, 'rule activity');
    assert.strictEqual(ex.input.order, rl.order); assert.strictEqual(ex.username, 'admin', 'runs as the user who applied the model');
    // An after-commit action that fails is recorded; the change it followed stays saved.
    const o3 = (await admin.post('/data/tables/rl_order/rows', { values: { item_id: rl.item, qty: 1, price: 1 } })).body.insertId;
    assert.strictEqual((await tr(o3, 'cancel')).status, 200);
    const failed = (await admin.get('/data/rule-runs?table=rl_order&status=failed')).body.items[0];
    assert.ok(failed && failed.rule === 'Cancelled' && /BA_NoSuchThing/.test(failed.detail) && failed.key.id === o3, JSON.stringify(failed));
    assert.strictEqual((await admin.post('/data/query', { table: 'rl_order', filters: [{ column: 'id', value: o3 }] })).body.items[0].status, 'cancelled');
    assert.strictEqual((await dataOp.get('/data/rule-runs')).status, 403);
    // A rule that triggers itself stops at the depth limit and nothing is saved.
    const lp = (await admin.post('/data/tables/rl_loop/rows', { values: { n: 1 } })).body.insertId;
    const loop = await admin.put('/data/tables/rl_loop/rows', { key: lp, values: { n: 2 } });
    assert.strictEqual(loop.status, 409); assert.ok(/levels deep/.test(loop.body.error), loop.text);
    assert.strictEqual((await admin.post('/data/query', { table: 'rl_loop' })).body.items[0].n, 1);
  });
  await test('behaviour: scripts (eagle.data.transition, batch) and applications use transitions; screens get the behaviour', async () => {
    await mk('scripts', { code: 'BS_RuleFlow', name: 'order flow', source:
      "const o = await eagle.data.insert('rl_order', { item_id: input.item, qty: 2, price: 3 });\n" +
      "const s = await eagle.data.transition('rl_order', o.insertId, 'submit', 'by script');\n" +
      "const b = await eagle.data.batch([{ op: 'insert', table: 'rl_order', values: { item_id: input.item, qty: 1, price: 1 } }, { op: 'transition', table: 'rl_order', key: '$0.insertId', transition: 'cancel' }]);\n" +
      "return { id: o.insertId, to: s.to, total: s.row.total, second: b.results[1].to };" });
    await mk('activities', { code: 'BA_RuleFlow', name: 'Order flow', type: 'scripting', script: 'BS_RuleFlow' });
    await deployTest();
    const r = await runExec(admin, 'activity', 'BA_RuleFlow', { item: rl.item });
    assert.strictEqual(r.status, 'completed', r.error);
    assert.deepStrictEqual([r.output.to, r.output.total, r.output.second], ['submitted', 6, 'cancelled']);
    assert.strictEqual((await admin.get('/data/tables/rl_order/history?key=' + r.output.id)).body.items[0].note, 'by script');
    const proj = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    const app = await admin.post('/resources', { kind: 'app', code: 'APP_RULES', name: 'Orders', projectId: proj.id, content: { title: 'Orders', screens: [
      { id: 'orders', type: 'table', table: 'rl_order', title: 'Orders', create: true, edit: true }, { id: 'items', type: 'table', table: 'rl_item', title: 'Items' }] } });
    assert.strictEqual(app.status, 201, app.text);
    const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    const def = (await clerk.get('/apps/APP_RULES')).body;
    const bh = def.screens[0].meta.behaviour;
    assert.deepStrictEqual(bh.formulas, ['total']); assert.strictEqual(bh.states.column, 'status');
    assert.deepStrictEqual(bh.states.transitions.map((x) => x.name + ':' + x.allowed), ['submit:true', 'approve:false', 'ship:true', 'cancel:true']);
    assert.deepStrictEqual(def.screens[1].meta.behaviour.protected, ['stock']);
    const o = await clerk.post('/apps/APP_RULES/data/rl_order', { values: { item_id: rl.item, qty: 4, price: 5 } });
    assert.strictEqual(o.status, 201, o.text);
    const s = await clerk.post('/apps/APP_RULES/data/rl_order/transition', { key: o.body.insertId, transition: 'submit' });
    assert.strictEqual(s.status, 200, s.text);
    const ap = await clerk.post('/apps/APP_RULES/data/rl_order/transition', { key: o.body.insertId, transition: 'approve' });
    assert.strictEqual(ap.status, 403); assert.ok(/packages\.deploy/.test(ap.body.error), ap.text);
    assert.strictEqual((await clerk.post('/apps/APP_RULES/data/rl_item/transition', { key: rl.item, transition: 'submit' })).status, 403, 'items are read-only in the app');
    const h = await clerk.get('/apps/APP_RULES/data/rl_order/history?key=' + o.body.insertId);
    assert.strictEqual(h.status, 200, h.text); assert.deepStrictEqual(h.body.items.map((x) => x.user), ['clerk1']);
    const audit = (await admin.get('/logs/audit?limit=30')).body.items || [];
    assert.ok(audit.some((x) => x.action === 'app.data.transition' && x.username === 'clerk1'), 'transitions are audited');
    // The runtime shows the behaviour: read-only computed, state and ledger-kept columns, transition buttons, history.
    const draft = await admin.post('/data/tables/rl_order/rows', { values: { order_no: 'ORD-UI', item_id: rl.item, qty: 3, price: 7 } });
    assert.strictEqual(draft.status, 201, draft.text);
    const out = await runBrowser('runtime-rules.js', { api: API, adminToken: token, user: 'clerk1', password: 'Clerk#Setup2026', orderId: draft.body.insertId, itemId: rl.item });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? '' : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
    assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
    assert.strictEqual(out.results.length, 4);
    // Rules removed from the model stop being enforced.
    const plain = JSON.parse(JSON.stringify(ruleModel)); delete plain.tables.find((x) => x.name === 'rl_loop').rules;
    assert.strictEqual((await admin.put('/resources/' + rl.dm, { content: plain, baseVersion: 1 })).status, 200);
    const a = await admin.post('/resources/' + rl.dm + '/apply');
    assert.deepStrictEqual(a.body.rules.map((x) => x.change), ['rules removed'], a.text);
    const lp = (await admin.post('/data/query', { table: 'rl_loop' })).body.items[0].id;
    assert.strictEqual((await admin.put('/data/tables/rl_loop/rows', { key: lp, values: { n: 5 } })).status, 200);
  });
  console.log('\nDashboards, maps, 3D scenes and users\' own views');
  const vs = {};
  await test('visuals: scenes and map data layers are checked; scenes are a resource kind of their own', async () => {
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Sites', name: 'Sites', content: { tables: [
      { name: 'vs_site', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'code', type: 'varchar', length: 20, unique: true }, { name: 'name', type: 'varchar', length: 60 },
        { name: 'lat', type: 'decimal', precision: 9, scale: 6 }, { name: 'lng', type: 'decimal', precision: 9, scale: 6 }, { name: 'status', type: 'varchar', length: 20 }, { name: 'temp', type: 'int', nullable: true }] },
      { name: 'vs_secret', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'note', type: 'varchar', length: 60 }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    for (const s of [['OVEN', 'Oven', 31.2304, 121.4737, 'alarm', 85], ['PRESS', 'Press', 31.25, 121.5, 'ok', 35], ['DOCK', 'Dock', 31.21, 121.44, 'ok', null]]) {
      assert.strictEqual((await admin.post('/data/tables/vs_site/rows', { values: { code: s[0], name: s[1], lat: s[2], lng: s[3], status: s[4], temp: s[5] } })).status, 201);
    }
    assert.strictEqual((await admin.post('/data/tables/vs_secret/rows', { values: { note: 'payroll' } })).status, 201);
    const badScene = await admin.post('/resources', { kind: 'scene', code: 'SC_Bad', name: 'bad', content: { objects: [
      { id: 'a', type: 'pyramid' }, { id: 'a', type: 'box', w: -1 }, { id: 'b', type: 'box', bind: { table: 'vs_site' } }, { id: 'c', type: 'box', thresholds: [{ min: 'x' }] }, { id: 'd', type: 'box', color: 'red' }] } });
    assert.strictEqual(badScene.status, 400);
    ['type must be one of box', 'duplicate id a', 'w must be a size above 0', 'a data binding needs a table and a column', 'min must be a number', 'colour must look like']
      .forEach((x) => assert.ok(JSON.stringify(badScene.body).indexOf(x) >= 0, x + ' in ' + badScene.text));
    assert.strictEqual((await admin.post('/resources', { kind: 'scene', code: 'SC_Bad', name: 'bad', content: {} })).status, 400, 'objects are required');
    const scene = await admin.post('/resources', { kind: 'scene', code: 'SC_Plant', name: 'Plant', content: { title: 'Plant', grid: { size: 40, step: 2 }, objects: [
      { id: 'floor', type: 'floor', name: 'Hall', x: 0, z: 0, w: 24, d: 14 },
      { id: 'oven', type: 'box', name: 'Oven', x: -4, z: 0, w: 5, h: 3, d: 4, bind: { table: 'vs_site', column: 'temp', key: { code: 'OVEN' }, unit: '°C' }, thresholds: [{ min: 0, color: '#22a35b' }, { min: 60, color: '#e08a1e' }, { min: 80, color: '#d64545' }] },
      { id: 'tank', type: 'cylinder', name: 'Tank', x: 6, z: 2, w: 3, h: 4, d: 3, color: '#5f8fbf' },
      { id: 'count', type: 'label', text: 'Sites:', x: 0, y: 6, z: -5, bind: { table: 'vs_site', column: 'id', agg: 'count' } }] } });
    assert.strictEqual(scene.status, 201, scene.text);
    const badMap = await admin.post('/resources', { kind: 'map', code: 'MP_Bad', name: 'bad', content: { layers: [], dataLayers: [{ id: 'x', table: 'vs_site', lat: 'lat' }, { id: 'y', table: 'vs_site', lat: 'lat', lng: 'lng', colors: { ok: 'green' }, limit: 99999 }] } });
    assert.strictEqual(badMap.status, 400);
    ['choose the latitude and longitude columns', 'colour of ok', 'limit must be 1-5000'].forEach((x) => assert.ok(badMap.text.indexOf(x) >= 0, x + ' in ' + badMap.text));
    const map = await admin.post('/resources', { kind: 'map', code: 'MP_Sites', name: 'Sites', content: { center: undefined, layers: [], dataLayers: [
      { id: 'sites', name: 'Sites', table: 'vs_site', lat: 'lat', lng: 'lng', label: 'name', colorBy: 'status', colors: { alarm: '#d64545', ok: '#22a35b' }, popup: ['code', 'temp'] }] } });
    assert.strictEqual(map.status, 201, map.text);
    const list = (await admin.get('/resources?kind=scene')).body.items;
    assert.deepStrictEqual(list.map((x) => x.code), ['SC_Plant']);
  });
  await test('visuals: scene and map screens in an application; users\' own views only where the application allows them', async () => {
    const proj = (await admin.get('/projects')).body.items.find((p) => p.code === 'SETUP_DEMO');
    vs.content = { title: 'Plant views', screens: [
      { id: 'sites', type: 'table', table: 'vs_site', title: 'Sites' }, { id: 'map', type: 'map', resource: 'MP_Sites', title: 'Site map' }, { id: 'plant', type: 'scene', resource: 'SC_Plant', title: 'Plant 3D' }], home: 'map' };
    const bad = await admin.post('/resources', { kind: 'app', code: 'APP_VIEWS', name: 'Plant views', projectId: proj.id, content: Object.assign({}, vs.content, { selfService: { enabled: true, permission: 'not a perm!' } }) });
    assert.strictEqual(bad.status, 400); assert.ok(/Self-service permission/.test(bad.text), bad.text);
    const app = await admin.post('/resources', { kind: 'app', code: 'APP_VIEWS', name: 'Plant views', projectId: proj.id, content: vs.content });
    assert.strictEqual(app.status, 201, app.text); vs.app = app.body.id;
    const roleId = (await admin.get('/roles')).body.items.find((x) => x.code === 'setup_clerk').id;
    assert.strictEqual((await admin.post('/users', { username: 'clerk2', displayName: 'Clerk Two', password: 'Second#Desk2026x', roleIds: [roleId], mustChangePassword: false })).status, 201);
    vs.clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
    vs.clerk2 = client((await login('clerk2', 'Second#Desk2026x')).body.token);
    const def = (await vs.clerk.get('/apps/APP_VIEWS')).body;
    assert.deepStrictEqual(def.problems, []);
    const sc = def.screens.find((s) => s.id === 'plant');
    assert.strictEqual(sc.resource.code, 'SC_Plant'); assert.strictEqual(sc.resource.content.objects.length, 4);
    assert.strictEqual(def.screens.find((s) => s.id === 'map').resource.content.dataLayers[0].colorBy, 'status');
    assert.deepStrictEqual(def.selfService, { enabled: false, share: false });
    // What the scene and the map read goes through the application's rights.
    const q = await vs.clerk.post('/apps/APP_VIEWS/query', { table: 'vs_site', aggregates: [{ fn: 'count', column: '*', as: 'value' }] });
    assert.strictEqual(q.status, 200, q.text); assert.strictEqual(Number(q.body.items[0].value), 3);
    assert.strictEqual((await vs.clerk.post('/apps/APP_VIEWS/query', { table: 'vs_secret' })).status, 403);
    assert.strictEqual((await vs.clerk.get('/apps/APP_VIEWS/views')).status, 403, 'self-service is off');
    assert.strictEqual((await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'report', name: 'x', content: { source: { table: 'vs_site' } } })).status, 403);
    const col = await vs.clerk.get('/apps/APP_VIEWS/data/vs_site/columns');
    assert.strictEqual(col.status, 200, col.text); assert.deepStrictEqual(col.body.columns.map((c) => c.name), ['id', 'code', 'name', 'lat', 'lng', 'status', 'temp']);
    assert.strictEqual((await vs.clerk.get('/apps/APP_VIEWS/data/vs_secret/columns')).status, 403);
  });
  await test('visuals: users make, share and change their own views; others only read shared ones; tables stay within the application', async () => {
    const on = await admin.put('/resources/' + vs.app, { content: Object.assign({}, vs.content, { selfService: { enabled: true } }) });
    assert.strictEqual(on.status, 200, on.text);
    assert.deepStrictEqual((await vs.clerk.get('/apps/APP_VIEWS')).body.selfService, { enabled: true, share: false });
    const dash = { title: 'Mine', refreshSec: 30, tiles: [{ id: 't1', type: 'kpi', table: 'vs_site', agg: 'count', span: 1 }, { id: 't2', type: 'chart', table: 'vs_site', agg: 'avg', yField: 'temp', xField: 'status', span: 2 }] };
    const v1 = await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'dashboard', name: 'Mine', content: dash });
    assert.strictEqual(v1.status, 201, v1.text); assert.deepStrictEqual([v1.body.mine, v1.body.shared, v1.body.owner], [true, false, 'clerk1']);
    const secret = await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'report', name: 'Payroll', content: { source: { table: 'vs_secret' } } });
    assert.strictEqual(secret.status, 403); assert.ok(/cannot read vs_secret/.test(secret.text), secret.text);
    const sneaky = await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'dashboard', name: 'Sneaky', content: { tiles: [{ id: 'a', type: 'kpi', table: 'vs_site' }, { id: 'b', type: 'table', table: 'vs_secret' }] } });
    assert.strictEqual(sneaky.status, 403, 'every tile is checked');
    const invalid = await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'dashboard', name: 'Bad', content: { tiles: [{ id: 't', type: 'chart', table: 'vs_site', agg: 'sum' }] } });
    assert.strictEqual(invalid.status, 400); assert.ok(/choose the column to sum/.test(invalid.text) && /choose the column to group by/.test(invalid.text), invalid.text);
    assert.strictEqual((await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'chart', name: 'x', content: {} })).status, 400);
    assert.strictEqual((await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'map', name: '', content: { layers: [] } })).status, 400, 'a name is needed');
    const noShare = await vs.clerk.post('/apps/APP_VIEWS/views', { kind: 'report', name: 'Shared?', shared: true, content: { source: { table: 'vs_site' } } });
    assert.strictEqual(noShare.status, 403); assert.ok(/does not let you share/.test(noShare.text), noShare.text);
    assert.strictEqual((await admin.put('/resources/' + vs.app, { content: Object.assign({}, vs.content, { selfService: { enabled: true, share: true } }) })).status, 200);
    const hot = await vs.clerk2.post('/apps/APP_VIEWS/views', { kind: 'report', name: 'Hot sites', shared: true, content: { title: 'Hot sites', source: { table: 'vs_site', fields: ['code', 'name', 'temp'], filters: [{ column: 'temp', op: 'gte', value: 50 }] } } });
    assert.strictEqual(hot.status, 201, hot.text);
    const priv = await vs.clerk2.post('/apps/APP_VIEWS/views', { kind: 'map', name: 'Private map', content: { layers: [{ id: 'l1', table: 'vs_site', lat: 'lat', lng: 'lng' }] } });
    assert.strictEqual(priv.status, 201, priv.text);
    const seen = (await vs.clerk.get('/apps/APP_VIEWS/views')).body.items;
    assert.deepStrictEqual(seen.map((x) => x.name + ':' + x.mine), ['Hot sites:false', 'Mine:true'], 'own views and views shared with the user');
    assert.strictEqual((await vs.clerk.put('/apps/APP_VIEWS/views/' + hot.body.id, { name: 'Mine now' })).status, 403, 'only the owner changes a view');
    assert.strictEqual((await vs.clerk.delete('/apps/APP_VIEWS/views/' + hot.body.id)).status, 403);
    assert.strictEqual((await vs.clerk.delete('/apps/APP_VIEWS/views/' + priv.body.id)).status, 404, 'a private view of another user is not there');
    assert.strictEqual((await vs.clerk.put('/apps/APP_VIEWS/views/' + v1.body.id, { kind: 'report' })).status, 400, 'the kind stays');
    const ren = await vs.clerk.put('/apps/APP_VIEWS/views/' + v1.body.id, { name: 'Mine (temps)', shared: true });
    assert.strictEqual(ren.status, 200, ren.text); assert.deepStrictEqual([ren.body.name, ren.body.shared, ren.body.content.tiles.length], ['Mine (temps)', true, 2]);
    assert.strictEqual((await vs.clerk.put('/apps/APP_VIEWS/views/' + v1.body.id, { content: { tiles: [{ id: 'z', type: 'table', table: 'vs_secret' }] } })).status, 403);
    // The tiles read through the application, as the runtime does.
    const avg = await vs.clerk.post('/apps/APP_VIEWS/query', { table: 'vs_site', groupBy: ['status'], fields: ['status'], aggregates: [{ fn: 'avg', column: 'temp', as: 'value' }], orderBy: 'status' });
    assert.strictEqual(avg.status, 200, avg.text); assert.deepStrictEqual(avg.body.items.map((r) => r.status + '=' + Number(r.value)), ['alarm=85', 'ok=35']);
    // A user who may not read a shared view's table does not see it.
    const narrow = Object.assign({}, vs.content, { selfService: { enabled: true, share: true }, screens: vs.content.screens.concat([{ id: 'secret', type: 'table', table: 'vs_secret', title: 'Secret', permission: 'database.manage' }]) });
    assert.strictEqual((await admin.put('/resources/' + vs.app, { content: narrow })).status, 200);
    const adm = await admin.post('/apps/APP_VIEWS/views', { kind: 'report', name: 'Admin secret', shared: true, content: { source: { table: 'vs_secret' } } });
    assert.strictEqual(adm.status, 201, adm.text);
    assert.ok((await admin.get('/apps/APP_VIEWS/views')).body.items.some((x) => x.name === 'Hot sites'), 'the administrator sees views shared by clerks');
    assert.ok(!(await vs.clerk.get('/apps/APP_VIEWS/views')).body.items.some((x) => x.name === 'Admin secret'), 'hidden from users who cannot read vs_secret');
    assert.strictEqual((await admin.delete('/apps/APP_VIEWS/views/' + adm.body.id)).status, 200);
    assert.strictEqual((await admin.put('/resources/' + vs.app, { content: Object.assign({}, vs.content, { selfService: { enabled: true, share: true } }) })).status, 200);
    // A permission on self-service keeps it from users without it.
    assert.strictEqual((await admin.put('/resources/' + vs.app, { content: Object.assign({}, vs.content, { selfService: { enabled: true, share: true, permission: 'database.manage' } }) })).status, 200);
    assert.strictEqual((await vs.clerk.get('/apps/APP_VIEWS/views')).status, 403);
    assert.strictEqual((await admin.put('/resources/' + vs.app, { content: Object.assign({}, vs.content, { selfService: { enabled: true, share: true } }) })).status, 200);
    assert.strictEqual((await vs.clerk.delete('/apps/APP_VIEWS/views/' + v1.body.id)).status, 200);
    const audit = (await admin.get('/logs/audit?limit=60')).body.items || [];
    ['app.view.create', 'app.view.update', 'app.view.delete'].forEach((x) => assert.ok(audit.some((e) => e.action === x && e.username === 'clerk1'), x + ' audited'));
  });
  await test('visuals in Chromium: map data layer, 3D scene (values, colours, tap, open, refresh), dashboards and maps made by the user, a shared view', async () => {
    const t = (await login('clerk1', 'Clerk#Setup2026')).body.token;
    const out = await runBrowser('runtime-views.js', { api: API, adminToken: token, userToken: t, user: 'clerk1', password: 'Clerk#Setup2026', app: 'APP_VIEWS' });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? (x.detail ? '\n          ' + String(x.detail).slice(0, 200) : '') : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
    assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
    assert.strictEqual(out.results.length, 6);
    const errs = (out.consoleErrors || []).filter((m) => !/favicon|ServiceWorker|service worker/i.test(m));
    assert.deepStrictEqual(errs, [], 'no errors in the browser console');
  });
  console.log('\nCPS programs: history, alarms, control loops, override, emergency stop');
  {
    const P = {};
    const fixed = { TEMP: 20, LEVEL: 50 };
    const setInputs = async (v) => {
      Object.assign(fixed, v);
      const r = await admin.put('/devices/' + P.dev, { name: 'Oven simulator', type: 'plc', protocol: 'sim', config: { fixed: Object.assign({}, fixed) } });
      assert.strictEqual(r.status, 200, r.text);
    };
    const channel = async (code) => (await admin.get('/devices/' + P.dev)).body.channels.find((c) => c.code === code);
    const control = async () => { const s = (await admin.get('/cps/programs')).body; const p = s.programs.find((x) => x.code === 'CPS_Oven'); return p && p.controls[0]; };
    const heaterIs = (v, st) => waitFor(async () => { const c = await control(); const h = await channel('HEATER'); return c && c.state === st && c.commanded === v && h.value === v ? c : null; }, 15000, 'heater ' + v + ' (' + st + ')');
    const program = {
      history: [{ id: 'h1', channel: 'OVEN-SIM/TEMP', table: 'oven_log', valueColumn: 'temp', timeColumn: 'at', deviceColumn: 'dev', channelColumn: 'ch', everySec: 1, minChange: 0.5 }],
      alarms: [{ id: 'hot', name: 'Oven temperature', channel: 'OVEN-SIM/TEMP', levels: [{ level: 'H', value: 30 }, { level: 'HH', value: 40 }], deadband: 2, delaySec: 1,
        requireAck: true, notify: ['user:admin'], escalation: [{ afterMin: 0.05, to: ['user:alarmop1'] }] }],
      controls: [{ id: 'heat', name: 'Heater', input: 'OVEN-SIM/TEMP', output: 'OVEN-SIM/HEATER', mode: 'below', setpoint: 25, deadband: 2, onValue: 1, offValue: 0, safeValue: 0, minSwitchSec: 1,
        interlocks: [{ channel: 'OVEN-SIM/LEVEL', op: '<', value: 10, message: 'Tank level low' }] }]
    };
    let aop;
    await test('CPS program: validated as a resource, checked against devices and tables, activated only with the right permissions', async () => {
      const d = await admin.post('/devices', { code: 'OVEN-SIM', name: 'Oven simulator', type: 'plc', protocol: 'sim', config: { fixed } });
      assert.strictEqual(d.status, 201, d.text); P.dev = d.body.id;
      for (const c of [{ code: 'TEMP', name: 'Temperature', direction: 'in', unit: 'C', minValue: 0, maxValue: 100 }, { code: 'LEVEL', name: 'Tank level', direction: 'in', unit: '%', minValue: 0, maxValue: 100 },
        { code: 'HEATER', name: 'Heater', direction: 'out', minValue: 0, maxValue: 1 }]) {
        const r = await admin.post('/devices/' + P.dev + '/channels', c);
        assert.strictEqual(r.status, 201, r.text);
      }
      const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Oven', name: 'Oven log', content: { tables: [{ name: 'oven_log', columns: [
        { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'temp', type: 'decimal', precision: 8, scale: 2 }, { name: 'at', type: 'datetime' },
        { name: 'dev', type: 'varchar', length: 64 }, { name: 'ch', type: 'varchar', length: 64 }] }] } });
      assert.strictEqual(dm.status, 201, dm.text);
      assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
      const bad = await admin.post('/resources', { kind: 'cpsconfig', code: 'CPS_Bad', name: 'bad', content: { alarms: [{ id: 'a', name: 'a', channel: 'OVEN-SIM/TEMP', levels: [{ level: 'H', value: 50 }, { level: 'HH', value: 40 }] }] } });
      assert.strictEqual(bad.status, 400, bad.text);
      const chk = (await admin.post('/cps/programs/check', { content: { controls: [Object.assign({}, program.controls[0], { output: 'OVEN-SIM/LEVEL', interlocks: [] })],
        history: [Object.assign({}, program.history[0], { table: 'no_such_table' })] } })).body.errors;
      assert.ok(chk.some((e) => /LEVEL is an input/.test(e)) && chk.some((e) => /no_such_table does not exist/.test(e)), JSON.stringify(chk));
      const r = await admin.post('/resources', { kind: 'cpsconfig', code: 'CPS_Oven', name: 'Oven program', content: program });
      assert.strictEqual(r.status, 201, r.text); P.res = r.body.id;
      const roles = (await admin.get('/roles')).body.items;
      const u = await admin.post('/users', { username: 'alarmop1', displayName: 'Shift operator', password: 'Shift#Watch2026x', roleIds: [roles.find((x) => x.code === 'production_operator').id], mustChangePassword: false });
      assert.strictEqual(u.status, 201, u.text);
      aop = client((await login('alarmop1', 'Shift#Watch2026x')).body.token);
      assert.strictEqual((await aop.post('/cps/programs/activate', { code: 'CPS_Oven' })).status, 403, 'operators cannot activate programs');
      assert.strictEqual((await admin.post('/cps/programs/activate', { code: 'CPS_Nope' })).status, 404);
      const a = await admin.post('/cps/programs/activate', { code: 'CPS_Oven' });
      assert.strictEqual(a.status, 200, a.text); assert.deepStrictEqual([a.body.version, a.body.running], [1, true]);
    });
    await test('control loop switches the heater on below its band, history stores changed values only', async () => {
      await heaterIs(1, 'auto');
      await sleep(2500);
      const rows = (await admin.get('/data/tables/oven_log/rows?limit=50')).body.items;
      assert.strictEqual(rows.length, 1, 'constant value is stored once: ' + JSON.stringify(rows));
      assert.deepStrictEqual([Number(rows[0].temp), rows[0].dev, rows[0].ch], [20, 'OVEN-SIM', 'TEMP']);
      assert.ok(rows[0].at, 'time stored');
      const log = (await admin.get('/cps/control-log?program=CPS_Oven')).body.items;
      assert.ok(log.some((x) => x.action === 'write' && x.value === 1 && x.username === ADMIN.username && x.commandId), JSON.stringify(log.slice(0, 5)));
      const cmd = (await admin.get('/cps/commands')).body.items.find((x) => x.channelCode === 'HEATER');
      assert.ok(cmd && cmd.status === 'verified' && /Control Heater/.test(cmd.reason), JSON.stringify(cmd));
    });
    await test('alarm: delay, raise, worsen to HH, notify, escalate unacknowledged, acknowledge, dead band, clear', async () => {
      await setInputs({ TEMP: 35 });
      const raised = await waitFor(async () => (await admin.get('/cps/alarms?state=open')).body.items.find((x) => x.program === 'CPS_Oven' && x.level === 'H'), 10000, 'H alarm');
      assert.deepStrictEqual([raised.severity, raised.state, raised.requireAck, raised.limit], ['major', 'active', true, 30]);
      await heaterIs(0, 'auto');
      assert.ok(await waitFor(async () => (await admin.get('/messages')).body.items.find((m) => m.title === 'Alarm Oven temperature H' && m.data.alarm === raised.id), 5000, 'admin notified'));
      await setInputs({ TEMP: 45 });
      const hh = await waitFor(async () => (await admin.get('/cps/alarms?state=open')).body.items.find((x) => x.id === raised.id && x.level === 'HH'), 10000, 'HH');
      assert.strictEqual(hh.severity, 'critical');
      assert.strictEqual((await admin.get('/cps/alarms?state=open')).body.items.filter((x) => x.program === 'CPS_Oven').length, 1, 'worsening keeps one alarm');
      const esc = await waitFor(async () => (await aop.get('/messages')).body.items.find((m) => /^Unacknowledged alarm Oven temperature/.test(m.title)), 20000, 'escalated to alarmop1');
      assert.strictEqual(esc.data.step, 1);
      assert.strictEqual((await admin.get('/cps/alarms?state=open')).body.items.find((x) => x.id === raised.id).escalationStep, 1);
      const ack = await aop.post('/cps/alarms/' + raised.id + '/ack', { note: 'Checking the burner' });
      assert.strictEqual(ack.status, 200, ack.text); assert.deepStrictEqual([ack.body.ackedBy, ack.body.ackNote, ack.body.state], ['alarmop1', 'Checking the burner', 'active']);
      assert.strictEqual((await aop.post('/cps/alarms/' + raised.id + '/ack', {})).status, 409);
      await setInputs({ TEMP: 29 });
      await waitFor(async () => (await admin.get('/cps/alarms?state=all&program=CPS_Oven')).body.items.find((x) => x.id === raised.id && x.level === 'H'), 10000, 'eased to H');
      await sleep(1500);
      const still = (await admin.get('/cps/alarms?state=all&program=CPS_Oven')).body.items.find((x) => x.id === raised.id);
      assert.deepStrictEqual([still.state, still.level, still.peak], ['active', 'H', 45], '29 is inside the dead band of H (30-2)');
      await setInputs({ TEMP: 20 });
      const cleared = await waitFor(async () => (await admin.get('/cps/alarms?state=all&program=CPS_Oven')).body.items.find((x) => x.id === raised.id && x.state === 'cleared'), 10000, 'cleared');
      assert.strictEqual(cleared.open, false);
      assert.strictEqual((await admin.get('/cps/alarms?state=open&program=CPS_Oven')).body.items.length, 0);
      const evts = (await admin.get('/cps/events?deviceId=' + P.dev)).body.items;
      assert.ok(evts.some((e) => e.eventType === 'alarm' && /Oven temperature HH/.test(e.message)) && evts.some((e) => e.eventType === 'alarm_cleared'), 'device events kept');
      await heaterIs(1, 'auto');
      const rows = (await admin.get('/data/tables/oven_log/rows?limit=50')).body.items.map((x) => Number(x.temp));
      [35, 45, 29, 20].forEach((v) => assert.ok(rows.indexOf(v) >= 0, v + ' stored: ' + rows));
    });
    await test('a device that lost its output is written again; interlock forces the safe value', async () => {
      const before = (await admin.get('/cps/control-log?program=CPS_Oven')).body.items.filter((x) => x.action === 'write').length;
      await setInputs({ note: 1 }); // reconfiguring restarts the simulated device: its outputs read 0 again
      await waitFor(async () => (await admin.get('/cps/control-log?program=CPS_Oven')).body.items.find((x) => x.action === 'write' && /written again/.test(x.message || '')), 15000, 'output written again');
      await heaterIs(1, 'auto');
      assert.ok((await admin.get('/cps/control-log?program=CPS_Oven')).body.items.filter((x) => x.action === 'write').length > before);
      await setInputs({ LEVEL: 5 });
      const c = await heaterIs(0, 'interlocked');
      assert.strictEqual(c.message, 'Tank level low');
      await setInputs({ LEVEL: 50 });
      await heaterIs(1, 'auto');
    });
    await test('manual override needs devices.command, a reason and a value within limits; it is logged and released', async () => {
      assert.strictEqual((await aop.post('/cps/controls/CPS_Oven/heat/override', { value: 0, reason: 'x' })).status, 403);
      assert.strictEqual((await admin.post('/cps/controls/CPS_Oven/heat/override', { value: 0 })).status, 400);
      assert.strictEqual((await admin.post('/cps/controls/CPS_Oven/heat/override', { value: 5, reason: 'too much' })).status, 409);
      assert.strictEqual((await admin.post('/cps/controls/CPS_Oven/nope/override', { value: 0, reason: 'x' })).status, 404);
      const o = await admin.post('/cps/controls/CPS_Oven/heat/override', { value: 0, minutes: 5, reason: 'Cleaning the oven' });
      assert.strictEqual(o.status, 200, o.text); assert.strictEqual(o.body.override.by, ADMIN.username);
      const c = await heaterIs(0, 'manual');
      assert.ok(/Cleaning the oven/.test(c.message));
      const r = await admin.post('/cps/controls/CPS_Oven/heat/release', {});
      assert.strictEqual(r.status, 200, r.text);
      await heaterIs(1, 'auto');
      assert.strictEqual((await admin.post('/cps/controls/CPS_Oven/heat/release', {})).status, 409);
      const log = (await admin.get('/cps/control-log?program=CPS_Oven&control=heat')).body.items;
      assert.ok(log.some((x) => x.action === 'override' && /Cleaning the oven/.test(x.message) && x.username === ADMIN.username) && log.some((x) => x.action === 'release'));
    });
    await test('emergency stop drives every loop to its safe value until reset; deactivating leaves outputs safe', async () => {
      assert.strictEqual((await aop.post('/cps/estop', { reason: 'x' })).status, 403);
      const s = await admin.post('/cps/estop', { reason: 'Smoke in hall 2' });
      assert.strictEqual(s.status, 200, s.text); assert.strictEqual(s.body.estop.by, ADMIN.username);
      const c = await heaterIs(0, 'stopped');
      assert.ok(/Smoke in hall 2/.test(c.message));
      assert.ok((await admin.get('/cps/programs')).body.estop);
      await sleep(1500);
      assert.strictEqual((await control()).commanded, 0, 'stays stopped');
      assert.strictEqual((await admin.post('/cps/estop/reset', {})).status, 200);
      await heaterIs(1, 'auto');
      assert.strictEqual((await admin.post('/cps/estop/reset', {})).status, 409);
      const audit = ((await admin.get('/logs/audit?limit=200')).body.items || []).map((x) => x.action);
      ['cps.program.activate', 'cps.alarm.acknowledge', 'cps.control.override', 'cps.estop', 'cps.estop.reset'].forEach((a) => assert.ok(audit.indexOf(a) >= 0, a + ' audited'));
      const d = await admin.post('/cps/programs/CPS_Oven/deactivate', {});
      assert.strictEqual(d.status, 200, d.text);
      await waitFor(async () => (await channel('HEATER')).value === 0, 10000, 'heater safe after stop');
      const st = (await admin.get('/cps/programs')).body;
      assert.ok(!st.programs.some((p) => p.code === 'CPS_Oven') && st.items.find((x) => x.code === 'CPS_Oven').active === false);
      assert.strictEqual((await admin.post('/cps/programs/CPS_Oven/deactivate', {})).status, 409);
      await setInputs({ TEMP: 21 });
      await sleep(1500);
      assert.strictEqual((await channel('HEATER')).value, 0, 'a stopped program writes nothing');
    });
    await test('plant screens in the App Runtime: alarms to acknowledge and control loops, shown only to users who may see devices', async () => {
      assert.strictEqual((await admin.post('/cps/programs/activate', { code: 'CPS_Oven' })).status, 200);
      await setInputs({ TEMP: 35 });
      await waitFor(async () => (await admin.get('/cps/alarms?state=open&program=CPS_Oven')).body.items.find((x) => x.level === 'H' && x.state === 'active'), 10000, 'H alarm');
      const bad = await admin.post('/resources', { kind: 'app', code: 'APP_PLANT', name: 'Oven', content: { title: 'Oven', screens: [{ id: 'al', type: 'alarms', program: 'bad code!' }] } });
      assert.strictEqual(bad.status, 400, bad.text);
      const app = await admin.post('/resources', { kind: 'app', code: 'APP_PLANT', name: 'Oven', content: { title: 'Oven', home: 'al', screens: [
        { id: 'al', type: 'alarms', program: 'CPS_Oven', title: 'Oven alarms' }, { id: 'ctl', type: 'controls', program: 'CPS_Oven', title: 'Oven control' }, { id: 'msg', type: 'messages', title: 'Messages' }] } });
      assert.strictEqual(app.status, 201, app.text);
      assert.deepStrictEqual((await aop.get('/apps/APP_PLANT')).body.screens.map((s) => s.id), ['al', 'ctl', 'msg']);
      const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
      assert.deepStrictEqual((await clerk.get('/apps/APP_PLANT')).body.screens.map((s) => s.id), ['msg'], 'no devices.view: no plant screens');
      const out = await runBrowser('runtime-plant.js', { api: API, adminToken: token, user: 'alarmop1', password: 'Shift#Watch2026x', app: 'APP_PLANT' });
      assert.ok(!out.fatal, out.fatal);
      out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? (x.detail ? '\n          ' + String(x.detail).slice(0, 200) : '') : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
      assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
      assert.strictEqual(out.results.length, 4);
      const errs = (out.consoleErrors || []).filter((m) => !/favicon|ServiceWorker|service worker/i.test(m));
      assert.deepStrictEqual(errs, [], 'no errors in the browser console');
      await setInputs({ TEMP: 20 });
      assert.strictEqual((await admin.post('/cps/programs/CPS_Oven/deactivate', {})).status, 200);
    });
  }

  console.log('\nPrediction models: local Python, registry, versions, deployment, activities, plugins');
  {
    // pressure = 2*temp + 0.5*speed + 10 (+ small noise); quality is "fail" when pressure is above 120.
    const rows = [];
    for (let i = 0; i < 120; i++) {
      const temp = 10 + (i * 7) % 40; const speed = 20 + (i * 13) % 120;
      const pressure = 2 * temp + 0.5 * speed + 10 + (((i * 37) % 11) - 5) / 50;
      rows.push({ temp, speed, pressure: Math.round(pressure * 100) / 100, quality: pressure > 120 ? 'fail' : 'pass' });
    }
    const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, (what || 'value') + ' ' + a + ' should be near ' + b);
    let op;
    await test('model registry: validation, local Python, training versions evaluated on held-out rows', async () => {
      const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Press', name: 'Press data', content: { tables: [{ name: 'press_run', columns: [
        { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'temp', type: 'decimal', precision: 8, scale: 2, nullable: true },
        { name: 'speed', type: 'decimal', precision: 8, scale: 2 }, { name: 'pressure', type: 'decimal', precision: 10, scale: 2 }, { name: 'quality', type: 'varchar', length: 10 }] }] } });
      assert.strictEqual(dm.status, 201, dm.text);
      assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
      // One after another: the rows get the same ids every run, so the models hold out the same rows (seeded split).
      for (const v of rows) { const x = await admin.post('/data/tables/press_run/rows', { values: v }); assert.strictEqual(x.status, 201, x.text); }
      for (const s of [30, 60, 90]) assert.strictEqual((await admin.post('/data/tables/press_run/rows', { values: { temp: null, speed: s, pressure: 50, quality: 'pass' } })).status, 201);

      const rt = (await admin.get('/models/runtime')).body;
      assert.ok(rt.found && /^3\./.test(rt.version), 'Python found: ' + JSON.stringify(rt));
      assert.deepStrictEqual(rt.algorithms, ['linear', 'logistic', 'regtree', 'tree', 'zscore']);
      const spec = { table: 'press_run', features: ['temp', 'speed'], target: 'pressure' };
      assert.strictEqual((await admin.post('/models', { code: 'M_Press', name: 'x', algorithm: 'linear', spec: { table: 'press_run', features: ['temp'] } })).status, 400, 'target needed');
      assert.strictEqual((await admin.post('/models', { code: 'M_Press', name: 'x', algorithm: 'linear', spec: { table: 'press_run', features: ['temp', 'nope'], target: 'pressure' } })).status, 400, 'unknown column');
      assert.strictEqual((await admin.post('/models', { code: 'M_Press', name: 'x', algorithm: 'deepnet', spec })).status, 400, 'unknown algorithm');
      const c = await admin.post('/models', { code: 'M_Press', name: 'Press pressure', description: 'Pressure from temperature and speed', algorithm: 'linear', spec });
      assert.strictEqual(c.status, 201, c.text);
      assert.strictEqual((await admin.post('/models', { code: 'M_Press', name: 'again', algorithm: 'linear', spec })).status, 409);

      const v1 = await admin.post('/models/M_Press/train', {});
      assert.strictEqual(v1.status, 200, v1.text);
      assert.strictEqual(v1.body.status, 'trained', v1.body.error);
      assert.strictEqual(v1.body.version, 1);
      assert.strictEqual(v1.body.trainRows + v1.body.testRows, 120); assert.strictEqual(v1.body.testRows, 24); assert.strictEqual(v1.body.skippedRows, 3);
      assert.strictEqual(v1.body.metrics.task, 'regression'); assert.strictEqual(v1.body.metrics.on, 'held-out rows');
      assert.ok(v1.body.metrics.r2 > 0.999 && v1.body.metrics.mae < 0.2, JSON.stringify(v1.body.metrics));
      assert.strictEqual((await admin.post('/models/M_Press/predict', { row: { temp: 20, speed: 100 } })).status, 409, 'nothing deployed yet');
      assert.strictEqual((await admin.post('/models/M_Press/versions/1/deploy')).status, 200);
      const p = await admin.post('/models/M_Press/predict', { row: { temp: 20, speed: 100 } });
      assert.strictEqual(p.status, 200, p.text); assert.strictEqual(p.body.version, 1);
      near(p.body.prediction, 100, 0.3, 'pressure');
      const many = await admin.post('/models/M_Press/predict', { rows: [{ temp: 30, speed: 40 }, { temp: 'x', speed: 1 }, { speed: 5 }] });
      near(many.body.predictions[0], 90, 0.3); assert.strictEqual(many.body.predictions[1], null); assert.strictEqual(many.body.predictions[2], null);

      const v2 = await admin.post('/models/M_Press/train?wait=0', {});
      assert.strictEqual(v2.status, 202, v2.text); assert.strictEqual(v2.body.status, 'training');
      assert.strictEqual((await admin.post('/models/M_Press/versions/2/deploy')).status, 409, 'not trained yet');
      await waitFor(async () => (await admin.get('/models/M_Press/versions')).body.items[0].status === 'trained', 30000, 'v2 trained');
      const m = (await admin.get('/models/M_Press')).body;
      assert.deepStrictEqual(m.versions.map((x) => x.version), [2, 1]);
      assert.strictEqual(m.deployedVersion, 1, 'v1 serves until v2 is deployed');
      assert.strictEqual(m.predictCount, 4);
      const ev = await admin.post('/models/M_Press/versions/2/evaluate', { filters: [{ column: 'temp', op: 'gte', value: 30 }] });
      assert.strictEqual(ev.status, 200, ev.text); assert.ok(ev.body.rows > 10 && ev.body.rows < 120, 'filtered rows ' + ev.body.rows);
      assert.ok(ev.body.metrics.r2 > 0.99, JSON.stringify(ev.body.metrics));

      const q = await admin.post('/models', { code: 'M_Quality', name: 'Press quality', algorithm: 'logistic', spec: { table: 'press_run', features: ['temp', 'speed'], target: 'quality', params: { iterations: 400 } } });
      assert.strictEqual(q.status, 201, q.text);
      const qv = (await admin.post('/models/M_Quality/train', {})).body;
      assert.strictEqual(qv.status, 'trained', qv.error); assert.strictEqual(qv.metrics.task, 'classification');
      assert.ok(qv.metrics.accuracy >= 0.9, JSON.stringify(qv.metrics));
      await admin.post('/models/M_Quality/versions/1/deploy');
      const qp = (await admin.post('/models/M_Quality/predict', { rows: [{ temp: 45, speed: 130 }, { temp: 12, speed: 25 }] })).body.predictions;
      assert.deepStrictEqual(qp.map((x) => x.label), ['fail', 'pass'], JSON.stringify(qp));
      assert.ok(qp.every((x) => x.probability > 0.5 && x.probability <= 1), 'probability of the predicted label');
      assert.ok(qp[0].scores.fail > 0.5 && qp[1].scores.pass > 0.5 && Math.abs(qp[0].scores.fail + qp[0].scores.pass - 1) < 1e-6, JSON.stringify(qp));

      const z = await admin.post('/models', { code: 'M_Odd', name: 'Odd runs', algorithm: 'zscore', spec: { table: 'press_run', features: ['temp', 'speed', 'pressure'], params: { threshold: 3 } } });
      assert.strictEqual(z.status, 201, z.text);
      assert.strictEqual((await admin.post('/models/M_Odd/train', {})).body.status, 'trained');
      await admin.post('/models/M_Odd/versions/1/deploy');
      const zp = (await admin.post('/models/M_Odd/predict', { rows: [{ temp: 30, speed: 80, pressure: 110 }, { temp: 30, speed: 80, pressure: 900 }] })).body.predictions;
      assert.deepStrictEqual(zp.map((x) => x.anomaly), [false, true], JSON.stringify(zp));
    });
    await test('model registry: decision trees explain each prediction; labelled anomalies measure detection', async () => {
      const t = await admin.post('/models', { code: 'M_QualityTree', name: 'Quality tree', algorithm: 'tree', spec: { table: 'press_run', features: ['temp', 'speed'], target: 'quality', params: { maxDepth: 4, minLeaf: 2 } } });
      assert.strictEqual(t.status, 201, t.text);
      const tv = (await admin.post('/models/M_QualityTree/train', {})).body;
      assert.strictEqual(tv.status, 'trained', tv.error); assert.strictEqual(tv.metrics.task, 'classification');
      assert.ok(tv.metrics.accuracy >= 0.85, JSON.stringify(tv.metrics));
      const imp = tv.metrics.importance;
      assert.ok(imp && Math.abs(imp.temp + imp.speed - 1) < 1e-3 && imp.temp > 0, 'importance sums to 1: ' + JSON.stringify(imp));
      assert.ok(tv.metrics.leaves >= 2 && tv.metrics.leaves <= 16, 'depth 4 gives at most 16 leaves: ' + tv.metrics.leaves);
      await admin.post('/models/M_QualityTree/versions/1/deploy');
      const tp = (await admin.post('/models/M_QualityTree/predict', { rows: [{ temp: 45, speed: 130 }, { temp: 12, speed: 25 }] })).body.predictions;
      assert.deepStrictEqual(tp.map((x) => x.label), ['fail', 'pass'], JSON.stringify(tp));
      tp.forEach((x) => { assert.ok(/(temp|speed) (<=|>) /.test(x.rule), 'readable rule: ' + x.rule); assert.ok(x.support >= 2 && x.probability > 0.5, JSON.stringify(x)); });
      assert.strictEqual((await admin.post('/models', { code: 'M_TreeBad', name: 'x', algorithm: 'tree', spec: { table: 'press_run', features: ['temp'] } })).status, 400, 'a tree needs a target');

      const r = await admin.post('/models', { code: 'M_PressTree', name: 'Pressure tree', algorithm: 'regtree', spec: { table: 'press_run', features: ['temp', 'speed'], target: 'pressure', params: { maxDepth: 6, minLeaf: 2 } } });
      assert.strictEqual(r.status, 201, r.text);
      const rv = (await admin.post('/models/M_PressTree/train', {})).body;
      assert.strictEqual(rv.status, 'trained', rv.error); assert.strictEqual(rv.metrics.task, 'regression');
      assert.ok(rv.metrics.r2 > 0.7, JSON.stringify(rv.metrics)); // steps of a tree on ~100 rows of a linear relation; large-data accuracy is measured separately
      await admin.post('/models/M_PressTree/versions/1/deploy');
      const rp = (await admin.post('/models/M_PressTree/predict', { row: { temp: 20, speed: 100 } })).body.prediction;
      assert.ok(typeof rp.value === 'number' && Math.abs(rp.value - 100) < 20 && rp.rule.length > 0, JSON.stringify(rp));

      // Sensor readings around 50 with a few labelled faults far away: precision and recall of the z-score model.
      const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Sensor', name: 'Sensor faults', content: { tables: [{ name: 'sensor_read', columns: [
        { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'level', type: 'decimal', precision: 8, scale: 2 }, { name: 'fault', type: 'int' }] }] } });
      assert.strictEqual(dm.status, 201, dm.text);
      assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
      const sv = [];
      for (let i = 0; i < 150; i++) sv.push({ level: 50 + (((i * 37) % 21) - 10) / 4, fault: 0 });
      [10, 40, 70, 100, 130].forEach((i) => { sv[i] = { level: i % 20 === 10 ? 95 : 5, fault: 1 }; });
      for (let i = 0; i < sv.length; i += 25) (await Promise.all(sv.slice(i, i + 25).map((v) => admin.post('/data/tables/sensor_read/rows', { values: v })))).forEach((x) => assert.strictEqual(x.status, 201, x.text));
      const z = await admin.post('/models', { code: 'M_SensorZ', name: 'Sensor faults', algorithm: 'zscore', spec: { table: 'sensor_read', features: ['level'], target: 'fault', testShare: 0, params: { threshold: 3 } } });
      assert.strictEqual(z.status, 201, z.text);
      const zv = (await admin.post('/models/M_SensorZ/train', {})).body;
      assert.strictEqual(zv.status, 'trained', zv.error);
      assert.strictEqual(zv.metrics.labelled, 5); assert.strictEqual(zv.metrics.anomalies, 5);
      assert.strictEqual(zv.metrics.precision, 1); assert.strictEqual(zv.metrics.recall, 1);
      const zn = (await admin.post('/models/M_Odd/versions/1/evaluate', {})).body.metrics;
      assert.strictEqual(zn.precision, undefined, 'no label column: no precision');
    });
    await test('model predictions: permissions, the model.predict activity, audit trail', async () => {
      op = client((await login('alarmop1', 'Shift#Watch2026x')).body.token);
      const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
      assert.strictEqual((await clerk.post('/models/M_Press/predict', { row: { temp: 1, speed: 1 } })).status, 403, 'no models.run');
      assert.strictEqual((await op.post('/models', { code: 'M_Op', name: 'x', algorithm: 'linear', spec: { table: 'press_run', features: ['temp'], target: 'pressure' } })).status, 403, 'no models.manage');
      assert.strictEqual((await op.post('/models/M_Press/train', {})).status, 403);
      assert.strictEqual((await op.post('/models/M_Press/predict', { row: { temp: 10, speed: 20 } })).status, 200, 'operators may use deployed models');
      const act = await admin.post('/activities', { code: 'BA_PredictPressure', name: 'Predict pressure', type: 'simple', handler: 'model.predict', projectId: ids.testProject,
        config: { model: 'M_Press' }, inputArgs: [{ name: 'row', type: 'object', required: true }] });
      assert.strictEqual(act.status, 201, act.text);
      await admin.post('/projects/' + ids.testProject + '/deploy');
      const e = await runExec(op, 'activity', 'BA_PredictPressure', { row: { temp: 10, speed: 20 } });
      assert.strictEqual(e.status, 'completed', e.error);
      assert.strictEqual(e.output.model, 'M_Press'); assert.strictEqual(e.output.version, 1);
      near(e.output.prediction, 40, 0.3, 'activity prediction');
      const bad = await runExec(admin, 'activity', 'BA_PredictPressure', { row: { temp: 10, speed: 20 }, model: 'M_None' });
      assert.strictEqual(bad.status, 'failed'); assert.ok(/M_None not found/.test(bad.error), bad.error);
      assert.strictEqual((await admin.post('/models/M_Press/versions/2/deploy')).status, 200);
      const e2 = await runExec(op, 'activity', 'BA_PredictPressure', { row: { temp: 10, speed: 20 } });
      assert.strictEqual(e2.output.version, 2, 'the newly deployed version answers');
      const au = ((await admin.get('/logs/audit?limit=200')).body.items || []).map((x) => x.action);
      ['model.create', 'model.train', 'model.deploy'].forEach((a) => assert.ok(au.indexOf(a) >= 0, a + ' audited'));
    });
    await test('model plugins: installed offline with a bundled library, trained, deployed and removed', async () => {
      const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
      const files = [
        { path: 'plugin.json', data: b64(JSON.stringify({ name: 'medianreg', version: '1.0.0', task: 'regression', entry: 'model.py', libs: ['lib'], description: 'Median of the target' })) },
        { path: 'model.py', data: b64('import tinystats\n\ndef train(rows, features, target, params):\n    print("noise on stdout must not break the worker")\n    return {"center": tinystats.median([float(r[target]) for r in rows]), "lib": tinystats.NAME}\n\ndef predict(artifact, rows, features):\n    return [artifact["center"] for _ in rows]\n') },
        { path: 'lib/tinystats/__init__.py', data: b64('NAME = "tinystats 0.1"\n\ndef median(xs):\n    s = sorted(xs)\n    n = len(s)\n    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2.0\n') }
      ];
      assert.strictEqual((await op.post('/models-plugins', { name: 'medianreg', files })).status, 403);
      assert.strictEqual((await admin.post('/models-plugins', { name: 'medianreg', files: files.concat([{ path: '../escape.py', data: b64('x') }]) })).status, 400, 'path traversal');
      assert.strictEqual((await admin.post('/models-plugins', { name: 'medianreg', files: files.slice(1) })).status, 400, 'plugin.json required');
      const ins = await admin.post('/models-plugins', { name: 'medianreg', files });
      assert.strictEqual(ins.status, 201, ins.text); assert.strictEqual(ins.body.task, 'regression');
      assert.ok((await admin.get('/models-plugins')).body.items.some((p) => p.name === 'medianreg' && p.version === '1.0.0'));
      const c = await admin.post('/models', { code: 'M_Median', name: 'Median pressure', algorithm: 'plugin:medianreg', spec: { table: 'press_run', features: ['temp', 'speed'], target: 'pressure', testShare: 0 } });
      assert.strictEqual(c.status, 201, c.text);
      const v = (await admin.post('/models/M_Median/train', {})).body;
      assert.strictEqual(v.status, 'trained', v.error); assert.strictEqual(v.testRows, 0); assert.strictEqual(v.metrics.on, 'training rows (too few rows to hold some out)');
      const sorted = rows.map((r) => r.pressure).sort((a, b) => a - b);
      const median = (sorted[59] + sorted[60]) / 2;
      await admin.post('/models/M_Median/versions/1/deploy');
      const p = (await admin.post('/models/M_Median/predict', { row: { temp: 1, speed: 2 } })).body;
      near(p.prediction, median, 0.001, 'median');
      assert.strictEqual((await admin.delete('/models-plugins/medianreg')).status, 200);
      assert.strictEqual((await admin.post('/models/M_Median/predict', { row: { temp: 1, speed: 2 } })).status, 400, 'removed plugin no longer runs');
      assert.strictEqual((await admin.delete('/models/M_Median')).status, 200);
      assert.strictEqual((await admin.get('/models/M_Median')).status, 404);
    });
    await test('applications: prediction screens, and query activities answered on the device while offline', async () => {
      const mgr = (await admin.get('/roles')).body.items.find((x) => x.code === 'manager');
      assert.strictEqual((await admin.post('/users', { username: 'planner1', displayName: 'Planner', password: 'Plan#Ahead2026x', roleIds: [mgr.id], mustChangePassword: false })).status, 201);
      const act = await admin.post('/activities', { code: 'BA_PressCount', name: 'Count press runs', type: 'simple', handler: 'data.query', projectId: ids.testProject,
        config: { table: 'press_run', aggregates: [{ fn: 'count', column: '*', as: 'runs' }] } });
      assert.strictEqual(act.status, 201, act.text);
      await admin.post('/projects/' + ids.testProject + '/deploy');
      const bad = await admin.post('/resources', { kind: 'app', code: 'APP_PREDICT', name: 'x', content: { title: 'x', screens: [{ id: 'pr', type: 'predict' }] } });
      assert.strictEqual(bad.status, 400, bad.text); assert.ok(/choose a prediction model/.test(bad.text), bad.text);
      const app = await admin.post('/resources', { kind: 'app', code: 'APP_PREDICT', name: 'Press planning', content: { title: 'Press planning', home: 'pr', screens: [
        { id: 'pr', type: 'predict', model: 'M_Press', title: 'Pressure check' }, { id: 'runs', type: 'table', table: 'press_run', title: 'Press runs' },
        { id: 'cnt', type: 'activity', activity: 'BA_PressCount', title: 'Run count' }],
        offline: { enabled: true, tables: [{ table: 'press_run' }], activities: ['BA_PressCount'] } } });
      assert.strictEqual(app.status, 201, app.text);
      const planner = client((await login('planner1', 'Plan#Ahead2026x')).body.token);
      const def = (await planner.get('/apps/APP_PREDICT')).body;
      assert.deepStrictEqual(def.problems, []);
      const pr = def.screens.find((s) => s.id === 'pr');
      assert.deepStrictEqual([pr.modelMeta.features.map((f) => f.name), pr.modelMeta.target, pr.modelMeta.version, pr.modelMeta.task], [['temp', 'speed'], 'pressure', 2, 'regression'], JSON.stringify(pr.modelMeta));
      assert.deepStrictEqual(def.menu.map((g) => g.label), ['Predictions', 'Data', 'Actions']);
      const clerk = client((await login('clerk1', 'Clerk#Setup2026')).body.token);
      assert.ok(!(await clerk.get('/apps/APP_PREDICT')).body.screens.some((s) => s.id === 'pr'), 'no models.run: no prediction screen');
      const snap = (await planner.get('/apps/APP_PREDICT/sync/snapshot?deviceId=dev-plan-0001&platform=web&runtimeVersion=2.0.0')).body;
      assert.ok(snap && Array.isArray(snap.activities) && snap.activities.length === 1, 'snapshot ' + JSON.stringify(snap).slice(0, 300));
      assert.deepStrictEqual(snap.activities[0].local, { handler: 'data.query', config: { table: 'press_run', aggregates: [{ fn: 'count', column: '*', as: 'runs' }] }, locked: false });
      const out = await runBrowser('runtime-predict.js', { api: API, adminToken: token, user: 'planner1', password: 'Plan#Ahead2026x', app: 'APP_PREDICT', rows: 123 });
      assert.ok(!out.fatal, out.fatal);
      out.results.forEach((x) => console.log('        ' + (x.ok ? 'ok   ' : 'FAIL ') + x.name + ' (' + (x.ms || 0) + ' ms)' + (x.ok ? (x.detail ? '\n          ' + String(x.detail).slice(0, 200) : '') : '\n          ' + x.error + '\n          screen: ' + String(x.screen).replace(/\s+/g, ' '))));
      assert.deepStrictEqual(out.results.filter((x) => !x.ok).map((x) => x.name), []);
      assert.strictEqual(out.results.length, 4);
      const errs = (out.consoleErrors || []).filter((m) => !/favicon|ServiceWorker|service worker|ERR_INTERNET_DISCONNECTED|Failed to fetch/i.test(m));
      assert.deepStrictEqual(errs, [], 'no errors in the browser console');
    });
  }
  console.log('\nLogs, monitoring, settings, backup, WebSocket');
  await test('logs, audit trail, summary and CSV export', async () => {
    const sys = await admin.get('/logs/system?range=today&limit=20');
    assert.ok(sys.body.total > 0);
    const errs = await admin.get('/logs/errors?range=today');
    assert.strictEqual(errs.status, 200);
    const ex = await admin.get('/logs/execution?range=today&q=WF_QualityCheck');
    assert.ok(ex.body.total > 0);
    const au = await admin.get('/logs/audit?range=today&q=auth.login');
    assert.ok(au.body.items.length > 0);
    const sum = await admin.get('/logs/summary');
    assert.ok(sum.body.logins >= 3); assert.ok(sum.body.violations >= 3); assert.ok(sum.body.changes > 0);
    const csv = await admin.get('/logs/export?kind=audit&range=today');
    assert.ok(/^﻿id,ts,username/.test(csv.text));
    assert.strictEqual((await admin.post('/logs/clear', {})).status, 400);
  });
  await test('monitoring and services', async () => {
    const m = await admin.get('/monitoring');
    assert.strictEqual(m.status, 200); assert.ok(m.body.devices.total >= 4); assert.ok(m.body.resources.memory > 0);
    const s = await admin.get('/services');
    assert.strictEqual(s.body.services.length, 6); assert.ok(s.body.stats.transactions > 0);
    const routes = await admin.get('/services/api/routes');
    assert.ok(routes.body.items.length > 50);
    const tables = await admin.get('/services/data/tables');
    assert.ok(tables.body.items.some((t) => t.name === 'executions'));
  });
  await test('settings validation, runtime check and database test', async () => {
    const cur = (await admin.get('/settings')).body.config;
    const bad = await admin.put('/settings', { general: Object.assign({}, cur.general, { apiPort: cur.general.consolePort }) });
    assert.strictEqual(bad.status, 400);
    const ok = await admin.put('/settings', { general: Object.assign({}, cur.general, { logLevel: 'debug' }) });
    assert.strictEqual(ok.status, 200); assert.strictEqual(ok.body.restartRequired, false);
    await admin.put('/settings', { general: Object.assign({}, cur.general, { logLevel: 'info' }) });
    const rt = await admin.get('/settings/runtime?refresh=1');
    assert.ok(rt.body.items.find((i) => i.id === 'python').ok, 'python detected');
    const t = await admin.post('/settings/database/test', {});
    assert.strictEqual(t.body.ok, true);
    const exp = await admin.get('/settings/export');
    assert.ok(!/dbPassword|masterKey/.test(exp.text), 'secrets are not exported');
  });
  await test('database backup with mysqldump', async () => {
    const b = await admin.post('/backups');
    assert.strictEqual(b.status, 201, b.text); assert.strictEqual(b.body.status, 'completed'); assert.ok(b.body.sizeBytes > 1000);
    const list = await admin.get('/backups');
    assert.ok(list.body.items[0].available);
  });
  await test('WebSocket delivers live execution updates to authenticated clients', async () => {
    const denied = await new Promise((resolve) => { const w = new WebSocket('ws://127.0.0.1:' + WS); w.on('error', () => resolve(true)); w.on('open', () => resolve(false)); });
    assert.ok(denied, 'unauthenticated socket refused');
    const ws = new WebSocket('ws://127.0.0.1:' + WS + '/?token=' + token);
    const got = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no execution message')), 8000);
      ws.on('message', (m) => { const x = JSON.parse(m); if (x.topic === 'execution' && x.data.status === 'completed') { clearTimeout(t); resolve(x); } });
    });
    await new Promise((r) => ws.on('open', r));
    await admin.post('/executions', { type: 'activity', target: 'BA_SetValve', input: { value: 3 } });
    await got;
    ws.close();
  });

  console.log('\nAdministration');
  let ent; const org = {};
  {
    const opRole = (await admin.get('/roles')).body.items.find((x) => x.code === 'production_operator');
    await admin.post('/users', { username: 'operator3', displayName: 'Operator Three', password: 'Operator#2026z', roleIds: [opRole.id], mustChangePassword: false });
    op = client((await login('operator3', 'Operator#2026z')).body.token);
  }
  await test('enterprise registration: create, validate, enable/disable, audit', async () => {
    assert.strictEqual((await admin.post('/enterprises', { code: 'bad code!', name: 'x' })).status, 400);
    const e = await admin.post('/enterprises', { code: 'EAGLE', name: 'Eagle Manufacturing', type: 'manufacturing', registeredOn: '2026-01-15', licenseFrom: '2026-01-01', licenseTo: '2027-12-31', userCapacity: 200, email: 'it@example.com' });
    assert.strictEqual(e.status, 201, e.text); ent = e.body;
    assert.strictEqual((await admin.post('/enterprises', { code: 'EAGLE', name: 'dup' })).status, 409);
    assert.strictEqual((await admin.post('/enterprises', { code: 'E2', name: 'bad mail', email: 'nope' })).status, 400);
    assert.strictEqual((await admin.post('/enterprises/' + ent.id + '/disable')).status, 200);
    let d = (await admin.get('/enterprises/' + ent.id)).body;
    assert.strictEqual(d.status, 'disabled'); assert.strictEqual(d.registeredOn, '2026-01-15', 'DATE survives the round trip');
    await admin.post('/enterprises/' + ent.id + '/enable');
    d = (await admin.get('/enterprises/' + ent.id)).body;
    assert.deepStrictEqual(d.history.map((h) => h.action).slice(0, 3), ['enterprise.enable', 'enterprise.disable', 'enterprise.create']);
    assert.strictEqual((await op.get('/enterprises')).status, 403, 'operator cannot see enterprises');
  });
  await test('organization unit types: companies, business units, branches, locations, warehouses and projects (ADM-001.1)', async () => {
    const top = await admin.post('/org-units', { enterpriseId: ent.id, code: 'GRP_CO', name: 'Group company', type: 'company' });
    assert.strictEqual(top.status, 201, top.text);
    let parent = top.body.id;
    for (const t of ['business_unit', 'branch', 'location', 'warehouse', 'project']) {
      const u = await admin.post('/org-units', { enterpriseId: ent.id, code: 'T_' + t.toUpperCase(), name: 'Unit ' + t, type: t, parentId: parent });
      assert.strictEqual(u.status, 201, t + ': ' + u.text); parent = u.body.id;
    }
    assert.strictEqual((await admin.post('/org-units', { enterpriseId: ent.id, code: 'T_BAD', name: 'Bad', type: 'galaxy' })).status, 400);
    const units = (await admin.get('/enterprises/' + ent.id + '/org')).body.units || [];
    assert.ok(['company', 'business_unit', 'branch', 'location', 'warehouse', 'project'].every((t) => units.some((u) => u.type === t)), JSON.stringify(units.map((u) => u.type)));
    for (const code of ['T_PROJECT', 'T_WAREHOUSE', 'T_LOCATION', 'T_BRANCH', 'T_BUSINESS_UNIT', 'GRP_CO']) {
      const u = units.find((x) => x.code === code);
      assert.strictEqual((await admin.delete('/org-units/' + u.id)).status, 200, 'removed ' + code);
    }
  });
  await test('organization tree, positions and personnel with user link', async () => {
    const root = await admin.post('/org-units', { enterpriseId: ent.id, code: 'HQ', name: 'Headquarters', type: 'organization' });
    assert.strictEqual(root.status, 201, root.text); org.hq = root.body.id;
    const prod = await admin.post('/org-units', { enterpriseId: ent.id, code: 'PROD', name: 'Production', type: 'department', parentId: org.hq });
    assert.strictEqual(prod.status, 201, prod.text); org.prod = prod.body.id;
    assert.strictEqual((await admin.put('/org-units/' + org.hq, { name: 'Headquarters', type: 'organization', parentId: org.prod })).status, 400, 'cycle refused');
    const pos = await admin.post('/positions', { enterpriseId: ent.id, code: 'OPR', name: 'Operator', unitId: org.prod });
    assert.strictEqual(pos.status, 201, pos.text); org.pos = pos.body.id;
    const users = (await admin.get('/users')).body.items; const u1 = users.find((x) => x.username === 'operator1');
    const p = await admin.post('/personnel', { enterpriseId: ent.id, employeeNo: 'E0001', name: 'Operator One', unitId: org.prod, positionId: org.pos, userId: u1.id, hireDate: '2025-03-01' });
    assert.strictEqual(p.status, 201, p.text); assert.strictEqual(p.body.username, 'operator1'); assert.strictEqual(p.body.hireDate, '2025-03-01');
    const dupUser = await admin.post('/personnel', { enterpriseId: ent.id, employeeNo: 'E0002', name: 'Someone', userId: u1.id });
    assert.strictEqual(dupUser.status, 409, 'one person per user account');
    assert.strictEqual((await admin.delete('/org-units/' + org.prod)).status, 409, 'department with people cannot be deleted');
    assert.strictEqual((await admin.delete('/org-units/' + org.hq)).status, 409, 'unit with children cannot be deleted');
    const o = (await admin.get('/enterprises/' + ent.id + '/org')).body;
    assert.strictEqual(o.units.length, 2); assert.strictEqual(o.positions.length, 1);
  });
  await test('personnel CSV import is all-or-nothing', async () => {
    const bad = await admin.post('/personnel/import', { enterpriseId: ent.id, rows: [{ employeeNo: 'E0100', name: 'Good Row', department: 'PROD' }, { employeeNo: 'E0101', name: 'Bad Row', department: 'Nowhere' }] });
    assert.strictEqual(bad.status, 400); assert.ok(bad.body.details.some((x) => /Row 3: unknown department/.test(x)), bad.text);
    assert.strictEqual((await admin.get('/personnel?enterpriseId=' + ent.id)).body.items.length, 1, 'nothing imported');
    const ok = await admin.post('/personnel/import', { enterpriseId: ent.id, rows: [{ employeeNo: 'E0100', name: 'Good Row', department: 'Production', position: 'OPR' }, { employeeNo: 'E0001', name: 'Operator One (updated)', department: 'PROD', username: 'operator1' }] });
    assert.strictEqual(ok.status, 200, ok.text); assert.deepStrictEqual(ok.body, { created: 1, updated: 1 });
    const list = (await admin.get('/personnel?enterpriseId=' + ent.id + '&q=updated')).body.items;
    assert.strictEqual(list.length, 1); assert.strictEqual(list[0].username, 'operator1');
    assert.strictEqual((await admin.delete('/enterprises/' + ent.id)).status, 409, 'enterprise with personnel cannot be deleted');
  });
  await test('business registration: suspending stops its project, delete only when disabled', async () => {
    assert.strictEqual((await admin.post('/business', { code: 'MES_CORE', name: 'MES', projectCode: 'NoSuchProject' })).status, 400);
    const b = await admin.post('/business', { code: 'MES_CORE', name: 'MES core', category: 'mes', version: '1.0.0', enterpriseId: ent.id, projectCode: 'TestScripts', accessRoles: ['production_operator'], modules: [{ code: 'ORD', name: 'Orders' }] });
    assert.strictEqual(b.status, 201, b.text);
    assert.strictEqual((await admin.delete('/business/' + b.body.id)).status, 409);
    const sus = await admin.post('/business/' + b.body.id + '/suspend');
    assert.strictEqual(sus.status, 200, sus.text); assert.strictEqual(sus.body.projectStopped, true);
    const refused = await admin.post('/executions', { type: 'activity', target: 'BA_ListCustomers', input: {} });
    assert.strictEqual(refused.status, 409, 'stopped project does not run: ' + refused.text);
    const det = (await admin.get('/business/' + b.body.id)).body;
    assert.strictEqual(det.project.status, 'stopped'); assert.strictEqual(det.roles[0].code, 'production_operator');
    await admin.post('/business/' + b.body.id + '/activate');
    await admin.post('/projects/' + ids.testProject + '/deploy');
    assert.strictEqual((await runExec(admin, 'activity', 'BA_ListCustomers', {})).status, 'completed');
    await admin.post('/business/' + b.body.id + '/disable');
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const reg2 = await admin.post('/business', { code: 'ERP_FIN', name: 'Finance', category: 'erp' });
    assert.strictEqual(reg2.status, 201, reg2.text);
    assert.strictEqual((await admin.delete('/business/' + b.body.id)).status, 200);
  });
  await test('ERP/MES configuration: validation, save, export/import, reset, script access', async () => {
    const g = (await admin.get('/appconfig/mes')).body;
    assert.strictEqual(g.values.oee.targetOee, 85); assert.ok(g.schema.sections.length > 5);
    const bad = await admin.put('/appconfig/mes', { values: { general: { shiftsPerDay: 9 }, oee: { targetOee: 'high' } } });
    assert.strictEqual(bad.status, 400); assert.strictEqual(bad.body.details.length, 2, bad.text);
    const ok = await admin.put('/appconfig/mes', { values: { oee: { targetOee: 90 } } });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual((await admin.get('/appconfig/mes')).body.values.oee.targetOee, 90);
    await admin.post('/scripts', { code: 'BS_ReadConfig', name: 'read config', projectId: ids.testProject, source: "return await eagle.config('mes', 'oee');" });
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const e = await runExec(admin, 'script', 'BS_ReadConfig');
    assert.strictEqual(e.status, 'completed', e.error); assert.strictEqual(e.output.targetOee, 90);
    const exp = (await admin.get('/appconfig/mes/export')).body;
    await admin.post('/appconfig/mes/reset', { section: 'oee' });
    assert.strictEqual((await admin.get('/appconfig/mes')).body.values.oee.targetOee, 85);
    assert.strictEqual((await admin.post('/appconfig/erp/import', exp)).status, 400, 'MES export is not an ERP configuration');
    assert.strictEqual((await admin.post('/appconfig/mes/import', exp)).status, 200);
    assert.strictEqual((await admin.get('/appconfig/mes')).body.values.oee.targetOee, 90);
    assert.strictEqual((await admin.post('/appconfig/mes/apply')).status, 200);
    assert.strictEqual((await op.put('/appconfig/mes', { values: { oee: { targetOee: 1 } } })).status, 403);
  });
  await test('roles: disable removes the permissions, system admin role protected', async () => {
    const roles = (await admin.get('/roles')).body.items;
    const opRole = roles.find((x) => x.code === 'production_operator'); const sys = roles.find((x) => x.code === 'system_admin');
    assert.strictEqual((await admin.post('/roles/' + sys.id + '/disable')).status, 409);
    assert.strictEqual((await op.get('/dashboard')).status, 200);
    assert.strictEqual((await admin.post('/roles/' + opRole.id + '/disable')).status, 200);
    assert.strictEqual((await op.get('/dashboard')).status, 403, 'disabled role grants nothing');
    assert.strictEqual((await admin.get('/roles')).body.items.find((x) => x.code === 'production_operator').active, false);
    await admin.post('/roles/' + opRole.id + '/enable');
    assert.strictEqual((await op.get('/dashboard')).status, 200);
  });
  await test('CPS device groups: tree, cycle check, assignment', async () => {
    const a = await admin.post('/device-groups', { code: 'PLANT1', name: 'Plant 1' });
    const b = await admin.post('/device-groups', { code: 'LINE1', name: 'Line 1', parentId: a.body.id });
    assert.strictEqual(b.status, 201, b.text);
    assert.strictEqual((await admin.put('/device-groups/' + a.body.id, { name: 'Plant 1', parentId: b.body.id })).status, 400);
    assert.strictEqual((await admin.put('/devices/' + ids.sim + '/group', { groupId: b.body.id })).status, 200);
    assert.strictEqual((await admin.get('/devices/' + ids.sim)).body.groupId, b.body.id);
    assert.strictEqual((await admin.get('/device-groups')).body.items.find((x) => x.code === 'LINE1').devices, 1);
    assert.strictEqual((await admin.delete('/device-groups/' + a.body.id)).status, 409);
    assert.strictEqual((await op.put('/devices/' + ids.sim + '/group', { groupId: null })).status, 403);
  });
  await test('admin overview, audit statistics and filters', async () => {
    const o = (await admin.get('/admin/overview')).body;
    assert.strictEqual(o.counts.enterprises, (await admin.get('/enterprises')).body.items.length); assert.strictEqual(o.counts.personnel, (await admin.get('/personnel')).body.items.length);
    assert.ok(o.counts.enterprises >= 1 && o.counts.personnel >= 2); assert.ok(o.recentAudit.length > 0);
    assert.strictEqual(o.platform.database.status, 'normal');
    const st = (await admin.get('/audit/stats?days=7')).body;
    assert.ok(st.perDay.length > 0); assert.ok(st.filters.resourceTypes.indexOf('enterprise') >= 0);
    const f = (await admin.get('/logs/audit?resourceType=enterprise&resourceId=EAGLE')).body;
    assert.ok(f.items.length >= 3 && f.items.every((x) => x.resourceType === 'enterprise'));
  });
  await test('updates: repository scan, upload validation, install', async () => {
    assert.strictEqual((await admin.post('/updates/upload', { fileName: 'x.epkg', content: '{"format":"nope"}' })).status, 400);
    const up = await admin.post('/updates/upload', { fileName: 'EagleSamples-1.2.0.epkg', content: JSON.stringify(sample.build('1.2.0')) });
    assert.strictEqual(up.status, 201, up.text);
    fs.writeFileSync(path.join(ROOT, 'data', 'test', 'updates', 'EagleEngine-9.0.0.zip'), 'runtime');
    let u = (await admin.get('/updates')).body;
    const pkg = u.items.find((x) => x.file === 'EagleSamples-1.2.0.epkg');
    assert.ok(['new', 'update'].indexOf(pkg.status) >= 0, JSON.stringify(pkg));
    assert.strictEqual(u.items.find((x) => x.type === 'system').checksumOk, null, 'runtime without .sha256 is unverified');
    assert.strictEqual((await op.post('/updates/install', { files: ['EagleSamples-1.2.0.epkg'] })).status, 403);
    const inst = await admin.post('/updates/install', { files: ['EagleSamples-1.2.0.epkg', '../evil.epkg'] });
    assert.strictEqual(inst.status, 200, inst.text);
    assert.strictEqual(inst.body.results[0].ok, true, JSON.stringify(inst.body.results[0])); assert.strictEqual(inst.body.results[1].ok, false);
    u = (await admin.get('/updates')).body;
    assert.strictEqual(u.items.find((x) => x.file === 'EagleSamples-1.2.0.epkg').status, 'installed');
    assert.ok((await admin.get('/updates/history')).body.items.length > 0);
  });
  console.log('\nBusiness operator API (/terminal: App Runtime catalog and history screens)');
  let tb; let tbq; let tbm; const tbIds = {};
  {
    const roles = (await admin.get('/roles')).body.items;
    const rid = (c) => roles.find((x) => x.code === c).id;
    await admin.post('/users', { username: 'tbop1', displayName: 'Term Operator', password: 'Terminal#2026a', roleIds: [rid('production_operator')], mustChangePassword: false });
    await admin.post('/users', { username: 'tbqi1', displayName: 'Term Inspector', password: 'Terminal#2026b', roleIds: [rid('quality_inspector')], mustChangePassword: false });
    await admin.post('/users', { username: 'tbmgr', displayName: 'Term Manager', password: 'Terminal#2026c', roleIds: [rid('manager')], mustChangePassword: false });
    tb = client((await login('tbop1', 'Terminal#2026a')).body.token);
    tbq = client((await login('tbqi1', 'Terminal#2026b')).body.token);
    tbm = client((await login('tbmgr', 'Terminal#2026c')).body.token);
  }
  await test('terminal: authorized activity list with modules, favorites and validation', async () => {
    const a = await admin.post('/activities', { code: 'TB_Report', name: 'Report output', type: 'simple', handler: 'common.echo', module: 'Production', projectId: ids.testProject,
      inputArgs: [{ name: 'qty', type: 'number', required: true }, { name: 'note', type: 'string' }] });
    assert.strictEqual(a.status, 201, a.text); assert.strictEqual(a.body.module, 'Production');
    assert.strictEqual((await admin.post('/activities', { code: 'TB_Bad', name: 'x', type: 'simple', handler: 'common.echo', module: '1bad' })).status, 400);
    await admin.post('/activities', { code: 'TB_Secret', name: 'Restricted', type: 'simple', handler: 'common.echo', module: 'Quality', projectId: ids.testProject });
    await admin.post('/activities', { code: 'TB_Devices', name: 'Needs command', type: 'simple', handler: 'common.echo', requiredPermission: 'devices.command' });
    await admin.post('/projects/' + ids.testProject + '/deploy');
    const list = (await tb.get('/terminal/activities')).body;
    const mine = list.items.find((x) => x.code === 'TB_Report');
    assert.ok(mine && mine.runnable && mine.module === 'Production' && mine.inputArgs.length === 2, JSON.stringify(mine));
    assert.ok(!list.items.some((x) => x.code === 'TB_Devices'), 'activity needing devices.command hidden from an operator');
    assert.ok(list.workspaces.find((w) => w.domain === 'erp').modules.indexOf('Finance') >= 0);
    assert.strictEqual((await tb.put('/terminal/favorites/TB_Report')).status, 200);
    assert.strictEqual((await tb.put('/terminal/favorites/TB_Devices')).status, 404, 'cannot favorite what one cannot run');
    assert.deepStrictEqual((await tb.get('/terminal/favorites')).body.items.map((x) => x.code), ['TB_Report']);
    assert.ok((await tb.get('/terminal/activities?favorites=1')).body.items.every((x) => x.favorite));
    const bad = await tb.post('/terminal/execute', { activity: 'TB_Report', input: { qty: 'many' } });
    assert.strictEqual(bad.status, 400, bad.text);
    assert.strictEqual((await tb.post('/terminal/execute', { activity: 'TB_Devices', input: {} })).status, 403);
    const det = (await tb.get('/terminal/activities/TB_Report')).body;
    assert.strictEqual(det.favorite, true); assert.strictEqual(det.runnable, true);
  });
  await test('terminal: business access roles are enforced by the ECU, also for nested runs', async () => {
    const reg = await admin.post('/business', { code: 'TB_QUALITY', name: 'Quality app', category: 'mes', projectCode: 'TestScripts', accessRoles: ['quality_inspector'] });
    assert.strictEqual(reg.status, 201, reg.text); tbIds.reg = reg.body.id;
    assert.ok(!(await tb.get('/terminal/activities')).body.items.some((x) => x.code === 'TB_Report'), 'operator no longer sees the restricted project');
    const refused = await tb.post('/terminal/execute', { activity: 'TB_Report', input: { qty: 1 } });
    assert.strictEqual(refused.status, 403, refused.text);
    assert.strictEqual((await tb.post('/executions', { type: 'activity', target: 'TB_Report', input: { qty: 1 } })).status, 403, 'generic API refuses too');
    assert.ok((await tbq.get('/terminal/activities')).body.items.some((x) => x.code === 'TB_Report'), 'inspector sees it');
    // A script outside the project cannot run the restricted activity for the operator.
    await admin.post('/scripts', { code: 'TB_Wrap', name: 'wrap', source: "return await eagle.call('TB_Report', { qty: 2 });" });
    await admin.post('/activities', { code: 'TB_WrapAct', name: 'Wrapper', type: 'scripting', script: 'TB_Wrap' });
    const r = await tb.post('/terminal/execute', { activity: 'TB_WrapAct', input: {} });
    assert.strictEqual(r.status, 201, r.text);
    const e = await waitFor(async () => { const x = (await tb.get('/terminal/executions/' + r.body.id)).body; return ['completed', 'failed'].indexOf(x.status) >= 0 ? x : null; }, 15000);
    assert.strictEqual(e.status, 'failed'); assert.ok(/restricted to the roles/.test(e.error), e.error);
    await admin.post('/business/' + tbIds.reg + '/disable');
    await admin.post('/projects/' + ids.testProject + '/deploy');
  });
  await test('terminal: execute, my executions, result message, re-run and dashboard', async () => {
    const r = await tb.post('/terminal/execute', { activity: 'TB_Report', input: { qty: 5, note: 'shift A' } });
    assert.strictEqual(r.status, 201, r.text); assert.strictEqual(r.body.triggerType, 'terminal');
    const e = await waitFor(async () => { const x = (await tb.get('/terminal/executions/' + r.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, 'completed');
    assert.strictEqual(e.output.qty, 5); assert.strictEqual(e.module, 'Production');
    // Execution log lines are written in batches (every 300 ms), so they can arrive just after the status.
    await waitFor(async () => (await tb.get('/terminal/executions/' + r.body.id)).body.logs.length > 0, 5000, 'execution log');
    const msg = await waitFor(async () => (await tb.get('/messages?category=activity')).body.items.find((m) => m.data && m.data.executionId === r.body.id), 5000, 'result message');
    assert.strictEqual(msg.title, 'Activity Completed');
    assert.strictEqual((await tbq.get('/terminal/executions/' + r.body.id)).status, 404, 'another operator cannot see it');
    const all = (await tb.get('/terminal/executions?scope=all')).body;
    assert.strictEqual(all.scope, 'mine'); assert.ok(all.items.every((x) => x.username === 'tbop1'));
    assert.ok((await admin.get('/terminal/executions?scope=all')).body.items.some((x) => x.username === 'tbop1'));
    const hist = (await tb.get('/terminal/executions?status=completed,failed&module=Production')).body;
    assert.ok(hist.items.length >= 1 && hist.counts.completed >= 1, JSON.stringify(hist.counts));
    const again = await tb.post('/terminal/executions/' + r.body.id + '/rerun');
    assert.strictEqual(again.status, 200, again.text); assert.strictEqual(again.body.input.qty, 5);
    const s = (await tb.get('/terminal/summary')).body;
    assert.ok(s.today.total >= 2 && s.recent.length >= 2 && s.favorites[0].code === 'TB_Report' && s.trend.length >= 1, JSON.stringify(s.today));
    assert.ok(s.messages.counts.unread >= 1);
  });
  await test('terminal: tasks (activity, approval, manual), permissions and creator notification', async () => {
    assert.strictEqual((await tb.post('/tasks', { kind: 'manual', title: 'x', assignee: 'user:tbqi1' })).status, 403, 'operators cannot assign');
    const t1 = await tbm.post('/tasks', { kind: 'activity', activityCode: 'TB_Report', input: { qty: 7 }, title: 'Report lot {{lot}}', assignee: 'role:production_operator', priority: 'high' });
    assert.strictEqual(t1.status, 201, t1.text); assert.ok(/^TK-\d{8}-\d{5}$/.test(t1.body.taskNo));
    assert.strictEqual((await tbm.post('/tasks', { kind: 'activity', assignee: 'role:production_operator' })).status, 400);
    assert.strictEqual((await tbm.post('/tasks', { kind: 'manual', title: 'x', assignee: 'role:nope' })).status, 400);
    const mine = (await tb.get('/tasks?status=pending,in_progress')).body;
    assert.ok(mine.items.some((x) => x.id === t1.body.id) && mine.counts.pending >= 1);
    assert.ok(!(await tbq.get('/tasks')).body.items.some((x) => x.id === t1.body.id), 'other roles do not see it');
    assert.strictEqual((await tbq.post('/tasks/' + t1.body.id + '/execute')).status, 404);
    assert.ok((await tb.get('/messages')).body.items.some((m) => m.title === 'New Activity Assigned' && m.data.taskId === t1.body.id));
    const ex = await tb.post('/tasks/' + t1.body.id + '/execute', { input: { note: 'done' } });
    assert.strictEqual(ex.status, 200, ex.text); assert.strictEqual(ex.body.execution.input.qty, 7);
    const done = await waitFor(async () => { const x = (await tb.get('/tasks/' + t1.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, 'task completed');
    assert.strictEqual(done.completedBy, 'tbop1'); assert.strictEqual(done.output.qty, 7);
    assert.ok(await waitFor(async () => (await tbm.get('/messages')).body.items.find((m) => m.title === 'Task Completed'), 5000, 'creator told'));
    const ap = (await tbm.post('/tasks', { kind: 'approval', title: 'Approve scrap', assignee: 'user:tbop1' })).body;
    assert.strictEqual((await tb.post('/tasks/' + ap.id + '/execute')).status, 409);
    assert.strictEqual((await tb.post('/tasks/' + ap.id + '/complete', { decision: 'rejected' })).status, 400, 'rejection needs a comment');
    const rej = await tb.post('/tasks/' + ap.id + '/complete', { decision: 'rejected', comment: 'lot is fine' });
    assert.strictEqual(rej.status, 200, rej.text); assert.strictEqual(rej.body.decision, 'rejected');
    assert.strictEqual((await tb.post('/tasks/' + ap.id + '/complete', { decision: 'approved' })).status, 409);
    const man = (await tbm.post('/tasks', { kind: 'manual', title: 'Clean station', assignee: 'user:tbop1' })).body;
    assert.strictEqual((await tb.post('/tasks/' + man.id + '/cancel', {})).status, 400);
    assert.strictEqual((await tbq.post('/tasks/' + man.id + '/cancel', { reason: 'x' })).status, 404);
    assert.strictEqual((await tb.post('/tasks/' + man.id + '/cancel', { reason: 'line stopped' })).body.status, 'cancelled');
    const exp = (await tbm.post('/tasks', { kind: 'manual', title: 'Late', assignee: 'user:tbop1', dueAt: new Date(Date.now() - 60000).toISOString() })).body;
    assert.strictEqual((await admin.post('/scheduler/jobs/TaskExpiry/run')).status, 200);
    await waitFor(async () => (await tb.get('/tasks/' + exp.id)).body.status === 'expired', 5000, 'expired');
    assert.ok((await tbm.get('/tasks?scope=created')).body.items.length >= 4);
  });
  await test('terminal: workflow task node waits for an approval and resumes with the decision', async () => {
    const def = { nodes: [
      { id: 's', type: 'start' },
      { id: 'ask', type: 'task', kind: 'approval', assignee: 'user:tbop1', title: 'Approve order {{order}}', output: 'appr' },
      { id: 'g', type: 'exclusive' },
      { id: 'ok', type: 'assign', assign: { result: "'released'" } },
      { id: 'no', type: 'assign', assign: { result: "'held'" } },
      { id: 'e', type: 'end' }
    ], flows: [
      { from: 's', to: 'ask' }, { from: 'ask', to: 'g' },
      { from: 'g', to: 'ok', condition: "appr.decision == 'approved'" }, { from: 'g', to: 'no', isDefault: true },
      { from: 'ok', to: 'e' }, { from: 'no', to: 'e' }
    ] };
    const bad = await admin.post('/workflows', { code: 'WF_BadTask', name: 'bad', definition: { nodes: [{ id: 's', type: 'start' }, { id: 't', type: 'task', kind: 'activity' }, { id: 'e', type: 'end' }], flows: [{ from: 's', to: 't' }, { from: 't', to: 'e' }] } });
    assert.strictEqual(bad.status, 400, 'task node needs assignee and activity: ' + bad.text);
    const w = await admin.post('/workflows', { code: 'WF_Approve', name: 'Approve order', definition: def });
    assert.strictEqual(w.status, 201, w.text);
    const r = await admin.post('/executions', { type: 'workflow', target: 'WF_Approve', input: { order: 'SO-77' } });
    assert.strictEqual(r.status, 201, r.text);
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'paused', 10000, 'waiting');
    const task = await waitFor(async () => (await tb.get('/tasks?status=pending')).body.items.find((x) => x.waitExecutionId === r.body.id), 5000, 'task');
    assert.strictEqual(task.title, 'Approve order SO-77'); assert.strictEqual(task.sourceType, 'process');
    await sleep(500);
    assert.strictEqual((await admin.get('/executions/' + r.body.id)).body.status, 'paused', 'stays paused while the task is open');
    assert.strictEqual((await tb.post('/tasks/' + task.id + '/complete', { decision: 'approved', comment: 'ok' })).status, 200);
    const e = await waitFor(async () => { const x = (await admin.get('/executions/' + r.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, 'resumed and completed');
    assert.strictEqual(e.output.result, 'released'); assert.strictEqual(e.output.appr.by, 'tbop1');
    // Rejected path through a second run.
    const r2 = await admin.post('/executions', { type: 'workflow', target: 'WF_Approve', input: { order: 'SO-78' } });
    const t2 = await waitFor(async () => (await tb.get('/tasks?status=pending')).body.items.find((x) => x.waitExecutionId === r2.body.id), 10000, 'task 2');
    await tb.post('/tasks/' + t2.id + '/complete', { decision: 'rejected', comment: 'credit hold' });
    const e2 = await waitFor(async () => { const x = (await admin.get('/executions/' + r2.body.id)).body; return x.status === 'completed' ? x : null; }, 15000);
    assert.strictEqual(e2.output.result, 'held');
  });
  await test('workflow SLA escalation of a task, and process versioning: a waiting run finishes on the version it started with', async () => {
    const mkDef = (result, extra) => ({ nodes: [
      { id: 's', type: 'start' },
      Object.assign({ id: 'ask', type: 'task', kind: 'approval', assignee: 'user:tbop1', title: 'Release lot {{lot}}', output: 'appr' }, extra || {}),
      { id: 'a', type: 'assign', assign: { result } },
      { id: 'e', type: 'end' }
    ], flows: [{ from: 's', to: 'ask' }, { from: 'ask', to: 'a' }, { from: 'a', to: 'e' }] });
    const bad1 = await admin.post('/workflows', { code: 'WF_SlaBad', name: 'bad', definition: mkDef("'x'", { escalateTo: 'user:tbqi1' }) });
    assert.strictEqual(bad1.status, 400); assert.ok(/minutes after which it escalates/.test(JSON.stringify(bad1.body)), bad1.text);
    const bad2 = await admin.post('/workflows', { code: 'WF_SlaBad', name: 'bad', definition: mkDef("'x'", { escalateMinutes: 30, dueMinutes: 20 }) });
    assert.strictEqual(bad2.status, 400); assert.ok(/escalate before it is due/.test(JSON.stringify(bad2.body)), bad2.text);
    const w = await admin.post('/workflows', { code: 'WF_Sla', name: 'Release lot', definition: mkDef("'v1'", { escalateMinutes: 0.01, escalateTo: 'user:tbqi1', dueMinutes: 60 }) });
    assert.strictEqual(w.status, 201, w.text);
    const r = await admin.post('/executions', { type: 'workflow', target: 'WF_Sla', input: { lot: 'L-9' } });
    assert.strictEqual(r.status, 201, r.text);
    await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.status === 'paused', 10000, 'waiting for the task');
    const task = await waitFor(async () => (await tb.get('/tasks?status=pending')).body.items.find((x) => x.waitExecutionId === r.body.id), 5000, 'task for tbop1');
    assert.strictEqual(task.priority, 'normal'); assert.ok(task.escalateAt); assert.strictEqual(task.escalatedAt, null);
    // Version 2 of the workflow while run 1 waits.
    const w2 = await admin.put('/workflows/' + w.body.id, { code: 'WF_Sla', name: 'Release lot', definition: mkDef("'v2'") });
    assert.strictEqual(w2.status, 200, w2.text); assert.strictEqual(w2.body.version, 2);
    await sleep(900);
    assert.strictEqual((await admin.post('/scheduler/jobs/TaskExpiry/run')).status, 200);
    const esc = await waitFor(async () => { const t = (await tbq.get('/tasks/' + task.id)).body; return t && t.escalatedAt ? t : null; }, 5000, 'escalated to tbqi1');
    assert.strictEqual(esc.assigneeUser, 'tbqi1'); assert.strictEqual(esc.priority, 'high'); assert.strictEqual(esc.status, 'pending');
    assert.strictEqual((await tb.get('/tasks/' + task.id)).status, 404, 'the first assignee no longer sees it');
    assert.ok(await waitFor(async () => (await tbq.get('/messages')).body.items.find((m) => m.title === 'Task Escalated' && m.data.taskId === task.id), 5000, 'tbqi1 told'));
    assert.ok((await tb.get('/messages')).body.items.find((m) => m.title === 'Task Escalated' && m.data.taskId === task.id), 'tbop1 told');
    assert.strictEqual((await admin.post('/scheduler/jobs/TaskExpiry/run')).status, 200);
    assert.strictEqual((await tbq.get('/tasks/' + task.id)).body.escalatedAt, esc.escalatedAt, 'escalated once');
    assert.strictEqual((await tbq.post('/tasks/' + task.id + '/complete', { decision: 'approved', comment: 'done by QA' })).status, 200);
    const e = await waitFor(async () => { const x = (await admin.get('/executions/' + r.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, 'run 1 completed');
    assert.strictEqual(e.output.result, 'v1', 'run 1 kept version 1'); assert.strictEqual(e.output.appr.by, 'tbqi1');
    assert.strictEqual(e.state.version, 1);
    // A new run uses version 2 (no escalation there).
    const r2 = await admin.post('/executions', { type: 'workflow', target: 'WF_Sla', input: { lot: 'L-10' } });
    const t2 = await waitFor(async () => (await tb.get('/tasks?status=pending')).body.items.find((x) => x.waitExecutionId === r2.body.id), 10000, 'task of run 2');
    assert.strictEqual(t2.escalateAt, null);
    await tb.post('/tasks/' + t2.id + '/complete', { decision: 'approved', comment: 'ok' });
    const e2 = await waitFor(async () => { const x = (await admin.get('/executions/' + r2.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, 'run 2 completed');
    assert.strictEqual(e2.output.result, 'v2'); assert.strictEqual(e2.state.version, 2);
  });
  await test('terminal: event-driven task assignment through common.assignTask', async () => {
    await admin.post('/activities', { code: 'TB_Assign', name: 'Assign inspection', type: 'simple', handler: 'common.assignTask',
      config: { kind: 'manual', assignee: 'user:tbqi1', title: 'Inspect lot {{lot}}' }, inputArgs: [{ name: 'input', type: 'object' }] });
    assert.strictEqual((await runExec(tb, 'activity', 'TB_Assign', { input: { lot: 'L9' } })).status, 'failed', 'operator lacks tasks.assign');
    const e = await runExec(admin, 'activity', 'TB_Assign', { input: { lot: 'L9' } });
    assert.strictEqual(e.status, 'completed', JSON.stringify(e.error));
    const t = (await tbq.get('/tasks')).body.items.find((x) => x.taskNo === e.output.taskNo);
    assert.ok(t && t.title === 'Inspect lot L9', JSON.stringify(t));
  });
  await test('terminal: messages, per-user WebSocket delivery and profile', async () => {
    const tok1 = (await login('tbop1', 'Terminal#2026a')).body.token;
    const tok2 = (await login('tbqi1', 'Terminal#2026b')).body.token;
    const ws = new WebSocket('ws://127.0.0.1:' + WS + '/?token=' + tok1);
    const wsq = new WebSocket('ws://127.0.0.1:' + WS + '/?token=' + tok2);
    const opened = Promise.all([new Promise((r) => ws.on('open', r)), new Promise((r) => wsq.on('open', r))]);
    let leaked = false;
    wsq.on('message', (m) => { const x = JSON.parse(m); if (x.topic === 'message' && x.data.title === 'Shift note') leaked = true; });
    const got = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no message pushed')), 8000);
      ws.on('message', (m) => { const x = JSON.parse(m); if (x.topic === 'message' && x.data.title === 'Shift note') { clearTimeout(t); resolve(x); } });
    });
    got.catch(() => {});
    await opened;
    assert.strictEqual((await tbm.post('/messages', { to: ['tbop1', 'ghost'], title: 'x' })).status, 400);
    assert.strictEqual((await tbm.post('/messages', { to: ['tbop1'], title: 'Shift note', body: 'Line 2 restarts at 14:00' })).status, 201);
    await got; await sleep(300);
    ws.close(); wsq.close();
    assert.strictEqual(leaked, false, 'other users do not receive it');
    assert.strictEqual((await tb.post('/messages', { role: 'production_operator', title: 'all' })).status, 403);
    const list = (await tb.get('/messages?q=Shift')).body;
    const m = list.items[0];
    assert.strictEqual(m.sender, 'tbmgr'); assert.strictEqual(m.read, false);
    assert.strictEqual((await tb.post('/messages/' + m.id + '/read')).body.read, true);
    assert.strictEqual((await tb.post('/messages/' + m.id + '/star')).body.starred, true);
    assert.strictEqual((await tbq.post('/messages/' + m.id + '/read')).status, 404, 'not the owner');
    assert.strictEqual((await tb.get('/messages?starred=1')).body.items.length, 1);
    const ra = (await tb.post('/messages/read-all')).body;
    assert.strictEqual(ra.counts.unread, 0);
    assert.strictEqual((await tb.delete('/messages/' + m.id)).status, 200);
    assert.ok(!(await tb.get('/messages?q=Shift')).body.items.length);
    const p = await tb.put('/terminal/profile', { displayName: 'Terminal Operator', email: 'bad' });
    assert.strictEqual(p.status, 400);
    const p2 = await tb.put('/terminal/profile', { displayName: 'Terminal Operator', email: 'op@example.com' });
    assert.strictEqual(p2.status, 200, p2.text); assert.strictEqual(p2.body.user.displayName, 'Terminal Operator');
    assert.strictEqual((await tb.get('/terminal/directory?q=Term')).body.users.length >= 3, true);
  });
  await test('system check and maintenance', async () => {
    const c = (await admin.get('/system/check')).body;
    assert.strictEqual(c.checks.find((x) => x.id === 'schema').status, 'ok'); assert.strictEqual(c.checks.find((x) => x.id === 'database').status, 'ok');
    const a = await admin.post('/system/maintenance/analyze');
    assert.strictEqual(a.status, 200, a.text); assert.ok(a.body.tables > 30);
    assert.strictEqual((await op.post('/system/maintenance/analyze')).status, 403);
    assert.strictEqual((await admin.post('/system/maintenance/clear-cache')).status, 200);
    // shutdown needs server.control and the typed confirmation (the positive case would stop the test server)
    assert.strictEqual((await op.post('/server/shutdown', { confirm: 'SHUTDOWN' })).status, 403);
    assert.strictEqual((await admin.post('/server/shutdown', {})).status, 400);
    const bl = (await admin.get('/backups')).body;
    assert.ok(bl.directory && 'nextRun' in bl && 'disk' in bl, 'backup list has directory, nextRun and disk');
    if (bl.schedule.enabled) assert.ok(new Date(bl.nextRun).getTime() > Date.now(), 'next backup is in the future');
    const mon = (await admin.get('/monitoring')).body;
    assert.ok(Array.isArray(mon.history24h), 'monitoring has the 24 h history');
  });
  await test('backup verify and restore keep the audit trail and need confirmation', async () => {
    const b = (await admin.post('/backups')).body;
    assert.strictEqual((await admin.post('/backups/' + b.fileName + '/verify')).body.ok, true);
    await admin.post('/enterprises', { code: 'AFTER', name: 'Made after the backup' });
    assert.strictEqual((await admin.post('/backups/' + b.fileName + '/restore', { confirm: 'wrong' })).status, 400);
    assert.strictEqual((await op.post('/backups/' + b.fileName + '/restore', { confirm: b.fileName })).status, 403);
    const r = await admin.post('/backups/' + b.fileName + '/restore', { confirm: b.fileName });
    assert.strictEqual(r.status, 200, r.text); assert.ok(r.body.safetyBackup);
    assert.notStrictEqual(r.body.safetyBackup, b.fileName, 'the safety backup never overwrites the backup being restored');
    assert.ok(!(await admin.get('/enterprises')).body.items.some((x) => x.code === 'AFTER'), 'data restored');
    const audit = (await admin.get('/logs/audit?resourceType=enterprise&resourceId=AFTER')).body.items;
    assert.ok(audit.some((x) => x.action === 'enterprise.create'), 'audit of later changes kept');
    const blist = (await admin.get('/backups')).body.items;
    assert.ok(blist.some((x) => x.fileName === r.body.safetyBackup), 'safety backup listed');
    assert.strictEqual(blist.find((x) => x.fileName === b.fileName).status, 'completed', 'restored backup row not left running');
    const p = path.join(ROOT, 'data', 'test', 'backups', b.fileName);
    fs.appendFileSync(p, 'x');
    assert.strictEqual((await admin.post('/backups/' + b.fileName + '/verify')).body.ok, false);
    assert.strictEqual((await admin.post('/backups/' + b.fileName + '/restore', { confirm: b.fileName })).status, 409, 'damaged backup refused');
  });

  await test('API rate limits: per user and per sign-in address, 429 with Retry-After, audited; this computer exempt by default', async () => {
    const st = (await admin.get('/security/rate-limits')).body;
    assert.strictEqual(st.settings.enabled, true); assert.strictEqual(st.settings.exemptLocal, true, 'loopback exempt by default');
    // Exempt: many requests from this computer are never refused.
    for (let i = 0; i < 30; i++) assert.notStrictEqual((await admin.get('/permissions')).status, 429);
    assert.strictEqual((await admin.put('/security/policy', { security: { rateLimit: { perUserPerMinute: 5 } } })).status, 400, 'at least 10 a minute');
    // Back to the defaults whatever happens (waits for the bucket when that request is refused too).
    const restore = async () => {
      let back = null;
      for (let i = 0; i < 15; i++) {
        back = await admin.put('/security/policy', { security: { rateLimit: { enabled: true, exemptLocal: true, perIpPerMinute: 1200, perUserPerMinute: 600, burst: 200, authPerMinute: 20 } } });
        if (back.status !== 429) break;
        await sleep(Number(back.headers['retry-after'] || 2) * 1000);
      }
      return back;
    };
    try {
      const set = await admin.put('/security/policy', { security: { rateLimit: { exemptLocal: false, perUserPerMinute: 30, burst: 6, authPerMinute: 3 } } });
      assert.strictEqual(set.status, 200, set.text);
      let limited = null; let seenHeader = false;
      for (let i = 0; i < 12 && !limited; i++) {
        const r = await admin.get('/permissions');
        if (r.status === 429) limited = r; else if (r.headers['x-ratelimit-limit'] === '30') seenHeader = true;
      }
      assert.ok(limited, 'refused after the burst');
      assert.ok(seenHeader, 'X-RateLimit-Limit on allowed responses');
      assert.ok(Number(limited.headers['retry-after']) >= 1, 'Retry-After ' + limited.headers['retry-after']);
      assert.ok(/Too many requests \(user\)/.test(limited.body.error), limited.text);
      // Another user has a bucket of their own; the address allows a minute's requests at once.
      assert.notStrictEqual((await op.get('/permissions')).status, 429, 'other users are not affected');
      // Sign-in requests per address: 3 a minute.
      const logins = [];
      for (let i = 0; i < 4; i++) logins.push((await login(ADMIN.username, ADMIN.password)).status);
      assert.deepStrictEqual(logins, [200, 200, 200, 429], 'sign-ins');
    } finally {
      const back = await restore();
      assert.strictEqual(back.status, 200, back.text);
    }
    const after = (await admin.get('/security/rate-limits')).body;
    assert.ok(after.refused >= 2 && after.throttled.some((x) => x.key === 'user:admin') && after.throttled.some((x) => /^auth:/.test(x.key)), JSON.stringify(after.throttled));
    const v = (await admin.get('/logs/audit?action=api.rate_limited&limit=20')).body.items;
    assert.ok(v.some((x) => x.category === 'violation'), 'refusals audited as violations');
    for (let i = 0; i < 30; i++) assert.notStrictEqual((await admin.get('/permissions')).status, 429, 'exempt again');
  });
  await test('TLS: an HTTPS listener with a certificate Eagle Engine makes; verified handshake, HSTS, fingerprint; off again', async () => {
    const https = require('https');
    const TLS_PORT = API + 400;
    const tlsOf = (o) => ({ security: {}, network: { tls: Object.assign({ enabled: false, port: TLS_PORT, certFile: '', keyFile: '', requireForRemote: false }, o) } });
    const off = (await admin.get('/security/tls')).body;
    assert.strictEqual(off.enabled, false); assert.strictEqual(off.listening, false);
    assert.strictEqual((await admin.put('/security/policy', tlsOf({ enabled: true, port: API }))).status, 400, 'port in use by the API');
    assert.strictEqual((await admin.put('/security/policy', tlsOf({ enabled: true, certFile: 'x.pem' }))).status, 400, 'certificate without key');
    assert.strictEqual((await op.put('/security/policy', tlsOf({ enabled: true }))).status, 403);
    const on = await admin.put('/security/policy', tlsOf({ enabled: true, requireForRemote: true }));
    assert.strictEqual(on.status, 200, on.text); assert.strictEqual(on.body.restartRequired, true);
    await stopServer(); await startServer();
    const st = (await admin.get('/security/tls')).body;
    assert.strictEqual(st.listening, true, JSON.stringify(st)); assert.strictEqual(st.source, 'self-signed');
    assert.ok(st.names.indexOf('localhost') >= 0 && st.addresses.indexOf('127.0.0.1') >= 0, JSON.stringify(st));
    const pem = (await request('GET', '/api/security/tls/certificate', undefined, { token })).text;
    assert.ok(/^-----BEGIN CERTIFICATE-----/.test(pem), pem.slice(0, 40));
    const der = Buffer.from(pem.replace(/-----[A-Z ]+-----|\s+/g, ''), 'base64');
    assert.strictEqual(require('crypto').createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g).join(':'), st.fingerprint, 'fingerprint of the certificate served');
    const get = (servername) => new Promise((resolve) => {
      const r = https.get({ host: '127.0.0.1', port: TLS_PORT, path: '/api/health', ca: pem, servername, agent: false }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, hsts: res.headers['strict-transport-security'], proto: res.socket && res.socket.getProtocol ? res.socket.getProtocol() : null, body: b })); });
      r.on('error', (e) => resolve({ error: e.code || e.message }));
      r.setTimeout(10000, () => { r.destroy(new Error('timeout')); });
    });
    const ok = await get('localhost');
    assert.strictEqual(ok.status, 200, JSON.stringify(ok)); assert.ok(/max-age=/.test(ok.hsts || ''), 'HSTS'); assert.ok(/TLSv1\.[23]/.test(ok.proto || ''), ok.proto);
    const bad = await get('not-this-server.example');
    assert.strictEqual(bad.error, 'ERR_TLS_CERT_ALTNAME_INVALID', 'host name checked against the certificate');
    assert.strictEqual((await admin.get('/permissions')).status, 200, 'plain HTTP still works on this computer');
    assert.strictEqual((await admin.put('/security/policy', tlsOf({ enabled: false }))).status, 200);
    await stopServer(); await startServer();
    assert.strictEqual((await admin.get('/security/tls')).body.listening, false);
    const gone = await get('localhost');
    assert.ok(gone.error, 'nothing listens on the HTTPS port: ' + JSON.stringify(gone));
  });
  await test('local AI gateway and application generator: only local model servers, chat audited, free text to a description, a generated app saved and applied', async () => {
    const http = require('http');
    const seen = [];
    // A local OpenAI-compatible model server (what llama.cpp's server offers): answers with words around a description.
    const fake = http.createServer((req, res) => {
      let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
        const b = JSON.parse(body || '{}'); seen.push({ path: req.url, auth: req.headers.authorization || null, body: b });
        const last = (b.messages || []).slice(-1)[0] || {};
        const content = /bolts/.test(last.content || '') ? 'Here is the description:\n- Supplier: name, phone, city\n- Purchase: number, supplier -> Supplier, order date, status (draft, sent, received), amount money\nHope this helps!' : 'pong: ' + (last.content || '');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ model: 'local-test', choices: [{ index: 0, message: { role: 'assistant', content } }], usage: { total_tokens: 7 } }));
      });
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    const port = fake.address().port;
    const aiOf = (o) => ({ ai: Object.assign({ enabled: true, endpoint: 'http://127.0.0.1:' + port, model: 'local-test', timeoutMs: 10000, maxTokens: 400, temperature: 0.2 }, o) });
    try {
      assert.strictEqual((await admin.post('/ai/chat', { messages: [{ role: 'user', content: 'hi' }] })).status, 409, 'off by default');
      const pub = await admin.put('/settings', aiOf({ endpoint: 'http://8.8.8.8:8080' }));
      assert.strictEqual(pub.status, 400); assert.ok(/nothing to the internet/.test(JSON.stringify(pub.body)), pub.text);
      assert.strictEqual((await admin.put('/settings', aiOf({ endpoint: 'http://models.example.com' }))).status, 400, 'names are refused');
      const on = await admin.put('/settings', aiOf({}));
      assert.strictEqual(on.status, 200, on.text);
      assert.strictEqual((await admin.put('/ai/key', { apiKey: 'local-secret' })).body.apiKey, true);
      const st = (await admin.get('/ai/status')).body;
      assert.strictEqual(st.enabled, true); assert.strictEqual(st.problem, null); assert.ok(!('aiApiKey' in st) && JSON.stringify(st).indexOf('local-secret') < 0, 'the key is never shown');
      const c = await admin.post('/ai/chat', { messages: [{ role: 'system', content: 'Be short.' }, { role: 'user', content: 'ping' }] });
      assert.strictEqual(c.status, 200, c.text); assert.strictEqual(c.body.text, 'pong: ping'); assert.strictEqual(c.body.model, 'local-test');
      assert.strictEqual(seen[0].path, '/v1/chat/completions'); assert.strictEqual(seen[0].auth, 'Bearer local-secret'); assert.strictEqual(seen[0].body.max_tokens, 400);
      assert.strictEqual((await op.post('/ai/chat', { messages: [{ role: 'user', content: 'x' }] })).status, 403, 'needs ai.use');
      assert.strictEqual((await admin.post('/ai/chat', { messages: [{ role: 'robot', content: 'x' }] })).status, 400);
      const a = (await admin.get('/logs/audit?action=ai.chat&limit=5')).body.items[0];
      assert.ok(a && JSON.stringify(a.details).indexOf('ping') < 0, 'audited without the text');
      // Free text -> a description (the words around it are dropped) -> data model and application.
      const sp = await admin.post('/ai/spec', { text: 'We buy bolts from suppliers and track each purchase until it arrives.' });
      assert.strictEqual(sp.status, 200, sp.text);
      assert.strictEqual(sp.body.spec, 'Supplier: name, phone, city\nPurchase: number, supplier -> Supplier, order date, status (draft, sent, received), amount money');
      assert.ok(/Thing: field/.test(seen[seen.length - 1].body.messages[0].content), 'the generator prompt is sent');
      const pv = await admin.post('/ai/generate/preview', { spec: sp.body.spec, title: 'Purchasing', prefix: 'buy' });
      assert.strictEqual(pv.status, 200, pv.text); assert.deepStrictEqual(pv.body.errors, []);
      assert.deepStrictEqual(pv.body.datamodel.tables.map((t) => t.name), ['buy_supplier', 'buy_purchase']);
      const ps = pv.body.app.screens.find((s) => s.table === 'buy_purchase');
      assert.deepStrictEqual(ps.board, { column: 'status', title: 'number' }); assert.strictEqual(ps.calendar.column, 'order_date');
      assert.strictEqual((await admin.post('/ai/generate/preview', { spec: 'Purchase: supplier -> Nobody' })).status, 400);
      // Saved as resources like any other, and the tables made.
      const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_GenBuy', name: 'Purchasing data', projectId: ids.testProject, content: pv.body.datamodel });
      assert.strictEqual(dm.status, 201, dm.text);
      assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
      const app = await admin.post('/resources', { kind: 'app', code: 'APP_GenBuy', name: 'Purchasing', projectId: ids.testProject, content: pv.body.app });
      assert.strictEqual(app.status, 201, app.text);
      assert.strictEqual((await admin.post('/data/tables/buy_purchase/rows', { values: { number: 'PO-1', status: 'draft', amount: 12.5 } })).status, 201);
      const again = await admin.post('/ai/generate/preview', { spec: sp.body.spec, prefix: 'buy' });
      assert.ok(again.body.warnings.some((w) => /buy_purchase already exists/.test(w)), JSON.stringify(again.body.warnings));
    } finally {
      await admin.put('/ai/key', { apiKey: '' });
      await admin.put('/settings', aiOf({ enabled: false, endpoint: '' }));
      fake.close();
    }
  });
  await test('documentation from the running engine (REST routes with permissions, handlers, expressions) and the industry template library', async () => {
    const api = await op.get('/docs/api');
    assert.strictEqual(api.status, 200, 'any signed-in user reads the reference');
    assert.ok(api.body.count > 300 && api.body.count === api.body.items.length, 'routes: ' + api.body.count);
    const find = (m, p) => api.body.items.find((x) => x.method === m && x.path === p);
    assert.deepStrictEqual(find('POST', '/api/ai/chat').perms, ['ai.use']);
    assert.deepStrictEqual(find('GET', '/api/report-schedules').perms, ['reports.manage']);
    assert.deepStrictEqual(find('PUT', '/api/resources/:id').perms, ['projects.manage'], 'route patterns are shown as parameters');
    assert.ok(find('POST', '/api/auth/login'), 'routers mounted below /api/auth are listed with their path');
    assert.strictEqual((await request('GET', '/api/docs/api')).status, 401, 'signed in only');
    const h = (await admin.get('/docs/handlers')).body.items;
    const ins = h.find((x) => x.name === 'data.insert');
    assert.ok(ins && ins.permission === 'database.manage' && ins.inputs.some((i) => i.name === 'table' && i.required), JSON.stringify(ins));
    const ex = (await admin.get('/docs/expressions')).body;
    assert.ok(ex.functions.some((f) => f.name === 'days' && /days\(from, to\)/.test(f.signature)) && ex.functions.length >= 20, JSON.stringify(ex.functions.map((f) => f.name)));
    // Every industry template generates a valid data model and application.
    const tl = (await admin.get('/ai/templates')).body.items;
    assert.ok(tl.length >= 27 && new Set(tl.map((t) => t.industry)).size >= 13, tl.map((t) => t.id).join(','));
    for (const t of tl) {
      const pv = await admin.post('/ai/generate/preview', { spec: t.spec, title: t.title, prefix: t.prefix });
      assert.strictEqual(pv.status, 200, t.id + ': ' + pv.text);
      assert.deepStrictEqual(pv.body.errors, [], t.id);
      assert.ok(pv.body.app.screens.some((s) => s.board), t.id + ' has a board');
    }
  });
  await test('package signatures: built packages are signed, a changed package is refused even with a new checksum, publishers are trusted or not', async () => {
    const crypto = require('crypto');
    const sumOf = require('../src/packages/manager').checksum;
    const pubs = (await admin.get('/packages/publishers')).body;
    assert.ok(/^[0-9A-F]{16}$/.test(pubs.own.keyId) && /BEGIN PUBLIC KEY/.test(pubs.own.publicKey), JSON.stringify(pubs.own));
    assert.strictEqual(pubs.requireTrusted, false);
    const sp = await admin.post('/projects', { code: 'SIGN_P', name: 'Signed package source', domain: 'common' });
    assert.strictEqual(sp.status, 201, sp.text);
    assert.strictEqual((await admin.post('/scripts', { code: 'BS_SignP', name: 'Echo', projectId: sp.body.id, source: 'return input;' })).status, 201);
    const b = await admin.post('/packages/build', { projectId: sp.body.id, name: 'SignedPkg', version: '1.0.0' });
    assert.strictEqual(b.status, 201, b.text);
    assert.strictEqual(b.body.signed, true); assert.deepStrictEqual(b.body.signer, { keyId: pubs.own.keyId, name: b.body.signer.name, trusted: true });
    const doc = JSON.parse((await admin.get('/packages/' + b.body.id + '/export')).text);
    assert.ok(doc.signature && doc.signature.algorithm === 'ed25519' && doc.signature.keyId === pubs.own.keyId, 'exported with its signature');
    const imp = (d) => request('POST', '/api/packages/import', JSON.stringify(d), { token, contentType: 'text/plain' });
    const variant = (version, change) => { const d = JSON.parse(JSON.stringify(doc)); d.manifest.version = version; if (change) change(d); d.checksum = sumOf(d.manifest, d.contents); return d; };
    // Changed after signing: the checksum is made new, the signature cannot be.
    const forged = await imp(variant('1.0.1'));
    assert.strictEqual(forged.status, 400); assert.ok(/signature does not match/.test(forged.body.error), forged.text);
    // Another publisher signs its own package: accepted but not trusted (while trust is not required).
    const other = crypto.generateKeyPairSync('ed25519');
    const otherPem = other.publicKey.export({ type: 'spki', format: 'pem' });
    const signedBy = (d) => { d.signature = { algorithm: 'ed25519', publisher: 'Other Plant', publicKey: otherPem, value: crypto.sign(null, Buffer.from(d.checksum), other.privateKey).toString('base64') }; return d; };
    const o1 = await imp(signedBy(variant('2.0.0')));
    assert.strictEqual(o1.status, 201, o1.text); assert.strictEqual(o1.body.signer.trusted, false); assert.strictEqual(o1.body.signer.name, 'Other Plant');
    const unsigned = variant('2.0.1'); delete unsigned.signature;
    // Only trusted publishers: unsigned and untrusted packages are refused until the publisher is trusted.
    assert.strictEqual((await admin.put('/settings', { packages: { requireTrusted: true } })).status, 200);
    try {
      assert.strictEqual((await imp(unsigned)).status, 403, 'unsigned refused');
      const o2 = await imp(signedBy(variant('2.1.0')));
      assert.strictEqual(o2.status, 403); assert.ok(/Other Plant .* is not trusted/.test(o2.body.error), o2.text);
      assert.strictEqual((await op.post('/packages/publishers', { name: 'Other Plant', publicKey: otherPem })).status, 403);
      assert.strictEqual((await admin.post('/packages/publishers', { name: 'Mine', publicKey: pubs.own.publicKey })).status, 400, 'own key is always trusted');
      assert.strictEqual((await admin.post('/packages/publishers', { name: 'Bad', publicKey: 'nope' })).status, 400);
      const t = await admin.post('/packages/publishers', { name: 'Other Plant', publicKey: otherPem });
      assert.strictEqual(t.status, 201, t.text);
      const o3 = await imp(signedBy(variant('2.1.0')));
      assert.strictEqual(o3.status, 201, o3.text); assert.strictEqual(o3.body.signer.trusted, true);
      assert.ok((await admin.get('/packages/publishers')).body.trusted.some((p) => p.keyId === t.body.keyId));
      assert.strictEqual((await admin.delete('/packages/publishers/' + t.body.keyId)).status, 200);
      assert.strictEqual((await imp(signedBy(variant('2.2.0')))).status, 403, 'no longer trusted');
    } finally {
      await admin.put('/settings', { packages: { requireTrusted: false } });
    }
    assert.ok((await admin.get('/logs/audit?action=package.publisher.trust&limit=5')).body.items.length >= 1, 'trust audited');
  });
  await test('application lifecycle: duplicate with every reference renamed (data models shared), archive and restore, owner', async () => {
    const pr = await admin.post('/projects', { code: 'LIFE_A', name: 'Lifecycle app', domain: 'common', industry: 'Manufacturing' });
    assert.strictEqual(pr.status, 201, pr.text); assert.strictEqual(pr.body.owner, 'admin'); assert.strictEqual(pr.body.industry, 'Manufacturing');
    const pid = pr.body.id;
    assert.strictEqual((await admin.post('/scripts', { code: 'BS_Life', name: 'Double', projectId: pid, source: 'return { y: input.x * 2 };' })).status, 201);
    assert.strictEqual((await admin.post('/activities', { code: 'BA_Life', name: 'Double', type: 'scripting', script: 'BS_Life', projectId: pid })).status, 201);
    assert.strictEqual((await admin.post('/workflows', { code: 'WF_Life', name: 'Flow', projectId: pid, definition: { nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'activity', ref: 'BA_Life' }, { id: 'e', type: 'end' }], flows: [{ from: 's', to: 'a' }, { from: 'a', to: 'e' }] } })).status, 201);
    assert.strictEqual((await admin.post('/resources', { kind: 'form', code: 'FORM_Life', name: 'Form', projectId: pid, content: { title: 'x', width: 400, height: 200, controls: [{ id: 'b', type: 'button', x: 10, y: 10, w: 100, h: 30, label: 'Go', action: 'submit' }], submit: { activity: 'BA_Life' } } })).status, 201);
    assert.strictEqual((await admin.post('/resources', { kind: 'datamodel', code: 'DM_Life', name: 'Data', projectId: pid, content: { tables: [{ name: 'life_t', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'n', type: 'varchar', length: 20 }] }] } })).status, 201);
    // Duplicate
    assert.strictEqual((await admin.post('/projects/' + pid + '/duplicate', { code: 'LIFE_A' })).status, 409, 'code taken');
    const d = await admin.post('/projects/' + pid + '/duplicate', { code: 'LIFE_B', name: 'Lifecycle copy', suffix: 'B' });
    assert.strictEqual(d.status, 201, d.text);
    assert.deepStrictEqual(d.body.copied, { scripts: 1, activities: 1, workflows: 1, resources: 1 }); assert.strictEqual(d.body.dataModelsShared, 1);
    assert.strictEqual(d.body.project.counts.activities, 1); assert.strictEqual(d.body.project.owner, 'admin');
    const wfB = (await admin.get('/workflows')).body.items.find((w) => w.code === 'WF_Life_B');
    assert.ok(wfB, 'workflow copied');
    const wfDef = (await admin.get('/workflows/' + wfB.id)).body.definition;
    assert.strictEqual(wfDef.nodes.find((n) => n.id === 'a').ref, 'BA_Life_B', 'reference renamed');
    const formB = (await admin.get('/resources?projectId=' + d.body.id)).body.items.find((x) => x.code === 'FORM_Life_B');
    assert.strictEqual((await admin.get('/resources/' + formB.id)).body.content.submit.activity, 'BA_Life_B');
    assert.strictEqual((await admin.post('/projects/' + pid + '/duplicate', { code: 'LIFE_C', suffix: 'B' })).status, 409, 'copied codes would clash');
    assert.strictEqual((await admin.post('/projects/' + d.body.id + '/deploy')).status, 200);
    const run = await runExec(admin, 'workflow', 'WF_Life_B', { x: 21 });
    assert.strictEqual(run.status, 'completed', run.error); assert.strictEqual(run.output.y, 42, 'the copy runs its own script');
    // Owner
    assert.strictEqual((await admin.put('/projects/' + pid + '/owner', { owner: 'nobody_here' })).status, 400);
    const ow = await admin.put('/projects/' + pid + '/owner', { owner: 'operator3' });
    assert.strictEqual(ow.status, 200, ow.text); assert.strictEqual(ow.body.owner, 'operator3');
    // Archive and restore
    assert.strictEqual((await admin.post('/projects/' + d.body.id + '/archive')).status, 409, 'deployed projects are stopped first');
    const ar = await admin.post('/projects/' + pid + '/archive');
    assert.strictEqual(ar.status, 200, ar.text); assert.strictEqual(ar.body.status, 'archived');
    assert.ok(!(await admin.get('/projects')).body.items.some((p) => p.id === pid), 'not listed');
    assert.ok((await admin.get('/projects?archived=1')).body.items.some((p) => p.id === pid), 'listed when asked for');
    assert.strictEqual((await admin.post('/resources', { kind: 'form', code: 'FORM_Late', name: 'x', projectId: pid, content: { title: 'x', controls: [] } })).status, 409, 'nothing saved into it');
    assert.strictEqual((await admin.post('/projects/' + pid + '/deploy')).status, 409);
    const rs = await admin.post('/projects/' + pid + '/restore');
    assert.strictEqual(rs.status, 200, rs.text); assert.strictEqual(rs.body.status, 'stopped');
    assert.strictEqual((await op.post('/projects/' + pid + '/archive')).status, 403);
    const audit = (await admin.get('/logs/audit?resourceType=project&resourceId=LIFE_A&limit=20')).body.items.map((x) => x.action);
    assert.ok(['project.archive', 'project.restore', 'project.owner'].every((a) => audit.indexOf(a) >= 0), audit.join(','));
  });
  await test('workflow steps: an HTTP call to a local service, data steps without an activity, an AI task, waiting for a Business Event', async () => {
    const http = require('http');
    const got = [];
    const svc = http.createServer((req, res) => {
      let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
        got.push({ method: req.method, url: req.url, body: b ? JSON.parse(b) : null });
        res.setHeader('Content-Type', 'application/json');
        if (/missing/.test(req.url)) { res.statusCode = 404; return res.end('{"error":"no such lot"}'); }
        if (/v1\/chat\/completions/.test(req.url)) return res.end(JSON.stringify({ model: 'local-test', choices: [{ message: { role: 'assistant', content: 'Lot looks fine' } }] }));
        res.end(JSON.stringify({ lot: req.url.split('/').pop(), weight: 12.5 }));
      });
    });
    await new Promise((r) => svc.listen(0, '127.0.0.1', r));
    const port = svc.address().port;
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_WfSteps', name: 'Workflow steps', projectId: ids.testProject, content: { tables: [{ name: 'wfs_lot', columns: [
      { name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'lot', type: 'varchar', length: 20 }, { name: 'weight', type: 'decimal', precision: 10, scale: 2, nullable: true }, { name: 'note', type: 'varchar', length: 100, nullable: true }] }] } });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const N = (id, type, o) => Object.assign({ id, type, name: id }, o || {});
    const F = (from, to, o) => Object.assign({ id: from + '_' + to, from, to }, o || {});
    const def = { nodes: [N('s', 'start'), N('h', 'http', { method: 'GET', url: 'http://127.0.0.1:' + port + '/lots/{{lot}}', output: 'scale' }),
      N('ins', 'data', { op: 'insert', table: 'wfs_lot', values: { lot: 'lot', weight: 'scale.body.weight' }, output: 'added' }),
      N('ask', 'ai', { system: 'Answer in one sentence.', prompt: 'Lot {{lot}} weighs {{scale.body.weight}} kg. Is that fine?', output: 'verdict' }),
      N('q', 'data', { op: 'query', table: 'wfs_lot', filters: [{ column: 'lot', value: 'lot' }], output: 'rows' }),
      N('upd', 'data', { op: 'update', table: 'wfs_lot', key: 'rows[0].id', values: { note: 'verdict' } }),
      N('w', 'wait', { event: 'sample.quality.checked', condition: 'event.lot == lot', timeoutSec: 30, output: 'check' }), N('e', 'end')],
    flows: [F('s', 'h'), F('h', 'ins'), F('ins', 'ask'), F('ask', 'q'), F('q', 'upd'), F('upd', 'w'), F('w', 'e')] };
    const bad = await admin.post('/workflows', { code: 'WF_StepsBad', name: 'x', projectId: ids.testProject, definition: { nodes: [N('s', 'start'), N('h', 'http', { url: 'ftp://x' }), N('e', 'end')], flows: [F('s', 'h'), F('h', 'e')] } });
    assert.strictEqual(bad.status, 400); assert.ok(/needs the address/.test(JSON.stringify(bad.body)), bad.text);
    assert.strictEqual((await admin.post('/workflows', { code: 'WF_Steps', name: 'Steps', projectId: ids.testProject, definition: def })).status, 201);
    const outside = { nodes: [N('s', 'start'), N('h', 'http', { url: 'http://8.8.8.8/x', onError: 'path' }), N('ok', 'end'), N('x', 'error', { message: '{{lastError}}' })], flows: [F('s', 'h'), F('h', 'ok'), F('h', 'x', { isError: true })] };
    assert.strictEqual((await admin.post('/workflows', { code: 'WF_StepsOut', name: 'Outside', projectId: ids.testProject, definition: outside })).status, 201);
    await admin.post('/projects/' + ids.testProject + '/deploy');
    await admin.put('/settings', { ai: { enabled: true, endpoint: 'http://127.0.0.1:' + port, model: 'local-test', timeoutMs: 10000, maxTokens: 200, temperature: 0.2 } });
    try {
      const r = await admin.post('/executions', { type: 'workflow', target: 'WF_Steps', input: { lot: 'W9' } });
      assert.strictEqual(r.status, 201, r.text);
      await waitFor(async () => (await admin.get('/executions/' + r.body.id)).body.logs.some((l) => /Waiting for sample\.quality\.checked/.test(l.message)), 15000, 'waiting for the event');
      await admin.post('/events/publish', { code: 'sample.quality.checked', payload: { ok: true, lot: 'OTHER' } });
      await sleep(500);
      assert.strictEqual((await admin.get('/executions/' + r.body.id)).body.status, 'running', 'another lot does not end the wait');
      await admin.post('/events/publish', { code: 'sample.quality.checked', payload: { ok: true, lot: 'W9' } });
      const done = await waitFor(async () => { const x = (await admin.get('/executions/' + r.body.id)).body; return x.status === 'completed' || x.status === 'failed' ? x : null; }, 15000, 'workflow ends');
      assert.strictEqual(done.status, 'completed', done.error);
      assert.strictEqual(done.output.scale.status, 200); assert.strictEqual(done.output.verdict, 'Lot looks fine'); assert.deepStrictEqual(done.output.check, { ok: true, lot: 'W9' });
      const row = (await admin.post('/data/query', { table: 'wfs_lot', filters: [{ column: 'lot', value: 'W9' }] })).body.items[0];
      assert.ok(row && Number(row.weight) === 12.5 && row.note === 'Lot looks fine', JSON.stringify(row));
      assert.ok(got.some((g) => g.url === '/lots/W9') && got.some((g) => /chat\/completions/.test(g.url)), JSON.stringify(got.map((g) => g.url)));
      const out = await runExec(admin, 'workflow', 'WF_StepsOut', {});
      assert.strictEqual(out.status, 'failed'); assert.ok(/not on this computer or in the allowed networks/.test(out.error), out.error);
      // Without ai.use the AI step is refused (operator3 runs it).
      const opRun = await runExec(op, 'workflow', 'WF_Steps', { lot: 'W10' });
      assert.ok(opRun.status === 'failed' && /ai\.use|permission/.test(opRun.error), opRun.status + ' ' + opRun.error);
    } finally {
      await admin.put('/settings', { ai: { enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2 } });
      svc.close();
    }
  });
  await test('incremental and encrypted backups: only changed tables, a passphrase, a restore of the whole chain', async () => {
    const full = (await admin.post('/backups')).body;
    assert.strictEqual(full.kind, 'full');
    await admin.post('/enterprises', { code: 'INC1', name: 'Made after the full backup' });
    const inc = await admin.post('/backups', { kind: 'incremental' });
    assert.strictEqual(inc.status, 201, inc.text); assert.strictEqual(inc.body.kind, 'incremental');
    const rows = (await admin.get('/backups')).body.items;
    const incRow = rows.find((x) => x.fileName === inc.body.fileName);
    assert.ok(incRow.changed && incRow.changed.tables >= 1, 'changed tables recorded');
    assert.ok(incRow.changed.tables < 20, 'only the changed tables were dumped: ' + incRow.changed.tables);
    assert.ok(incRow.baseId && incRow.parentId, 'incremental backup is linked to its chain');
    assert.ok(fs.statSync(path.join(ROOT, 'data', 'test', 'backups', inc.body.fileName)).size < fs.statSync(path.join(ROOT, 'data', 'test', 'backups', full.fileName)).size, 'smaller than the full backup');

    // encryption with the installation key, then with a passphrase
    assert.strictEqual((await admin.put('/settings', { backup: { encrypt: true } })).status, 200);
    await admin.post('/enterprises', { code: 'INC2', name: 'Made after the first increment' });
    const enc = (await admin.post('/backups', { kind: 'incremental' })).body;
    assert.ok(enc.encrypted && /\.sql\.gz\.enc$/.test(enc.fileName), 'encrypted file: ' + enc.fileName);
    const raw = fs.readFileSync(path.join(ROOT, 'data', 'test', 'backups', enc.fileName));
    assert.strictEqual(raw.slice(0, 8).toString(), 'EAGLEBK1');
    assert.ok(raw.indexOf('INC2') < 0 && raw.indexOf('INSERT') < 0, 'no plain text in the file');
    assert.strictEqual((await admin.post('/backups/' + enc.fileName + '/verify')).body.ok, true);

    assert.strictEqual((await admin.put('/backups/passphrase', { passphrase: 'Backup#Phrase2026', password: 'wrong' })).status, 400, 'needs the user password');
    assert.strictEqual((await op.put('/backups/passphrase', { passphrase: 'Backup#Phrase2026', password: 'x' })).status, 403);
    assert.strictEqual((await admin.put('/backups/passphrase', { passphrase: 'short', password: ADMIN.password })).status, 400, 'at least 12 characters');
    const ps = await admin.put('/backups/passphrase', { passphrase: 'Backup#Phrase2026', password: ADMIN.password });
    assert.strictEqual(ps.status, 200, ps.text); assert.strictEqual(ps.body.passphrase, true);
    assert.strictEqual((await admin.get('/backups')).body.encryption.passphrase, true);
    await admin.post('/enterprises', { code: 'INC3', name: 'Made after the encrypted increment' });
    const pinc = (await admin.post('/backups', { kind: 'incremental' })).body;
    assert.ok(pinc.encrypted && pinc.kind === 'incremental');
    await admin.post('/enterprises', { code: 'LATER', name: 'Made after the last increment' });

    // restoring the last increment applies the full backup and every increment in order
    const r = await admin.post('/backups/' + pinc.fileName + '/restore', { confirm: pinc.fileName });
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.body.applied, [full.fileName, inc.body.fileName, enc.fileName, pinc.fileName]);
    const codes = (await admin.get('/enterprises')).body.items.map((x) => x.code);
    assert.ok(['INC1', 'INC2', 'INC3'].every((c) => codes.indexOf(c) >= 0), 'all increments applied: ' + codes.join(','));
    assert.ok(codes.indexOf('LATER') < 0, 'later data removed');

    // another passphrase cannot open the backups made with the first one; the right one again can
    assert.strictEqual((await admin.put('/backups/passphrase', { passphrase: 'Another#Phrase2026', password: ADMIN.password })).status, 200);
    const wrong = await admin.post('/backups/' + pinc.fileName + '/verify');
    assert.strictEqual(wrong.body.ok, false, 'another passphrase does not open it');
    assert.strictEqual((await admin.post('/backups/' + pinc.fileName + '/restore', { confirm: pinc.fileName })).status, 409);
    assert.strictEqual((await admin.put('/backups/passphrase', { passphrase: 'Backup#Phrase2026', password: ADMIN.password })).status, 200);
    assert.strictEqual((await admin.post('/backups/' + pinc.fileName + '/verify')).body.ok, true, 'the same passphrase opens it again');

    // a damaged increment stops the restore of the chain
    const p = path.join(ROOT, 'data', 'test', 'backups', inc.body.fileName);
    const keep = fs.readFileSync(p);
    fs.writeFileSync(p, Buffer.concat([keep, Buffer.from('x')]));
    assert.strictEqual((await admin.post('/backups/' + pinc.fileName + '/restore', { confirm: pinc.fileName })).status, 409, 'damaged chain refused');
    fs.writeFileSync(p, keep);

    assert.strictEqual((await admin.put('/backups/passphrase', { passphrase: '', password: ADMIN.password })).status, 200);
    assert.strictEqual((await admin.put('/settings', { backup: { encrypt: false } })).status, 200);
    const audit = (await admin.get('/logs/audit?action=backup.passphrase&limit=20')).body.items;
    assert.ok(audit.length >= 3, 'passphrase changes audited');
    // Without the passphrase, backups made with it no longer open; a new full backup is plain again.
    assert.strictEqual((await admin.post('/backups/' + pinc.fileName + '/verify')).body.ok, false);
    const plain = (await admin.post('/backups')).body;
    assert.strictEqual(plain.encrypted, false); assert.strictEqual((await admin.post('/backups/' + plain.fileName + '/verify')).body.ok, true);
  });

  await test('backup recovery: test restores into a scratch database with every table checked, settings saved with backups, recovery history', async () => {
    const rootQ = async (sql, args) => { const conn = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword); try { const [rows] = await conn.query(sql, args || []); return rows; } finally { await conn.end(); } };
    // The restore of the previous test is in the history.
    const hist0 = (await admin.get('/backup-recoveries')).body.items;
    assert.ok(hist0.some((h) => h.kind === 'restore' && h.status === 'completed' && h.applied.length >= 1 && h.username === 'admin'), JSON.stringify(hist0.slice(0, 3)));
    const before = (await admin.get('/settings')).body.config.logging.retentionDays;
    const full = (await admin.post('/backups')).body;
    assert.strictEqual((await admin.post('/enterprises', { code: 'TRMARK', name: 'Made after the full backup' })).status, 201);
    const t1 = await admin.post('/backups/' + full.fileName + '/test-restore');
    assert.strictEqual(t1.status, 200, t1.text);
    assert.strictEqual(t1.body.ok, true, JSON.stringify(t1.body)); assert.ok(t1.body.checked > 50 && t1.body.rows > 100, JSON.stringify(t1.body));
    assert.deepStrictEqual(t1.body.mismatched, []); assert.deepStrictEqual(t1.body.missing, []); assert.ok(Array.isArray(t1.body.busy), 'tables changing during the backup are named');
    assert.ok((await admin.get('/enterprises')).body.items.some((e) => e.code === 'TRMARK'), 'BizDB is not touched by a test restore');
    assert.strictEqual((await rootQ("SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'bizdb_test_restoretest'"))[0].n, 0, 'the scratch database is dropped');
    // A chain: the incremental backup is tested with the full one it builds on.
    const inc = (await admin.post('/backups', { kind: 'incremental' })).body;
    assert.strictEqual(inc.kind, 'incremental', JSON.stringify(inc));
    const t2 = (await admin.post('/backups/' + inc.fileName + '/test-restore')).body;
    assert.strictEqual(t2.ok, true, JSON.stringify(t2)); assert.deepStrictEqual(t2.applied, [full.fileName, inc.fileName]);
    assert.strictEqual((await op.post('/backups/' + inc.fileName + '/test-restore')).status, 403);
    assert.strictEqual((await admin.post('/backups/nope.sql.gz/test-restore')).status, 404);
    const hist = (await admin.get('/backup-recoveries')).body.items;
    assert.ok(hist.filter((h) => h.kind === 'test' && h.status === 'completed').length >= 2, JSON.stringify(hist.slice(0, 3)));
    assert.ok(hist[0].durationMs >= 0 && hist[0].details.checked > 50, JSON.stringify(hist[0]));
    // Settings saved with the backup are put back (not database, paths, network).
    assert.strictEqual((await admin.put('/settings', { logging: { retentionDays: before + 7 } })).status, 200);
    const rs = await admin.post('/backups/' + full.fileName + '/restore-settings');
    assert.strictEqual(rs.status, 200, rs.text); assert.ok(rs.body.sections.indexOf('logging') >= 0 && rs.body.sections.indexOf('database') < 0, JSON.stringify(rs.body));
    assert.strictEqual((await admin.get('/settings')).body.config.logging.retentionDays, before, 'setting back to the backup\'s value');
    assert.ok((await admin.get('/logs/audit?action=backup.test_restore&limit=5')).body.items.length >= 2, 'test restores audited');
  });
  await test('SRS MVP acceptance: an application made without programming — tables, form, rule, approval workflow, dashboard, permissions, package, local deployment, used offline', async () => {
    const step = (n, what) => (m) => n + '. ' + what + (m ? ': ' + m : '');
    // 1. Eagle Engine answers locally (the IDE is its client; no internet is needed).
    assert.strictEqual((await request('GET', '/api/health')).status, 200, step(1, 'open')());
    // 2. A new application: its project.
    const pr = await admin.post('/projects', { code: 'MVP_REQ', name: 'Purchase requests', domain: 'common' });
    assert.strictEqual(pr.status, 201, step(2, 'project')(pr.text)); const pid = pr.body.id;
    // 3. Related tables, visually designed (a data model), made in BizDB.
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Mvp', name: 'Purchase data', projectId: pid, content: { tables: [
      { name: 'mvp_supplier', label: 'Suppliers', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 100 }, { name: 'city', type: 'varchar', length: 60, nullable: true }] },
      { name: 'mvp_request', label: 'Requests', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'title', type: 'varchar', length: 100 },
        { name: 'supplier_id', type: 'int', nullable: true }, { name: 'amount', type: 'decimal', precision: 12, scale: 2 }, { name: 'status', type: 'enum', values: ['submitted', 'approved', 'rejected'] }] }],
    relations: [{ id: 'r1', from: { table: 'mvp_request', column: 'supplier_id' }, to: { table: 'mvp_supplier', column: 'id' } }] } });
    assert.strictEqual(dm.status, 201, step(3, 'data model')(dm.text));
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200, step(3, 'tables made')());
    assert.strictEqual((await admin.post('/data/tables/mvp_supplier/rows', { values: { name: 'Acme Parts', city: 'Lyon' } })).status, 201);
    // 4-5. A form designed visually and bound to the database through a Business Activity (no code: the data.insert handler).
    assert.strictEqual((await admin.post('/activities', { code: 'BA_MvpRequest', name: 'Submit request', type: 'simple', handler: 'data.insert', projectId: pid, config: { table: 'mvp_request' }, grants: ['database.manage:mvp_request'] })).status, 201, step(5, 'activity')());
    const form = await admin.post('/resources', { kind: 'form', code: 'FORM_MvpRequest', name: 'Request form', projectId: pid, content: { title: 'Purchase request', width: 600, height: 300,
      controls: [{ id: 'c1', type: 'text', x: 20, y: 20, w: 260, h: 56, label: 'Title', bind: 'values.title', required: true }, { id: 'c2', type: 'number', x: 20, y: 90, w: 260, h: 56, label: 'Amount', bind: 'values.amount' },
        { id: 'c3', type: 'button', x: 20, y: 160, w: 140, h: 34, label: 'Submit', action: 'submit' }], submit: { activity: 'BA_MvpRequest', resultTo: 'result' } } });
    assert.strictEqual(form.status, 201, step(4, 'form')(form.text));
    // 6. A business rule: a decision table says which requests need a manager.
    const dc = await admin.post('/resources', { kind: 'decision', code: 'DC_MvpApproval', name: 'Approval rule', projectId: pid, content: { hitPolicy: 'FIRST',
      inputs: [{ label: 'Amount', expression: 'amount', type: 'number' }], outputs: [{ name: 'approval' }], rules: [{ inputEntries: ['>= 1000'], outputEntries: ['"manager"'] }, { inputEntries: ['-'], outputEntries: ['"auto"'] }] } });
    assert.strictEqual(dc.status, 201, step(6, 'rule')(dc.text));
    // 7. An approval workflow: the rule decides; big requests go to an approver; the status is set by data.update steps.
    for (const [code, values] of [['BA_MvpApprove', { status: 'approved' }], ['BA_MvpReject', { status: 'rejected' }]]) {
      assert.strictEqual((await admin.post('/activities', { code, name: code, type: 'simple', handler: 'data.update', projectId: pid, config: { table: 'mvp_request', values }, grants: ['database.manage:mvp_request'] })).status, 201);
    }
    const wf = await admin.post('/workflows', { code: 'WF_MvpApprove', name: 'Approve request', projectId: pid, definition: {
      nodes: [{ id: 's', type: 'start' }, { id: 'rule', type: 'decision', ref: 'DC_MvpApproval', input: { amount: 'amount' }, output: 'rule' }, { id: 'g', type: 'exclusive' },
        { id: 'ask', type: 'task', kind: 'approval', assignee: 'role:mvp_approver', title: 'Approve request {{key}} ({{amount}})' }, { id: 'g2', type: 'exclusive' },
        { id: 'ok', type: 'activity', ref: 'BA_MvpApprove', input: { key: 'key' } }, { id: 'no', type: 'activity', ref: 'BA_MvpReject', input: { key: 'key' } },
        { id: 'tell', type: 'notify', recipients: ['role:mvp_clerk'], title: 'Request {{key}} decided' }, { id: 'e', type: 'end' }],
      flows: [{ from: 's', to: 'rule' }, { from: 'rule', to: 'g' }, { from: 'g', to: 'ask', condition: 'rule.approval == "manager"' }, { from: 'g', to: 'ok', isDefault: true },
        { from: 'ask', to: 'g2' }, { from: 'g2', to: 'no', condition: 'task.decision == "rejected"' }, { from: 'g2', to: 'ok', isDefault: true },
        { from: 'ok', to: 'tell' }, { from: 'no', to: 'tell' }, { from: 'tell', to: 'e' }] } });
    assert.strictEqual(wf.status, 201, step(7, 'workflow')(wf.text));
    // 8. A dashboard over the requests.
    const db = await admin.post('/resources', { kind: 'dashboard', code: 'DB_Mvp', name: 'Requests overview', projectId: pid, content: { title: 'Requests', width: 700, height: 300, controls: [
      { id: 'k1', type: 'kpi', x: 10, y: 10, w: 200, h: 100, label: 'Requests', table: 'mvp_request', agg: 'count' },
      { id: 'c1', type: 'chart', x: 230, y: 10, w: 420, h: 260, label: 'By status', table: 'mvp_request', xField: 'status', agg: 'count', chart: 'bar' }] } });
    assert.strictEqual(db.status, 201, step(8, 'dashboard')(db.text));
    // 9. Permissions: a clerk role and an approver role; the application is only for them.
    const clerkRole = await admin.post('/roles', { code: 'mvp_clerk', name: 'Request clerk', permissions: ['executions.run', 'executions.view', 'database.view'] });
    const apprRole = await admin.post('/roles', { code: 'mvp_approver', name: 'Request approver', permissions: ['executions.view', 'database.view'] });
    assert.strictEqual(clerkRole.status, 201, step(9, 'roles')(clerkRole.text)); assert.strictEqual(apprRole.status, 201);
    assert.strictEqual((await admin.post('/users', { username: 'mvp_clerk1', displayName: 'Clerk', password: 'MvpClerk#2026x', roleIds: [clerkRole.body.id], mustChangePassword: false })).status, 201);
    assert.strictEqual((await admin.post('/users', { username: 'mvp_boss1', displayName: 'Approver', password: 'MvpBoss#2026x', roleIds: [apprRole.body.id], mustChangePassword: false })).status, 201);
    assert.strictEqual((await admin.post('/business', { code: 'MVP_BIZ', name: 'Purchasing', category: 'erp', projectCode: 'MVP_REQ', accessRoles: ['mvp_clerk', 'mvp_approver'] })).status, 201, step(9, 'access roles')());
    const app = await admin.post('/resources', { kind: 'app', code: 'APP_MvpReq', name: 'Purchase Requests', projectId: pid, content: { title: 'Purchase Requests', domain: 'erp', home: 'requests',
      screens: [{ id: 'requests', type: 'table', table: 'mvp_request', title: 'Requests', board: { column: 'status', title: 'title' } }, { id: 'suppliers', type: 'table', table: 'mvp_supplier', title: 'Suppliers', create: true, edit: true },
        { id: 'new', type: 'form', form: 'FORM_MvpRequest', title: 'New request' }, { id: 'dash', type: 'dashboard', resource: 'DB_Mvp', title: 'Overview' }, { id: 'inbox', type: 'tasks', title: 'My tasks' }],
      offline: { enabled: true, tables: [{ table: 'mvp_supplier' }, { table: 'mvp_request' }] } } });
    assert.strictEqual(app.status, 201, step(9, 'application')(app.text));
    // 10. The application package: built from the project, checked when imported (a changed package is refused).
    const pkg = await admin.post('/packages/build', { projectId: pid, name: 'PurchaseRequests', version: '1.0.0' });
    assert.strictEqual(pkg.status, 201, step(10, 'package')(pkg.text));
    ['DM_Mvp', 'FORM_MvpRequest', 'DC_MvpApproval', 'DB_Mvp', 'APP_MvpReq'].forEach((c) => assert.ok(pkg.body.contents.resources.some((x) => x.code === c), step(10, c + ' in the package')()));
    const doc = JSON.parse((await admin.get('/packages/' + pkg.body.id + '/export')).text);
    doc.contents.resources[0].name = 'changed';
    assert.strictEqual((await request('POST', '/api/packages/import', JSON.stringify(doc), { token, contentType: 'text/plain' })).status, 400, step(10, 'package validation')());
    // 11. Deployed on this computer; a second version is a new package version.
    assert.strictEqual((await admin.post('/projects/' + pid + '/deploy')).status, 200, step(11, 'deploy')());
    assert.strictEqual((await admin.post('/packages/build', { projectId: pid, name: 'PurchaseRequests', version: '1.1.0' })).status, 201, step(11, 'version 1.1.0')());
    // The application works: the form submits a request; the rule sends the big one to the approver, who approves it.
    const clerk = client((await login('mvp_clerk1', 'MvpClerk#2026x')).body.token);
    const boss = client((await login('mvp_boss1', 'MvpBoss#2026x')).body.token);
    assert.ok((await clerk.get('/apps')).body.items.some((a) => a.code === 'APP_MvpReq'), step(9, 'the clerk sees the application')());
    assert.ok(!(await op.get('/apps')).body.items.some((a) => a.code === 'APP_MvpReq'), step(9, 'others do not')());
    const sub = await runExec(clerk, 'activity', 'BA_MvpRequest', { values: { title: 'Laptops', amount: 2500, status: 'submitted' } });
    assert.strictEqual(sub.status, 'completed', step(5, 'form submit')(sub.error));
    const reqRow = (await admin.post('/data/query', { table: 'mvp_request', filters: [{ column: 'title', value: 'Laptops' }] })).body.items[0];
    assert.ok(reqRow && reqRow.status === 'submitted', step(5, 'row in BizDB')());
    const run = await admin.post('/executions', { type: 'workflow', target: 'WF_MvpApprove', input: { key: reqRow.id, amount: 2500 } });
    assert.strictEqual(run.status, 201, run.text);
    const task = await waitFor(async () => (await boss.get('/tasks?status=pending,in_progress')).body.items.find((t) => /Approve request/.test(t.title)), 15000, step(7, 'approval task')());
    assert.strictEqual((await boss.post('/tasks/' + task.id + '/complete', { decision: 'approved' })).status, 200, step(7, 'approved')());
    const done = await waitFor(async () => { const x = (await admin.get('/executions/' + run.body.id)).body; return x.status === 'completed' || x.status === 'failed' ? x : null; }, 20000, step(7, 'workflow ends')());
    assert.strictEqual(done.status, 'completed', done.error);
    assert.strictEqual((await admin.post('/data/query', { table: 'mvp_request', filters: [{ column: 'id', value: reqRow.id }] })).body.items[0].status, 'approved', step(7, 'status approved')());
    assert.ok((await clerk.get('/messages')).body.items.some((m) => m.title === 'Request ' + reqRow.id + ' decided'), step(7, 'clerk told')());
    const small = await admin.post('/executions', { type: 'workflow', target: 'WF_MvpApprove', input: { key: reqRow.id, amount: 50 } });
    const auto = await waitFor(async () => { const x = (await admin.get('/executions/' + small.body.id)).body; return x.status === 'completed' ? x : null; }, 15000, step(6, 'small request approved by the rule alone')());
    assert.strictEqual(auto.output.rule.approval, 'auto');
    const kpi = await clerk.post('/apps/APP_MvpReq/query', { table: 'mvp_request', aggregates: [{ fn: 'count', column: '*' }] });
    assert.strictEqual(kpi.status, 200, step(8, 'dashboard data')(kpi.text));
    // 12. Opened in the App Runtime and used without the network.
    const out = await runBrowser('runtime-mvp.js', { api: API, adminToken: token, user: 'mvp_clerk1', password: 'MvpClerk#2026x' });
    assert.ok(!out.fatal, out.fatal);
    out.results.forEach((r) => console.log('        ' + (r.ok ? 'ok   ' : 'FAIL ') + r.name + ' (' + (r.ms || 0) + ' ms)' + (r.ok ? '' : '\n          ' + r.error + '\n          screen: ' + String(r.screen).replace(/\s+/g, ' ').slice(0, 300))));
    assert.deepStrictEqual(out.results.filter((r) => !r.ok).map((r) => r.name), [], step(12, 'offline use')());
    assert.strictEqual(out.results.length, 4);
  });

  await test('SRS 6.2 performance: API and database measured now, workflow runs, App Runtime screen timings and package installs, kept with the hardware and workload', async () => {
    assert.strictEqual((await op.post('/performance/samples', { kind: 'form', ref: 'TEST/form', ms: 420 })).status, 204);
    assert.strictEqual((await op.post('/performance/samples', { kind: 'deployment', ms: 5 })).status, 400, 'only forms and dashboards are reported by clients');
    assert.strictEqual((await op.post('/performance/samples', { kind: 'form', ms: -1 })).status, 400);
    const c = await admin.post('/performance/check');
    assert.strictEqual(c.status, 200, c.text);
    const by = {}; c.body.results.forEach((r) => { by[r.id] = r; });
    assert.deepStrictEqual(Object.keys(by), ['api', 'query', 'workflow', 'form', 'dashboard', 'deployment']);
    console.log('        ' + c.body.results.map((r) => r.id + ' p95 ' + r.p95 + ' ms (n=' + r.n + ', target ' + r.target + ')').join('; '));
    console.log('        on ' + c.body.hardware.cpu + ', ' + c.body.hardware.cores + ' cores, ' + c.body.hardware.memoryGb + ' GB, ' + c.body.hardware.os + '; BizDB ' + c.body.workload.databaseMb + ' MB');
    assert.strictEqual(by.api.n, 30); assert.ok(by.api.ok === true, 'API: ' + JSON.stringify(by.api));
    assert.strictEqual(by.query.n, 20); assert.ok(by.query.ok === true, 'query: ' + JSON.stringify(by.query));
    assert.ok(by.workflow.n > 0 && by.workflow.ok === true, 'workflow runs: ' + JSON.stringify(by.workflow));
    assert.ok(by.form.n >= 2 && by.dashboard.n >= 1, 'App Runtime timings: ' + JSON.stringify([by.form, by.dashboard]));
    assert.ok(by.deployment.n >= 1 && by.deployment.ok === true, 'package installs: ' + JSON.stringify(by.deployment));
    assert.ok(c.body.hardware.cores > 0 && c.body.hardware.mysql && c.body.workload.databaseMb > 0 && c.body.workload.activeUsers > 0, JSON.stringify([c.body.hardware, c.body.workload]));
    const list = await admin.get('/performance');
    assert.strictEqual(list.body.runs[0].id, c.body.id); assert.strictEqual(list.body.targets.length, 6);
    assert.strictEqual((await client((await login('kb_user', 'KbReader#2026x')).body.token).post('/performance/check')).status, 403, 'needs monitoring.view');
  });

  console.log('\nISO standards');
  const isoSql = async (sql, args) => {
    const conn = await mysqlInstance.rootConnect(config.ensureSecrets().dbRootPassword);
    try { const [rows] = await conn.query(sql, args || []); return rows; } finally { await conn.end(); }
  };
  await test('ISO/IEC 27001 A.8.15: the audit trail is a hash chain that survives a restore and reveals changed or removed records', async () => {
    const ok = (await admin.get('/iso/audit-chain')).body;
    assert.strictEqual(ok.ok, true, JSON.stringify(ok.breaks)); assert.ok(ok.checked > 50, 'records checked: ' + ok.checked);
    assert.strictEqual((await op.get('/iso/audit-chain')).status, 403, 'needs audit.view');
    const rows = await isoSql('SELECT * FROM bizdb_test.audit_log WHERE row_hash IS NOT NULL ORDER BY id DESC LIMIT 20');
    const victim = rows[10];
    await isoSql('UPDATE bizdb_test.audit_log SET details = ? WHERE id = ?', ['{"forged":true}', victim.id]);
    let v = (await admin.get('/iso/audit-chain')).body;
    assert.strictEqual(v.ok, false); assert.strictEqual(v.breaks[0].id, victim.id); assert.ok(/content/.test(v.breaks[0].reason), v.breaks[0].reason);
    await isoSql('UPDATE bizdb_test.audit_log SET details = ? WHERE id = ?', [victim.details, victim.id]);
    assert.strictEqual((await admin.get('/iso/audit-chain')).body.ok, true, 'the original content verifies again');
    await isoSql('DELETE FROM bizdb_test.audit_log WHERE id = ?', [victim.id]);
    v = (await admin.get('/iso/audit-chain')).body;
    assert.strictEqual(v.ok, false); assert.strictEqual(v.breaks[0].id, rows[9].id, 'the record after the removed one no longer links'); assert.ok(/link/.test(v.breaks[0].reason));
    const cols = Object.keys(victim);
    await isoSql('INSERT INTO bizdb_test.audit_log (' + cols.join(', ') + ') VALUES (?)', [cols.map((c) => victim[c])]);
    assert.strictEqual((await admin.get('/iso/audit-chain')).body.ok, true);
    await admin.post('/enterprises', { code: 'CHAIN', name: 'Chained after the check' });
    const last = (await isoSql("SELECT prev_hash, row_hash FROM bizdb_test.audit_log ORDER BY id DESC LIMIT 2"));
    assert.strictEqual(last[0].prev_hash, last[1].row_hash, 'a new record links to the one before it');
  });

  await test('ISO/IEC 27001 A.5.17: recent passwords cannot be reused and an old password must be changed at sign-in', async () => {
    const roles = (await admin.get('/roles')).body.items;
    const c = await admin.post('/users', { username: 'isouser1', displayName: 'ISO User', password: 'Isolation#2026a', roleIds: [roles.find((x) => x.code === 'read_only').id], mustChangePassword: false });
    assert.strictEqual(c.status, 201, c.text);
    let u = client((await login('isouser1', 'Isolation#2026a')).body.token);
    assert.strictEqual((await u.post('/auth/password', { currentPassword: 'Isolation#2026a', newPassword: 'Isolation#2026b' })).status, 200);
    u = client((await login('isouser1', 'Isolation#2026b')).body.token);
    const back = await u.post('/auth/password', { currentPassword: 'Isolation#2026b', newPassword: 'Isolation#2026a' });
    assert.strictEqual(back.status, 400); assert.ok(/not used recently/.test(back.text), back.text);
    assert.strictEqual((await u.post('/auth/password', { currentPassword: 'Isolation#2026b', newPassword: 'Isolation#2026c' })).status, 200);
    assert.strictEqual((await isoSql("SELECT COUNT(*) AS n FROM bizdb_test.password_history h JOIN bizdb_test.users x ON x.id = h.user_id WHERE x.username = 'isouser1'"))[0].n, 2);
    assert.strictEqual((await admin.put('/security/policy', { security: { passwordMaxAgeDays: 9999 } })).status, 400, 'out of range');
    assert.strictEqual((await admin.put('/security/policy', { security: { passwordMaxAgeDays: 30 } })).status, 200);
    try {
      await isoSql("UPDATE bizdb_test.users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 40 DAY) WHERE username = 'isouser1'");
      const r = await login('isouser1', 'Isolation#2026c');
      assert.strictEqual(r.status, 200); assert.strictEqual(r.body.user.mustChangePassword, true, 'expired password must be changed');
      const a = (await admin.get('/logs/audit?limit=20')).body.items;
      assert.ok(a.some((x) => x.action === 'auth.password.expired'), 'expiry audited');
    } finally { await admin.put('/security/policy', { security: { passwordMaxAgeDays: 0 } }); }
  });

  let qa;
  await test('ISO conformance: live checks of 27001 and 9001, recorded reviews, and an evidence report with its checksum audited', async () => {
    const roles = (await admin.get('/roles')).body.items;
    assert.strictEqual((await admin.post('/users', { username: 'qa1', displayName: 'Quality One', password: 'Quality#2026qa', roleIds: [roles.find((x) => x.code === 'quality_inspector').id], mustChangePassword: false })).status, 201);
    qa = client((await login('qa1', 'Quality#2026qa')).body.token);
    assert.strictEqual((await op.get('/iso/conformance')).status, 403, 'needs iso.view');
    const a = (await qa.get('/iso/conformance')).body;
    assert.deepStrictEqual(a.groups.map((g) => g.id), ['iso27001', 'iso9001', 'iec62264', 'formats']);
    const find = (x, id) => x.groups.reduce((l, g) => l.concat(g.checks), []).find((c) => c.id === id);
    assert.strictEqual(find(a, 'audit-chain').status, 'pass', find(a, 'audit-chain').detail);
    assert.strictEqual(find(a, 'password-storage').status, 'pass');
    assert.notStrictEqual(find(a, 'backup').status, 'fail', find(a, 'backup').detail);
    assert.strictEqual(find(a, 'access-review').status, 'warn');
    assert.strictEqual(find(a, 'internal-audit').status, 'warn');
    assert.ok(a.score > 0 && a.score <= 100);
    assert.strictEqual((await qa.post('/iso/reviews/access-review', { note: 'x' })).status, 403, 'an access review needs users.manage');
    assert.strictEqual((await admin.post('/iso/reviews/access-review', { note: 'All accounts checked' })).status, 201);
    assert.strictEqual((await qa.post('/iso/reviews/internal-audit', {})).status, 400, 'scope and findings are required');
    assert.strictEqual((await qa.post('/iso/reviews/internal-audit', { note: 'QMS audit: production and design control' })).status, 201);
    const b = (await qa.get('/iso/conformance')).body;
    assert.strictEqual(find(b, 'access-review').status, 'pass'); assert.strictEqual(find(b, 'internal-audit').status, 'pass');
    const rev = (await admin.get('/logs/audit?limit=50')).body.items.find((x) => x.action === 'iso.access.review');
    const det = typeof rev.details === 'string' ? JSON.parse(rev.details) : rev.details;
    assert.ok(det.users.some((x) => x.username === 'qa1' && x.roles.indexOf('quality_inspector') >= 0), 'the reviewed users and roles are kept as evidence');
    const ev = await qa.get('/iso/evidence');
    assert.strictEqual(ev.status, 200); assert.ok(/attachment/.test(ev.headers['content-disposition']));
    assert.strictEqual(ev.headers['x-content-sha256'], require('crypto').createHash('sha256').update(ev.text).digest('hex'));
    assert.strictEqual(ev.body.generatedBy, 'qa1');
    const exp = (await admin.get('/logs/audit?limit=20')).body.items.find((x) => x.action === 'iso.evidence.export');
    assert.ok(exp && JSON.stringify(exp.details).indexOf(ev.headers['x-content-sha256']) >= 0, 'the export and its checksum are audited');
  });

  await test('ISO 9001 8.3.4: design changes are reviewed by someone other than their author', async () => {
    const pend = (await qa.get('/iso/design-changes?days=30&pending=1')).body.items;
    const mine = pend.find((x) => x.author === 'admin');
    assert.ok(mine, 'admin made design changes in this run: ' + pend.length);
    assert.strictEqual((await admin.post('/iso/design-changes/' + mine.source + '/' + mine.id, { decision: 'approved' })).status, 403, 'no self-approval');
    assert.strictEqual((await op.post('/iso/design-changes/' + mine.source + '/' + mine.id, { decision: 'approved' })).status, 403, 'needs quality.manage');
    const ok = await qa.post('/iso/design-changes/' + mine.source + '/' + mine.id, { decision: 'approved' });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual((await qa.post('/iso/design-changes/' + mine.source + '/' + mine.id, { decision: 'rejected', comment: 'late' })).status, 409, 'decided once');
    const other = pend.find((x) => x.id !== mine.id || x.source !== mine.source);
    assert.strictEqual((await qa.post('/iso/design-changes/' + other.source + '/' + other.id, { decision: 'rejected' })).status, 400, 'a rejection needs a reason');
    assert.strictEqual((await qa.post('/iso/design-changes/' + other.source + '/' + other.id, { decision: 'rejected', comment: 'Missing unit test' })).status, 200);
    const all = (await qa.get('/iso/design-changes?days=30')).body.items;
    assert.strictEqual(all.find((x) => x.source === mine.source && x.id === mine.id).status, 'approved');
    assert.strictEqual(all.find((x) => x.source === other.source && x.id === other.id).reviewer, 'qa1');
  });

  await test('ISO 9001 10.2: a nonconformity goes through containment, root cause and corrective action, and is closed by an independent verifier', async () => {
    assert.strictEqual((await op.post('/iso/nonconformities', { title: 'x' })).status, 403);
    assert.strictEqual((await qa.post('/iso/nonconformities', { title: ' ' })).status, 400);
    assert.strictEqual((await qa.post('/iso/nonconformities', { title: 'x', dueDate: '13/12/2026' })).status, 400, 'ISO 8601 dates only');
    const c = await qa.post('/iso/nonconformities', { title: 'Seal torque below specification', severity: 'major', source: 'product', owner: 'qa1', dueDate: '2026-12-20' });
    assert.strictEqual(c.status, 201, c.text); assert.ok(/^NCR-\d{4}$/.test(c.body.code)); assert.strictEqual(c.body.status, 'open');
    const id = c.body.id;
    const up = (b, who) => (who || qa).put('/iso/nonconformities/' + id, b);
    assert.strictEqual((await up({ status: 'closed' })).status, 400, 'containment first');
    assert.strictEqual((await up({ status: 'contained', containment: 'Lot 42 quarantined' })).status, 200);
    assert.strictEqual((await up({ status: 'open' })).status, 409, 'no going back');
    assert.strictEqual((await up({ status: 'actioned', rootCause: 'Worn torque tool' })).status, 400, 'corrective action is required too');
    assert.strictEqual((await up({ status: 'analysed', rootCause: 'Worn torque tool' })).status, 200);
    const act = await up({ status: 'actioned', correctiveAction: 'Tool replaced; calibration every 3 months' });
    assert.strictEqual(act.status, 200); assert.strictEqual(act.body.actionBy, 'qa1');
    const self = await up({ status: 'closed', verification: 'Torque within spec on 3 lots' });
    assert.strictEqual(self.status, 403, 'the person who acted cannot verify'); assert.ok(/someone other than/.test(self.text));
    const closed = await up({ status: 'closed', verification: 'Torque within spec on 3 lots' }, admin);
    assert.strictEqual(closed.status, 200, closed.text); assert.strictEqual(closed.body.verifiedBy, 'admin'); assert.ok(closed.body.closedAt);
    assert.strictEqual((await up({ title: 'changed' }, admin)).status, 409, 'a closed record is not changed');
    assert.ok((await qa.get('/iso/nonconformities?status=closed')).body.items.some((x) => x.id === id));
    const a = (await qa.get('/iso/conformance?groups=iso9001')).body;
    const nc = a.groups[0].checks.find((x) => x.id === 'ncr-capa');
    assert.strictEqual(nc.evidence.closed, 1); assert.strictEqual(nc.status, 'pass');
    const trail = (await admin.get('/logs/audit?resourceType=nonconformity&resourceId=' + c.body.code)).body.items;
    assert.ok(trail.length >= 5, 'every step audited: ' + trail.length);
  });

  await test('IEC 62264-1: device groups form the ISA-95 equipment hierarchy, each level below the one above it', async () => {
    const mk = (b) => admin.post('/device-groups', b);
    const site = await mk({ code: 'ISA_SITE', name: 'Plant North', isa95Level: 'site' });
    assert.strictEqual(site.status, 201, site.text);
    const area = (await mk({ code: 'ISA_AREA', name: 'Packaging', parentId: site.body.id, isa95Level: 'area' })).body;
    const folder = (await mk({ code: 'ISA_FOLDER', name: 'Lines (folder)', parentId: area.id })).body;
    const wc = await mk({ code: 'ISA_LINE1', name: 'Line 1', parentId: folder.id, isa95Level: 'work_center' });
    assert.strictEqual(wc.status, 201, 'an unclassified folder in between is allowed: ' + wc.text);
    const bad = await mk({ code: 'ISA_BAD', name: 'Wrong', parentId: wc.body.id, isa95Level: 'site' });
    assert.strictEqual(bad.status, 400); assert.ok(/cannot be placed in Line 1/.test(bad.text), bad.text);
    assert.strictEqual((await mk({ code: 'ISA_BAD2', name: 'x', isa95Level: 'galaxy' })).status, 400);
    assert.strictEqual((await admin.put('/device-groups/' + area.id, { name: 'Packaging', parentId: site.body.id, isa95Level: 'work_unit' })).status, 400, 'a level above its sub-groups');
    const wu = await mk({ code: 'ISA_FILLER', name: 'Filler', parentId: wc.body.id, isa95Level: 'work_unit' });
    assert.strictEqual(wu.status, 201);
    const list = (await admin.get('/device-groups')).body;
    assert.strictEqual(list.items.find((g) => g.code === 'ISA_FILLER').isa95Level, 'work_unit');
    assert.deepStrictEqual(list.isa95Levels.map((l) => l.id), ['site', 'area', 'work_center', 'work_unit']);
    const a = (await admin.get('/iso/conformance?groups=iec62264')).body.groups[0];
    const ck = (id) => a.checks.find((x) => x.id === id);
    assert.strictEqual(ck('hierarchy-order').status, 'pass');
    assert.strictEqual(ck('equipment-hierarchy').evidence.levels.work_unit, 1);
    assert.strictEqual(ck('functional-levels').status, 'info');
    for (const c of ['ISA_FILLER', 'ISA_LINE1', 'ISA_FOLDER', 'ISA_AREA', 'ISA_SITE']) await admin.delete('/device-groups/' + (await admin.get('/device-groups')).body.items.find((g) => g.code === c).id);
  });

  await test('ISO data formats: ISO 4217 currency and ISO 80000 units in ERP settings, ISO 3166-1 country of an enterprise, and their checks', async () => {
    const f = (await op.get('/iso/formats')).body;
    assert.strictEqual(f.countries.length, 249); assert.ok(f.currencies.some((c) => c.code === 'CNY' && c.numeric === '156'));
    assert.ok(f.units.some((u) => u.symbol === 'kWh')); assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(f.now.display), f.now.display);
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(f.now.exchange), f.now.exchange);
    const bad = await admin.put('/appconfig/erp', { values: { general: { currency: 'RMB' } } });
    assert.strictEqual(bad.status, 400, 'RMB is not an ISO 4217 code'); assert.ok(/Base currency/.test(bad.text), bad.text);
    assert.strictEqual((await admin.put('/appconfig/erp', { values: { general: { currency: 'EUR' } } })).status, 200);
    const erp = (await admin.get('/appconfig/erp')).body;
    assert.strictEqual(erp.values.general.currency, 'EUR');
    assert.deepStrictEqual(erp.values.masterData.units.map((u) => u.symbol), ['pcs', 'kg', 'm', 'L'], 'units of measure carry SI symbols');
    let chk = (await admin.get('/iso/conformance?groups=formats')).body.groups[0].checks;
    assert.strictEqual(chk.find((x) => x.id === 'currency').status, 'pass'); assert.strictEqual(chk.find((x) => x.id === 'currency').evidence.currency, 'EUR');
    assert.strictEqual(chk.find((x) => x.id === 'dates').status, 'pass');
    assert.ok(chk.filter((x) => /^ux-/.test(x.id)).length >= 7, 'ISO 9241-110 principles reviewed');
    assert.strictEqual((await admin.put('/appconfig/erp', { values: { masterData: { units: [{ code: 'EA', name: 'Each', symbol: 'pcs' }, { code: 'BOX', name: 'Box', symbol: '' }] } } })).status, 200);
    chk = (await admin.get('/iso/conformance?groups=formats')).body.groups[0].checks;
    const u = chk.find((x) => x.id === 'units');
    assert.strictEqual(u.status, 'warn'); assert.deepStrictEqual(u.evidence.withoutSymbol, ['BOX']);
    assert.strictEqual((await admin.put('/appconfig/erp', { values: { masterData: { units: [{ code: 'BOX', name: 'Box', symbol: 'box' }] } } })).status, 400, 'symbols come from the ISO 80000 list');
    await admin.put('/appconfig/erp', { values: { general: { currency: 'CNY' }, masterData: { units: [{ code: 'EA', name: 'Each', symbol: 'pcs' }, { code: 'KG', name: 'Kilogram', symbol: 'kg' }, { code: 'M', name: 'Metre', symbol: 'm' }, { code: 'L', name: 'Litre', symbol: 'L' }] } } });
    const ent = await admin.post('/enterprises', { code: 'ISO_ENT', name: 'ISO Country Test', country: 'cn' });
    assert.strictEqual(ent.status, 201, ent.text);
    const got = (await admin.get('/enterprises')).body.items.find((x) => x.code === 'ISO_ENT');
    assert.strictEqual(got.country, 'CN', 'stored as the upper-case alpha-2 code');
    assert.strictEqual((await admin.post('/enterprises', { code: 'ISO_ENT2', name: 'x', country: 'XX' })).status, 400);
  });

  await test('ISO 22400-2 KPIs: OEE, MTBF and MTTR from values or from a unit\'s state intervals, also in expressions', async () => {
    assert.ok((await op.get('/iso/kpis')).body.items.length >= 15);
    const oee = (await op.post('/iso/kpis/oee', { values: { PBT: 480, APT: 420, PRT: 1, PQ: 380, GQ: 361 } })).body;
    assert.strictEqual(oee.percent, 75.21); assert.deepStrictEqual(oee.missing, []);
    const iv = [{ from: '2026-01-01T08:00:00Z', to: '2026-01-01T10:00:00Z', state: 'run' }, { from: '2026-01-01T10:00:00Z', to: '2026-01-01T10:30:00Z', state: 'down' },
      { from: '2026-01-01T10:30:00Z', to: '2026-01-01T12:00:00Z', state: 'run' }, { from: '2026-01-01T12:00:00Z', to: '2026-01-01T13:00:00Z', state: 'planned' }, { from: '2026-01-01T13:00:00Z', to: '2026-01-01T13:20:00Z', state: 'down' }];
    assert.strictEqual((await op.post('/iso/kpis/availability', { intervals: iv })).body.percent, 80.77);
    assert.strictEqual((await op.post('/iso/kpis/mtbf', { intervals: iv })).body.value, 105);
    assert.strictEqual((await op.post('/iso/kpis/mttr', { intervals: iv })).body.value, 25);
    const miss = (await op.post('/iso/kpis/oee', { values: { PBT: 480 } })).body;
    assert.strictEqual(miss.value, null); assert.deepStrictEqual(miss.missing, ['APT', 'PRT', 'PQ', 'GQ']);
    assert.strictEqual((await op.post('/iso/kpis/nope', {})).status, 400);
    const expr = require('../src/ecu/expression');
    assert.strictEqual(expr.evaluate("kpi('oee', vars.s) >= 75", { vars: { s: { PBT: 480, APT: 420, PRT: 1, PQ: 380, GQ: 361 } } }), true);
  });

  await test('encryption at rest: encrypted columns and documents stored sealed, read in clear, keys rotated and data encrypted again (SEC-001)', async () => {
    const id = { name: 'id', type: 'int', unsigned: true, primary: true, autoIncrement: true };
    const model = { tables: [{ name: 'sec_patient', columns: [id, { name: 'name', type: 'varchar', length: 80 }, { name: 'diagnosis', type: 'text', nullable: true, encrypted: true },
      { name: 'phone', type: 'varchar', length: 30, nullable: true }] }], relations: [] };
    const errs = async (m) => (await admin.post('/datamodels/sql', { content: m })).body.errors || [];
    const bad = JSON.parse(JSON.stringify(model)); bad.tables[0].columns[0] = Object.assign({}, id, { encrypted: true }); bad.tables[0].columns[3].unique = true; bad.tables[0].columns[3].encrypted = true;
    const be = await errs(bad);
    assert.ok(be.some((e) => /only text columns/.test(e)) && be.some((e) => /cannot be a key or unique/.test(e)), JSON.stringify(be));
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Secret', name: 'Patients', content: model });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const add = async (v) => (await admin.post('/data/tables/sec_patient/rows', { values: v })).body.insertId;
    const p1 = await add({ name: 'Ann', diagnosis: 'Sprained wrist', phone: '555-0101' });
    await add({ name: 'Bob', diagnosis: null, phone: '555-0102' });
    const raw = async () => isoSql('SELECT id, diagnosis, phone FROM bizdb_test.app_sec_patient ORDER BY id');
    let r = await raw();
    assert.ok(/^ENC1:\d+:/.test(r[0].diagnosis) && r[0].diagnosis.indexOf('Sprained') < 0, 'stored sealed: ' + r[0].diagnosis);
    assert.strictEqual(r[1].diagnosis, null, 'empty stays empty');
    const read = async () => (await admin.get('/data/tables/sec_patient/rows')).body.items.find((x) => x.id === p1);
    assert.strictEqual((await read()).diagnosis, 'Sprained wrist', 'read in clear');
    assert.strictEqual((await admin.post('/data/query', { table: 'sec_patient', filters: [{ column: 'id', value: p1 }] })).body.items[0].diagnosis, 'Sprained wrist');
    assert.strictEqual((await admin.post('/data/query', { table: 'sec_patient', filters: [{ column: 'diagnosis', value: 'Sprained wrist' }] })).status, 400, 'cannot be searched');
    assert.strictEqual((await admin.post('/data/query', { table: 'sec_patient', filters: [{ column: 'diagnosis', op: 'notnull' }] })).body.items.length, 1, 'empty / not empty works');
    assert.strictEqual((await admin.post('/data/query', { table: 'sec_patient', orderBy: 'diagnosis' })).status, 400, 'cannot be sorted');
    await admin.put('/data/tables/sec_patient/rows', { key: p1, values: { diagnosis: 'Healed' } });
    assert.strictEqual((await read()).diagnosis, 'Healed');
    // A column that becomes encrypted: its values are encrypted when the model is applied.
    const cur = (await admin.get('/resources/' + dm.body.id)).body;
    const m2 = JSON.parse(JSON.stringify(model)); m2.tables[0].columns[3].encrypted = true;
    assert.strictEqual((await admin.put('/resources/' + dm.body.id, { name: cur.name, content: m2, baseVersion: cur.version })).status, 200);
    const ap = await admin.post('/resources/' + dm.body.id + '/apply');
    assert.strictEqual(ap.status, 200, ap.text);
    r = await raw();
    assert.ok(r.every((x) => /^ENC1:/.test(x.phone)), 'phones sealed after the apply: ' + JSON.stringify(r));
    assert.strictEqual((await read()).phone, '555-0101');
    // Key management: rotation, values still readable, then everything encrypted with the new key.
    let st = (await admin.get('/security/encryption')).body;
    const k1 = st.keys.find((k) => k.status === 'active');
    assert.ok(k1 && k1.readable && st.columns.some((c) => c.table === 'sec_patient' && c.column === 'diagnosis' && c.encrypted === 1), JSON.stringify(st));
    const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
    assert.strictEqual((await ua.post('/security/encryption/rotate')).status, 403);
    const rot = await admin.post('/security/encryption/rotate');
    assert.strictEqual(rot.status, 200, rot.text); assert.ok(rot.body.active > k1.id);
    assert.strictEqual((await read()).diagnosis, 'Healed', 'readable with the retired key');
    const re = await admin.post('/security/encryption/reencrypt');
    assert.strictEqual(re.status, 200, re.text); assert.ok(re.body.values >= 3, JSON.stringify(re.body));
    r = await raw();
    assert.ok(r.filter((x) => x.diagnosis).every((x) => x.diagnosis.indexOf('ENC1:' + rot.body.active + ':') === 0), 'encrypted again with the new key');
    st = (await admin.get('/security/encryption')).body;
    assert.strictEqual(st.keys.find((k) => k.id === k1.id).status, 'retired'); assert.strictEqual(st.keys.find((k) => k.id === k1.id).values, 0);
    assert.strictEqual((await read()).diagnosis, 'Healed');
    // A value changed outside Eagle Engine is detected.
    await isoSql('UPDATE bizdb_test.app_sec_patient SET diagnosis = ? WHERE id = ?', [r[0].diagnosis.slice(0, -6) + 'AAAA==', p1]);
    assert.strictEqual((await admin.get('/data/tables/sec_patient/rows')).status, 500, 'tampering refused');
    await isoSql('UPDATE bizdb_test.app_sec_patient SET diagnosis = ? WHERE id = ?', [r[0].diagnosis, p1]);
    // Documents: with document encryption on, new content is stored sealed and read back unchanged.
    assert.strictEqual((await admin.put('/settings', { security: { encryptDocuments: true } })).status, 200);
    try {
      const text = 'Patient consent form, signed 2026-12-16';
      const up = await admin.post('/documents', { name: 'consent-sealed.txt', data: Buffer.from(text).toString('base64') });
      assert.strictEqual(up.status, 201, up.text);
      const ch = await isoSql("SELECT c.data FROM bizdb_test.doc_chunks c JOIN bizdb_test.document_versions v ON v.sha256 = c.sha256 WHERE v.document_id = ?", [up.body.id]);
      assert.ok(ch.length && Buffer.from(ch[0].data).slice(0, 8).toString() === 'EAGLEDC1' && Buffer.from(ch[0].data).indexOf('consent') < 0, 'chunk sealed');
      const back = (await admin.get('/documents/' + up.body.id + '/content?format=base64')).body;
      assert.strictEqual(Buffer.from(back.data, 'base64').toString(), text);
      assert.ok((await admin.get('/documents?q=consent')).body.items.some((x) => x.id === up.body.id), 'still found by its text');
      const re2 = await admin.post('/security/encryption/reencrypt');
      assert.ok(re2.body.chunks >= 1, 'older plain documents encrypted too: ' + JSON.stringify(re2.body));
      assert.ok((await admin.get('/security/encryption')).body.documents.encrypted >= re2.body.chunks);
    } finally { await admin.put('/settings', { security: { encryptDocuments: false } }); }
    assert.ok((await admin.get('/logs/audit?action=security.key.rotate&limit=5')).body.items.length >= 1);
  });
  await test('data retention: rows older than a table keeps them are deleted through its rules; rows still referred to are kept (SEC-001)', async () => {
    const id = { name: 'id', type: 'int', unsigned: true, primary: true, autoIncrement: true };
    const model = { tables: [
      { name: 'ret_log', retention: { column: 'at', days: 30 }, columns: [id, { name: 'at', type: 'datetime' }, { name: 'msg', type: 'varchar', length: 60 }] },
      { name: 'ret_note', columns: [id, { name: 'log_id', type: 'int', unsigned: true }, { name: 'text', type: 'varchar', length: 60 }] }
    ], relations: [{ id: 'r1', from: { table: 'ret_note', column: 'log_id' }, to: { table: 'ret_log', column: 'id' } }] };
    const errs = async (m) => (await admin.post('/datamodels/sql', { content: m })).body.errors || [];
    const bad = JSON.parse(JSON.stringify(model)); bad.tables[0].retention = { column: 'msg', days: 0 };
    const be = await errs(bad);
    assert.ok(be.some((e) => /retention needs a date/.test(e)) && be.some((e) => /retention days must be/.test(e)), JSON.stringify(be));
    const dm = await admin.post('/resources', { kind: 'datamodel', code: 'DM_Retain', name: 'Retention', content: model });
    assert.strictEqual(dm.status, 201, dm.text);
    assert.strictEqual((await admin.post('/resources/' + dm.body.id + '/apply')).status, 200);
    const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
    const add = async (v) => (await admin.post('/data/tables/ret_log/rows', { values: v })).body.insertId;
    const old1 = await add({ at: ago(40), msg: 'old' });
    const old2 = await add({ at: ago(45), msg: 'old, with a note' });
    const fresh = await add({ at: ago(2), msg: 'fresh' });
    assert.strictEqual((await admin.post('/data/tables/ret_note/rows', { values: { log_id: old2, text: 'keeps it' } })).status, 201);
    assert.ok((await admin.get('/data/retention')).body.items.some((p) => p.table === 'ret_log' && p.days === 30 && p.column === 'at'));
    const run = await admin.post('/data/retention/run', { table: 'ret_log' });
    assert.strictEqual(run.status, 200, run.text);
    assert.deepStrictEqual([run.body.deleted, run.body.kept], [1, 1], JSON.stringify(run.body));
    const left = (await admin.get('/data/tables/ret_log/rows')).body.items.map((x) => x.id).sort((a, b) => a - b);
    assert.deepStrictEqual(left, [old2, fresh].sort((a, b) => a - b), 'the old row went, the referred and the fresh one stay');
    assert.ok(left.indexOf(old1) < 0);
    assert.ok((await admin.get('/logs/audit?action=data.retention&limit=5')).body.items.some((x) => x.resourceId === 'ret_log' || x.resource_id === 'ret_log'), 'audited');
    const ua = client((await login('ua1', 'UserAdmin#2026')).body.token);
    assert.strictEqual((await ua.post('/data/retention/run', {})).status, 403);
  });
  await test('reusable components: defined once, placed on forms with a variable prefix, nested, sent to applications (APP-001)', async () => {
    const made = [];
    const mk = async (kind, code, content) => { const r = await admin.post('/resources', { kind, code, name: code, content }); assert.strictEqual(r.status, 201, r.text); made.push(r.body.id); return r.body; };
    try {
      assert.strictEqual((await admin.post('/resources', { kind: 'component', code: 'C_NoControls', name: 'x', content: { title: 'x' } })).status, 400, 'a component needs controls');
      const self = await admin.post('/resources', { kind: 'component', code: 'C_Self', name: 'x', content: { controls: [{ id: 'k1', type: 'component', component: 'C_Self', x: 0, y: 0, w: 10, h: 10 }] } });
      assert.strictEqual(self.status, 400, 'a component cannot contain itself');
      const unnamed = await admin.post('/resources', { kind: 'form', code: 'FORM_CompBad', name: 'x', content: { controls: [{ id: 'k1', type: 'component', x: 0, y: 0, w: 10, h: 10 }] } });
      assert.strictEqual(unnamed.status, 400, 'a component control must name its component');
      const badPrefix = await admin.post('/resources', { kind: 'form', code: 'FORM_CompBad', name: 'x', content: { controls: [{ id: 'k1', type: 'component', component: 'C_Address', bind: 'bad prefix', x: 0, y: 0, w: 10, h: 10 }] } });
      assert.strictEqual(badPrefix.status, 400, 'the prefix must be a variable name');
      await mk('component', 'C_Address', { title: 'Address', width: 300, height: 140, controls: [
        { id: 'street', type: 'text', x: 10, y: 10, w: 280, h: 58, label: 'Street', bind: 'street' },
        { id: 'city', type: 'text', x: 10, y: 74, w: 280, h: 58, label: 'City', bind: 'city', required: true }] });
      await mk('component', 'C_Contact', { title: 'Contact', width: 320, height: 240, controls: [
        { id: 'phone', type: 'text', x: 10, y: 10, w: 280, h: 58, label: 'Phone', bind: 'phone' },
        { id: 'addr', type: 'component', component: 'C_Address', bind: 'addr', x: 10, y: 80, w: 300, h: 140 }] });
      await mk('form', 'FORM_CompUse', { title: 'Uses components', width: 720, height: 400, submit: { activity: '' }, controls: [
        { id: 'bill', type: 'component', component: 'C_Contact', bind: 'billing', x: 20, y: 20, w: 320, h: 240 },
        { id: 'ship', type: 'component', component: 'C_Address', x: 360, y: 20, w: 300, h: 140 }] });
      await mk('app', 'APP_CompUse', { title: 'Components', domain: 'common', branding: { color: '#1f6fb2' }, screens: [{ id: 'f', type: 'form', form: 'FORM_CompUse', title: 'Form' }], home: 'f', offline: { enabled: false, tables: [] } });
      const def = await admin.get('/apps/APP_CompUse');
      assert.strictEqual(def.status, 200, def.text);
      const scr = def.body.screens.find((s) => s.id === 'f');
      assert.ok(scr && scr.resource, JSON.stringify(def.body.problems || def.body));
      const comps = scr.resource.content.components || {};
      assert.deepStrictEqual(Object.keys(comps).sort(), ['C_Address', 'C_Contact'], 'the components used directly and inside other components are sent');
      assert.strictEqual(comps.C_Address.controls.length, 2);
      // A change to the component shows on the form at once.
      const addr = (await admin.get('/resources?kind=component&content=1')).body.items.find((x) => x.code === 'C_Address');
      const cur = (await admin.get('/resources/' + addr.id)).body;
      const next = JSON.parse(JSON.stringify(cur.content)); next.controls.push({ id: 'zip', type: 'text', x: 10, y: 140, w: 120, h: 58, label: 'Zip', bind: 'zip' });
      assert.strictEqual((await admin.put('/resources/' + addr.id, { name: cur.name, content: next, baseVersion: cur.version })).status, 200);
      const def2 = await admin.get('/apps/APP_CompUse');
      assert.strictEqual(def2.body.screens.find((s) => s.id === 'f').resource.content.components.C_Address.controls.length, 3);
    } finally {
      for (const id of made.reverse()) await admin.delete('/resources/' + id);
    }
  });

  await test('local network discovery: off by default; turned on, Eagle Engine answers the IDE with its name, version and ports only; bad requests and other networks get nothing; turned off again', async () => {
    const dgram = require('dgram');
    const finder = require('../../lib/discovery');
    const discovery = require('../src/core/discovery');
    const PORT = 1895;
    const ask = (payload) => new Promise((resolve) => {
      const s = dgram.createSocket('udp4'); const got = [];
      s.on('message', (b) => got.push(b.toString('utf8')));
      s.bind(0, () => { s.send(Buffer.from(payload), PORT, '127.0.0.1'); setTimeout(() => { s.close(); resolve(got); }, 700); });
    });
    const st0 = (await admin.get('/security/discovery')).body;
    assert.strictEqual(st0.enabled, false, 'off by default');
    assert.strictEqual(st0.listening, false);
    assert.deepStrictEqual(await finder.find({ port: PORT, targets: ['127.0.0.1'], timeoutMs: 600 }), [], 'nothing answers while off');
    assert.strictEqual((await admin.put('/security/policy', { network: { discovery: { enabled: true, port: 70000 } } })).status, 400, 'the port is checked');
    assert.strictEqual((await op.put('/security/policy', { network: { discovery: { enabled: true, port: PORT } } })).status, 403, 'only security managers turn it on');
    try {
      const on = await admin.put('/security/policy', { network: { discovery: { enabled: true, port: PORT } } });
      assert.strictEqual(on.status, 200, on.text);
      let st;
      for (let i = 0; i < 20; i++) { st = (await admin.get('/security/discovery')).body; if (st.listening) break; await sleep(100); }
      assert.strictEqual(st.listening, true, JSON.stringify(st));
      const found = await finder.find({ port: PORT, targets: ['127.0.0.1'], timeoutMs: 800 });
      assert.strictEqual(found.length, 1, JSON.stringify(found));
      const f = found[0];
      assert.strictEqual(f.address, '127.0.0.1');
      assert.strictEqual(f.apiPort, API, 'the REST API port');
      assert.strictEqual(f.serverId, 'ES-TEST'); assert.strictEqual(f.name, 'Eagle Engine Test');
      assert.ok(/^\d+\.\d+\.\d+/.test(f.version), JSON.stringify(f));
      // The answer holds nothing but its fields: no secrets, no users, no settings.
      const raw = await ask(JSON.stringify({ t: 'eagle-discover', v: 1, nonce: 'n1' }));
      assert.strictEqual(raw.length, 1);
      assert.deepStrictEqual(Object.keys(JSON.parse(raw[0])).sort(), ['apiPort', 'consolePort', 'host', 'httpsPort', 'name', 'nonce', 'serverId', 't', 'v', 'version']);
      assert.strictEqual(JSON.parse(raw[0]).nonce, 'n1', 'the nonce comes back');
      // Anything else gets no answer.
      assert.deepStrictEqual(await ask('hello'), [], 'not JSON');
      assert.deepStrictEqual(await ask(JSON.stringify({ t: 'eagle-discover', v: 2 })), [], 'another version');
      assert.deepStrictEqual(await ask(JSON.stringify({ t: 'eagle-discover', v: 1, pad: 'x'.repeat(600) })), [], 'too long');
      // Addresses outside the allowed networks get nothing; at most 20 answers a second.
      assert.strictEqual(discovery.answer(Buffer.from('{"t":"eagle-discover","v":1}'), '203.0.113.9'), null, 'another network');
      assert.ok(discovery.answer(Buffer.from('{"t":"eagle-discover","v":1}'), '192.168.1.20', Date.now() + 5000), 'a LAN address');
      let n = 0; const t0 = Date.now() + 10000;
      for (let i = 0; i < 30; i++) if (discovery.answer(Buffer.from('{"t":"eagle-discover","v":1}'), '10.1.2.3', t0)) n++;
      assert.strictEqual(n, 20, 'rate limited');
      assert.ok((await admin.get('/security/discovery')).body.answered >= 2, 'answers counted');
    } finally {
      const off = await admin.put('/security/policy', { network: { discovery: { enabled: false, port: 46109 } } });
      assert.strictEqual(off.status, 200, off.text);
    }
    await sleep(200);
    assert.strictEqual((await admin.get('/security/discovery')).body.listening, false, 'off again');
    assert.deepStrictEqual(await ask(JSON.stringify({ t: 'eagle-discover', v: 1 })), [], 'nothing answers after turning it off');
    return 'found ' + PORT;
  });

  await test('SRS starting roles and versioned API: the twelve roles of section 14 exist with fitting permissions; /api/v1 is the current API, its version named on every answer; other versions are refused', async () => {
    const roles = (await admin.get('/roles')).body.items;
    const by = (c) => roles.find((r) => r.code === c);
    ['system_admin', 'enterprise_admin', 'developer', 'no_code_developer', 'database_admin', 'security_admin', 'infrastructure_admin', 'ai_admin', 'hardware_engineer', 'business_manager', 'end_user', 'auditor']
      .forEach((c) => assert.ok(by(c), 'role ' + c));
    assert.ok(by('ai_admin').permissions.indexOf('ai.manage') >= 0);
    assert.ok(by('no_code_developer').permissions.indexOf('scripts.manage') < 0, 'no scripts for no-code developers');
    assert.ok(by('database_admin').permissions.indexOf('database.manage') >= 0 && by('database_admin').permissions.indexOf('users.manage') < 0);
    assert.ok(by('security_admin').permissions.indexOf('security.manage') >= 0 && by('security_admin').permissions.indexOf('devices.command') < 0);
    assert.ok(by('hardware_engineer').permissions.indexOf('devices.command') >= 0);
    assert.ok(by('auditor').permissions.indexOf('audit.view') >= 0 && by('auditor').permissions.every((p) => /\.view$/.test(p)), 'auditors only read');
    assert.ok(by('end_user').permissions.length <= 3);
    const v1 = await request('GET', '/api/v1/system/identity');
    assert.strictEqual(v1.status, 200, v1.text);
    assert.strictEqual(v1.headers['x-eagle-api-version'], '1');
    assert.deepStrictEqual(v1.body.apiVersions, [1]);
    assert.strictEqual((await request('GET', '/api/system/identity')).headers['x-eagle-api-version'], '1', 'the unversioned path is version 1');
    const authed = await request('GET', '/api/v1/roles', undefined, { token });
    assert.strictEqual(authed.status, 200, 'signed-in routes under /api/v1');
    assert.strictEqual(authed.body.items.length, roles.length);
    const v2 = await request('GET', '/api/v2/system/identity');
    assert.strictEqual(v2.status, 404);
    assert.ok(/API version 2 is not supported/.test(v2.body.error), v2.text);
    assert.strictEqual((await request('GET', '/api/v1/roles')).status, 401, 'the same sign-in rules');
    // Compatibility matrix (SRS 6.6): supported and tested versions, and what this installation runs.
    const cm = await op.get('/docs/compatibility');
    assert.strictEqual(cm.status, 200, cm.text);
    assert.ok(cm.body.items.some((m) => m.component === 'Linux' && m.status === 'not-tested'), 'untested parts are said so');
    assert.ok(cm.body.items.filter((m) => m.status === 'tested').length >= 12);
    assert.ok(/^5\.6\./.test(cm.body.installed.mysql) && /^3\.39/.test(cm.body.installed.sqlite) && /^v12\./.test(cm.body.installed.node), JSON.stringify(cm.body.installed));
  });

  await test('local AI models: registered with versions, tested, enabled, default for the gateway; model file imported with its SHA-256; every inference logged (texts only when asked), usage per model; only AI administrators manage them (SRS 10.1, 10.4)', async () => {
    const os = require('os');
    const crypto = require('crypto');
    const seen = [];
    const fake = http.createServer((req, res) => {
      let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
        const b = JSON.parse(body || '{}'); seen.push(b);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ model: b.model || 'srv-default', choices: [{ index: 0, message: { role: 'assistant', content: 'ready from ' + (b.model || 'default') } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
      });
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    const ep = 'http://127.0.0.1:' + fake.address().port;
    const file = path.join(os.tmpdir(), 'eagle-test-model-' + process.pid + '.gguf');
    fs.writeFileSync(file, crypto.randomBytes(4096));
    const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const made = [];
    try {
      assert.strictEqual((await op.post('/ai/models', { code: 'm_x', version: '1', name: 'X', endpoint: ep })).status, 403, 'operators do not manage models');
      assert.strictEqual((await admin.post('/ai/models', { code: 'm_pub', version: '1', name: 'Public', endpoint: 'http://8.8.8.8:8080' })).status, 400, 'internet addresses refused');
      assert.strictEqual((await admin.post('/ai/models', { code: '9bad', version: '1', name: 'Bad' })).status, 400, 'code checked');
      const a = await admin.post('/ai/models', { code: 'm_local', version: '1', name: 'Local chat', purpose: 'chat', endpoint: ep, serverModel: 'qwen-a', params: { temperature: 0.1, maxTokens: 100 } });
      assert.strictEqual(a.status, 201, a.text); made.push(a.body.id);
      assert.strictEqual(a.body.isDefault, true, 'the first chat model with a server is the default');
      assert.strictEqual((await admin.post('/ai/models', { code: 'm_local', version: '1', name: 'Again', endpoint: ep })).status, 409, 'a version once');
      // Test: a short question, its time kept.
      const t = await admin.post('/ai/models/' + a.body.id + '/test', {});
      assert.strictEqual(t.status, 200, t.text);
      assert.strictEqual(t.body.ok, true, t.text); assert.strictEqual(t.body.answer, 'ready from qwen-a');
      assert.strictEqual(t.body.model.lastTest.ok, true);
      // The gateway uses the default model (its own server and model), even with no server in the settings.
      assert.strictEqual((await admin.put('/settings', { ai: { enabled: true, endpoint: '', model: '', timeoutMs: 10000, maxTokens: 200, temperature: 0.2, logText: false, logRetentionDays: 30 } })).status, 200);
      const c1 = await admin.post('/ai/chat', { messages: [{ role: 'user', content: 'secret plan 42' }] });
      assert.strictEqual(c1.status, 200, c1.text);
      assert.strictEqual(c1.body.text, 'ready from qwen-a');
      assert.strictEqual(seen[seen.length - 1].temperature, 0.1, 'the model\'s own settings');
      // A second version made the default; the first stays and can still be asked by code? (newest enabled version)
      const b = await admin.post('/ai/models', { code: 'm_local', version: '2', name: 'Local chat v2', endpoint: ep, serverModel: 'qwen-b' });
      assert.strictEqual(b.status, 201, b.text); made.push(b.body.id);
      assert.strictEqual(b.body.isDefault, false);
      assert.strictEqual((await admin.post('/ai/models/' + b.body.id + '/default')).status, 200);
      assert.strictEqual((await admin.post('/ai/chat', { messages: [{ role: 'user', content: 'hi' }] })).body.text, 'ready from qwen-b');
      assert.strictEqual((await admin.delete('/ai/models/' + b.body.id)).status, 409, 'the default stays until another is chosen');
      // Disabled: no longer the default; the gateway has no model then.
      assert.strictEqual((await admin.post('/ai/models/' + b.body.id + '/disable')).status, 200);
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/disable')).status, 200);
      const none = await admin.post('/ai/chat', { messages: [{ role: 'user', content: 'hi' }] });
      assert.strictEqual(none.status, 409, none.text); assert.ok(/No local AI model/.test(none.body.error), none.text);
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/default')).status, 409, 'enable first');
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/enable')).status, 200);
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/default')).status, 200);
      // Users of the AI see the enabled models only, without their settings.
      const seenByUser = (await op.get('/ai/models'));
      if (seenByUser.status === 200) assert.ok(seenByUser.body.items.every((m) => m.endpoint === undefined), 'no server addresses for users');
      // Model file: copied into the local model storage by its SHA-256; checked again on request.
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/import', { path: file.replace(/\.gguf$/, '.exe') })).status, 400, 'model files only');
      assert.strictEqual((await admin.post('/ai/models/' + a.body.id + '/import', { path: 'relative.gguf' })).status, 400, 'a full path');
      const im = await admin.post('/ai/models/' + a.body.id + '/import', { path: file });
      assert.strictEqual(im.status, 200, im.text);
      assert.strictEqual(im.body.file.sha256, sha); assert.strictEqual(im.body.file.size, 4096);
      const vf = await admin.post('/ai/models/' + a.body.id + '/verify');
      assert.strictEqual(vf.body.ok, true, vf.text);
      // Inference log: who, which model, time, sizes and tokens; the texts only when asked.
      const lg = (await admin.get('/ai/log?limit=20')).body;
      const chat1 = lg.items.find((x) => x.purpose === 'chat' && x.model === 'm_local 1');
      assert.ok(chat1, JSON.stringify(lg.items.slice(0, 3)));
      assert.strictEqual(chat1.username, 'admin'); assert.strictEqual(chat1.ok, true);
      assert.strictEqual(chat1.promptTokens, 7); assert.strictEqual(chat1.answerTokens, 3);
      assert.strictEqual(chat1.promptText, null, 'no texts by default');
      assert.ok(lg.items.some((x) => x.purpose === 'test'), 'tests are logged');
      assert.ok(lg.items.some((x) => !x.ok && /No local AI model/.test(x.error || '')) === false, 'a call that never reached a model is not an inference');
      assert.strictEqual((await admin.put('/settings', { ai: { enabled: true, endpoint: '', model: '', timeoutMs: 10000, maxTokens: 200, temperature: 0.2, logText: true, logRetentionDays: 30 } })).status, 200);
      await admin.post('/ai/chat', { messages: [{ role: 'user', content: 'keep this text' }] });
      const withText = (await admin.get('/ai/log?limit=1')).body.items[0];
      assert.ok(/keep this text/.test(withText.promptText) && /ready from/.test(withText.answerText), JSON.stringify(withText));
      // Usage per model and the retention.
      const us = (await admin.get('/ai/usage?days=1')).body;
      const u = us.items.find((x) => x.model === 'm_local 1');
      assert.ok(u && u.calls >= 3 && u.promptTokens >= 21, JSON.stringify(us.items));
      assert.ok(us.storage.bytes >= 4096 && us.storage.files >= 1, JSON.stringify(us.storage));
      const pg = await admin.post('/ai/log/purge');
      assert.strictEqual(pg.status, 200); assert.strictEqual(pg.body.removed, 0, 'recent entries are kept');
      assert.strictEqual((await op.get('/ai/log')).status, 403, 'the log is for AI administrators');
      assert.strictEqual((await admin.put('/settings', { ai: { enabled: true, endpoint: '', model: '', timeoutMs: 10000, maxTokens: 200, temperature: 0.2, logText: false, logRetentionDays: 0 } })).status, 400, 'retention checked');
    } finally {
      await admin.put('/settings', { ai: { enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2, logText: false, logRetentionDays: 90 } });
      // Leave no model behind: another default first, then remove (the file goes with the last model using it).
      const left = (await admin.get('/ai/models')).body.items.filter((m) => /^m_local$/.test(m.code));
      for (const m of left.filter((x) => !x.isDefault)) await admin.delete('/ai/models/' + m.id);
      for (const m of left.filter((x) => x.isDefault)) { await admin.post('/ai/models/' + m.id + '/disable'); await admin.delete('/ai/models/' + m.id); }
      try { fs.unlinkSync(file); } catch (e) { /* gone */ }
      fake.close();
    }
    assert.strictEqual((await admin.get('/ai/models')).body.items.filter((m) => m.code === 'm_local').length, 0, 'models removed');
    const folder = (await admin.get('/ai/usage')).body.storage.folder;
    assert.ok(!fs.existsSync(path.join(folder, sha + '.gguf')), 'stored file removed with its last model');
  });

  await test('security scans without the internet: installed packages matched against an imported advisory database (npm ranges), risky code in scripts found with its line; only security managers run and import (SRS 12.4)', async () => {
    const wsVersion = require('ws/package.json').version;
    assert.strictEqual((await op.put('/security/advisories', '[]', { contentType: 'text/plain' })).status, 403);
    assert.strictEqual((await admin.put('/security/advisories', 'not json', { contentType: 'text/plain' })).status, 400);
    assert.strictEqual((await admin.put('/security/advisories', '[]', { contentType: 'text/plain' })).status, 400, 'an empty database is refused');
    // npm bulk advisory format and the list format both import.
    const bulk = { ws: [{ id: 9001, title: 'Test advisory for the installed ws', severity: 'high', vulnerable_versions: '>=7.0.0 <=' + wsVersion, url: 'http://127.0.0.1/adv/9001' }],
      express: [{ id: 9002, title: 'Old express only', severity: 'critical', vulnerable_versions: '<1.0.0' }] };
    const imp = await admin.put('/security/advisories?source=test-bulk.json', JSON.stringify(bulk), { contentType: 'text/plain' });
    assert.strictEqual(imp.status, 200, imp.text); assert.strictEqual(imp.body.count, 2);
    const bad = 'const password = "S3cretPass";\nconst q = "SELECT * FROM t WHERE id = " + input.id;\n// eval(input.x) in a comment is fine\nreturn eval(input.x);';
    const sc = await admin.post('/scripts', { code: 'BS_ScanMe', name: 'Scan me', source: bad, projectId: ids.testProject });
    assert.strictEqual(sc.status, 201, sc.text);
    try {
      assert.strictEqual((await op.post('/security/scan')).status, 403);
      const r = await admin.post('/security/scan');
      assert.strictEqual(r.status, 200, r.text);
      const dep = r.body.dependencies;
      assert.ok(dep.packages > 5, 'packages listed: ' + dep.packages);
      const hit = dep.items.find((f) => f.package === 'ws');
      assert.ok(hit && hit.version === wsVersion && hit.severity === 'high' && hit.id === '9001', JSON.stringify(dep.items));
      assert.ok(!dep.items.some((f) => f.package === 'express'), 'a version outside the range is not reported');
      const mine = r.body.code.items.filter((f) => f.ref === 'BS_ScanMe');
      const rules = mine.map((f) => f.rule + ':' + f.line).sort();
      assert.deepStrictEqual(rules, ['eval:4', 'hardcoded-secret:1', 'sql-concatenation:2'], JSON.stringify(mine));
      const last = (await admin.get('/security/scan')).body;
      assert.strictEqual(last.last.at, r.body.at, 'the last scan is kept');
      assert.strictEqual(last.advisories.count, 2); assert.strictEqual(last.advisories.source, 'test-bulk.json');
      assert.ok(last.rules.length >= 6, 'the rules are listed');
    } finally {
      await admin.delete('/scripts/' + sc.body.id);
    }
  });

  await test('load test: concurrent users (in a process of their own) at the small and medium levels, with requests, transactions and workflows per second, response times, CPU, memory, storage and recovery time; one at a time; saved (SRS 15.3)', async () => {
    assert.strictEqual((await op.post('/performance/load', { seconds: 2 })).status, 403, 'only those who may control the server');
    assert.strictEqual((await admin.post('/performance/load', { levels: ['huge'] })).status, 400);
    // The workflow under load runs by itself: one that waits (a timer) or does not exist is refused.
    const wfDef = { nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'assign', assign: { total: 'qty * 2' } }, { id: 'e', type: 'end' }], flows: [{ id: 'f1', from: 's', to: 'a' }, { id: 'f2', from: 'a', to: 'e' }] };
    const made = await admin.post('/workflows', { code: 'WF_LoadCalc', name: 'Load calc', definition: wfDef });
    assert.strictEqual(made.status, 201, made.text);
    const waits = await admin.post('/performance/load', { seconds: 2, workflow: 'WF_Timers' });
    assert.strictEqual(waits.status, 400, waits.text);
    assert.ok(/runs by itself/.test(waits.body.error && (waits.body.error.message || waits.body.error)), waits.text);
    assert.strictEqual((await admin.post('/performance/load', { seconds: 2, workflow: 'WF_NoSuch' })).status, 400);
    const st = await admin.post('/performance/load', { levels: ['small', 'medium'], seconds: 2, workflow: 'WF_LoadCalc', workflowInput: { qty: 21 } });
    assert.strictEqual(st.status, 202, st.text);
    assert.strictEqual(st.body.running, true);
    assert.strictEqual((await admin.post('/performance/load', { seconds: 2 })).status, 409, 'one at a time');
    const done = await waitFor(async () => { const r = (await admin.get('/performance/load')).body; return r.status.running ? null : r; }, 180000, 'the load test');
    assert.strictEqual(done.status.error, null, done.status.error);
    const run = done.runs[0];
    assert.strictEqual(run.id, done.status.lastId);
    assert.deepStrictEqual(run.levels.map((l) => l.id + ':' + l.users), ['small:5', 'medium:25']);
    run.levels.forEach((l) => {
      assert.ok(l.requests > 10 && l.requestsPerSecond > 0, JSON.stringify(l));
      assert.strictEqual(l.errors, 0, JSON.stringify(l));
      assert.ok(l.transactions > 0 && l.transactionErrors === 0, JSON.stringify(l));
      assert.ok(l.p95 > 0 && l.max >= l.p95, JSON.stringify(l));
      assert.ok(l.cpuEngine >= 0 && l.cpuComputer >= 0 && l.memoryPeakMb > 10 && l.databaseMb > 0, JSON.stringify(l));
      assert.ok(l.recoveryMs !== null, 'recovered: ' + JSON.stringify(l));
      assert.ok(l.cpuClients >= 0, 'virtual users measured apart: ' + JSON.stringify(l));
      assert.ok(l.workflows > 0 && l.workflowErrors === 0 && l.workflowsPerMinute > 0 && l.workflowP95 > 0, 'workflows under load: ' + JSON.stringify(l));
    });
    assert.deepStrictEqual(run.levels.map((l) => l.workflowWorkers), [1, 2]);
    assert.ok(run.hardware.cores > 0 && run.extra.paths.length >= 2, JSON.stringify(run.extra));
    assert.strictEqual(run.extra.workflow, 'WF_LoadCalc');
    assert.strictEqual(run.extra.clientsSeparate, true);
    assert.ok(typeof run.extra.workflowsPerMinutePeak === 'number' && typeof run.extra.aiInferences === 'number');
    // Its runs are real executions with the right result, kept apart from daily use (trigger type loadtest).
    const ex = (await admin.get('/executions?q=WF_LoadCalc&limit=20')).body;
    const mine = (ex.items || ex).filter((x) => x.targetCode === 'WF_LoadCalc');
    assert.ok(mine.length > 0 && mine.every((x) => x.triggerType === 'loadtest'), JSON.stringify(mine.slice(0, 2)));
    const one = mine.find((x) => x.status === 'completed');
    assert.ok(one && one.output && one.output.total === 42, JSON.stringify(one));
    return run.levels.map((l) => l.id + ' ' + l.requestsPerSecond + ' req/s, ' + l.transactionsPerSecond + ' tx/s, ' + l.workflowsPerMinute + ' wf/min').join('; ');
  });

  await test('directory sign-in (LDAP): directory users sign in with the directory password, are created at the first sign-in, get the roles of their groups (never System Administrator); local accounts unchanged (SEC-001)', async () => {
    const { ber } = require('../src/security/ldap');
    const USERS = {
      'uid=dora,ou=people,dc=t': { uid: 'dora', pw: 'DirPass#2026', attrs: { cn: ['Dora Directory'], mail: ['dora@plant.local'], memberOf: ['cn=engineers,ou=groups,dc=t', 'cn=staff,ou=groups,dc=t'] } },
      'uid=erin,ou=people,dc=t': { uid: 'erin', pw: 'ErinPass#2026', attrs: { cn: ['Erin'], memberOf: [] } }
    };
    const binds = [];
    // A directory server for the test: simple bind (anonymous binds are accepted, as real directories do), subtree search.
    const srv = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('error', () => undefined);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const el = ber.read(buf, 0); if (!el) return;
          const raw = buf.slice(0, el.next); buf = buf.slice(el.next);
          const m = ber.decodeMessage(raw, ber.read(raw, 0));
          const res = (tag, code) => ber.message(m.id, ber.tlv(tag, [ber.int(code, 0x0a), ber.str(''), ber.str(code ? 'refused' : '')]));
          if (m.op === 0x60) {
            const dn = ber.toStr(raw, m.parts[1]); const pw = ber.toStr(raw, m.parts[2]);
            binds.push(dn);
            const ok = pw === '' || (dn === 'cn=svc,dc=t' && pw === 'SvcPass#1') || (USERS[dn] && USERS[dn].pw === pw);
            sock.write(res(0x61, ok ? 0 : 49));
          } else if (m.op === 0x63) {
            const f = ber.children(raw, m.parts[6]);
            const attr = ber.toStr(raw, f[0]); const val = ber.toStr(raw, f[1]);
            Object.keys(USERS).filter((dn) => attr === 'uid' && USERS[dn].uid === val).forEach((dn) => {
              const a = USERS[dn].attrs;
              sock.write(ber.message(m.id, ber.tlv(0x64, [ber.str(dn), ber.tlv(0x30, Object.keys(a).map((k) => ber.tlv(0x30, [ber.str(k), ber.tlv(0x31, a[k].map((v) => ber.str(v)))])))])));
            });
            sock.write(res(0x65, 0));
          } else if (m.op === 0x42) { sock.end(); return; }
        }
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    const role = (await admin.get('/roles')).body.items.find((r) => r.code !== 'system_admin');
    const dirConf = (o) => admin.put('/settings', { security: { directory: Object.assign({ enabled: true, url: 'ldap://127.0.0.1:' + port, baseDn: 'ou=people,dc=t', bindDn: 'cn=svc,dc=t', userAttribute: 'uid', autoCreate: true, verifyTls: true,
      groupRoles: [{ group: 'cn=engineers,ou=groups,dc=t', role: role.code }, { group: 'CN=Engineers, OU=groups, DC=t', role: 'system_admin' }] }, o || {}) } });
    try {
      const bad = await admin.put('/settings', { security: { directory: { enabled: true, url: 'http://x' } } });
      assert.strictEqual(bad.status, 400, 'a directory address must be ldap:// or ldaps://');
      assert.strictEqual((await dirConf()).status, 200);
      assert.strictEqual((await admin.put('/security/directory/password', { password: 'SvcPass#1' })).status, 200);
      const st = (await admin.get('/security/directory')).body;
      assert.deepStrictEqual([st.enabled, st.bindPassword, st.problem], [true, true, null], JSON.stringify(st));
      const t = (await admin.post('/security/directory/test', { username: 'dora', password: 'DirPass#2026' })).body;
      assert.ok(t.ok && t.dn === 'uid=dora,ou=people,dc=t' && t.roles.indexOf(role.code) >= 0, JSON.stringify(t));
      assert.strictEqual((await admin.post('/security/directory/test', { username: 'dora', password: 'nope' })).body.ok, false);
      assert.strictEqual((await login('dora', 'wrong')).status, 401);
      assert.strictEqual((await login('dora', '')).status, 400, 'an empty password is refused');
      assert.ok(/no password/.test((await admin.post('/security/directory/test', { username: 'dora', password: '' })).body.error || ''), 'the directory module never binds without a password');
      assert.ok(!(await admin.get('/users')).body.items.some((u) => u.username === 'dora'), 'no account made by failed sign-ins');
      const ok = await login('dora', 'DirPass#2026');
      assert.strictEqual(ok.status, 200, ok.text);
      const me = ok.body.user;
      assert.strictEqual(me.authSource, 'directory');
      assert.strictEqual(me.displayName, 'Dora Directory');
      assert.ok(me.roles.some((r) => r.code === role.code), 'role of the directory group: ' + JSON.stringify(me.roles));
      assert.ok(!me.isSystemAdmin && !me.roles.some((r) => r.code === 'system_admin'), 'a directory group never gives System Administrator');
      const row = (await admin.get('/users')).body.items.find((u) => u.username === 'dora');
      assert.deepStrictEqual([row.authSource, row.directoryDn, row.email], ['directory', 'uid=dora,ou=people,dc=t', 'dora@plant.local']);
      const created = await admin.get('/logs/audit?action=auth.directory.user_created');
      assert.ok(JSON.stringify(created.body).indexOf('dora') >= 0, 'account creation audited');
      const dora = client(ok.body.token);
      assert.strictEqual((await dora.post('/auth/password', { currentPassword: 'DirPass#2026', newPassword: 'Another#Pass2026' })).status, 409, 'the directory keeps the password');
      assert.strictEqual((await admin.post('/users/' + row.id + '/reset-password', { password: 'Another#Pass2026' })).status, 409);
      assert.strictEqual((await login('ua1', 'UserAdmin#2026')).status, 200, 'local accounts sign in as before');
      assert.strictEqual((await login('nobody', 'Whatever#2026')).status, 401);
      // Without automatic accounts a directory user unknown here is refused.
      assert.strictEqual((await dirConf({ autoCreate: false })).status, 200);
      const erin = await login('erin', 'ErinPass#2026');
      assert.strictEqual(erin.status, 401);
      assert.ok(/no Eagle IIMS account/.test(erin.text), erin.text);
      // The service account must be right.
      assert.strictEqual((await admin.put('/security/directory/password', { password: 'wrong' })).status, 200);
      assert.ok(/service account/.test((await admin.post('/security/directory/test', { username: 'dora', password: 'DirPass#2026' })).body.error));
      assert.strictEqual((await admin.put('/security/directory/password', { password: 'SvcPass#1' })).status, 200);
      // Directory sign-in off: directory accounts cannot sign in (no local password).
      assert.strictEqual((await dirConf({ enabled: false })).status, 200);
      assert.strictEqual((await login('dora', 'DirPass#2026')).status, 401);
      // Directory unreachable: refused with a clear message.
      await new Promise((resolve) => srv.close(resolve));
      assert.strictEqual((await dirConf()).status, 200);
      const down = await login('dora', 'DirPass#2026');
      assert.strictEqual(down.status, 401);
      assert.ok(/could not check/.test(down.text), down.text);
      assert.strictEqual((await admin.post('/users/' + row.id + '/deactivate')).status, 200);
    } finally {
      try { srv.close(); } catch (e) { /* closed */ }
      await admin.put('/settings', { security: { directory: { enabled: false, url: '', baseDn: '', bindDn: '', autoCreate: false, groupRoles: [] } } });
      await admin.put('/security/directory/password', { password: '' });
    }
  });

  await test('date helpers for rules: year, month, day, weekday, weekend, add months, month start and end', async () => {
    const expr = require('../src/ecu/expression');
    const ev = (s, v) => expr.evaluate(s, v || {});
    assert.deepStrictEqual([ev("year('2026-03-15')"), ev("month('2026-03-15')"), ev("day('2026-03-15T10:00:00Z')")], [2026, 3, 15]);
    assert.deepStrictEqual([ev("weekday('2026-12-14')"), ev("weekday('2026-12-20')")], [1, 7], 'Monday is 1, Sunday is 7');
    assert.deepStrictEqual([ev("isWeekend('2026-12-19')"), ev("isWeekend('2026-12-18')"), ev('isWeekend(null)')], [true, false, null]);
    assert.strictEqual(ev("addMonths('2026-01-31', 1)"), '2026-02-28');
    assert.strictEqual(ev("addMonths('2028-01-31', 1)"), '2028-02-29', 'leap year');
    assert.strictEqual(ev("addMonths('2026-03-15', -3)"), '2025-12-15');
    assert.strictEqual(ev("addMonths('2026-11-30', 14)"), '2028-01-30');
    assert.deepStrictEqual([ev("startOfMonth('2026-02-17')"), ev("endOfMonth('2026-02-17')"), ev("endOfMonth('2028-02-03')"), ev("endOfMonth('2026-12-05')")],
      ['2026-02-01', '2026-02-28', '2028-02-29', '2026-12-31']);
    assert.strictEqual(ev("due <= endOfMonth(addMonths(start, 1)) && !isWeekend(due)", { due: '2026-02-27', start: '2026-01-10' }), true);
    assert.strictEqual(ev('month(nothing)', {}), null);
    const docs = (await admin.get('/docs/expressions')).body;
    const names = JSON.stringify(docs);
    ['addMonths(date, n)', 'endOfMonth(date)', 'weekday(date)', 'isWeekend(date)'].forEach((n) => assert.ok(names.indexOf(n) >= 0, n + ' is documented'));
  });

  console.log('\nServer output (provisioned engine built by the IDE)');
  const prov = fs.mkdtempSync(path.join(require('os').tmpdir(), 'eagle-provision-'));
  try {
    await test('a new configuration takes the provisioned identity and ports; an existing one is never changed', async () => {
      fs.writeFileSync(path.join(prov, 'provision.json'), JSON.stringify({ format: 'eagle-provision', formatVersion: 1, name: 'Acme Farm', company: 'Acme', config: { general: { serverName: 'Acme Farm', serverId: 'ACME-1', apiPort: 3911, logLevel: 'trace' }, database: { port: 3399 } }, packages: [] }));
      const cfgFile = path.join(prov, 'cfg', 'server.json');
      const probe = () => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', "const c = require('./src/core/config').load(); console.log(JSON.stringify({ g: c.general, d: c.database.port }))"],
        { cwd: ROOT, env: Object.assign({}, process.env, { EAGLE_CONFIG: cfgFile, EAGLE_PROVISION: prov }) }).toString());
      fs.mkdirSync(path.dirname(cfgFile));
      const first = probe();
      assert.deepStrictEqual([first.g.serverName, first.g.serverId, first.g.apiPort, first.g.consolePort, first.d], ['Acme Farm', 'ACME-1', 3911, 46100, 3399]);
      assert.strictEqual(first.g.logLevel, 'info', 'only identity, ports and database location are provisioned');
      const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); saved.general.serverName = 'Renamed by the admin'; fs.writeFileSync(cfgFile, JSON.stringify(saved));
      assert.strictEqual(probe().g.serverName, 'Renamed by the admin');
    });
    await test('provisioned packages are installed at start, kept at the next start, and reported', async () => {
      const doc = sample.build('5.0.0');
      fs.mkdirSync(path.join(prov, 'packages'));
      fs.writeFileSync(path.join(prov, 'packages', 'EagleSamples-5.0.0.epkg'), JSON.stringify(doc));
      fs.writeFileSync(path.join(prov, 'provision.json'), JSON.stringify({ format: 'eagle-provision', formatVersion: 1, name: 'Acme Farm', company: 'Acme',
        packages: [{ file: 'EagleSamples-5.0.0.epkg', name: doc.manifest.name, version: '5.0.0', checksum: doc.checksum }, { file: 'missing.epkg', name: 'Missing', version: '1.0.0' }] }));
      process.env.EAGLE_PROVISION = prov;
      await stopServer(false); await startServer();
      const installed = (await admin.get('/packages')).body.items.find((x) => x.name === doc.manifest.name && x.status === 'installed');
      assert.strictEqual(installed && installed.version, '5.0.0');
      const p1 = (await admin.get('/provision')).body.provision;
      assert.deepStrictEqual(p1.last.installed, [doc.manifest.name + ' 5.0.0']);
      assert.ok(p1.last.failed.length === 1 && /Missing 1\.0\.0/.test(p1.last.failed[0]), JSON.stringify(p1.last));
      assert.deepStrictEqual((await request('GET', '/api/system/identity')).body.brand, { name: 'Acme Farm', company: 'Acme' });
      await stopServer(false); await startServer();
      const p2 = (await admin.get('/provision')).body.provision;
      assert.deepStrictEqual([p2.last.installed, p2.last.kept], [[], [doc.manifest.name + ' 5.0.0']]);
      assert.strictEqual((await admin.get('/packages/history')).body.items.filter((h) => h.name === doc.manifest.name && h.toVersion === '5.0.0' && /install|upgrade/.test(h.action)).length, 1, 'installed once');
      assert.strictEqual((await request('GET', '/api/provision')).status, 401);
    });
  } finally {
    delete process.env.EAGLE_PROVISION;
    fs.rmdirSync(prov, { recursive: true });
  }
}

main().catch((e) => { results.push({ name: 'harness', ok: false, error: e.stack }); console.error(e); }).then(async () => {
  await stopServer(false).catch(() => {});
  if (sim) sim.kill();
  if (startedMysql) await mysqlInstance.stop().catch(() => {});
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
});
