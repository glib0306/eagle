'use strict';
// Personal messages for application users (Eagle App Runtime): system notices, activity results, process / task notices and
// messages between users. New messages are pushed over WebSocket only to their recipients.
const db = require('../core/db');
const bus = require('../core/bus');

const CATEGORIES = ['system', 'activity', 'process', 'notice'];

function present(m) {
  return { id: m.id, category: m.category, title: m.title, body: m.body, data: db.parse(m.data, null), sender: m.sender, read: !!m.is_read, starred: !!m.is_starred, createdAt: m.created_at };
}

// Sends one message to every user id given; returns the number of messages written.
async function send(userIds, msg) {
  const ids = Array.from(new Set((userIds || []).map(Number).filter(Boolean)));
  if (!ids.length) return 0;
  const category = CATEGORIES.indexOf(msg.category) >= 0 ? msg.category : 'system';
  const title = String(msg.title || '').slice(0, 191) || 'Message';
  const body = msg.body === undefined || msg.body === null ? null : String(msg.body).slice(0, 20000);
  const data = msg.data === undefined || msg.data === null ? null : JSON.stringify(msg.data);
  for (const uid of ids) {
    const r = await db.query('INSERT INTO user_messages (user_id, category, title, body, data, sender) VALUES (?, ?, ?, ?, ?, ?)', [uid, category, title, body, data, msg.sender || null]);
    bus.emit('inbox', { userIds: [uid], topic: 'message', data: { id: r.insertId, category, title, body, data: msg.data || null, sender: msg.sender || null, read: false, starred: false, createdAt: new Date().toISOString() } });
  }
  return ids.length;
}

// Active users holding a role (role recipients of tasks and broadcasts).
async function usersWithRole(roleCode) {
  const rows = await db.query('SELECT DISTINCT u.id FROM users u JOIN ' + require('../security/roles-sql').EFFECTIVE_ROLES + ' ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code = ? AND r.is_active = 1 AND u.is_active = 1', [roleCode]);
  return rows.map((x) => x.id);
}

// Active members of a user group (group recipients of messages).
async function usersInGroup(groupCode) {
  const rows = await db.query('SELECT DISTINCT u.id FROM users u JOIN user_group_members gm ON gm.user_id = u.id JOIN user_groups g ON g.id = gm.group_id WHERE g.code = ? AND u.is_active = 1', [groupCode]);
  return rows.map((x) => x.id);
}

async function list(user, q) {
  const where = ['user_id = ?', 'is_deleted = 0']; const args = [user.id];
  if (q.category && CATEGORIES.indexOf(q.category) >= 0) { where.push('category = ?'); args.push(q.category); }
  if (q.unread === '1' || q.unread === true) where.push('is_read = 0');
  if (q.starred === '1' || q.starred === true) where.push('is_starred = 1');
  if (q.q) { where.push('(title LIKE ? OR body LIKE ? OR sender LIKE ?)'); const s = '%' + q.q + '%'; args.push(s, s, s); }
  const limit = Math.max(1, Math.min(Number(q.limit) || 100, 500));
  const offset = Math.max(0, Number(q.offset) || 0);
  const rows = await db.query('SELECT * FROM user_messages WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ? OFFSET ?', args.concat([limit, offset]));
  const total = await db.one('SELECT COUNT(*) AS n FROM user_messages WHERE ' + where.join(' AND '), args);
  return { items: rows.map(present), total: Number(total.n), counts: await counts(user) };
}

async function counts(user) {
  const rows = await db.query('SELECT category, COUNT(*) AS n, SUM(is_read = 0) AS unread FROM user_messages WHERE user_id = ? AND is_deleted = 0 GROUP BY category', [user.id]);
  const out = { all: 0, unread: 0 };
  CATEGORIES.forEach((c) => { out[c] = 0; });
  rows.forEach((r) => { out[r.category] = Number(r.n); out.all += Number(r.n); out.unread += Number(r.unread || 0); });
  return out;
}

async function own(user, id) {
  const m = await db.one('SELECT * FROM user_messages WHERE id = ? AND user_id = ? AND is_deleted = 0', [id, user.id]);
  if (!m) throw Object.assign(new Error('Message not found'), { status: 404 });
  return m;
}

// Active user ids of a recipient list: user:<name> and role:<code> (unknown or inactive users are left out).
async function recipientIds(list) {
  const ids = new Set();
  for (const x of list || []) {
    const m = /^(user|role|group):(.+)$/.exec(String(x).trim());
    if (!m) continue;
    if (m[1] === 'role') (await usersWithRole(m[2])).forEach((id) => ids.add(id));
    else if (m[1] === 'group') (await usersInGroup(m[2])).forEach((id) => ids.add(id));
    else { const u = await db.one('SELECT id FROM users WHERE username = ? AND is_active = 1', [m[2]]); if (u) ids.add(u.id); }
  }
  return Array.from(ids);
}

module.exports = { CATEGORIES, send, list, counts, own, present, usersWithRole, usersInGroup, recipientIds };
