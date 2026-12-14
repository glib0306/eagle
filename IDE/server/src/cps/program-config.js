'use strict';
// CPS program (resource kind "cpsconfig"): what the CPS service does with the readings, configured instead of coded.
// {
//   history:  [{ id, channel: 'DEVICE/CHANNEL', table, valueColumn, timeColumn?, deviceColumn?, channelColumn?,
//               everySec? (default 60), minChange? (default 0) }]
//             a reading is stored as a row of a business table when at least everySec passed since the last row
//             and it differs from the last stored value by at least minChange
//   alarms:   [{ id, name, channel, levels: [{ level: HH|H|L|LL, value, severity?: critical|major|minor }],
//               deadband?, delaySec?, requireAck? (default true), notify?: [recipient],
//               escalation?: [{ afterMin, to: [recipient] }] }]                    recipient: user:<name> | role:<code>
//             H / HH hold while the value is above the limit, L / LL while below; the alarm clears once the value is
//             back by the dead band; it must hold delaySec before it is raised
//   controls: [{ id, name, input: 'DEVICE/CHANNEL', output: 'DEVICE/CHANNEL', mode: above|below, setpoint, deadband,
//               onValue? (1), offValue? (0), safeValue? (offValue), minSwitchSec? (10), enabled? (true),
//               schedule?: [{ days: [0-6], from: 'HH:MM', to: 'HH:MM' }],
//               interlocks?: [{ channel, op: > >= < <= == !=, value, message }] }]
//             mode above: the output turns on when the input rises above setpoint + deadband/2 and off below
//             setpoint - deadband/2 (cooling, venting); below: the other way round (heating, filling).
//             Outside the schedule, with an interlock holding, without a fresh input or during the emergency stop the
//             output goes to its safe value. Every write is an equipment command: output channels only, within their
//             command limits, read back and verified; the PLC's own safety stays in charge.
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const REF_RE = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,64}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LEVELS = ['HH', 'H', 'L', 'LL'];
const SEVERITIES = ['critical', 'major', 'minor'];
const OPS = ['>', '>=', '<', '<=', '==', '!='];
const RECIPIENT_RE = /^(user|role):[A-Za-z0-9_.@-]{1,64}$/;

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const num = (v) => typeof v === 'number' && isFinite(v);

function recipients(list, w, errors) {
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push(w + ': must be a list of recipients'); return; }
  list.forEach((r) => { if (!RECIPIENT_RE.test(String(r))) errors.push(w + ': recipient ' + r + ' must be user:<name> or role:<code>'); });
}
function ids(list, what, errors) {
  const seen = new Set();
  list.forEach((x, i) => {
    const w = what + ' ' + (x && x.name ? x.name : x && x.id ? x.id : '#' + (i + 1));
    if (!isObj(x)) { errors.push(w + ' is invalid'); return; }
    if (!ID_RE.test(x.id || '')) errors.push(w + ': id must start with a letter (letters, digits, _ and -)');
    else if (seen.has(x.id)) errors.push(w + ': duplicate id ' + x.id);
    seen.add(x.id);
  });
}

function validate(c) {
  const errors = [];
  ['history', 'alarms', 'controls'].forEach((k) => { if (c[k] !== undefined && !Array.isArray(c[k])) errors.push(k + ' must be a list'); });
  if (errors.length) return errors;
  const history = c.history || []; const alarms = c.alarms || []; const controls = c.controls || [];
  if (history.length + alarms.length + controls.length > 500) errors.push('At most 500 rules in one program');
  ids(history, 'History rule', errors); ids(alarms, 'Alarm', errors); ids(controls, 'Control', errors);
  history.filter(isObj).forEach((h, i) => {
    const w = 'History rule ' + (h.id || '#' + (i + 1));
    if (!REF_RE.test(h.channel || '')) errors.push(w + ': channel must be DEVICE/CHANNEL');
    if (!TABLE_RE.test(h.table || '')) errors.push(w + ': choose the table');
    if (!COL_RE.test(h.valueColumn || '')) errors.push(w + ': choose the column for the value');
    ['timeColumn', 'deviceColumn', 'channelColumn'].forEach((k) => { if (h[k] !== undefined && h[k] !== '' && !COL_RE.test(h[k])) errors.push(w + ': ' + k + ' must be a column'); });
    if (h.everySec !== undefined && !(num(h.everySec) && h.everySec >= 1 && h.everySec <= 86400)) errors.push(w + ': everySec must be 1-86400');
    if (h.minChange !== undefined && !(num(h.minChange) && h.minChange >= 0)) errors.push(w + ': minChange must be 0 or more');
  });
  alarms.filter(isObj).forEach((a, i) => {
    const w = 'Alarm ' + (a.name || a.id || '#' + (i + 1));
    if (typeof a.name !== 'string' || !a.name.trim()) errors.push(w + ': name is missing');
    if (!REF_RE.test(a.channel || '')) errors.push(w + ': channel must be DEVICE/CHANNEL');
    if (!Array.isArray(a.levels) || !a.levels.length) errors.push(w + ': give at least one level (HH, H, L, LL)');
    else {
      const seen = new Set();
      a.levels.forEach((l, j) => {
        const lw = w + ' level #' + (j + 1);
        if (!isObj(l) || LEVELS.indexOf(l.level) < 0) { errors.push(lw + ': level must be HH, H, L or LL'); return; }
        if (seen.has(l.level)) errors.push(w + ': level ' + l.level + ' twice');
        seen.add(l.level);
        if (!num(l.value)) errors.push(w + ' ' + l.level + ': the limit must be a number');
        if (l.severity !== undefined && SEVERITIES.indexOf(l.severity) < 0) errors.push(w + ' ' + l.level + ': severity must be critical, major or minor');
      });
      const v = {}; a.levels.filter(isObj).forEach((l) => { v[l.level] = l.value; });
      if (num(v.HH) && num(v.H) && v.HH <= v.H) errors.push(w + ': HH must be above H');
      if (num(v.LL) && num(v.L) && v.LL >= v.L) errors.push(w + ': LL must be below L');
      if ((num(v.H) || num(v.HH)) && (num(v.L) || num(v.LL)) && Math.min(num(v.H) ? v.H : Infinity, num(v.HH) ? v.HH : Infinity) <= Math.max(num(v.L) ? v.L : -Infinity, num(v.LL) ? v.LL : -Infinity)) errors.push(w + ': the high limits must be above the low limits');
    }
    if (a.deadband !== undefined && !(num(a.deadband) && a.deadband >= 0)) errors.push(w + ': deadband must be 0 or more');
    if (a.delaySec !== undefined && !(num(a.delaySec) && a.delaySec >= 0 && a.delaySec <= 3600)) errors.push(w + ': delaySec must be 0-3600');
    if (a.requireAck !== undefined && typeof a.requireAck !== 'boolean') errors.push(w + ': requireAck must be true or false');
    recipients(a.notify, w + ' notify', errors);
    if (a.escalation !== undefined) {
      if (!Array.isArray(a.escalation)) errors.push(w + ': escalation must be a list');
      else a.escalation.forEach((e, j) => {
        const ew = w + ' escalation #' + (j + 1);
        if (!isObj(e) || !(num(e.afterMin) && e.afterMin > 0 && e.afterMin <= 10080)) errors.push(ew + ': afterMin must be above 0 and at most 10080 minutes');
        else if (j > 0 && isObj(a.escalation[j - 1]) && e.afterMin <= a.escalation[j - 1].afterMin) errors.push(ew + ': each step must come later than the one before');
        recipients(isObj(e) ? e.to : undefined, ew, errors);
        if (isObj(e) && (!Array.isArray(e.to) || !e.to.length)) errors.push(ew + ': list the recipients');
      });
    }
  });
  controls.filter(isObj).forEach((k, i) => {
    const w = 'Control ' + (k.name || k.id || '#' + (i + 1));
    if (typeof k.name !== 'string' || !k.name.trim()) errors.push(w + ': name is missing');
    if (!REF_RE.test(k.input || '')) errors.push(w + ': input must be DEVICE/CHANNEL');
    if (!REF_RE.test(k.output || '')) errors.push(w + ': output must be DEVICE/CHANNEL');
    if (k.input && k.input === k.output) errors.push(w + ': input and output must differ');
    if (['above', 'below'].indexOf(k.mode) < 0) errors.push(w + ': mode must be above (on when the input is high) or below (on when it is low)');
    if (!num(k.setpoint)) errors.push(w + ': setpoint must be a number');
    if (!(num(k.deadband) && k.deadband > 0)) errors.push(w + ': deadband must be above 0 (it keeps the output from switching too often)');
    ['onValue', 'offValue', 'safeValue'].forEach((x) => { if (k[x] !== undefined && !num(k[x])) errors.push(w + ': ' + x + ' must be a number'); });
    if (k.minSwitchSec !== undefined && !(num(k.minSwitchSec) && k.minSwitchSec >= 1 && k.minSwitchSec <= 3600)) errors.push(w + ': minSwitchSec must be 1-3600');
    if (k.enabled !== undefined && typeof k.enabled !== 'boolean') errors.push(w + ': enabled must be true or false');
    if (k.schedule !== undefined) {
      if (!Array.isArray(k.schedule)) errors.push(w + ': schedule must be a list of periods (empty: always)');
      else k.schedule.forEach((s, j) => {
        const sw = w + ' schedule #' + (j + 1);
        if (!isObj(s) || !Array.isArray(s.days) || !s.days.length || !s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) errors.push(sw + ': days must list 0 (Sunday) to 6');
        if (!isObj(s) || !TIME_RE.test(s.from || '') || !TIME_RE.test(s.to || '')) errors.push(sw + ': from and to must be HH:MM');
        else if (s.from === s.to) errors.push(sw + ': from and to must differ');
      });
    }
    if (k.interlocks !== undefined) {
      if (!Array.isArray(k.interlocks)) errors.push(w + ': interlocks must be a list');
      else k.interlocks.forEach((x, j) => {
        const iw = w + ' interlock #' + (j + 1);
        if (!isObj(x) || !REF_RE.test(x.channel || '')) errors.push(iw + ': channel must be DEVICE/CHANNEL');
        if (!isObj(x) || OPS.indexOf(x.op) < 0) errors.push(iw + ': op must be one of ' + OPS.join(' '));
        if (!isObj(x) || !num(x.value)) errors.push(iw + ': value must be a number');
        if (isObj(x) && k.output && x.channel === k.output) errors.push(iw + ': an interlock cannot watch the output it blocks');
      });
    }
  });
  const outs = controls.filter(isObj).map((k) => k.output).filter(Boolean);
  outs.forEach((o, i) => { if (outs.indexOf(o) !== i) errors.push('Output ' + o + ' is driven by two controls'); });
  return errors;
}

// Channels a program refers to (to check that they exist and that outputs can be commanded).
function references(c) {
  const ins = new Set(); const outs = new Set();
  (c.history || []).forEach((h) => h && h.channel && ins.add(h.channel));
  (c.alarms || []).forEach((a) => a && a.channel && ins.add(a.channel));
  (c.controls || []).forEach((k) => {
    if (!k) return;
    if (k.input) ins.add(k.input);
    if (k.output) outs.add(k.output);
    (k.interlocks || []).forEach((x) => x && x.channel && ins.add(x.channel));
  });
  return { inputs: Array.from(ins), outputs: Array.from(outs) };
}

function compare(a, op, b) {
  switch (op) {
    case '>': return a > b; case '>=': return a >= b; case '<': return a < b; case '<=': return a <= b;
    case '==': return a === b; case '!=': return a !== b; default: return false;
  }
}
// Whether a schedule period covers this moment (a period may run past midnight: 22:00-06:00).
function inSchedule(schedule, d) {
  if (!schedule || !schedule.length) return true;
  const mins = d.getHours() * 60 + d.getMinutes();
  const day = d.getDay();
  return schedule.some((s) => {
    const f = Number(s.from.slice(0, 2)) * 60 + Number(s.from.slice(3));
    const t = Number(s.to.slice(0, 2)) * 60 + Number(s.to.slice(3));
    if (f < t) return s.days.indexOf(day) >= 0 && mins >= f && mins < t;
    return (s.days.indexOf(day) >= 0 && mins >= f) || (s.days.indexOf((day + 6) % 7) >= 0 && mins < t);
  });
}
// The level an alarm should be at for a value, given the level it is at now (the dead band keeps it from flickering).
function levelFor(a, value, current) {
  const db = a.deadband || 0;
  const lim = {}; (a.levels || []).forEach((l) => { lim[l.level] = l.value; });
  const holds = (lv) => {
    if (lim[lv] === undefined) return false;
    const band = current && rank(current) >= rank(lv) && sameSide(current, lv) ? db : 0;
    return lv[0] === 'H' ? value > lim[lv] - band : value < lim[lv] + band;
  };
  for (const lv of ['HH', 'LL', 'H', 'L']) if (holds(lv)) return lv;
  return null;
}
function rank(lv) { return lv === 'HH' || lv === 'LL' ? 2 : 1; }
function sameSide(a, b) { return a[0] === b[0]; }

module.exports = { validate, references, compare, inSchedule, levelFor, LEVELS, SEVERITIES, OPS };
