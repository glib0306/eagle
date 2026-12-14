'use strict';
// Schedule expressions for the ECU scheduler.
//  - 5-field cron: "m h dom mon dow" with *, lists, ranges and steps (dow 0-6, Sunday = 0)
//  - "@every 30s" / "@every 5m" / "@every 2h" fixed intervals
// Cron is evaluated in server local time.

const FIELDS = [
  { min: 0, max: 59 }, { min: 0, max: 23 }, { min: 1, max: 31 }, { min: 1, max: 12 }, { min: 0, max: 6 }
];

function parseField(text, f) {
  const set = new Set();
  text.split(',').forEach((part) => {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error('Invalid cron field: ' + part);
    let lo = f.min; let hi = f.max;
    if (m[1] !== '*') {
      const r = m[1].split('-').map(Number);
      lo = r[0]; hi = r.length > 1 ? r[1] : (m[2] ? f.max : r[0]);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < f.min || hi > f.max || lo > hi || step < 1) throw new Error('Cron field out of range: ' + part);
    for (let v = lo; v <= hi; v += step) set.add(v);
  });
  return set;
}

function parse(expr) {
  const e = String(expr || '').trim();
  const every = /^@every\s+(\d+)\s*(s|m|h)$/i.exec(e);
  if (every) {
    const ms = Number(every[1]) * ({ s: 1000, m: 60000, h: 3600000 })[every[2].toLowerCase()];
    if (ms < 1000) throw new Error('Interval must be at least 1 second');
    return { kind: 'interval', ms };
  }
  const parts = e.split(/\s+/);
  if (parts.length !== 5) throw new Error('Cron expression needs 5 fields (minute hour day month weekday) or @every N[s|m|h]');
  const sets = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { kind: 'cron', sets, domStar: parts[2] === '*', dowStar: parts[4] === '*' };
}

function isValid(expr) { try { parse(expr); return true; } catch (e) { return false; } }

function next(expr, from) {
  const p = typeof expr === 'string' ? parse(expr) : expr;
  const base = from ? new Date(from) : new Date();
  if (p.kind === 'interval') return new Date(base.getTime() + p.ms);
  const d = new Date(base.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = base.getTime() + 366 * 24 * 3600 * 1000 * 5;
  while (d.getTime() < limit) {
    if (!p.sets[3].has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    const domOk = p.sets[2].has(d.getDate());
    const dowOk = p.sets[4].has(d.getDay());
    const dayOk = (p.domStar || p.dowStar) ? (domOk && dowOk) : (domOk || dowOk);
    if (!dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!p.sets[1].has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!p.sets[0].has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d;
  }
  throw new Error('Cron expression never fires');
}

module.exports = { parse, isValid, next };
