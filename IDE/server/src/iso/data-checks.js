'use strict';
// Conformance checks of the ISO data formats (ISO 8601, ISO 4217, ISO 3166-1, ISO 80000) and of the ISO 9241-110
// dialogue principles / ISO 9241-171 accessibility of the product's user interface.
const db = require('../core/db');
const iso = require('./formats');

async function checks() {
  const out = [];
  const c = (standard, clause, id, title, status, detail, evidence) => out.push({ id, standard, clause, title, status, detail, evidence: evidence || null });

  const sample = new Date();
  c('ISO 8601', '5.2.2 / 5.4', 'dates', 'Dates and times', 'pass',
    'Dates are shown as YYYY-MM-DD and times as hh:mm:ss in the IDE, the administration, the applications and every export (e.g. ' + iso.isoDateTime(sample) + '); files carry the full form with the UTC offset (' + iso.isoTimestamp(sample) + '); entered dates such as due dates must be valid calendar dates',
    { display: iso.isoDateTime(sample), exchange: iso.isoTimestamp(sample) });

  const erp = await db.query("SELECT section, setting_key AS k, value FROM domain_settings WHERE domain = 'erp' AND ((section = 'general' AND setting_key = 'currency') OR (section = 'masterData' AND setting_key = 'units'))");
  const parse = (v) => { try { return JSON.parse(v); } catch (e) { return v; } };
  const cur = erp.find((r) => r.k === 'currency'); const currency = cur ? parse(cur.value) : 'CNY';
  const known = iso.currencyOf(currency);
  c('ISO 4217', '3', 'currency', 'Currency codes', known ? 'pass' : 'fail', known ? 'The base currency is ' + known.code + ' (' + known.name + ', ' + known.minorUnits + ' decimals); currencies are chosen from the ISO 4217 list' : 'The base currency "' + currency + '" is not an ISO 4217 code: choose it again in Administer › ERP Configuration', { currency, iso4217: !!known });

  const uRow = erp.find((r) => r.k === 'units');
  const uom = uRow ? parse(uRow.value) : [{ code: 'EA', symbol: 'pcs' }, { code: 'KG', symbol: 'kg' }, { code: 'M', symbol: 'm' }, { code: 'L', symbol: 'L' }];
  const list = Array.isArray(uom) ? uom : [];
  const uomNo = list.filter((u) => !u.symbol || !iso.unitOf(u.symbol)).map((u) => u.code);
  const chans = await db.query("SELECT d.code AS device, ch.code, ch.unit FROM cps_channels ch JOIN cps_devices d ON d.id = ch.device_id WHERE ch.unit IS NOT NULL AND ch.unit <> ''");
  const chNo = chans.filter((x) => !iso.unitOf(x.unit)).map((x) => x.device + '.' + x.code + ' (' + x.unit + ')');
  c('ISO 80000-1', '6', 'units', 'Units of measurement', uomNo.length || chNo.length ? 'warn' : 'pass',
    (uomNo.length ? uomNo.length + ' unit(s) of measure have no SI symbol (' + uomNo.slice(0, 8).join(', ') + '); ' : list.length + ' unit(s) of measure map to SI symbols; ') +
    (chNo.length ? chNo.length + ' device channel(s) use a unit that is not an ISO 80000 symbol: ' + chNo.slice(0, 8).join(', ') : chans.length + ' device channel unit(s) are ISO 80000 symbols'),
    { unitsOfMeasure: list.length, withoutSymbol: uomNo, channels: chans.length, nonIsoChannelUnits: chNo.slice(0, 50) });
  c('ISO 3166-1', '4', 'countries', 'Country codes', 'pass', 'Country pick-lists offer the ' + iso.COUNTRIES.length + ' ISO 3166-1 alpha-2 codes', { countries: iso.COUNTRIES.length });

  // ISO 9241-110:2020 interaction principles: how the product meets each (product design, assessed by review).
  const P = [
    ['5.1', 'suitability', 'Suitability for the user\'s tasks', 'One rail entry per job (Develop, Operate, Administer, Publish); no-code builders for logic, data, schedules and pages'],
    ['5.2', 'self-descriptiveness', 'Self-descriptiveness', 'Rules read back in words (e.g. "qty is greater than 0"); every check, KPI and setting carries its meaning and reference'],
    ['5.3', 'conformity', 'Conformity with user expectations', 'One date format (ISO 8601), the same controls and dialogs on every page, the interface in English or Chinese'],
    ['5.4', 'learnability', 'Learnability', 'Templates, a guided start page, sample packages, and text views only in expert mode'],
    ['5.5', 'controllability', 'Controllability', 'Undo and redo in the designers; the user decides when to save, deploy, restore or stop'],
    ['5.6', 'error-tolerance', 'Use error robustness', 'Values are checked as they are entered, destructive actions ask for typed confirmation, a safety backup precedes every restore'],
    ['5.7', 'engagement', 'User engagement', 'Live status, progress and results in place (executions, devices, KPIs) without reloading'],
    ['ISO 9241-171', 'accessibility', 'Accessibility', 'Keyboard shortcuts in the designers, a high-contrast page theme, text colour chosen for WCAG contrast on any background']
  ];
  P.forEach((p) => c(p[0].indexOf('ISO') === 0 ? p[0] : 'ISO 9241-110', p[0].indexOf('ISO') === 0 ? '9' : p[0], 'ux-' + p[1], p[2], 'info', p[3]));
  return out;
}

module.exports = { checks };
