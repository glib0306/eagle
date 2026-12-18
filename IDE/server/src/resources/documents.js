'use strict';
// Document management (SRS DOC-001): files in folders, with versions, title / tags / description, search (names,
// metadata and the text of text files), a trash, and attachment to business records (table + key). The content is
// kept in BizDB (doc_blobs / doc_chunks, 512 KB chunks, once per SHA-256), so every BizDB backup holds the documents
// and nothing lives outside the database. Records with row access: an attached document is only for users who may
// read that row. A folder can be limited to roles (and its subfolders with it): its documents are only for users with
// one of them (system administrators always). The text of Office files and PDFs is extracted for search (doctext.js).
const crypto = require('crypto');
const db = require('../core/db');
const { httpError: err } = require('../core/errors');

const CHUNK = 512 * 1024;
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_TEXT = 200000; // characters of a text file kept for search
const appdata = () => require('./appdata');
const doctext = () => require('./doctext');

const MIME = {
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', json: 'application/json', xml: 'application/xml', html: 'text/html', htm: 'text/html', md: 'text/markdown',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf', step: 'model/step', stp: 'model/step', stl: 'model/stl'
};
const isText = (mime) => /^text\/|\/json$|\/xml$|\+xml$/.test(mime);

function cleanName(n) {
  const s = String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 200);
  if (!s) throw err(400, 'The file needs a name');
  return s;
}
function mimeOf(name, given) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
  const byExt = ext ? MIME[ext.toLowerCase()] : null;
  if (byExt) return byExt;
  return /^[a-z]+\/[a-z0-9.+-]+$/i.test(String(given || '')) ? String(given).toLowerCase() : 'application/octet-stream';
}
function decode(data) {
  if (typeof data !== 'string') throw err(400, 'The file content is sent as base64 text (data)');
  const b64 = data.indexOf('data:') === 0 ? data.slice(data.indexOf(',') + 1) : data;
  if (!/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(b64)) throw err(400, 'The file content is not base64');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_BYTES) throw err(413, 'A document can be at most ' + (MAX_BYTES / 1048576) + ' MB');
  return buf;
}
function tagsOf(t) {
  const list = (Array.isArray(t) ? t : String(t || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  const out = Array.from(new Set(list.map((x) => x.slice(0, 40))));
  if (out.join(',').length > 500) throw err(400, 'Too many tags');
  return out;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- content (deduplicated) ----
async function storeContent(tx, buf) {
  const sha = sha256(buf);
  // INSERT IGNORE: when another upload of the same content is storing it, this waits for it and then finds it there.
  const ins = await tx.query('INSERT IGNORE INTO doc_blobs (sha256, size, chunks) VALUES (?, ?, ?)', [sha, buf.length, Math.ceil(buf.length / CHUNK)]);
  if (ins.affectedRows === 1) {
    const kr = require('../security/keyring');
    const seal = kr.documentsEncrypted();
    for (let i = 0, seq = 0; i < buf.length; i += CHUNK, seq++) await tx.query('INSERT INTO doc_chunks (sha256, seq, data) VALUES (?, ?, ?)', [sha, seq, seal ? await kr.encryptChunk(buf.slice(i, i + CHUNK)) : buf.slice(i, i + CHUNK)]);
  }
  return sha;
}
async function readContent(sha) {
  const rows = await db.query('SELECT data FROM doc_chunks WHERE sha256 = ? ORDER BY seq', [sha]);
  const kr = require('../security/keyring');
  const parts = [];
  for (const r of rows) parts.push(await kr.decryptChunk(r.data));
  const buf = Buffer.concat(parts);
  if (sha256(buf) !== sha) throw err(500, 'The stored document is damaged (checksum differs); restore it from a backup');
  return buf;
}
// Content no version refers to any more (after a purge).
async function collect(tx) {
  await tx.query('DELETE c FROM doc_chunks c LEFT JOIN document_versions v ON v.sha256 = c.sha256 WHERE v.id IS NULL');
  await tx.query('DELETE b FROM doc_blobs b LEFT JOIN document_versions v ON v.sha256 = b.sha256 WHERE v.id IS NULL');
}

// ---- record attachments ----
async function recordRow(table, key, username) {
  const t = await appdata().describe(table);
  if (t.view) throw err(400, 'Documents are attached to table rows, not to views');
  if (t.primaryKey.length !== 1) throw err(400, 'Documents can be attached to rows of tables with a one-column key');
  const r = await appdata().rows(table, { filters: [{ column: t.primaryKey[0], op: 'eq', value: key }], limit: 1, rowUser: username });
  return r.items[0] || null;
}
async function checkRecord(table, key, username) {
  if (!(await recordRow(table, key, username))) throw err(404, 'Row ' + key + ' of ' + table + ' not found (or outside your row access)');
}
// ---- folder permissions ----
async function userRoles(username) {
  if (!username) return [];
  return (await db.query('SELECT DISTINCT r.code FROM users u JOIN ' + require('../security/roles-sql').EFFECTIVE_ROLES + ' ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.username = ? AND r.is_active = 1', [username])).map((x) => x.code);
}
// The roles that limit each folder: its own, else its nearest parent's (none: everyone with documents.view).
async function folderLimits() {
  const rows = await db.query('SELECT id, parent_id, roles FROM doc_folders');
  const by = new Map(rows.map((r) => [r.id, r]));
  const out = new Map();
  rows.forEach((r) => {
    let cur = r; let guard = 0;
    while (cur && !(cur.roles && cur.roles.trim()) && guard++ < 50) cur = cur.parent_id ? by.get(cur.parent_id) : null;
    out.set(r.id, cur && cur.roles ? cur.roles.split(',').map((x) => x.trim()).filter(Boolean) : []);
  });
  return out;
}
async function folderAllowed(folderId, username, ctx) {
  if (!folderId) return true;
  const c = ctx || {};
  const limits = c.limits || await folderLimits();
  const need = limits.get(Number(folderId)) || [];
  if (!need.length) return true;
  const roles = c.roles || await userRoles(username);
  return roles.indexOf('system_admin') >= 0 || need.some((r) => roles.indexOf(r) >= 0);
}
async function setFolderRoles(id, roles) {
  const f = await db.one('SELECT id, name FROM doc_folders WHERE id = ?', [Number(id) || 0]);
  if (!f) throw err(404, 'Folder ' + id + ' not found');
  const list = (Array.isArray(roles) ? roles : []).map((x) => String(x).trim()).filter(Boolean);
  list.forEach((x) => { if (!/^[a-z][a-z0-9_]{0,63}$/.test(x)) throw err(400, 'Role ' + x + ' is not a role code'); });
  await db.query('UPDATE doc_folders SET roles = ? WHERE id = ?', [list.join(',') || null, f.id]);
  return { id: f.id, name: f.name, roles: list };
}

async function readable(doc, username, ctx) {
  if (doc.folder_id && !(await folderAllowed(doc.folder_id, username, ctx))) return false;
  if (!doc.record_table) return true;
  try { return !!(await recordRow(doc.record_table, doc.record_key, username)); } catch (e) { return false; }
}

// ---- documents ----
function present(r) {
  return {
    id: r.id, name: r.name, title: r.title || '', mime: r.mime, size: Number(r.size), version: r.version, tags: r.tags ? r.tags.split(',') : [],
    description: r.description || '', folderId: r.folder_id || null, record: r.record_table ? { table: r.record_table, key: r.record_key } : null,
    sha256: r.sha256, aiApproved: !!r.ai_approved, createdBy: r.created_by, createdAt: r.created_at, updatedBy: r.updated_by, updatedAt: r.updated_at, deletedAt: r.deleted_at || null
  };
}
async function row(id) {
  const r = await db.one('SELECT * FROM documents WHERE id = ?', [Number(id)]);
  if (!r) throw err(404, 'Document ' + id + ' not found');
  return r;
}

async function list(o, username) {
  const q = o || {};
  const where = [q.trash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL']; const params = [];
  if (q.table) {
    await checkRecord(String(q.table), String(q.key || ''), username);
    where.push('record_table = ? AND record_key = ?'); params.push(String(q.table), String(q.key));
  } else if (q.folderId !== undefined && q.folderId !== null && q.folderId !== '' && !q.q) {
    if (String(q.folderId) === 'root') where.push('folder_id IS NULL');
    else { where.push('folder_id = ?'); params.push(Number(q.folderId)); }
  }
  if (q.q) {
    const like = '%' + String(q.q).replace(/[\\%_]/g, (c) => '\\' + c).slice(0, 100) + '%';
    where.push('(name LIKE ? OR title LIKE ? OR tags LIKE ? OR description LIKE ? OR content_text LIKE ?)'); params.push(like, like, like, like, like);
  }
  if (q.tag) { where.push('CONCAT(\',\', tags, \',\') LIKE ?'); params.push('%,' + String(q.tag).replace(/[\\%_]/g, (c) => '\\' + c) + ',%'); }
  const limit = Math.max(1, Math.min(Number(q.limit) || 100, 500));
  const offset = Math.max(0, Number(q.offset) || 0);
  const rows = await db.query('SELECT * FROM documents WHERE ' + where.join(' AND ') + ' ORDER BY updated_at DESC, id DESC LIMIT ' + limit + ' OFFSET ' + offset, params);
  const total = Number((await db.one('SELECT COUNT(*) AS n FROM documents WHERE ' + where.join(' AND '), params)).n);
  const items = [];
  const ctx = { limits: await folderLimits(), roles: await userRoles(username) };
  for (const r of rows) if (await readable(r, username, ctx)) items.push(present(r));
  return { items, total, limit, offset };
}

async function get(id, username) {
  const r = await row(id);
  if (!(await readable(r, username))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  const versions = await db.query('SELECT version, name, mime, size, sha256, comment, created_by, created_at FROM document_versions WHERE document_id = ? ORDER BY version DESC', [r.id]);
  return Object.assign(present(r), { versions: versions.map((v) => ({ version: v.version, name: v.name, mime: v.mime, size: Number(v.size), sha256: v.sha256, comment: v.comment || '', createdBy: v.created_by, createdAt: v.created_at })) });
}

async function checkFolder(folderId, username) {
  if (folderId === undefined || folderId === null || folderId === '' || folderId === 'root') return null;
  const f = await db.one('SELECT id FROM doc_folders WHERE id = ?', [Number(folderId)]);
  if (!f) throw err(400, 'Folder ' + folderId + ' not found');
  if (username !== undefined && !(await folderAllowed(f.id, username))) throw err(403, 'The folder is limited to other roles');
  return f.id;
}

async function create(b, actor) {
  const name = cleanName(b.name);
  const buf = decode(b.data);
  const mime = mimeOf(name, b.mime);
  const folderId = await checkFolder(b.folderId, actor);
  let table = null; let key = null;
  if (b.table) { table = String(b.table); key = String(b.key === undefined || b.key === null ? '' : b.key); await checkRecord(table, key, actor); }
  const tags = tagsOf(b.tags);
  const text = doctext().extract(buf, mime, name);
  let id;
  await db.transaction(async (tx) => {
    const sha = await storeContent(tx, buf);
    const ins = await tx.query('INSERT INTO documents (folder_id, name, title, mime, size, sha256, version, tags, description, content_text, record_table, record_key, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',
      [folderId, name, String(b.title || '').slice(0, 200), mime, buf.length, sha, tags.join(','), String(b.description || '').slice(0, 4000), text, table, key, actor, actor]);
    id = ins.insertId;
    await tx.query('INSERT INTO document_versions (document_id, version, name, mime, size, sha256, comment, created_by) VALUES (?, 1, ?, ?, ?, ?, ?, ?)', [id, name, mime, buf.length, sha, String(b.comment || '').slice(0, 500), actor]);
  });
  return get(id, actor);
}

async function addVersion(id, b, actor) {
  const r = await row(id);
  if (r.deleted_at) throw err(409, 'The document is in the trash; restore it first');
  if (!(await readable(r, actor))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  const name = b.name ? cleanName(b.name) : r.name;
  const buf = decode(b.data);
  const mime = mimeOf(name, b.mime);
  const sha = sha256(buf);
  if (sha === r.sha256) throw err(409, 'This file is the same as the current version');
  const text = doctext().extract(buf, mime, name);
  await db.transaction(async (tx) => {
    const cur = await tx.one('SELECT version FROM documents WHERE id = ? FOR UPDATE', [r.id]);
    const v = cur.version + 1;
    await storeContent(tx, buf);
    await tx.query('INSERT INTO document_versions (document_id, version, name, mime, size, sha256, comment, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [r.id, v, name, mime, buf.length, sha, String(b.comment || '').slice(0, 500), actor]);
    await tx.query('UPDATE documents SET version = ?, name = ?, mime = ?, size = ?, sha256 = ?, content_text = ?, updated_by = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [v, name, mime, buf.length, sha, text, actor, r.id]);
  });
  return get(r.id, actor);
}

async function update(id, b, actor) {
  const r = await row(id);
  if (!(await readable(r, actor))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  const sets = []; const params = [];
  if (b.name !== undefined) { sets.push('name = ?'); params.push(cleanName(b.name)); }
  if (b.title !== undefined) { sets.push('title = ?'); params.push(String(b.title || '').slice(0, 200)); }
  if (b.description !== undefined) { sets.push('description = ?'); params.push(String(b.description || '').slice(0, 4000)); }
  if (b.tags !== undefined) { sets.push('tags = ?'); params.push(tagsOf(b.tags).join(',')); }
  if (b.folderId !== undefined) { sets.push('folder_id = ?'); params.push(await checkFolder(b.folderId, actor)); }
  // Used for AI answers: the AI knowledge base indexes its text (searches still check each user's access).
  if (b.aiApproved !== undefined) { sets.push('ai_approved = ?'); params.push(b.aiApproved ? 1 : 0); }
  if (!sets.length) return get(r.id, actor);
  sets.push('updated_by = ?', 'updated_at = UTC_TIMESTAMP(3)'); params.push(actor, r.id);
  await db.query('UPDATE documents SET ' + sets.join(', ') + ' WHERE id = ?', params);
  return get(r.id, actor);
}

// To the trash (restore brings it back); purge removes it with all versions (and content nothing else uses).
async function trash(id, actor, back) {
  const r = await row(id);
  if (!(await readable(r, actor))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  await db.query('UPDATE documents SET deleted_at = ' + (back ? 'NULL' : 'UTC_TIMESTAMP(3)') + ', updated_by = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [actor, r.id]);
  return get(r.id, actor);
}
async function purge(id, actor) {
  const r = await row(id);
  if (!r.deleted_at) throw err(409, 'Move the document to the trash before deleting it for good');
  if (!(await readable(r, actor))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM document_versions WHERE document_id = ?', [r.id]);
    await tx.query('DELETE FROM documents WHERE id = ?', [r.id]);
    await collect(tx);
  });
  return { id: r.id, name: r.name };
}

async function content(id, version, username) {
  const r = await row(id);
  if (!(await readable(r, username))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  let v = { name: r.name, mime: r.mime, sha256: r.sha256, version: r.version };
  if (version !== undefined && version !== null && version !== '' && Number(version) !== r.version) {
    const x = await db.one('SELECT version, name, mime, sha256 FROM document_versions WHERE document_id = ? AND version = ?', [r.id, Number(version)]);
    if (!x) throw err(404, 'Version ' + version + ' of document ' + id + ' not found');
    v = x;
  }
  return { name: v.name, mime: v.mime, version: v.version, data: await readContent(v.sha256) };
}

// What a document shows: a picture as itself, text (of a text file, or extracted from Office files and PDFs).
async function preview(id, username) {
  const r = await row(id);
  if (!(await readable(r, username))) throw err(404, 'Document ' + id + ' not found (or outside your row access)');
  if (/^image\/(png|jpeg|gif|bmp|webp)$/.test(r.mime) && Number(r.size) <= 5 * 1024 * 1024) return { kind: 'image', mime: r.mime, data: (await readContent(r.sha256)).toString('base64') };
  const text = r.content_text || null;
  return text ? { kind: 'text', mime: r.mime, text: text.slice(0, 20000), more: text.length > 20000 } : { kind: 'none', mime: r.mime };
}
// Extracts the text of documents again (those added before Office files and PDFs were read).
async function reindex() {
  const rows = await db.query('SELECT id, name, mime, sha256 FROM documents WHERE content_text IS NULL');
  let done = 0;
  for (const r of rows) {
    const t = doctext().extract(await readContent(r.sha256), r.mime, r.name);
    if (t) { await db.query('UPDATE documents SET content_text = ? WHERE id = ?', [t, r.id]); done++; }
  }
  return { checked: rows.length, indexed: done };
}

// ---- folders ----
async function folders(username) {
  const rows = await db.query('SELECT f.id, f.parent_id, f.name, f.roles, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) AS n FROM doc_folders f ORDER BY f.name');
  const limits = await folderLimits(); const roles = await userRoles(username);
  const ok = (id) => { const need = limits.get(id) || []; return !need.length || roles.indexOf('system_admin') >= 0 || need.some((r) => roles.indexOf(r) >= 0); };
  return rows.filter((f) => username === undefined || ok(f.id)).map((f) => ({ id: f.id, parentId: f.parent_id || null, name: f.name, documents: Number(f.n), roles: f.roles ? f.roles.split(',').filter(Boolean) : [], limitedBy: limits.get(f.id) || [] }));
}
function folderName(n) {
  const s = String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 100);
  if (!s) throw err(400, 'The folder needs a name');
  return s;
}
async function createFolder(b, actor) {
  const parent = await checkFolder(b.parentId);
  const name = folderName(b.name);
  const dup = await db.one('SELECT id FROM doc_folders WHERE ' + (parent ? 'parent_id = ?' : 'parent_id IS NULL') + ' AND name = ?', parent ? [parent, name] : [name]);
  if (dup) throw err(409, 'A folder ' + name + ' is already there');
  const r = await db.query('INSERT INTO doc_folders (parent_id, name, created_by) VALUES (?, ?, ?)', [parent, name, actor]);
  return { id: r.insertId, parentId: parent, name, documents: 0 };
}
async function renameFolder(id, b) {
  const f = await db.one('SELECT id, parent_id FROM doc_folders WHERE id = ?', [Number(id)]);
  if (!f) throw err(404, 'Folder not found');
  const name = folderName(b.name);
  const dup = await db.one('SELECT id FROM doc_folders WHERE ' + (f.parent_id ? 'parent_id = ?' : 'parent_id IS NULL') + ' AND name = ? AND id <> ?', f.parent_id ? [f.parent_id, name, f.id] : [name, f.id]);
  if (dup) throw err(409, 'A folder ' + name + ' is already there');
  await db.query('UPDATE doc_folders SET name = ? WHERE id = ?', [name, f.id]);
  return { id: f.id, name };
}
async function removeFolder(id) {
  const f = await db.one('SELECT id, name FROM doc_folders WHERE id = ?', [Number(id)]);
  if (!f) throw err(404, 'Folder not found');
  const used = await db.one('SELECT (SELECT COUNT(*) FROM doc_folders WHERE parent_id = ?) + (SELECT COUNT(*) FROM documents WHERE folder_id = ?) AS n', [f.id, f.id]);
  if (Number(used.n)) throw err(409, 'The folder ' + f.name + ' is not empty (documents in the trash count too)');
  await db.query('DELETE FROM doc_folders WHERE id = ?', [f.id]);
  return { id: f.id, name: f.name };
}

// A "file" column holds the id of a document; it must exist and not be in the trash.
async function checkReference(id) {
  const r = await db.one('SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', [Number(id)]);
  return !!r;
}

module.exports = { list, get, create, addVersion, update, trash, purge, content, preview, reindex, folders, createFolder, renameFolder, removeFolder, setFolderRoles, folderAllowed, checkReference, mimeOf, MAX_BYTES };
