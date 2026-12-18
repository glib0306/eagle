'use strict';
// Application generator: a short description of the things an application keeps becomes a data model (tables,
// columns, relations) and an application (a table screen per table; a board where there is a status, a calendar
// where there is a date). Deterministic, so it works without any AI; the AI gateway (ai/gateway.js) can first turn
// free text into this description.
//
// Description, one thing per line:  Name: field, field type, field (choice, choice), field -> Other thing
//   Customer: name, phone, email, city
//   Order: number, customer -> Customer, date, status (new, paid, shipped), amount money, notes long text
// Types: text, long text, number, integer, decimal, money, percent, date, datetime, time, yes/no, email, phone,
// place, file, picture, signature, uuid; (a, b, c) is a choice list. Without a type the name suggests one.
const MAX_TABLES = 30;
const MAX_FIELDS = 60;

const snake = (s) => String(s).trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
const title = (s) => String(s).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Column of a field: explicit type words first, then what the name suggests.
function columnOf(rawName, typeWords, choices) {
  const name = snake(rawName);
  const t = String(typeWords || '').trim().toLowerCase();
  const col = { name, label: title(rawName.trim()), nullable: true };
  if (choices) { col.type = 'enum'; col.values = choices; return col; }
  const by = {
    'text': { type: 'varchar', length: 191 }, 'long text': { type: 'text' }, 'longtext': { type: 'longtext' }, 'notes': { type: 'text' },
    'number': { type: 'decimal', precision: 14, scale: 4 }, 'integer': { type: 'int' }, 'int': { type: 'int' }, 'count': { type: 'int' }, 'decimal': { type: 'decimal', precision: 14, scale: 4 },
    'money': { type: 'decimal', precision: 14, scale: 2 }, 'amount': { type: 'decimal', precision: 14, scale: 2 }, 'percent': { type: 'decimal', precision: 7, scale: 4 },
    'date': { type: 'date' }, 'datetime': { type: 'datetime' }, 'date time': { type: 'datetime' }, 'time': { type: 'time' },
    'yes/no': { type: 'boolean' }, 'boolean': { type: 'boolean' }, 'flag': { type: 'boolean' },
    'email': { type: 'varchar', length: 191 }, 'phone': { type: 'varchar', length: 40 }, 'place': { type: 'geopoint' }, 'location': { type: 'geopoint' },
    'file': { type: 'file' }, 'document': { type: 'file' }, 'picture': { type: 'binary' }, 'image': { type: 'binary' }, 'photo': { type: 'binary' },
    'signature': { type: 'signature' }, 'uuid': { type: 'uuid' }, 'json': { type: 'json' }
  };
  if (t) {
    if (!by[t]) throw new Error('Field ' + rawName.trim() + ': unknown type "' + t + '"');
    return Object.assign(col, by[t]);
  }
  const n = name;
  if (/(^|_)(email|mail)$/.test(n)) return Object.assign(col, by.email);
  if (/(^|_)(phone|mobile|tel|fax)$/.test(n)) return Object.assign(col, by.phone);
  if (/(^|_)(date|day|birthday|deadline)$|_on$|^due$/.test(n)) return Object.assign(col, by.date);
  if (/_at$|(^|_)(time|timestamp)$/.test(n)) return Object.assign(col, by.datetime);
  if (/(^|_)(amount|price|cost|total|value|salary|budget|fee|balance)$/.test(n)) return Object.assign(col, by.money);
  if (/(^|_)(qty|quantity|count|stock|age|level|priority)$/.test(n)) return Object.assign(col, by.integer);
  if (/(^|_)(rate|ratio|percent|percentage)$/.test(n)) return Object.assign(col, by.percent);
  if (/(^|_)(weight|length|width|height|temperature|pressure|speed|volume|area|distance)$/.test(n)) return Object.assign(col, by.number);
  if (/(^|_)(notes|description|comment|comments|remarks|details|address)$/.test(n)) return Object.assign(col, by.notes);
  if (/^(is|has)_|(^|_)(active|enabled|done|paid|approved)$/.test(n)) return Object.assign(col, by['yes/no']);
  if (/(^|_)(location|place|position|gps|coordinates)$/.test(n)) return Object.assign(col, by.place);
  if (/(^|_)(photo|picture|image)$/.test(n)) return Object.assign(col, by.picture);
  if (/(^|_)signature$/.test(n)) return Object.assign(col, by.signature);
  if (/(^|_)(attachment|document|file)$/.test(n)) return Object.assign(col, by.file);
  if (/(^|_)(code|number|no|sku|serial)$/.test(n)) return Object.assign(col, { type: 'varchar', length: 40 });
  return Object.assign(col, { type: 'varchar', length: 100 });
}

// Splits "a, b (x, y), c" on top-level commas.
function splitFields(s) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of String(s)) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && !depth) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function parse(spec) {
  const lines = String(spec || '').split(/\r?\n/).map((l) => l.replace(/^\s*[-*\d.)]+\s+/, '').trim()).filter((l) => l && !/^#/.test(l));
  const things = [];
  lines.forEach((l, i) => {
    const m = /^([A-Za-z][A-Za-z0-9 _-]{0,40}?)\s*[:：]\s*(.*)$/.exec(l);
    if (!m) throw new Error('Line ' + (i + 1) + ': write "Thing: field, field, ..." (' + l.slice(0, 40) + ')');
    things.push({ name: m[1].trim(), fields: splitFields(m[2]) });
  });
  if (!things.length) throw new Error('Describe at least one thing, e.g. "Customer: name, phone, city"');
  if (things.length > MAX_TABLES) throw new Error('At most ' + MAX_TABLES + ' things');
  return things;
}

// { tables, relations } and the application for a description. prefix: put before every table name.
function generate(spec, opts) {
  const o = opts || {};
  const prefix = o.prefix ? snake(o.prefix) + '_' : '';
  const things = parse(spec);
  const tableOf = {}; things.forEach((t) => { tableOf[snake(t.name)] = prefix + snake(t.name); });
  const tables = []; const relations = []; const warnings = []; const screens = [];
  let rel = 0;
  things.forEach((thing) => {
    const tname = tableOf[snake(thing.name)];
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(tname)) throw new Error(thing.name + ': the table name ' + tname + ' must start with a letter (letters, digits, _)');
    if (thing.fields.length > MAX_FIELDS) throw new Error(thing.name + ': at most ' + MAX_FIELDS + ' fields');
    const cols = [{ name: 'id', type: 'int', primary: true, autoIncrement: true, label: 'Id' }];
    thing.fields.forEach((f) => {
      const ref = /^(.+?)\s*(?:->|→)\s*(.+)$/.exec(f);
      if (ref) {
        const target = tableOf[snake(ref[2])];
        if (!target) throw new Error(thing.name + ': ' + ref[2].trim() + ' is not one of the things described');
        const cname = snake(ref[1]).replace(/_id$/, '') + '_id';
        cols.push({ name: cname, type: 'int', nullable: true, label: title(ref[1].trim()) });
        relations.push({ id: 'r' + (++rel), from: { table: tname, column: cname }, to: { table: target, column: 'id' } });
        return;
      }
      const cm = /^(.+?)\s*\(([^)]*)\)\s*$/.exec(f);
      let c;
      if (cm) {
        const choices = cm[2].split(',').map((x) => x.trim()).filter(Boolean);
        if (choices.length < 2) throw new Error(thing.name + ': ' + cm[1].trim() + ' needs at least two choices');
        c = columnOf(cm[1], '', choices.map((x) => x.slice(0, 64)));
      } else {
        const words = f.split(/\s+/);
        // "amount money", "notes long text": the last one or two words may name the type
        let nameWords = words; let type = '';
        const two = words.slice(-2).join(' ').toLowerCase();
        if (words.length > 2 && ['long text', 'yes/no', 'date time'].indexOf(two) >= 0) { type = two; nameWords = words.slice(0, -2); }
        else if (words.length > 1) {
          try { columnOf('x', words[words.length - 1]); type = words[words.length - 1]; nameWords = words.slice(0, -1); } catch (e) { nameWords = words; }
        }
        c = columnOf(nameWords.join(' '), type);
        // "order date", "due date": the whole phrase is the name when it already means that type
        if (type && nameWords.length < words.length) { const whole = columnOf(words.join(' '), ''); if (whole.type === c.type) c = whole; }
      }
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(c.name)) throw new Error(thing.name + ': the field name ' + f + ' must start with a letter');
      if (cols.some((x) => x.name === c.name)) throw new Error(thing.name + ': the field ' + c.name + ' is given twice');
      cols.push(c);
    });
    const first = cols.find((c) => !c.primary && ['varchar'].indexOf(c.type) >= 0);
    if (first) first.nullable = false; else warnings.push(thing.name + ' has no text field to name its rows by');
    tables.push({ name: tname, label: title(thing.name), columns: cols });
    const status = cols.find((c) => c.type === 'enum');
    const date = cols.find((c) => c.type === 'date' || c.type === 'datetime');
    const shown = cols.filter((c) => !c.primary && ['text', 'longtext', 'binary', 'signature', 'json'].indexOf(c.type) < 0).slice(0, 8).map((c) => c.name);
    const s = { id: snake(thing.name).replace(/^(\d)/, 's$1').replace(/_/g, '-').slice(0, 60), type: 'table', table: tname, title: plural(title(thing.name)), create: true, edit: true, delete: true, columns: shown };
    const titleCol = first ? first.name : undefined;
    if (status) s.board = Object.assign({ column: status.name }, titleCol ? { title: titleCol } : {});
    if (date) s.calendar = Object.assign({ column: date.name }, titleCol ? { title: titleCol } : {});
    screens.push(s);
  });
  const app = { title: o.title || plural(title(things[0].name)), domain: o.domain || 'common', description: 'Generated from: ' + things.map((t) => t.name).join(', '), home: screens[0].id, screens };
  return { datamodel: { tables, relations }, app, warnings, things: things.map((t) => t.name) };
}
function plural(s) { return /s$/i.test(s) ? s : /[^aeiou]y$/i.test(s) ? s.slice(0, -1) + 'ies' : s + 's'; }

// The prompt the AI gateway gets to turn free text into a description this generator reads.
const SPEC_PROMPT = 'Turn the request below into a description of the data an application keeps. Answer with lines only, one thing per line, ' +
  'in exactly this form: Thing: field, field type, field (choice, choice), field -> Other thing. ' +
  'Types you may use: text, long text, number, integer, money, percent, date, datetime, time, yes/no, email, phone, place, file, picture, signature. ' +
  'Use -> to link to another thing of the same description. No other words.';

module.exports = { parse, generate, columnOf, SPEC_PROMPT };
