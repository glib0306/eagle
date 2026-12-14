'use strict';
// Password hashing with Node's built-in scrypt (memory-hard KDF). Format: scrypt$N$r$p$saltHex$hashHex
const crypto = require('crypto');

const N = 16384; const R = 8; const P = 1; const KEYLEN = 64;

function scrypt(password, salt, n, r, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, N, R, P);
  return ['scrypt', N, R, P, salt.toString('hex'), key.toString('hex')].join('$');
}

async function verify(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const key = await scrypt(String(password), Buffer.from(parts[4], 'hex'), Number(parts[1]), Number(parts[2]), Number(parts[3]));
  const expected = Buffer.from(parts[5], 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(expected, key);
}

// A hash with the same cost, used to equalise timing when the user does not exist.
let dummy = null;
async function dummyVerify(password) {
  if (!dummy) dummy = await hash('eagle-dummy-password');
  await verify(password, dummy);
  return false;
}

function checkPolicy(password, policy, username) {
  const errs = [];
  const pw = String(password || '');
  if (pw.length < policy.passwordMinLength) errs.push('Password must be at least ' + policy.passwordMinLength + ' characters');
  if (pw.length > 128) errs.push('Password must be at most 128 characters');
  if (policy.requireComplexPasswords) {
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
    if (classes < 3) errs.push('Password must contain at least three of: lowercase, uppercase, digit, symbol');
  }
  if (username && pw.toLowerCase().indexOf(String(username).toLowerCase()) >= 0) errs.push('Password must not contain the username');
  return errs;
}

module.exports = { hash, verify, dummyVerify, checkPolicy };
