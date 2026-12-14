'use strict';
// Key performance indicators for manufacturing operations management after ISO 22400-2 (KPI definitions) on the
// time model and quantities of ISO 22400-2, clause 5. Pure functions: the engine (api/iso.js), the expression
// grammar (kpi(...)) and the dashboards use the same definitions, so a KPI means the same everywhere. The IDE and the
// App Runtime load this file as an ES module (vite: eagle-server-cjs), so it stays free of require() and of braces in
// its module.exports line.
//
// Times (any one unit, e.g. minutes or hours):
//   PBT  planned busy time            (the order's / work unit's planned operation time)
//   APT  actual production time       (time it actually produced; PBT minus down time and other losses)
//   ADET actual unit delay time / ADOT actual unit down time (failures), PDOT planned down time
//   PRT  planned run time per item    (ideal cycle time)
//   AUBT actual unit busy time, AUPT actual unit processing time, AOET actual order execution time
// Quantities: PQ produced, GQ good, SQ scrap, RQ rework, PSQ planned scrap, POQ planned order quantity
// Maintenance: TBF times between failures, TTR times to restore (each a list), FE failure events; or, from totals
// (e.g. a table of shifts), operatingTime and downTime with FE (the alt inputs of MTBF and MTTR)
const r4 = (x) => (x === null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const div = (a, b) => (b > 0 && a !== null && a !== undefined && isFinite(a) ? a / b : null);
const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

// The KPI catalogue: id, name, ISO 22400-2 reference, unit, formula in words, inputs, the trend that is good.
const KPIS = [
  { id: 'availability', name: 'Availability', ref: 'ISO 22400-2 KPI 5.x (A)', unit: '%', formula: 'APT / PBT', inputs: ['APT', 'PBT'], good: 'higher',
    calc: (v) => div(n(v.APT), n(v.PBT)) },
  { id: 'effectiveness', name: 'Effectiveness (performance)', ref: 'ISO 22400-2 (E)', unit: '%', formula: 'PRT × PQ / APT', inputs: ['PRT', 'PQ', 'APT'], good: 'higher',
    calc: (v) => div(n(v.PRT) * n(v.PQ), n(v.APT)) },
  { id: 'qualityRatio', name: 'Quality ratio', ref: 'ISO 22400-2 (QR)', unit: '%', formula: 'GQ / PQ', inputs: ['GQ', 'PQ'], good: 'higher',
    calc: (v) => div(n(v.GQ), n(v.PQ)) },
  { id: 'oee', name: 'Overall equipment effectiveness (OEE)', ref: 'ISO 22400-2 (OEE index)', unit: '%', formula: 'Availability × Effectiveness × Quality ratio', inputs: ['APT', 'PBT', 'PRT', 'PQ', 'GQ'], good: 'higher',
    calc: (v) => { const a = div(n(v.APT), n(v.PBT)); const e = div(n(v.PRT) * n(v.PQ), n(v.APT)); const q = div(n(v.GQ), n(v.PQ)); return a === null || e === null || q === null ? null : a * e * q; } },
  { id: 'utilizationEfficiency', name: 'Utilization efficiency', ref: 'ISO 22400-2 (UE)', unit: '%', formula: 'APT / AUBT', inputs: ['APT', 'AUBT'], good: 'higher',
    calc: (v) => div(n(v.APT), n(v.AUBT)) },
  { id: 'workerEfficiency', name: 'Worker efficiency', ref: 'ISO 22400-2 (WE)', unit: '%', formula: 'APWT / APAT', inputs: ['APWT', 'APAT'], good: 'higher',
    calc: (v) => div(n(v.APWT), n(v.APAT)) },
  { id: 'scrapRatio', name: 'Scrap ratio', ref: 'ISO 22400-2 (SR)', unit: '%', formula: 'SQ / PQ', inputs: ['SQ', 'PQ'], good: 'lower',
    calc: (v) => div(n(v.SQ), n(v.PQ)) },
  { id: 'reworkRatio', name: 'Rework ratio', ref: 'ISO 22400-2 (RR)', unit: '%', formula: 'RQ / PQ', inputs: ['RQ', 'PQ'], good: 'lower',
    calc: (v) => div(n(v.RQ), n(v.PQ)) },
  { id: 'firstPassYield', name: 'First pass yield', ref: 'ISO 22400-2 (FPY)', unit: '%', formula: '(PQ − RQ − SQ) / PQ', inputs: ['PQ', 'RQ', 'SQ'], good: 'higher',
    calc: (v) => div(n(v.PQ) - (n(v.RQ) || 0) - (n(v.SQ) || 0), n(v.PQ)) },
  { id: 'productionProcessRatio', name: 'Production process ratio', ref: 'ISO 22400-2 (PPR)', unit: '%', formula: 'AUPT / AOET', inputs: ['AUPT', 'AOET'], good: 'higher',
    calc: (v) => div(n(v.AUPT), n(v.AOET)) },
  { id: 'planningAccuracy', name: 'Planning accuracy (order quantity)', ref: 'ISO 22400-2', unit: '%', formula: 'GQ / POQ', inputs: ['GQ', 'POQ'], good: 'higher',
    calc: (v) => div(n(v.GQ), n(v.POQ)) },
  { id: 'mtbf', name: 'Mean time between failures (MTBF)', ref: 'ISO 22400-2 (MTBF)', unit: 'time', formula: 'Σ TBF / FE', inputs: ['TBF'], alt: ['operatingTime', 'FE'], good: 'higher',
    calc: (v) => { const l = list(v.TBF); return l.length ? l.reduce((s, x) => s + x, 0) / l.length : div(n(v.operatingTime), n(v.FE)); } },
  { id: 'mttr', name: 'Mean time to restoration (MTTR)', ref: 'ISO 22400-2 (MTTR)', unit: 'time', formula: 'Σ TTR / FE', inputs: ['TTR'], alt: ['downTime', 'FE'], good: 'lower',
    calc: (v) => { const l = list(v.TTR); return l.length ? l.reduce((s, x) => s + x, 0) / l.length : div(n(v.downTime), n(v.FE)); } },
  { id: 'technicalEfficiency', name: 'Technical efficiency', ref: 'ISO 22400-2 (TE)', unit: '%', formula: 'APT / (APT + ADET)', inputs: ['APT', 'ADET'], good: 'higher',
    calc: (v) => div(n(v.APT), n(v.APT) + (n(v.ADET) || 0)) },
  { id: 'setupRatio', name: 'Setup ratio', ref: 'ISO 22400-2 (SeR)', unit: '%', formula: 'AUST / AUPT', inputs: ['AUST', 'AUPT'], good: 'lower',
    calc: (v) => div(n(v.AUST), n(v.AUPT)) }
];
function list(x) { return Array.isArray(x) ? x.map(Number).filter((y) => isFinite(y)) : []; }

// One KPI from its inputs: { id, name, value (ratio 0..1 for %), percent, unit, formula, ref, missing[] }.
function compute(id, values) {
  const k = KPIS.find((x) => x.id === id);
  if (!k) throw Object.assign(new Error('Unknown KPI ' + id + '; known: ' + KPIS.map((x) => x.id).join(', ')), { status: 400 });
  const v = values || {};
  const absent = (i) => v[i] === undefined || v[i] === null || v[i] === '';
  const missing = k.alt && k.inputs.some(absent) && !k.alt.some(absent) ? [] : k.inputs.filter(absent);
  const value = r4(k.calc(v));
  return { id: k.id, name: k.name, value, percent: k.unit === '%' && value !== null ? r4(value * 100) : null, unit: k.unit, formula: k.formula, ref: k.ref, good: k.good, missing };
}

// Times of one work unit over a period from its state intervals (e.g. from device events or a downtime table):
// [{ from, to, state }] with state 'run' | 'down' (failure) | 'planned' (planned down time, outside PBT) | 'setup' | 'idle'.
// periodStart / periodEnd bound the planned busy time (default: first .. last interval). Times are in minutes.
function timeModel(intervals, periodStart, periodEnd) {
  const ms = (t) => (t instanceof Date ? t.getTime() : new Date(t).getTime());
  const list0 = (intervals || []).map((x) => ({ from: ms(x.from), to: ms(x.to), state: String(x.state || 'idle') })).filter((x) => isFinite(x.from) && isFinite(x.to) && x.to > x.from).sort((a, b) => a.from - b.from);
  const p0 = periodStart !== undefined ? ms(periodStart) : (list0[0] ? list0[0].from : 0);
  const p1 = periodEnd !== undefined ? ms(periodEnd) : (list0.length ? list0[list0.length - 1].to : 0);
  const sum = { run: 0, down: 0, planned: 0, setup: 0, idle: 0 };
  const failures = []; const repairs = []; let lastFailEnd = null; let runSinceFail = 0;
  list0.forEach((x) => {
    const a = Math.max(x.from, p0); const b = Math.min(x.to, p1);
    if (b <= a) return;
    const m = (b - a) / 60000;
    sum[sum[x.state] === undefined ? 'idle' : x.state] += m;
    if (x.state === 'run') runSinceFail += m;
    if (x.state === 'down') { repairs.push(m); if (lastFailEnd !== null || runSinceFail > 0) failures.push(runSinceFail); runSinceFail = 0; lastFailEnd = b; }
  });
  const period = Math.max(0, (p1 - p0) / 60000);
  const PBT = r4(period - sum.planned);
  return { PBT, APT: r4(sum.run), ADOT: r4(sum.down), ADET: r4(sum.down), PDOT: r4(sum.planned), AUST: r4(sum.setup), AUBT: r4(sum.run + sum.setup + sum.down), idle: r4(sum.idle), FE: repairs.length, TBF: failures.map(r4), TTR: repairs.map(r4) };
}

// The catalogue without the formulas (for lists and pickers).
const KPI_LIST = KPIS.map((k) => Object.assign({}, k, { calc: undefined }));
const ids = KPIS.map((k) => k.id);

module.exports = { KPI_LIST, compute, timeModel, ids };
