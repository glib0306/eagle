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
const TEST_CONFIG = path.join(ROOT, 'config', 'test-server.json');
process.env.EAGLE_CONFIG = TEST_CONFIG;
const config = require('../src/core/config');
const mysqlInstance = require('../src/core/mysql-instance');
const sample = require('../tools/build-sample-package');

const API = 3101; const CONSOLE = 3100; const WS = 3102;
// Modbus simulator of the tests: its own port (1502 is the usual simulator port and may be taken by a running solution).
const SIM_PORT = Number(process.env.EAGLE_TEST_MODBUS_PORT) || 1512;
const ADMIN = { username: 'admin', password: 'Eagle#Root2026x' };
const SIGNING_PASSPHRASE = 'Eagle#QRSign2026'; // QR Generator's signing key (QRGenerator/keys)
const TEST_LICENSE = path.join(ROOT, 'config', 'test-server.license');
const results = [];
let server = null; let sim = null;

function writeTestConfig() {
  const c = config.merge(config.DEFAULTS, {
    general: { serverName: 'Eagle Engine Test', serverId: 'ES-TEST', consolePort: CONSOLE, apiPort: API, wsPort: WS, logLevel: 'info' },
    paths: { projects: 'data/test/projects', packages: 'data/test/packages', data: 'data', logs: 'logs/test', backups: 'data/test/backups', updates: 'data/test/updates' },
    database: { database: 'bizdb_test', port: 3317 }, // own port: tests run beside a running Eagle Engine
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
  const signKey = issuer.loadKey(SIGNING_PASSPHRASE);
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
    const unsupported = await admin.post('/devices', { code: 'S7-01', name: 'S7 PLC', type: 'plc', protocol: 'plc-s7', host: '127.0.0.1' });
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
      await test('protocol catalogue and settings are checked when devices and channels are registered', async () => {
        const protos = (await admin.get('/cps/protocols')).body.items;
        ['modbus-rtu', 'serial', 'mqtt', 'http', 'camera', 'opcua'].forEach((p) => assert.ok(protos.find((x) => x.code === p).available, p));
        assert.strictEqual(protos.find((x) => x.code === 'plc-s7').available, false);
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
    assert.strictEqual(o.counts.enterprises, 1); assert.strictEqual(o.counts.personnel, 2); assert.ok(o.recentAudit.length > 0);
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
