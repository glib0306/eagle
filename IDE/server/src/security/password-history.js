'use strict';
// Password history and expiry (ISO/IEC 27001:2022 A.5.17 Authentication information).
// policy.passwordHistory: the number of recent passwords (the current one included) that cannot be chosen again.
// policy.passwordMaxAgeDays: a password older than this must be changed at the next sign-in (0: never expires).
const db = require('../core/db');
const passwords = require('./passwords');

// True when the password equals the user's current password or one of the remembered previous ones.
async function reused(userId, password, policy) {
  const n = Number(policy.passwordHistory) || 0;
  if (!n || !userId) return false;
  const cur = await db.one('SELECT password_hash FROM users WHERE id = ?', [userId]);
  const hashes = (cur ? [cur.password_hash] : []).concat((await db.query('SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?', [userId, Math.max(0, n - 1)])).map((x) => x.password_hash));
  for (const h of hashes) { if (await passwords.verify(password, h)) return true; }
  return false;
}

// Remembers the hash being replaced and keeps only as many as the policy needs.
async function remember(userId, oldHash, policy, q) {
  const run = q || db;
  const n = Number(policy.passwordHistory) || 0;
  if (!oldHash) return;
  await run.query('INSERT INTO password_history (user_id, password_hash) VALUES (?, ?)', [userId, oldHash]);
  const keep = await run.query('SELECT id FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?', [userId, Math.max(1, n)]);
  if (keep.length) await run.query('DELETE FROM password_history WHERE user_id = ? AND id < ?', [userId, keep[keep.length - 1].id]);
}

// Marks the user's password as to be changed when it is older than the policy allows. Returns true when expired.
async function expireIfOld(userId, policy) {
  const days = Number(policy.passwordMaxAgeDays) || 0;
  if (!days) return false;
  const r = await db.query('UPDATE users SET must_change_password = 1 WHERE id = ? AND must_change_password = 0 AND (password_changed_at IS NULL OR password_changed_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? DAY))', [userId, days]);
  return !!(r && r.affectedRows);
}

module.exports = { reused, remember, expireIfOld };
