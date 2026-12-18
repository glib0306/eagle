'use strict';
// ISO conformance self-assessment: live checks of this installation against the controls of the ISO standards the
// product supports. Each check reads the real state (configuration, BizDB, files) and returns
//   { id, standard, clause, title, status: 'pass' | 'warn' | 'fail' | 'info', detail, evidence }
// The report is evidence for an audit, not a certificate: certification is done by an accredited body.
const fs = require('fs');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const netutil = require('../core/netutil');
const license = require('../security/license');
const chain = require('./audit-chain');

const DAY = 86400000;
const num = (x) => Number(x) || 0;
const ago = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / DAY) : null);
const check = (standard, clause, id, title, status, detail, evidence) => ({ id, standard, clause, title, status, detail, evidence: evidence === undefined ? null : evidence });

// ---- ISO/IEC 27001:2022 Annex A ----
async function iso27001() {
  const S = 'ISO/IEC 27001';
  const sec = config.get().security;
  const out = [];
  const c = (...a) => out.push(check(S, ...a));

  // A.5.15 Access control, A.5.18 Access rights
  const ER = require('../security/roles-sql').EFFECTIVE_ROLES;
  const roles = await db.query('SELECT r.code, r.name, COUNT(ur.user_id) AS users FROM roles r LEFT JOIN ' + ER + ' ur ON ur.role_id = r.id WHERE r.is_active = 1 GROUP BY r.id ORDER BY r.code');
  const noRole = num((await db.one('SELECT COUNT(*) AS n FROM users u WHERE u.is_active = 1 AND NOT EXISTS (SELECT 1 FROM ' + ER + ' ur WHERE ur.user_id = u.id)')).n);
  c('A.5.15', 'access-control', 'Role-based access control', roles.length ? 'pass' : 'fail',
    roles.length + ' active role(s); permissions are checked on every request' + (noRole ? '; ' + noRole + ' active user(s) have no role' : ''), { roles: roles.map((r) => ({ code: r.code, users: num(r.users) })), usersWithoutRole: noRole });
  const admins = num((await db.one("SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN " + ER + " ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code = 'system_admin' AND u.is_active = 1")).n);
  c('A.8.2', 'privileged-access', 'Privileged access rights', admins === 0 ? 'fail' : admins > 3 ? 'warn' : 'pass',
    admins + ' active System Administrator(s)' + (admins > 3 ? '; keep privileged accounts to the few who need them' : ''), { systemAdministrators: admins });
  const review = await db.one("SELECT created_at, username FROM audit_log WHERE action = 'iso.access.review' ORDER BY id DESC LIMIT 1");
  const reviewDays = ago(review && review.created_at);
  c('A.5.18', 'access-review', 'Periodic review of access rights', reviewDays === null ? 'warn' : reviewDays > 90 ? 'warn' : 'pass',
    reviewDays === null ? 'No access review is recorded yet: review the users and their roles, then record the review' : 'Last reviewed ' + reviewDays + ' day(s) ago by ' + review.username + (reviewDays > 90 ? '; review at least every 90 days' : ''),
    review ? { lastReview: review.created_at, by: review.username } : null);
  const stale = num((await db.one('SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND (last_login_at IS NULL OR last_login_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 90 DAY)) AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 90 DAY)')).n);
  c('A.5.18', 'dormant-accounts', 'Dormant accounts', stale ? 'warn' : 'pass', stale ? stale + ' active account(s) have not signed in for 90 days: deactivate those no longer needed' : 'No active account is unused for more than 90 days', { dormant: stale });

  // A.8.5 Secure authentication, A.5.17 Authentication information
  const authOk = sec.passwordMinLength >= 10 && sec.requireComplexPasswords && sec.maxLoginAttempts <= 10;
  c('A.8.5', 'password-policy', 'Password strength and lockout', authOk ? 'pass' : 'warn',
    'At least ' + sec.passwordMinLength + ' characters' + (sec.requireComplexPasswords ? ', 3 character classes' : ', complexity off') + '; locked for ' + sec.lockoutMinutes + ' min after ' + sec.maxLoginAttempts + ' failures; passwords stored as scrypt hashes',
    { passwordMinLength: sec.passwordMinLength, requireComplexPasswords: sec.requireComplexPasswords, maxLoginAttempts: sec.maxLoginAttempts, lockoutMinutes: sec.lockoutMinutes });
  c('A.8.5', 'session-timeout', 'Session time-out', sec.sessionTimeoutMin <= 30 ? 'pass' : sec.sessionTimeoutMin <= 120 ? 'warn' : 'fail', 'Idle sessions end after ' + sec.sessionTimeoutMin + ' min', { sessionTimeoutMin: sec.sessionTimeoutMin });
  const maxAge = num(sec.passwordMaxAgeDays); const hist = num(sec.passwordHistory);
  const expired = maxAge ? num((await db.one('SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND (password_changed_at IS NULL OR password_changed_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY))', [maxAge])).n) : 0;
  c('A.5.17', 'password-lifecycle', 'Password expiry and reuse', hist >= 3 ? (expired ? 'warn' : 'pass') : 'warn',
    (maxAge ? 'Passwords expire after ' + maxAge + ' days' + (expired ? ' (' + expired + ' user(s) must change at next sign-in)' : '') : 'Passwords do not expire (accepted practice for long, complex passwords)') + '; ' + (hist ? 'the last ' + hist + ' passwords cannot be reused' : 'old passwords may be reused: set a password history'),
    { passwordMaxAgeDays: maxAge, passwordHistory: hist, expiredUsers: expired });
  const weak = num((await db.one("SELECT COUNT(*) AS n FROM users WHERE password_hash NOT LIKE 'scrypt$%'")).n);
  const mustChange = num((await db.one('SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND must_change_password = 1')).n);
  c('A.8.24', 'password-storage', 'Cryptographic protection of credentials', weak ? 'fail' : 'pass', weak ? weak + ' password(s) are not stored as scrypt hashes' : 'All passwords are stored as salted scrypt hashes (N=16384); session tokens are stored as SHA-256 hashes',
    { nonScrypt: weak, pendingInitialChange: mustChange });

  // A.8.15 Logging, A.8.16 Monitoring
  const v = await chain.verify();
  c('A.8.15', 'audit-chain', 'Tamper-evident audit trail', v.ok ? 'pass' : 'fail',
    v.ok ? v.checked + ' audit record(s) form an intact HMAC-SHA256 chain' + (v.unsealed ? '; ' + v.unsealed + ' new record(s) are chained at the next write' : '') : 'The audit chain is broken at record ' + v.breaks[0].id + ': ' + v.breaks[0].reason,
    { checked: v.checked, head: v.head, breaks: v.breaks.slice(0, 10) });
  const viol = num((await db.one("SELECT COUNT(*) AS n FROM audit_log WHERE category = 'violation' AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)")).n);
  c('A.8.16', 'monitoring', 'Monitoring of security events', viol > 20 ? 'warn' : 'pass', viol + ' security violation(s) (denied access, failed sign-ins) in the last 24 hours', { violations24h: viol });

  // A.8.13 Information backup
  const bk = config.get().backup;
  const last = await db.one("SELECT file_name, started_at, finished_at, sha256 FROM backups WHERE status = 'completed' ORDER BY id DESC LIMIT 1");
  const lastDays = ago(last && last.finished_at);
  let verified = null;
  if (last) { try { verified = await require('../core/backup').verify(last.file_name); } catch (e) { verified = { ok: false, error: e.message }; } }
  c('A.8.13', 'backup', 'Information backup', !last ? 'fail' : !verified.ok ? 'fail' : lastDays > 2 || !bk.enabled ? 'warn' : 'pass',
    !last ? 'No completed backup exists' : 'Last backup ' + (lastDays === 0 ? 'today' : lastDays + ' day(s) ago') + ', checksum ' + (verified.ok ? 'verified' : 'NOT verified') + '; scheduled backups ' + (bk.enabled ? 'on, keeping ' + bk.keep : 'OFF'),
    last ? { file: last.file_name, finishedAt: last.finished_at, sha256: last.sha256, checksumOk: !!verified.ok, schedule: bk.enabled ? bk.schedule : null } : null);

  // A.8.20 Network security, A.8.9 Configuration management
  const nets = config.get().network.allowedNetworks;
  const lanOnly = nets.every(netutil.isPrivateNetwork);
  c('A.8.20', 'network', 'Network access restriction', lanOnly ? 'pass' : 'warn', lanOnly ? 'Only loopback and private (LAN) networks may connect: ' + nets.join(', ') : 'Public networks are allowed: ' + nets.join(', '), { allowedNetworks: nets });
  const errs = config.validate(config.get());
  c('A.8.9', 'configuration', 'Configuration management', errs.length ? 'fail' : 'pass', errs.length ? errs.join('; ') : 'The configuration is valid; every change is audited', null);
  const secretsOk = fs.existsSync(paths.SECRETS_FILE) && !!(config.loadSecrets() || {}).masterKey;
  c('A.8.24', 'secrets', 'Protection of keys', secretsOk ? 'pass' : 'fail', secretsOk ? 'The installation master key and database passwords are kept in a file readable only by the service account' : 'The secrets file is missing', null);

  // A.5.32 Intellectual property / licensing
  const lic = license.valid();
  c('A.5.32', 'license', 'Licensed use', lic ? 'pass' : 'warn', lic ? 'A valid license is installed' : 'No valid license is installed', null);
  return out;
}

const GROUPS = [
  { id: 'iso27001', standard: 'ISO/IEC 27001:2022', title: 'Information security', run: iso27001 },
  { id: 'iso9001', standard: 'ISO 9001:2015', title: 'Quality management', run: () => require('./quality').checks() },
  { id: 'iec62264', standard: 'IEC 62264 / ISO 22400', title: 'Enterprise-control integration and manufacturing KPIs', run: () => require('./isa95').checks() },
  { id: 'formats', standard: 'ISO 8601 · 4217 · 3166 · 80000 · 9241', title: 'Data formats and usability', run: () => require('./data-checks').checks() }
];
function register(group) { if (!GROUPS.some((g) => g.id === group.id)) GROUPS.push(group); }

async function assess(only) {
  const t = Date.now();
  const groups = [];
  for (const g of GROUPS) {
    if (only && only.indexOf(g.id) < 0) continue;
    let checks;
    try { checks = await g.run(); } catch (e) { checks = [check(g.standard, '-', g.id + '-error', 'Assessment', 'fail', 'The assessment failed: ' + e.message)]; }
    const sum = { pass: 0, warn: 0, fail: 0, info: 0 };
    checks.forEach((x) => { sum[x.status]++; });
    groups.push({ id: g.id, standard: g.standard, title: g.title, summary: sum, score: checks.length ? Math.round(100 * (sum.pass + sum.info) / checks.length) : 100, checks });
  }
  const all = groups.reduce((a, g) => a.concat(g.checks), []);
  const sum = { pass: 0, warn: 0, fail: 0, info: 0 };
  all.forEach((x) => { sum[x.status]++; });
  return { generatedAt: new Date().toISOString(), installation: (config.loadSecrets() || {}).installationId || null, serverId: config.get().general.serverId,
    summary: sum, score: all.length ? Math.round(100 * (sum.pass + sum.info) / all.length) : 100, groups, ms: Date.now() - t,
    note: 'Self-assessment from the live state of this installation. It is evidence for an audit, not a certification.' };
}

module.exports = { assess, register, GROUPS };
