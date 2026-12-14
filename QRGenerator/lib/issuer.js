'use strict';
// License issuing for QR Generator: the Ed25519 signing key (PKCS#8, encrypted; QR Generator opens it with the
// passphrase it is shipped with), license codes and their QR code bitmaps. Used by QR Generator's main process and by the test suites.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Licensing modules shared by the Eagle IIMS programs: eagle_IIMS/shared/node in the source tree, lib/ in the package.
const shared = (n) => require(fs.existsSync(path.join(__dirname, n + '.js')) ? './' + n : path.join(__dirname, '..', '..', 'shared', 'node', n));
const L = shared('license');
const QR = shared('qr-bmp');

const BUNDLED_KEY = path.join(__dirname, '..', 'keys', 'license-signing.pem');
const BUNDLED_PASSPHRASE = 'Eagle#QRSign2026';

function publicPem(key) { return crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString(); }

// Opens the signing key; the key must belong to the public key the Eagle IIMS programs check licenses with.
function loadKey(passphrase, file) {
  const pem = fs.readFileSync(file || BUNDLED_KEY, 'utf8');
  let key;
  try { key = crypto.createPrivateKey({ key: pem, format: 'pem', passphrase: String(passphrase || '') }); }
  catch (e) { throw new Error('Wrong passphrase for the signing key'); }
  if (publicPem(key).replace(/\s+/g, '') !== L.PUBLIC_KEY.replace(/\s+/g, '')) throw new Error('This signing key does not belong to the Eagle IIMS programs');
  return key;
}

function fingerprint() {
  const der = crypto.createPublicKey(L.PUBLIC_KEY).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 32).toUpperCase().match(/.{4}/g).join(' ');
}

// Signs a license and draws its QR code: { code, license, bmp, qr: { version, modules, pixels } }.
function issue(fields, key, opts) {
  const s = L.sign(fields, key);
  const q = QR.qrBmp(s.code, opts);
  return { code: s.code, license: s.license, bmp: q.bmp, qr: { version: q.version, modules: q.modules, pixels: q.pixels } };
}

// Reads a license QR code picture and checks the code (not bound to this computer): { code, license } or { problem, message }.
function inspectBmp(buf) {
  const code = QR.readQrBmp(buf);
  return Object.assign({ code }, L.parse(code));
}

// The signing key shipped with QR Generator, opened with its passphrase.
function openKey() { return loadKey(BUNDLED_PASSPHRASE, BUNDLED_KEY); }

module.exports = { L, QR, BUNDLED_KEY, loadKey, openKey, fingerprint, issue, inspectBmp };
