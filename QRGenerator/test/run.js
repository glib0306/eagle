'use strict';
// QR Generator tests: signing key, license codes and QR code pictures (lib/issuer.js), then the window (source and the
// packaged QRGenerator.exe when built) driven through test/ui-scenario.js. Run with: npm test   (--no-ui skips windows)
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const issuer = require('../lib/issuer');

const ROOT = path.join(__dirname, '..');
const NO_UI = process.argv.indexOf('--no-ui') >= 0;
const EXE = path.join(ROOT, 'dist', 'QRGenerator-win32-x64', 'QRGenerator.exe');
const OTHER = 'ABCDE-FGH12-34567-89JKM';
const L = issuer.L; const QR = issuer.QR;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qrgen-test-'));

const results = [];
async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); process.stdout.write('  PASS  ' + name + '\n'); }
  catch (e) { results.push({ name, ok: false, error: e.message }); process.stdout.write('  FAIL  ' + name + '\n        ' + String(e.stack || e.message).split('\n').slice(0, 3).join('\n        ') + '\n'); }
}

(async () => {
  console.log('QR Generator tests');
  let key = null;

  await test('signing key: the shipped key opens by itself; the key file stays encrypted', () => {
    assert.throws(() => issuer.loadKey('not-the-passphrase'), /Wrong passphrase/);
    assert.ok(fs.readFileSync(issuer.BUNDLED_KEY, 'utf8').indexOf('ENCRYPTED') > 0, 'key file stays encrypted');
    key = issuer.openKey();
    assert.strictEqual(issuer.fingerprint().length, 39);
  });

  await test('a key of another issuer is refused', () => {
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    const f = path.join(TMP, 'other.pem');
    fs.writeFileSync(f, other.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'Other#Key2026' }));
    assert.throws(() => issuer.loadKey('Other#Key2026', f), /does not belong/);
  });

  await test('issued license verifies on its computer only and reads back from the BMP', () => {
    const r = issuer.issue({ machineId: OTHER.toLowerCase().replace(/-/g, ''), role: 'medium', licensee: 'Unit Plant', expires: '2030-06-30' }, key);
    assert.deepStrictEqual([r.license.mid, r.license.role, r.license.name, r.license.exp], [OTHER, 'medium', 'Unit Plant', '2030-06-30']);
    assert.ok(!('users' in r.license), 'no number of users in a new license');
    assert.strictEqual(r.bmp.slice(0, 2).toString(), 'BM');
    assert.strictEqual(QR.readQrBmp(r.bmp), r.code);
    const v = L.verify(r.code, { machineId: OTHER });
    assert.ok(v.ok, v.message);
    const d = L.describe(v).license;
    assert.ok(!('users' in d) && !('localOnly' in d)); assert.strictEqual(d.roleLabel.indexOf('Medium'), 0);
    assert.strictEqual(L.verify(r.code, { machineId: '00000-00000-00000-00000' }).problem, 'machine');
    assert.strictEqual(L.verify(r.code, { machineId: OTHER, now: '2030-07-01T00:00:00Z' }).problem, 'expired');
    const i = issuer.inspectBmp(r.bmp); assert.strictEqual(i.license.id, r.license.id);
  });

  await test('a license issued with a number of users (before) still verifies; roles open their IDE functions', () => {
    const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const body = b64u(JSON.stringify({ v: 1, id: 'LEGACY000001', mid: OTHER, role: 'beginner', name: 'Old plant', iat: '2026-12-01', exp: null }));
    const old = 'EGL1-' + body + '.' + b64u(require('crypto').sign(null, Buffer.from('EGL1.' + body), key));
    const v = L.verify(old, { machineId: OTHER });
    assert.ok(v.ok, v.message);
    assert.ok(!('users' in L.describe(v).license) && !('localOnly' in L.describe(v).license), 'the old number is not used');
    assert.ok(L.allows('beginner', 'report') && !L.allows('beginner', 'script') && !L.allows('beginner', 'hardware'));
    assert.ok(L.allows('medium', 'script') && L.allows('medium', 'database') && !L.allows('medium', 'packages'));
    assert.ok(L.allows('advanced', 'hardware') && L.allows('advanced', 'packages') && L.allows('advanced', 'report'));
  });

  await test('invalid fields are refused before signing', () => {
    assert.throws(() => issuer.issue({ machineId: 'ABC', role: 'medium' }, key), /20 characters/);
    assert.throws(() => issuer.issue({ machineId: OTHER, role: 'expert' }, key), /Role must be/);
    assert.throws(() => issuer.issue({ machineId: OTHER, role: 'medium', expires: 'soon' }, key), /YYYY-MM-DD/);
  });

  await test('altered license code is refused', () => {
    const r = issuer.issue({ machineId: OTHER, role: 'advanced' }, key);
    const [head, sig] = r.code.split('.');
    const payload = JSON.parse(Buffer.from(head.slice(5), 'base64').toString());
    payload.role = 'advanced'; payload.exp = '2099-12-31';
    const forged = 'EGL1-' + Buffer.from(JSON.stringify(payload)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + sig;
    assert.strictEqual(L.parse(forged).problem, 'signature');
  });

  const runWindow = async (exe, label) => {
    const out = path.join(TMP, 'smoke-' + label + '.json');
    const saveDir = path.join(TMP, 'saved-' + label); fs.mkdirSync(saveDir, { recursive: true });
    const script = path.join(TMP, 'scenario-' + label + '.js');
    fs.writeFileSync(script, 'window.__T = ' + JSON.stringify({ mid: OTHER, here: L.machineId(), fingerprint: issuer.fingerprint() }) + ';\n' + fs.readFileSync(path.join(__dirname, 'ui-scenario.js'), 'utf8'));
    const env = Object.assign({}, process.env, { QRGEN_SMOKE_SCRIPT: script, QRGEN_SMOKE_SAVE_DIR: saveDir, QRGEN_SMOKE_PROFILE: path.join(TMP, 'profile-' + label), QRGEN_SMOKE_SHOTS: path.join(TMP, 'shots-' + label) });
    delete env.ELECTRON_RUN_AS_NODE;
    const cmd = exe || require('electron');
    await new Promise((resolve) => { const c = spawn(cmd, (exe ? [] : [ROOT]).concat(['--smoke-test=' + out]), { cwd: ROOT, env, stdio: 'ignore', windowsHide: true }); c.on('exit', resolve); });
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    if (r.scenarios) r.scenarios.results.forEach((s) => console.log('        ' + (s.ok ? 'ok   ' : 'FAIL ') + s.name + (s.ok ? (s.detail ? ' (' + s.detail + ')' : '') : ': ' + s.error + '\n             screen: ' + String(s.screen).replace(/\s+/g, ' ').slice(0, 240))));
    (r.pageErrors || []).concat(r.error ? [r.error] : []).forEach((x) => console.log('        ! ' + String(x).slice(0, 400)));
    assert.ok(r.ok, 'window run failed');
    // the saved picture is the license the window showed, and it verifies for the other computer
    const files = fs.readdirSync(saveDir).filter((f) => /\.bmp$/.test(f));
    assert.strictEqual(files.length, 1, 'one picture saved: ' + files.join(', '));
    const code = QR.readQrFile(path.join(saveDir, files[0]));
    assert.strictEqual(code, r.scenarios.code);
    const v = L.verify(code, { machineId: OTHER });
    assert.ok(v.ok && !('users' in v.license) && v.license.role === 'beginner' && v.license.name === 'Test Plant 7', JSON.stringify(v.license));
    const hist = JSON.parse(fs.readFileSync(path.join(TMP, 'profile-' + label, 'issued-licenses.json'), 'utf8'));
    assert.strictEqual(hist.length, 1); assert.strictEqual(hist[0].code, code);
    console.log('        screenshots: ' + path.join(TMP, 'shots-' + label));
  };

  if (!NO_UI) {
    await test('window: issue, save and history, no passphrase (source)', () => runWindow(null, 'src'));
    if (fs.existsSync(EXE)) await test('packaged QRGenerator.exe: same scenario with the bundled key', () => runWindow(EXE, 'exe'));
    else console.log('  SKIP  packaged QRGenerator.exe (not built: npm run dist)');
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log('\n' + (results.length - failed) + ' passed, ' + failed + ' failed');
  if (!failed && !process.env.QRGEN_TEST_KEEP) fs.rmdirSync(TMP, { recursive: true });
  else console.log('Test files kept in ' + TMP);
  process.exit(failed ? 1 : 0);
})();
