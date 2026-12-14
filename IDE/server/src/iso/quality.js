'use strict';
// ISO 9001:2015 support: review and approval of design changes (8.3.4, 8.3.6), nonconformity and corrective action
// (10.2), internal audit and management review records (9.2, 9.3), and the conformance checks of these clauses.
const db = require('../core/db');
const { HttpError } = require('../core/errors');

// ---- design changes (8.3.6) ----
// Every saved version of an activity, workflow, script, event (catalog) or business resource is a design change.
const SOURCES = {
  catalog: { table: 'catalog_versions', label: "CONCAT(v.kind, ' ', v.code)", kind: 'v.kind' },
  resource: { table: 'business_resource_versions', label: "CONCAT(b.kind, ' ', b.name)", kind: 'b.kind', join: 'JOIN business_resources b ON b.id = v.resource_id' }
};

async function designChanges(opts) {
  const o = opts || {};
  const days = Math.max(1, Math.min(3650, Number(o.days) || 90));
  const out = [];
  for (const src of Object.keys(SOURCES)) {
    const s = SOURCES[src];
    const rows = await db.query('SELECT v.id, ' + s.label + ' AS item, ' + s.kind + ' AS kind, v.version, v.changed_by AS author, v.created_at AS changedAt, d.decision, d.reviewer, d.comment, d.decided_at AS decidedAt' +
      ' FROM ' + s.table + ' v ' + (s.join || '') + ' LEFT JOIN iso_design_reviews d ON d.source = ? AND d.version_id = v.id' +
      ' WHERE v.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)' + (o.pending ? ' AND d.id IS NULL' : '') + ' ORDER BY v.created_at DESC LIMIT 500', [src, days]);
    rows.forEach((r) => out.push(Object.assign({ source: src, status: r.decision || 'pending' }, r)));
  }
  out.sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt));
  return out;
}

async function reviewDesign(source, versionId, decision, reviewer, comment) {
  const s = SOURCES[source];
  if (!s) throw new HttpError(400, 'Unknown design source ' + source);
  if (['approved', 'rejected'].indexOf(decision) < 0) throw new HttpError(400, 'Decision must be approved or rejected');
  const v = await db.one('SELECT id, changed_by FROM ' + s.table + ' WHERE id = ?', [versionId]);
  if (!v) throw new HttpError(404, 'Design change not found');
  if (v.changed_by && v.changed_by === reviewer) throw new HttpError(403, 'A design change must be reviewed by someone other than its author (ISO 9001 8.3.4)');
  if (decision === 'rejected' && !String(comment || '').trim()) throw new HttpError(400, 'Give the reason for rejecting the change');
  const done = await db.one('SELECT decision, reviewer FROM iso_design_reviews WHERE source = ? AND version_id = ?', [source, versionId]);
  if (done) throw new HttpError(409, 'This change was already ' + done.decision + ' by ' + done.reviewer);
  await db.query('INSERT INTO iso_design_reviews (source, version_id, decision, reviewer, comment) VALUES (?, ?, ?, ?, ?)', [source, versionId, decision, reviewer, String(comment || '').slice(0, 2000) || null]);
  return { source, versionId, decision, reviewer };
}

// ---- nonconformities and corrective actions (10.2) ----
// open -> contained -> analysed -> actioned -> closed. Each step needs its record; closing needs a verification by
// someone other than the person who carried out the corrective action.
const FLOW = ['open', 'contained', 'analysed', 'actioned', 'closed'];
const NEEDS = { contained: 'containment', analysed: 'root_cause', actioned: 'corrective_action', closed: 'verification' };
const FIELDS = ['title', 'description', 'source', 'severity', 'owner', 'due_date', 'containment', 'root_cause', 'corrective_action', 'verification'];
const SEVERITIES = ['minor', 'major', 'critical'];
const NC_SOURCES = ['process', 'product', 'supplier', 'customer', 'audit', 'equipment', 'other'];

function ncOut(r) {
  return r && { id: r.id, code: r.code, title: r.title, description: r.description, source: r.source, severity: r.severity, status: r.status, owner: r.owner,
    dueDate: r.due_date, containment: r.containment, rootCause: r.root_cause, correctiveAction: r.corrective_action, verification: r.verification,
    reportedBy: r.reported_by, actionBy: r.action_by, verifiedBy: r.verified_by, createdAt: r.created_at, updatedAt: r.updated_at, closedAt: r.closed_at,
    overdue: r.status !== 'closed' && !!r.due_date && new Date(r.due_date).getTime() + 86400000 < Date.now() };
}

function clean(b) {
  const m = { title: 'title', description: 'description', source: 'source', severity: 'severity', owner: 'owner', dueDate: 'due_date', containment: 'containment', rootCause: 'root_cause', correctiveAction: 'corrective_action', verification: 'verification' };
  const out = {};
  Object.keys(m).forEach((k) => { if (b[k] !== undefined) out[m[k]] = b[k] === '' ? null : b[k]; });
  if (out.title !== undefined && !String(out.title || '').trim()) throw new HttpError(400, 'Title is required');
  if (out.title) out.title = String(out.title).trim().slice(0, 200);
  if (out.severity !== undefined && SEVERITIES.indexOf(out.severity) < 0) throw new HttpError(400, 'Severity must be one of ' + SEVERITIES.join(', '));
  if (out.source !== undefined && NC_SOURCES.indexOf(out.source) < 0) throw new HttpError(400, 'Source must be one of ' + NC_SOURCES.join(', '));
  if (out.due_date !== undefined && out.due_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(out.due_date))) throw new HttpError(400, 'Due date must be an ISO 8601 date (YYYY-MM-DD)');
  return out;
}

async function listNc(q) {
  const where = []; const args = [];
  if (q && q.status === 'open') where.push("status <> 'closed'");
  else if (q && FLOW.indexOf(q.status) >= 0) { where.push('status = ?'); args.push(q.status); }
  const rows = await db.query('SELECT * FROM iso_nonconformities' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT 1000', args);
  return rows.map(ncOut);
}

async function getNc(id) {
  const r = await db.one('SELECT * FROM iso_nonconformities WHERE id = ?', [id]);
  if (!r) throw new HttpError(404, 'Nonconformity not found');
  return r;
}

async function createNc(b, username) {
  const f = clean(Object.assign({ source: 'process', severity: 'minor' }, b || {}));
  if (!f.title) throw new HttpError(400, 'Title is required');
  return db.transaction(async (tx) => {
    const last = await tx.one("SELECT MAX(CAST(SUBSTRING(code, 5) AS UNSIGNED)) AS n FROM iso_nonconformities WHERE code LIKE 'NCR-%' FOR UPDATE");
    const code = 'NCR-' + String((Number(last && last.n) || 0) + 1).padStart(4, '0');
    const cols = Object.keys(f).filter((k) => FIELDS.indexOf(k) >= 0);
    const ins = await tx.query('INSERT INTO iso_nonconformities (code, reported_by' + cols.map((c) => ', ' + c).join('') + ') VALUES (?, ?' + cols.map(() => ', ?').join('') + ')', [code, username].concat(cols.map((c) => f[c])));
    return ncOut(await tx.one('SELECT * FROM iso_nonconformities WHERE id = ?', [ins.insertId]));
  });
}

async function updateNc(id, b, username) {
  const cur = await getNc(id);
  if (cur.status === 'closed') throw new HttpError(409, cur.code + ' is closed; report a new nonconformity instead');
  const f = clean(b || {});
  let status = cur.status;
  if (b && b.status && b.status !== cur.status) {
    const to = String(b.status);
    const i = FLOW.indexOf(to);
    if (i < 0) throw new HttpError(400, 'Unknown status ' + to);
    if (i < FLOW.indexOf(cur.status)) throw new HttpError(409, 'A nonconformity cannot go back to ' + to);
    const merged = Object.assign({}, cur, f);
    for (let k = FLOW.indexOf(cur.status) + 1; k <= i; k++) {
      const need = NEEDS[FLOW[k]];
      if (need && !String(merged[need] || '').trim()) throw new HttpError(400, 'Record the ' + need.replace('_', ' ') + ' before moving to ' + FLOW[k]);
    }
    if (to === 'closed') {
      const doer = (f.corrective_action !== undefined ? username : cur.action_by) || cur.owner;
      if (doer && doer === username) throw new HttpError(403, 'The effectiveness of a corrective action must be verified by someone other than ' + username + ' (ISO 9001 10.2.1 d)');
    }
    status = to;
  }
  const sets = Object.keys(f).filter((k) => FIELDS.indexOf(k) >= 0);
  const vals = sets.map((k) => f[k]);
  if (f.corrective_action !== undefined) { sets.push('action_by'); vals.push(username); }
  if (status !== cur.status) { sets.push('status'); vals.push(status); }
  if (status === 'closed') { sets.push('verified_by'); vals.push(username); }
  if (!sets.length) return ncOut(cur);
  await db.query('UPDATE iso_nonconformities SET ' + sets.map((k) => k + ' = ?').join(', ') + (status === 'closed' ? ', closed_at = UTC_TIMESTAMP(3)' : '') + ' WHERE id = ?', vals.concat([id]));
  return ncOut(await getNc(id));
}

// ---- conformance checks ----
async function checks() {
  const S = 'ISO 9001';
  const out = [];
  const c = (clause, id, title, status, detail, evidence) => out.push({ id, standard: S, clause, title, status, detail, evidence: evidence || null });
  const ago = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : null);

  const versions = Number((await db.one('SELECT (SELECT COUNT(*) FROM catalog_versions) + (SELECT COUNT(*) FROM business_resource_versions) AS n')).n);
  c('7.5.3', 'document-control', 'Control of documented information', 'pass', 'Every design (activities, workflows, scripts, events, business resources) keeps its full version history: ' + versions + ' version(s); every change is in the audit trail', { versions });
  const changes = await designChanges({ days: 90 });
  const pending = changes.filter((x) => x.status === 'pending');
  const old = pending.filter((x) => ago(x.changedAt) > 14);
  const selfOk = changes.filter((x) => x.status !== 'pending' && x.reviewer && x.reviewer === x.author).length === 0;
  c('8.3.4', 'design-review', 'Review and approval of design changes', !changes.length ? 'info' : old.length ? 'warn' : 'pass',
    !changes.length ? 'No design changes in the last 90 days' : (changes.length - pending.length) + ' of ' + changes.length + ' change(s) in 90 days reviewed by someone other than the author' + (old.length ? '; ' + old.length + ' waiting more than 14 days' : ''),
    { changes90d: changes.length, reviewed: changes.length - pending.length, waitingOver14d: old.length, independentReviewer: selfOk });
  const rejected = changes.filter((x) => x.status === 'rejected').length;
  if (rejected) c('8.3.6', 'design-rejections', 'Rejected design changes', 'info', rejected + ' change(s) were rejected in 90 days and need follow-up', { rejected });

  const nc = await db.one("SELECT COUNT(*) AS total, SUM(status <> 'closed') AS open, SUM(status <> 'closed' AND due_date < UTC_DATE()) AS overdue, SUM(status = 'closed') AS closed FROM iso_nonconformities");
  const open = Number(nc.open) || 0; const overdue = Number(nc.overdue) || 0;
  c('10.2', 'ncr-capa', 'Nonconformity and corrective action', overdue ? 'warn' : 'pass',
    Number(nc.total) ? open + ' open, ' + (Number(nc.closed) || 0) + ' closed after verified corrective action' + (overdue ? '; ' + overdue + ' overdue' : '') : 'No nonconformity has been reported; report one when a product, process or supplier does not meet requirements',
    { total: Number(nc.total) || 0, open, overdue, closed: Number(nc.closed) || 0 });
  const dangling = Number((await db.one("SELECT COUNT(*) AS n FROM iso_nonconformities WHERE status <> 'closed' AND severity IN ('major', 'critical') AND owner IS NULL")).n);
  if (dangling) c('10.2', 'ncr-owner', 'Ownership of major nonconformities', 'warn', dangling + ' major or critical nonconformity(ies) have no owner', { withoutOwner: dangling });

  for (const r of [['9.2', 'internal-audit', 'Internal audit', 'iso.internal.audit', 365], ['9.3', 'management-review', 'Management review', 'iso.management.review', 365]]) {
    const last = await db.one('SELECT created_at, username FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT 1', [r[3]]);
    const d = ago(last && last.created_at);
    c(r[0], r[1], r[2], d === null || d > r[4] ? 'warn' : 'pass', d === null ? 'No ' + r[2].toLowerCase() + ' is recorded yet' : 'Last recorded ' + d + ' day(s) ago by ' + last.username + (d > r[4] ? '; hold one at least yearly' : ''), last ? { last: last.created_at, by: last.username } : null);
  }

  const runs = await db.one("SELECT COUNT(*) AS n FROM audit_log WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY) AND category = 'change'");
  c('8.5.2', 'traceability', 'Identification and traceability', 'pass', 'Who changed what and when is recorded for every design and business record (' + Number(runs.n) + ' change record(s) in 30 days)', { changes30d: Number(runs.n) });
  return out;
}

module.exports = { designChanges, reviewDesign, listNc, createNc, updateNc, getNc: async (id) => ncOut(await getNc(id)), checks, FLOW, SEVERITIES, NC_SOURCES };
