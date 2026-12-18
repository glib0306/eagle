'use strict';
// Scheduled reports: each schedule runs one report on a cron expression as its owner (with that user's row access),
// saves the Excel or CSV file in Documents (the chosen folder, else "Reports") and sends the recipients
// (user:<name> / role:<code>) an inbox message that links the document. The system job ReportSchedules looks for due
// schedules every 20 seconds; "Run now" runs one at once.
const db = require('../core/db');
const cron = require('../ecu/cron');
const log = require('../core/logger').child('reports');
const report = require('./report');

const FORMATS = ['xlsx', 'csv'];
const NAME_RE = /^[^\u0000-\u001f]{1,100}$/;
function err(status, message) { return Object.assign(new Error(message), { status, expose: true }); }

function present(r) {
  return {
    id: r.id, name: r.name, reportId: r.resource_id, report: r.report_code || null, reportName: r.report_name || null, project: r.project_code || null,
    schedule: r.schedule, format: r.format, params: db.parse(r.params, {}) || {}, folderId: r.folder_id || null, recipients: db.parse(r.recipients, []) || [],
    runAs: r.run_as, enabled: !!r.is_enabled, nextRun: r.is_enabled ? r.next_run_at : null, lastRun: r.last_run_at, lastStatus: r.last_status, lastError: r.last_error,
    lastDocumentId: r.last_document_id || null, lastRows: r.last_rows === null || r.last_rows === undefined ? null : Number(r.last_rows), runs: Number(r.runs || 0),
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at
  };
}
const SELECT = 'SELECT s.*, r.code AS report_code, r.name AS report_name, p.code AS project_code FROM report_schedules s JOIN business_resources r ON r.id = s.resource_id LEFT JOIN business_projects p ON p.id = r.project_id';

async function list() { return (await db.query(SELECT + ' ORDER BY s.name')).map(present); }
async function row(id) {
  const r = await db.one(SELECT + ' WHERE s.id = ?', [Number(id) || 0]);
  if (!r) throw err(404, 'Report schedule ' + id + ' not found');
  return r;
}
async function get(id) { return present(await row(id)); }

// Reports that can be scheduled (report resources of every project).
async function reports() {
  const rows = await db.query("SELECT r.id, r.code, r.name, p.code AS project_code, r.content FROM business_resources r LEFT JOIN business_projects p ON p.id = r.project_id WHERE r.kind = 'report' ORDER BY p.code, r.name");
  return rows.map((x) => { const c = db.parse(x.content, {}) || {}; return { id: x.id, code: x.code, name: x.name, project: x.project_code || null, title: c.title || x.name, params: c.params || [], table: (c.source || {}).table || null }; });
}

async function clean(b, prev) {
  const o = {};
  const name = String(b.name === undefined ? prev.name : b.name).trim();
  if (!NAME_RE.test(name)) throw err(400, 'The schedule needs a name (at most 100 characters)');
  o.name = name;
  const rid = Number(b.reportId === undefined ? prev.resource_id : b.reportId);
  const res = await db.one("SELECT id, content FROM business_resources WHERE id = ? AND kind = 'report'", [rid || 0]);
  if (!res) throw err(400, 'Choose a report');
  if (!((db.parse(res.content, {}) || {}).source || {}).table) throw err(400, 'The report has no data source table');
  o.resource_id = res.id;
  o.schedule = String(b.schedule === undefined ? prev.schedule : b.schedule).trim();
  if (!cron.isValid(o.schedule)) throw err(400, 'The schedule is not a valid cron expression');
  if (/^@every\s+\d+\s*s$/i.test(o.schedule)) throw err(400, 'A report runs at most once a minute');
  o.format = String(b.format === undefined ? prev.format || 'xlsx' : b.format);
  if (FORMATS.indexOf(o.format) < 0) throw err(400, 'Format must be xlsx or csv');
  const params = b.params === undefined ? db.parse(prev.params, {}) || {} : b.params || {};
  if (typeof params !== 'object' || Array.isArray(params)) throw err(400, 'Parameters must be an object');
  const pclean = {}; Object.keys(params).forEach((k) => { if (/^[\w.]{1,64}$/.test(k)) pclean[k] = String(params[k] === null || params[k] === undefined ? '' : params[k]).slice(0, 500); });
  o.params = JSON.stringify(pclean);
  const folder = b.folderId === undefined ? prev.folder_id : b.folderId;
  if (folder) { if (!(await db.one('SELECT id FROM doc_folders WHERE id = ?', [Number(folder)]))) throw err(400, 'Document folder ' + folder + ' not found'); o.folder_id = Number(folder); } else o.folder_id = null;
  const rec = b.recipients === undefined ? db.parse(prev.recipients, []) || [] : b.recipients || [];
  if (!Array.isArray(rec) || rec.length > 100) throw err(400, 'Recipients must be a list of user:<name> or role:<code>');
  rec.forEach((x) => { if (!/^(user|role):[\w.@-]{1,64}$/.test(String(x))) throw err(400, 'Recipient ' + x + ' must be user:<name> or role:<code>'); });
  o.recipients = JSON.stringify(rec.map(String));
  o.is_enabled = (b.enabled === undefined ? prev.is_enabled === undefined ? 1 : prev.is_enabled : b.enabled) ? 1 : 0;
  o.next_run_at = o.is_enabled ? cron.next(o.schedule, new Date()) : null;
  return o;
}

async function create(b, actor) {
  const o = await clean(b || {}, {});
  if (await db.one('SELECT id FROM report_schedules WHERE name = ?', [o.name])) throw err(409, 'A report schedule ' + o.name + ' already exists');
  const r = await db.query('INSERT INTO report_schedules (name, resource_id, schedule, format, params, folder_id, recipients, run_as, is_enabled, next_run_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [o.name, o.resource_id, o.schedule, o.format, o.params, o.folder_id, o.recipients, actor, o.is_enabled, o.next_run_at, actor]);
  return get(r.insertId);
}
// Changing a schedule makes the user who changes it its owner (the report then runs with their row access).
async function update(id, b, actor) {
  const prev = await row(id);
  const o = await clean(b || {}, prev);
  if (o.name !== prev.name && (await db.one('SELECT id FROM report_schedules WHERE name = ? AND id <> ?', [o.name, prev.id]))) throw err(409, 'A report schedule ' + o.name + ' already exists');
  await db.query('UPDATE report_schedules SET name = ?, resource_id = ?, schedule = ?, format = ?, params = ?, folder_id = ?, recipients = ?, run_as = ?, is_enabled = ?, next_run_at = ? WHERE id = ?',
    [o.name, o.resource_id, o.schedule, o.format, o.params, o.folder_id, o.recipients, actor, o.is_enabled, o.next_run_at, prev.id]);
  return get(prev.id);
}
async function remove(id) { const r = await row(id); await db.query('DELETE FROM report_schedules WHERE id = ?', [r.id]); return present(r); }

async function reportsFolder() {
  const f = await db.one("SELECT id FROM doc_folders WHERE parent_id IS NULL AND name = 'Reports'");
  if (f) return f.id;
  const r = await db.query("INSERT INTO doc_folders (parent_id, name, created_by) VALUES (NULL, 'Reports', 'system')");
  return r.insertId;
}

const recipientIds = (list) => require('../terminal/messages').recipientIds(list);

const runningIds = new Set();
// Runs one schedule now; records the outcome. Returns { status, documentId, rows, name } (status 'failed' with error).
async function run(id, trigger) {
  const s = await row(id);
  if (runningIds.has(s.id)) throw err(409, 'The report schedule ' + s.name + ' is already running');
  runningIds.add(s.id);
  const t = Date.now();
  try {
    const owner = await db.one('SELECT username FROM users WHERE username = ? AND is_active = 1', [s.run_as]);
    if (!owner) throw new Error('The owner ' + s.run_as + ' of this schedule is not an active user');
    const res = await db.one('SELECT name, content FROM business_resources WHERE id = ?', [s.resource_id]);
    const content = db.parse(res.content, {}) || {};
    const out = await report.exportReport(content, res.name, db.parse(s.params, {}) || {}, s.format, s.run_as);
    const folderId = s.folder_id && (await db.one('SELECT id FROM doc_folders WHERE id = ?', [s.folder_id])) ? s.folder_id : await reportsFolder();
    const doc = await require('../resources/documents').create({
      name: out.name, data: out.data.toString('base64'), mime: out.mime, folderId, tags: ['report', s.report_code].filter(Boolean),
      title: (content.title || res.name) + ' (' + s.name + ')', description: 'Scheduled report ' + s.name + ': ' + out.rows + ' row(s)' + (out.more ? ', limited to the first ' + out.rows : '') + '. Run ' + (trigger || 'schedule') + ' as ' + s.run_as + '.'
    }, s.run_as);
    // The file is a new document like an upload (audited the same way, so open Documents pages show it).
    await require('../security/audit').change(null, 'document.upload', { username: s.run_as, resourceType: 'document', resourceId: doc.id, details: { name: doc.name, folderId: doc.folderId, schedule: s.name, report: s.report_code } });
    await db.query("UPDATE report_schedules SET last_run_at = UTC_TIMESTAMP(3), last_status = 'completed', last_error = NULL, last_document_id = ?, last_rows = ?, runs = runs + 1 WHERE id = ?", [doc.id, out.rows, s.id]);
    const to = await recipientIds(db.parse(s.recipients, []) || []);
    if (to.length) {
      await require('../terminal/messages').send(to, { category: 'notice', title: 'Report ' + (content.title || res.name) + ' is ready', body: out.name + ' (' + out.rows + ' row(s)) is in Documents.', data: { document: doc.id, schedule: s.id, report: s.report_code }, sender: 'Reports' })
        .catch((e) => log.warn('Report notification failed: ' + e.message));
    }
    log.info('Scheduled report ' + s.name + ' made ' + out.name + ' (' + out.rows + ' rows) in ' + (Date.now() - t) + ' ms');
    return { status: 'completed', documentId: doc.id, name: out.name, rows: out.rows, recipients: to.length };
  } catch (e) {
    await db.query("UPDATE report_schedules SET last_run_at = UTC_TIMESTAMP(3), last_status = 'failed', last_error = ?, runs = runs + 1 WHERE id = ?", [String(e.message).slice(0, 2000), s.id]).catch(() => undefined);
    log.warn('Scheduled report ' + s.name + ' failed: ' + e.message);
    return { status: 'failed', error: e.message };
  } finally { runningIds.delete(s.id); }
}

// Runs every enabled schedule that is due (the system job, every 20 seconds).
async function runDue() {
  const due = await db.query('SELECT id, schedule FROM report_schedules WHERE is_enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at', [new Date()]);
  for (const d of due) {
    let next = null; try { next = cron.next(d.schedule, new Date()); } catch (e) { next = null; }
    await db.query('UPDATE report_schedules SET next_run_at = ? WHERE id = ?', [next, d.id]);
    if (!runningIds.has(d.id)) await run(d.id, 'schedule');
  }
  return due.length;
}

module.exports = { list, get, create, update, remove, run, runDue, reports, FORMATS };
