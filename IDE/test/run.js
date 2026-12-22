'use strict';
// Eagle IIMS IDE tests.
//  1. Units: formula engine, script instrumentation (debugger), expressions, workflow simulation, test-suite
//     matching and API definition checks (bundled from the web sources with esbuild).
//  2. Modbus probe against Eagle Engine's Modbus TCP simulator (read-only function codes).
//  3. End to end against an isolated Eagle Engine (database bizdb_ide, ports 3250-3252, Eagle Engine's own
//     MySQL on the test port 3317), using the IDE's own Eagle Engine client: every studio's save format is
//     stored and executed by the server; then the IDE window signs in and opens every studio, administration page and item.
// The production database is never touched. Usage: npm test   (add --no-ui to skip the window walkthrough)
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { fork, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SERVER_ROOT = path.join(ROOT, 'server'); // the IDE's Eagle Engine (source tree)
const TEST_CONFIG = path.join(SERVER_ROOT, 'config', 'ide-test.json');
// QR code license of the test Eagle Engine, signed with QR Generator's key for this computer.
const TEST_LICENSE = TEST_CONFIG.replace(/.json$/, '.license');
const issuer = require(path.join(__dirname, '..', '..', 'QRGenerator', 'lib', 'issuer'));
function testLicense(role) { issuer.L.writeFile(TEST_LICENSE, issuer.issue({ machineId: issuer.L.machineId(), role, licensee: 'Test' }, issuer.openKey()).code); }
const API = 3251; const CONSOLE = 3250; const WSP = 3252; const MODBUS = 1513;
const ADMIN = { username: 'admin', password: 'EagleIde#Test2026' };
const NO_UI = process.argv.indexOf('--no-ui') >= 0;
const results = [];

async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); process.stdout.write('  PASS  ' + name + '\n'); }
  catch (e) { results.push({ name, ok: false, error: e.message }); process.stdout.write('  FAIL  ' + name + '\n        ' + String(e.stack || e.message).split('\n').slice(0, 3).join('\n        ') + '\n'); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const until = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > until) throw new Error('Timed out waiting for ' + what); await sleep(150); }
}

// ---------------------------------------------------------------- units
async function bundleUnits() {
  const esbuild = require('esbuild');
  const out = path.join(os.tmpdir(), 'ide-units-' + process.pid + '.js');
  // Vite's ?worker imports become an inert stub: the units never start the debugger worker.
  const workerStub = { name: 'worker-stub', setup(b) { b.onResolve({ filter: /[?]worker|^leaflet/ }, (a) => ({ path: a.path, namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default class W {}', loader: 'js' })); } };
  // @app/...: the administration session and bridge the shared components use (web/src/admin, as in vite.config.ts).
  // @expression: Eagle Engine's expression grammar. @kpi: its ISO 22400-2 KPI definitions.
  const findTs = (base) => ['.ts', '.tsx', ''].map((x) => base + x).find((x) => fs.existsSync(x) && fs.statSync(x).isFile());
  const ALIASES = [['@app/', path.join(ROOT, 'web', 'src', 'admin')]];
  const appAlias = { name: 'app-alias', setup(b) {
    b.onResolve({ filter: /^@app\/|^@expression$|^@kpi$|^@isoformats$/ }, (a) => {
      if (a.path === '@expression') return { path: path.join(SERVER_ROOT, 'src', 'ecu', 'expression.js') };
      if (a.path === '@kpi') return { path: path.join(SERVER_ROOT, 'src', 'iso', 'kpi22400.js') };
      if (a.path === '@isoformats') return { path: path.join(SERVER_ROOT, 'src', 'iso', 'formats.js') };
      const [pre, dir] = ALIASES.find(([p]) => a.path.indexOf(p) === 0);
      const f = findTs(path.join(dir, a.path.slice(pre.length)));
      return f ? { path: f } : undefined;
    });
  } };
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'unit-entry.ts')], bundle: true, platform: 'node', format: 'cjs', target: 'node12', outfile: out,
    jsx: 'automatic', loader: { '.png': 'text', '.css': 'text' }, logLevel: 'error',
    banner: { js: 'globalThis.window = globalThis.window || { eagleide: undefined }; globalThis.self = globalThis.self || globalThis;' },
    define: { 'import.meta.env.DEV': 'false' }, plugins: [workerStub, appAlias]
  });
  const m = require(out); fs.unlinkSync(out);
  return m;
}

async function units(u) {
  console.log('\nUnits');
  await test('spreadsheet formulas: arithmetic, ranges, functions, errors and cycles', async () => {
    const v = u.computeAll({ A1: '10', A2: '20.5', A3: '=SUM(A1:A2)', B1: '=A3*2', B2: '=IF(B1>60,"big","small")', B3: '=AVERAGE(A1:A2)', C1: '=A1/0', C2: '=C3', C3: '=C2', D1: 'abc', D2: '=CONCAT(D1,"-",LEN(D1))', D3: '=VLOOKUP(20.5,A1:B2,2,FALSE)', E1: '=ROUND(2.345,2)', E2: '=COUNTIF(A1:A2,">15")', E3: '=NOSUCH(1)' });
    assert.strictEqual(v.A3, 30.5); assert.strictEqual(v.B1, 61); assert.strictEqual(v.B2, 'big'); assert.strictEqual(v.B3, 15.25);
    assert.strictEqual(v.C1, '#DIV/0!'); assert.strictEqual(v.C2, '#CYCLE!'); assert.strictEqual(v.D2, 'abc-3');
    assert.strictEqual(v.D3, 'big');
    assert.strictEqual(v.E1, 2.35); assert.strictEqual(v.E2, 1); assert.strictEqual(v.E3, '#NAME?');
    assert.strictEqual(u.shiftFormula('=A1+$B$2+C$3', 1, 2), '=B3+$B$2+D$3');
    assert.strictEqual(u.display(0.1 + 0.2), '0.3');
  });
  await test('splash screen: the Eagle IIMS splash ships with the IDE, opens at start and never in the smoke test', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'assets', 'splash.html'), 'utf8');
    ['EAGLE IIMS', 'Integrated Intelligent Management System', 'Engineer Everything. Operate Anywhere.', 'Local by Design · Intelligent by Architecture · Independent by Nature']
      .forEach((t) => assert.ok(html.indexOf(t) >= 0, 'splash says ' + t));
    assert.ok(/<svg class="mark"/.test(html), 'the eagle mark is vector art');
    assert.ok(/default-src 'none'/.test(html), 'no scripts or remote content');
    const keep = require(path.join(ROOT, 'scripts', 'app-settings.js'))(ROOT).keep;
    assert.ok(keep.test('/assets/splash.html'), 'packaged with the app');
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.ok(/if \(SMOKE \|\| !fs\.existsSync\(file\)\) return;/.test(main), 'not shown in the smoke test');
    assert.ok(/showSplash\(\);\s*registerIpc\(\);/.test(main) && /closeSplash\(\)/.test(main), 'shown at start, closed with the window');
  });
  await test('no-code builders: expression blocks print back to the same expression; schedules and values without code', async () => {
    // Every expression the grammar accepts goes through the blocks and back unchanged in meaning (and brackets only where needed).
    const cases = [
      ['qty > 0', { qty: 2 }], ['a + b * c', { a: 1, b: 2, c: 3 }], ['(a + b) * c', { a: 1, b: 2, c: 3 }], ['a - (b - c)', { a: 10, b: 4, c: 3 }],
      ['a - b - c', { a: 10, b: 4, c: 3 }], ['!(x > 1) && y == "o\'k"', { x: 0, y: "o'k" }], ['a || b && c', { a: false, b: true, c: false }],
      ['(a || b) && c', { a: true, b: false, c: false }], ['x > 0 ? "pos" : x < 0 ? "neg" : "zero"', { x: -2 }], ['-(a + b)', { a: 1, b: 2 }],
      ['round(price * qty, 2)', { price: 1.005, qty: 3 }], ['vars.order.total >= 1000', { vars: { order: { total: 1200 } } }], ['items[0].qty', { items: [{ qty: 7 }] }],
      ['concat(first, " ", last)', { first: 'A', last: 'B' }], ['days(today(), addDays(today(), 3))', {}], ['old.status != status', { old: { status: 'a' }, status: 'b' }], ['coalesce(note, "-")', { note: null }]
    ];
    for (const [src, scope] of cases) {
      const p = u.parseExpr(src); assert.strictEqual(p.error, null, src);
      const back = u.printExpr(p.ast);
      assert.strictEqual(u.validate(back), null, src + ' -> ' + back);
      assert.deepStrictEqual(u.evaluate(back, scope), u.evaluate(src, scope), src + ' -> ' + back);
      assert.strictEqual(u.printExpr(u.parseExpr(back).ast), back, 'printing is stable: ' + back);
    }
    assert.strictEqual(u.printExpr(u.parseExpr('(a + b) * c').ast), '(a + b) * c');
    assert.strictEqual(u.printExpr(u.parseExpr('((qty)) > (0)').ast), 'qty > 0');
    assert.strictEqual(u.describeExpr(u.parseExpr('qty > 0 && status == "open"').ast), 'qty is greater than 0 and status equals "open"');
    assert.ok(u.parseExpr('qty >').error, 'a broken text is reported, not shown as blocks');
    assert.strictEqual(u.templateText(u.templateParts('Order {{ order_no }} for {{customer}}')), 'Order {{ order_no }} for {{ customer }}');
    // Schedules: what the builder offers maps to the engine's schedule text and back.
    for (const t of ['@every 30s', '@every 5m', '*/5 * * * *', '* * * * *', '15 */2 * * *', '0 * * * *', '30 8 * * *', '0 6 * * 1-5', '30 6 * * 1,5', '0 2 1 * *']) {
      const sc = u.parseSchedule(t); assert.ok(sc, t); assert.strictEqual(u.printSchedule(sc), t);
    }
    assert.strictEqual(u.parseSchedule('0 2 * 3 *'), null, 'a month-specific cron stays custom text');
    assert.strictEqual(u.describeSchedule('30 6 * * 1,5'), 'Monday, Friday at 06:30');
    assert.strictEqual(u.describeSchedule('0 6 * * 1-5'), 'Monday to Friday at 06:00');
    // Value kinds of the data form.
    assert.deepStrictEqual([u.kindOf('x'), u.kindOf(2), u.kindOf(true), u.kindOf(null), u.kindOf([]), u.kindOf({}), u.kindOf('2026-12-13'), u.kindOf(undefined, 'integer')], ['text', 'number', 'bool', 'empty', 'list', 'group', 'date', 'number']);
  });
  await test('debugger instrumentation: lines, variables and stepping order match the source', async () => {
    const src = 'let total = 0;\nfor (const x of input.items) {\n  total += x;\n}\nconst avg = total / input.items.length;\neagle.log("avg " + avg);\nreturn { total, avg };\n';
    const ins = u.instrument(src);
    assert.ok(ins.lines.indexOf(1) >= 0 && ins.lines.indexOf(3) >= 0 && ins.lines.indexOf(7) >= 0, 'statement lines ' + ins.lines);
    const hits = []; const snaps = {};
    const self = {};
    const __v = (f) => { try { return f(); } catch (e) { return undefined; } };
    const __dbg = async (line, vars) => { hits.push(line); snaps[line] = vars(); };
    new Function('self', '__dbg', '__v', ins.code)(self, __dbg, __v); // eslint-disable-line no-new-func
    const logs = [];
    const out = await self.__main({ items: [2, 4, 6] }, { log: (m) => logs.push(m) }, console);
    assert.deepStrictEqual(out, { total: 12, avg: 4 });
    assert.deepStrictEqual(logs, ['avg 4']);
    assert.strictEqual(hits.filter((l) => l === 3).length, 3, 'loop body hit 3 times: ' + hits);
    assert.strictEqual(snaps[6].avg, 4); assert.strictEqual(snaps[6].total, 12);
    assert.strictEqual(snaps[3].x, 6, 'loop variable visible'); assert.ok(!('eagle' in snaps[3]) && !('console' in snaps[3]), 'runtime objects hidden');
    assert.ok(u.checkSyntax('let a = ;'), 'syntax error reported');
    assert.strictEqual(u.checkSyntax('return 1;'), null);
  });
  await test('workflow expressions and local simulation (exclusive, parallel join, timer)', async () => {
    assert.strictEqual(u.evaluate('vars.a > 1 && vars.b == "x"', { vars: { a: 2, b: 'x' } }), true);
    assert.ok(u.validate('vars.a >'), 'invalid expression');
    const def = {
      nodes: [{ id: 'start', type: 'start' }, { id: 'calc', type: 'assign', assign: { total: 'vars.qty * vars.price' } }, { id: 'gw', type: 'exclusive' },
        { id: 'big', type: 'assign', assign: { route: '"approve"' } }, { id: 'small', type: 'assign', assign: { route: '"auto"' } }, { id: 'end', type: 'end' }],
      flows: [{ id: 'f1', from: 'start', to: 'calc' }, { id: 'f2', from: 'calc', to: 'gw' }, { id: 'f3', from: 'gw', to: 'big', condition: 'vars.total > 100' },
        { id: 'f4', from: 'gw', to: 'small', isDefault: true }, { id: 'f5', from: 'big', to: 'end' }, { id: 'f6', from: 'small', to: 'end' }]
    };
    const a = u.simulate(def, { qty: 3, price: 50 }, {});
    assert.ok(!a.error, a.error); assert.strictEqual(a.vars.route, 'approve'); assert.ok(a.path.indexOf('big') >= 0 && a.path.indexOf('small') < 0);
    const b = u.simulate(def, { qty: 1, price: 5 }, {});
    assert.strictEqual(b.vars.route, 'auto');
    const laid = u.autoLayout(def);
    assert.ok(laid.nodes.every((n) => typeof n.x === 'number' && typeof n.y === 'number'));
  });
  await test('test-suite matching, percentiles and API definition checks', async () => {
    assert.deepStrictEqual(u.partialMatch({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2], d: 3 }, e: 5 }), []);
    assert.strictEqual(u.partialMatch({ a: 1, b: { c: 2 } }, { a: 2, b: { c: 3 } }).length, 2);
    assert.strictEqual(u.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
    assert.strictEqual(u.percentile([1, 2, 3, 4], 0.5), 2);
    assert.deepStrictEqual(u.validateEndpoints([{ method: 'GET', path: '/orders/:id', activity: 'BA_X' }]), []);
    assert.strictEqual(u.validateEndpoints([{ method: 'GET', path: 'orders', activity: '' }, { method: 'GET', path: '/a/:x', activity: 'A' }, { method: 'GET', path: '/a/:y', activity: 'A' }]).length, 3);
  });
  await test('ISO 22400 KPI control: the page designer uses Eagle Engine\'s KPI definitions; table inputs and fixed values', async () => {
    const engine = require(path.join(SERVER_ROOT, 'src', 'iso', 'kpi22400.js'));
    assert.deepStrictEqual(u.ISO_KPIS.map((k) => k.id), engine.ids, 'one catalogue');
    const v = { PBT: 480, APT: 420, PRT: 1, PQ: 380, GQ: 361 };
    assert.deepStrictEqual(u.computeKpi('oee', v), engine.compute('oee', v), 'same formula');
    assert.strictEqual(u.kpiText(u.computeKpi('oee', v)), '75.2 %');
    assert.strictEqual(u.kpiText(u.computeKpi('mttr', { downTime: 90, FE: 4 })), '22.5');
    assert.strictEqual(u.kpiText(u.computeKpi('oee', {})), '–');
    assert.deepStrictEqual(u.kpiSourceInputs(u.ISO_KPIS.find((k) => k.id === 'mtbf')), ['operatingTime', 'FE'], 'tables give totals, not lists');
    assert.deepStrictEqual(u.kpiSourceInputs(u.ISO_KPIS.find((k) => k.id === 'oee')), ['APT', 'PBT', 'PRT', 'PQ', 'GQ']);
    assert.deepStrictEqual(u.parseKpiSource('sum:run_min'), { fn: 'sum', column: 'run_min' });
    assert.deepStrictEqual(u.parseKpiSource('count:'), { fn: 'count', column: '*' });
    assert.deepStrictEqual(u.parseKpiSource('value:480'), { value: 480 });
    assert.strictEqual(u.parseKpiSource('value:abc'), null);
    assert.strictEqual(u.parseKpiSource('sum:'), null);
    assert.strictEqual(u.parseKpiSource('drop:x'), null);
  });
  await test('shared code: one expression grammar (Eagle Engine\'s, used by the IDE too); CSV and HTML escaping', async () => {
    // The IDE uses Eagle Engine's src/ecu/expression.js itself (vite.config.ts: @expression), never a copy of it.
    assert.ok(!fs.existsSync(path.join(ROOT, 'web', 'src', 'lib', 'expression.js')), 'no copy of the grammar in the IDE');
    assert.strictEqual(u.evaluate('a + b * 2', { a: 1, b: 3 }), 7);
    assert.strictEqual(u.validate('a +'), require(path.join(SERVER_ROOT, 'src', 'ecu', 'expression.js')).validate('a +'));
    assert.strictEqual(u.csvCell('plain'), 'plain');
    assert.strictEqual(u.csvCell('a,"b"\nc'), '"a,""b""\nc"');
    assert.strictEqual(u.escHtml('<a & b>'), '&lt;a &amp; b&gt;');
  });
  await test('page designer: responsive reflow, containers, themes with readable accents, templates and TSX', async () => {
    const ids = (list) => list.map((c, i) => Object.assign({ id: c.type + i }, c));
    const form = u.TEMPLATES.find((t) => t.id === 'form').build('form');
    const rows = u.flowLayout(ids(form.controls), 1000);
    assert.deepStrictEqual(rows.map((r) => r.items.map((i) => i.c.type)), [['heading'], ['label'], ['card'], ['button', 'button']], 'rows read top to bottom, left to right');
    assert.deepStrictEqual(rows[2].items[0].rows.map((r) => r.items.map((i) => i.c.bind)), [['name', 'email'], ['date', 'category'], ['notes']], 'fields drawn inside the card belong to it');
    assert.strictEqual(rows[2].items[0].rows[0].gap, 0, 'a container starts its own rows');
    rows.forEach((r) => assert.ok(r.gap >= 0 && r.gap <= 40, 'gaps are kept, but bounded'));
    const one = (x) => u.flowLayout([{ id: 'b', type: 'button', x, y: 10, w: 100, h: 40 }], 1000)[0].justify;
    assert.deepStrictEqual([one(450), one(880), one(20)], ['center', 'end', 'start'], 'a lone control keeps its alignment');
    const nested = u.flowLayout([{ id: 'card', type: 'card', x: 0, y: 0, w: 600, h: 400 }, { id: 'box', type: 'box', x: 20, y: 60, w: 400, h: 200 }, { id: 't', type: 'text', x: 40, y: 100, w: 200, h: 58 }, { id: 'h', type: 'text', x: 40, y: 300, w: 200, h: 58, hidden: true }], 1000);
    assert.strictEqual(nested[0].items[0].rows[0].items[0].rows[0].items[0].c.id, 't', 'the smallest container holds a control; hidden controls are left out');
    assert.strictEqual(nested[0].items[0].rows.length, 1);
    assert.strictEqual(u.flowItemStyle({ type: 'button', w: 140, h: 40 }, 0.4).flex, '0 1 140px', 'buttons keep their width');
    assert.strictEqual(u.flowItemStyle({ type: 'text', w: 430, h: 58 }, 0.39).flex, '430 1 220px', 'fields share the row and wrap below 220 px');
    assert.strictEqual(u.flowItemStyle({ type: 'chart', w: 400, h: 260 }, 0.5).height, 260, 'charts keep their height');
    assert.deepStrictEqual(u.pageStyle({}), {}, 'a page without a theme follows the application look');
    const mid = u.pageStyle({ theme: 'midnight' });
    assert.strictEqual(mid['--brand'], '#8b5cf6'); assert.ok(/linear-gradient/.test(mid.background)); assert.strictEqual(mid['--radius'], '14px');
    const own = u.pageStyle({ theme: 'light', accent: '#ff0000', radius: 0, font: 'georgia', background: '#000000', background2: '#ffffff' });
    assert.deepStrictEqual([own['--brand'], own['--radius'], /Georgia/.test(own.fontFamily), own.background], ['#ff0000', '0px', true, 'linear-gradient(135deg, #000000, #ffffff)']);
    const lum = (h) => { const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((s) => (s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4))); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    u.THEMES.forEach((t) => {
      const ink = u.inkOn(t.accent);
      assert.ok(ratio(ink === '#111111' ? '#111111' : '#ffffff', t.accent) >= 3, t.id + ': button text reads on the accent');
      if (t.text.charAt(0) === '#' && t.bg.charAt(0) === '#') assert.ok(ratio(t.text, t.bg) >= 7, t.id + ': page text contrast');
    });
    assert.strictEqual(u.ctlStyle({ type: 'button', bg: '#ffffff', shadow: 'md' }).background, undefined, 'a button wears its colours itself');
    assert.ok(u.ctlStyle({ type: 'card', shadow: 'md' }).boxShadow, 'shadows');
    const known = ['heading', 'label', 'icon', 'badge', 'image', 'text', 'number', 'date', 'select', 'checkbox', 'radio', 'switch', 'textarea', 'button', 'table', 'chart', 'kpi', 'progress', 'card', 'hero', 'box', 'divider'];
    u.TEMPLATES.forEach((t) => {
      const b = t.build('page');
      assert.ok(b.page.responsive && b.page.theme, t.id + ' is themed and responsive');
      b.controls.forEach((c) => { assert.ok(known.indexOf(c.type) >= 0, t.id + ': ' + c.type); assert.ok(c.x + c.w <= b.page.width && c.y + c.h <= b.page.height, t.id + ': ' + c.type + ' inside the page'); });
      const tsx = u.generateTsx({ code: 'T_' + t.id, name: t.label, kind: 'page' }, Object.assign({}, b.page, { controls: ids(b.controls) }));
      assert.ok(/export default function T/.test(tsx) && !/undefined/.test(tsx), t.id + ' exports as a component');
    });
  });
  await test('visual logic: blocks compile to sandbox JavaScript that runs, round-trips and maps lines to blocks', async () => {
    const logic = visualLogic();
    const c = u.compile(logic);
    assert.deepStrictEqual(u.parseSource(c.code), logic, 'the blocks are read back from the source');
    assert.strictEqual(u.parseSource('return 1;'), null, 'hand-written code has no blocks');
    assert.strictEqual(u.checkSyntax(c.code.split('\n').slice(1).join('\n')), null, 'generated code is valid');
    assert.ok(!/\b(eval|Function|require|process)\b/.test(c.code.split('\n').slice(1).join('\n')), 'nothing the sandbox forbids');
    // Every block with its own line is found from that line (the debugger follows the blocks).
    const ids = Object.values(c.lines);
    ['set1', 'q1', 'each1', 'ins1', 'upd1', 'try1', 'rep1', 'wh1', 'del1', 'ret1'].forEach((id) => assert.ok(ids.indexOf(id) >= 0, 'line of ' + id));
    const lines = c.code.split('\n');
    assert.ok(/eagle\.data\.rows\("customer"/.test(lines[Number(Object.keys(c.lines).find((k) => c.lines[k] === 'q1')) - 1]), 'line map points at the query');
    // Run with a stand-in eagle: data, call and log behave like Eagle Engine's.
    const table = [{ id: 1, name: 'Ada', city: 'Linz' }, { id: 2, name: 'Bob', city: 'Graz' }, { id: 3, name: 'Cy', city: 'Linz' }];
    const log = []; const ops = [];
    const eagle = { user: { username: 'tester' }, log: (m) => log.push(m), warn: (m) => log.push(m), error: (m) => log.push(m), progress: () => undefined, sleep: async () => undefined,
      call: async (code) => { throw new Error('Activity ' + code + ' not found'); }, publish: async () => undefined, config: async () => ({}),
      data: { rows: async (t, f, o) => { ops.push(['rows', t, f, o]); let r = table.slice(); (f || []).forEach((x) => { r = r.filter((row) => String(row[x.column]) === String(x.value)); }); return r.slice(0, o.limit); },
        insert: async (t, v) => { ops.push(['insert', t, v]); table.push(Object.assign({ id: 9 }, v)); return { inserted: 1, insertId: 9, key: { id: 9 } }; },
        update: async (t, k, v) => { ops.push(['update', t, k, v]); return { updated: 1 }; }, delete: async (t, k) => { ops.push(['delete', t, k]); return { deleted: 1 }; } } };
    const run = new Function('input', 'eagle', 'console', 'return (async () => {\n' + c.code + '\n})();'); // eslint-disable-line no-new-func
    const r = await run({ city: 'Linz' }, eagle, console);
    assert.deepStrictEqual(r.matches, ['Ada', 'Cy']);
    assert.deepStrictEqual([r.matched, r.added, r.failed, r.loops, r.n, r.idSum, r.upper, r.rounded, r.who], [2, 9, 'Activity NO_SUCH_ACTIVITY not found', 6, 5, 6, 'LINZ', 2.35, 'tester']);
    assert.ok(/^\d{4}-\d\d-\d\d$/.test(r.today), r.today);
    assert.deepStrictEqual(ops.filter((o) => o[0] !== 'rows').map((o) => o[0]), ['insert', 'update', 'delete']);
    assert.deepStrictEqual(ops[2], ['rows', 'customer', [{ column: 'name', op: 'eq', value: 'Logic Linz' }], { limit: 1 }]);
    assert.ok(log.some((m) => /reached five/.test(m)), log.join(' | '));
    // Names are checked; the checker flags missing tables and a loop exit outside a loop.
    assert.ok(u.nameProblem('1x') && u.nameProblem('return') && !u.nameProblem('total_2'));
    const p = u.check({ v: 1, steps: [{ id: 'a', t: 'query', name: 'r', table: 'nope', filters: [], orderBy: '', desc: false, limit: 5, one: false }, { id: 'b', t: 'stop' }] }, { tables: ['customer'], activities: [] });
    assert.ok(/does not exist/.test(p.a) && /inside a loop/.test(p.b), JSON.stringify(p));
  });
  await test('interface language: English or Chinese only; every text of the IDE has Chinese; codes and user values are never translated', async () => {
    const dict = require('./i18n-dict')();
    assert.deepStrictEqual(dict.engine.LANGUAGES.map((l) => l.value), ['en', 'zh'], 'exactly English and Chinese');
    const texts = Array.from(require('./i18n-extract').extract().keys());
    assert.ok(texts.length > 3000, texts.length + ' texts found in the sources');
    const missing = texts.filter((t) => !dict.has(t));
    assert.deepStrictEqual(missing.slice(0, 20), [], missing.length + ' texts without Chinese (node test/i18n-extract.js --missing)');
    // The translations are Chinese and keep shortcuts and product names.
    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'src', 'lib', 'i18n-zh.json'), 'utf8'));
    Object.keys(zh).forEach((k) => {
      const v = zh[k];
      assert.ok(typeof v === 'string' && v.trim(), 'empty translation of ' + k);
      (k.match(/Ctrl\+\w+|Eagle Engine|BizDB|MySQL|JavaScript|Python/g) || []).forEach((tok) => assert.ok(v.indexOf(tok) >= 0, tok + ' kept in ' + k + ' -> ' + v));
    });
    assert.strictEqual(dict.tr('Save All'), '全部保存'); assert.strictEqual(dict.tr('Start Page'), '起始页'); assert.strictEqual(dict.tr('Start'), '启动');
    assert.strictEqual(dict.tr('  Validate '), '  验证 ', 'spaces around a text are kept');
    // Identifiers, codes, numbers and names users give are left alone.
    ['PG_UiModern', 'farm.harvest', 'BA_Total', '12.5', 'Customer desk', 'qty * price', 'ACME-01'].forEach((u) => assert.strictEqual(dict.tr(u), u, u));
    // The main process (tray, dialogs, progress) has Chinese for each text it shows.
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    const block = main.slice(main.indexOf('const MAIN_ZH = {'), main.indexOf('};', main.indexOf('const MAIN_ZH = {')));
    const shown = (main.match(/\bT\('((?:[^'\\]|\\.)*)'\)/g) || []).map((m) => m.slice(3, -2));
    assert.ok(shown.length >= 15, shown.length + ' main-process texts');
    shown.forEach((s) => assert.ok(block.indexOf("'" + s + "':") >= 0, 'main.js has no Chinese for: ' + s));
  });
  await test('built-in engine: the IDE uses its own engine only (never another installation), same control channel', async () => {
    const L = require(path.join(ROOT, 'lib', 'local-server'));
    const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'eagle-local-'));
    try {
      const mk = (dir, setUp) => {
        fs.mkdirSync(path.join(dir, 'bin'), { recursive: true }); fs.mkdirSync(path.join(dir, 'src', 'core'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'bin', 'eagle-engine.js'), ''); fs.writeFileSync(path.join(dir, 'src', 'core', 'control.js'), '');
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '9.9.9' }));
        if (setUp) { fs.mkdirSync(path.join(dir, 'data')); fs.mkdirSync(path.join(dir, 'config')); fs.writeFileSync(path.join(dir, 'config', 'server.json'), JSON.stringify({ general: { consolePort: 4100, apiPort: 4101, wsPort: 4102 } })); }
      };
      // The installed IDE's own engine (fresh), and a set-up engine installed beside it, which the IDE must not take.
      const ide = path.join(tmp, 'EagleIDE-win32-x64'); const bundled = path.join(ide, 'resources', 'server');
      const beside = path.join(tmp, 'OtherEngine-win32-x64', 'resources', 'server');
      mk(bundled, false); mk(beside, true);
      assert.strictEqual(await L.engineRoot({ resourcesPath: path.join(ide, 'resources') }), path.resolve(bundled), 'the installed IDE uses its own engine');
      assert.strictEqual(await L.engineRoot({ resourcesPath: path.join(tmp, 'nothing') }), null, 'no engine: none taken from elsewhere');
      // From source: the installed IDE's engine when it holds data, else the development copy.
      const src = path.join(tmp, 'src'); const devCopy = path.join(src, 'IDE', 'server'); const installed = path.join(src, 'IDE', 'dist', 'EagleIDE-win32-x64', 'resources', 'server');
      mk(devCopy, false); mk(installed, true);
      assert.strictEqual(await L.engineRoot({ sourceRoot: src }), path.resolve(installed), 'the engine with data');
      fs.rmdirSync(path.join(installed, 'data')); fs.unlinkSync(path.join(installed, 'config', 'server.json'));
      assert.strictEqual(await L.engineRoot({ sourceRoot: src }), path.resolve(devCopy), 'otherwise the development copy');
      assert.ok(L.isSetUp(beside) && !L.isSetUp(bundled));
      assert.strictEqual(await L.control(beside, 'status', 800), null, 'no supervisor answers for a stopped engine');
      const ls = new L.LocalServer(beside);
      assert.deepStrictEqual(ls.ports(), { console: 4100, api: 4101, ws: 4102 }); assert.strictEqual(ls.version(), '9.9.9');
      const st = await ls.status();
      assert.strictEqual(st.running, false); assert.strictEqual(st.state, 'stopped');
      assert.deepStrictEqual(new L.LocalServer(bundled).ports(), { console: 46100, api: 46101, ws: 46102 }, 'defaults of a fresh copy');
      assert.deepStrictEqual(ls.logTail(5), []);
      // The pipe name is Eagle Engine's own (src/core/control.js), so the IDE reaches the supervisor of exactly that folder.
      const ctl = require(path.join(SERVER_ROOT, 'src', 'core', 'control'));
      [bundled, beside, SERVER_ROOT].forEach((r) => assert.strictEqual(L.pipeName(r), ctl.pipeName(r), r));
      assert.notStrictEqual(L.pipeName(bundled), L.pipeName(beside), 'every installation has its own channel');
    } finally { fs.rmdirSync(tmp, { recursive: true }); }
  });
}

// One logic with every kind of block that touches data, flow and values (unit test and Eagle Engine run).
function visualLogic() {
  const t = (v) => ({ k: 'text', v }); const n = (v) => ({ k: 'num', v }); const vr = (name, p) => (p ? { k: 'var', name, path: p } : { k: 'var', name });
  const op = (o, a, b) => ({ k: 'op', op: o, a, b }); const fn = (f, ...args) => ({ k: 'fn', fn: f, args }); const inp = (p) => ({ k: 'input', path: p });
  return { v: 1, steps: [
    { id: 'note1', t: 'note', text: 'Customers of a city, with a temporary row' },
    { id: 'set1', t: 'set', name: 'matched', v: n(0) },
    { id: 'set2', t: 'set', name: 'matches', v: { k: 'list', items: [] } },
    { id: 'q1', t: 'query', name: 'all', table: 'customer', filters: [], orderBy: 'id', desc: false, limit: 500, one: false },
    { id: 'each1', t: 'each', name: 'c', list: vr('all'), steps: [
      { id: 'if1', t: 'if', branches: [{ cond: op('==', vr('c', 'city'), inp('city')), steps: [
        { id: 'app1', t: 'append', name: 'matches', v: vr('c', 'name') },
        { id: 'set3', t: 'set', name: 'matched', v: op('+', vr('matched'), n(1)) }] }], otherwise: null }] },
    { id: 'ins1', t: 'insert', table: 'customer', values: [{ key: 'name', v: fn('join', t('Logic '), inp('city')) }, { key: 'city', v: inp('city') }], name: 'added' },
    { id: 'q2', t: 'query', name: 'again', table: 'customer', filters: [{ column: 'name', op: 'eq', v: fn('join', t('Logic '), inp('city')) }], orderBy: '', desc: false, limit: 100, one: true },
    { id: 'upd1', t: 'update', table: 'customer', key: vr('again', 'id'), values: [{ key: 'city', v: t('Changed') }] },
    { id: 'try1', t: 'try', steps: [{ id: 'call1', t: 'call', activity: 'NO_SUCH_ACTIVITY', args: [], name: '' }], name: 'error', onError: [{ id: 'set4', t: 'set', name: 'failed', v: vr('error') }] },
    { id: 'set5', t: 'set', name: 'loops', v: n(0) },
    { id: 'rep1', t: 'repeat', name: 'i', times: n(3), steps: [{ id: 'set6', t: 'set', name: 'loops', v: op('+', vr('loops'), vr('i')) }] },
    { id: 'set7', t: 'set', name: 'k', v: n(0) },
    { id: 'wh1', t: 'while', cond: op('<', vr('k'), n(5)), max: 50, steps: [{ id: 'set8', t: 'set', name: 'k', v: op('+', vr('k'), n(1)) }] },
    { id: 'if2', t: 'if', branches: [{ cond: op('==', vr('k'), n(5)), steps: [{ id: 'log1', t: 'log', level: 'info', v: t('k reached five') }] }], otherwise: [{ id: 'fail1', t: 'fail', v: t('k is wrong') }] },
    { id: 'del1', t: 'delete', table: 'customer', key: vr('again', 'id') },
    { id: 'ret1', t: 'return', v: { k: 'obj', fields: [
      { key: 'matches', v: vr('matches') }, { key: 'matched', v: vr('matched') }, { key: 'added', v: vr('added', 'insertId') }, { key: 'failed', v: vr('failed') },
      { key: 'loops', v: vr('loops') }, { key: 'n', v: vr('k') }, { key: 'idSum', v: fn('sum', vr('all'), t('id')) }, { key: 'upper', v: fn('upper', inp('city')) },
      { key: 'rounded', v: fn('round', n(2.345), n(2)) }, { key: 'who', v: { k: 'user', field: 'username' } }, { key: 'today', v: fn('today') }] } }
  ] };
}

// ---------------------------------------------------------------- Modbus probe
async function modbusProbe() {
  console.log('\nModbus probe');
  const probe = require(path.join(ROOT, 'lib', 'modbus-probe'));
  const sim = fork(path.join(SERVER_ROOT, 'tools', 'modbus-sim.js'), [String(MODBUS)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  await new Promise((r) => sim.once('message', r));
  try {
    await test('reads input registers, holding registers and coils', async () => {
      const ir = await probe.read({ host: '127.0.0.1', port: MODBUS, unitId: 1, address: 'IR:0', count: 2 });
      assert.strictEqual(ir.values.length, 2); assert.ok(ir.values[0] >= 200 && ir.values[0] <= 300, 'temperature x10: ' + ir.values[0]);
      const hr = await probe.read({ host: '127.0.0.1', port: MODBUS, address: 'HR:10', count: 5 });
      assert.strictEqual(hr.area, 'HR'); assert.strictEqual(hr.offset, 10); assert.deepStrictEqual(hr.values, [0, 0, 0, 0, 0]);
      const co = await probe.read({ host: '127.0.0.1', port: MODBUS, address: 'CO:0', count: 8 });
      assert.strictEqual(co.values.length, 8);
    });
    await test('rejects write areas, bad addresses and reports device exceptions', async () => {
      await assert.rejects(probe.read({ host: '127.0.0.1', port: MODBUS, address: 'XX:1' }));
      await assert.rejects(probe.read({ host: '127.0.0.1', port: MODBUS, address: 'HR:99', count: 10 }), /exception|illegal|address/i);
      await assert.rejects(probe.read({ host: '127.0.0.1', port: 1, address: 'HR:0', timeoutMs: 1500 }));
      assert.ok(!/(0x0?5|0x0?6|0x10|writeSingle|writeMultiple)/.test(fs.readFileSync(path.join(ROOT, 'lib', 'modbus-probe.js'), 'utf8')), 'the probe contains no write function codes');
    });
  } finally { sim.kill(); }
}

// ---------------------------------------------------------------- isolated Eagle Engine
// Test MySQL port: 3317, or EAGLE_TEST_DB_PORT when another program already uses 3317.
const TEST_DB_PORT = Number(process.env.EAGLE_TEST_DB_PORT) || 3317;
let server = null; let startedMysql = false; let serverConfig = null; let mysqlInstance = null;
async function startEngine() {
  process.env.EAGLE_CONFIG = TEST_CONFIG;
  const config = require(path.join(SERVER_ROOT, 'src', 'core', 'config'));
  mysqlInstance = require(path.join(SERVER_ROOT, 'src', 'core', 'mysql-instance'));
  const c = config.merge(config.DEFAULTS, {
    general: { serverName: 'Eagle Engine IDE Test', serverId: 'ES-IDETEST', consolePort: CONSOLE, apiPort: API, wsPort: WSP, logLevel: 'info' },
    paths: { projects: 'data/ide-test/projects', packages: 'data/ide-test/packages', data: 'data', logs: 'logs/ide-test', backups: 'data/ide-test/backups' },
    database: { database: 'bizdb_ide', port: TEST_DB_PORT },
    integration: { pollIntervalMs: 300, reconnectMs: 1000, commandTimeoutMs: 3000, measurementLogIntervalMs: 500 },
    backup: { enabled: false, schedule: '0 2 * * *', keep: 3 }
  });
  fs.writeFileSync(TEST_CONFIG, JSON.stringify(c, null, 2));
  testLicense('advanced');
  config.load(); serverConfig = config;
  const secrets = config.ensureSecrets();
  const st = await mysqlInstance.start();
  startedMysql = !st.reused;
  const conn = await mysqlInstance.rootConnect(secrets.dbRootPassword);
  await conn.query('DROP DATABASE IF EXISTS bizdb_ide');
  // A legacy database of the site with a read-only user, for the External databases panel of the Database studio.
  await conn.query('DROP DATABASE IF EXISTS ext_ui_legacy');
  await conn.query('CREATE DATABASE ext_ui_legacy CHARACTER SET utf8mb4');
  await conn.query('CREATE TABLE ext_ui_legacy.parts (id INT PRIMARY KEY, part VARCHAR(40), qty INT)');
  await conn.query("INSERT INTO ext_ui_legacy.parts VALUES (1,'Bearing 6204',40),(2,'Gear M2',12),(3,'Shaft 20mm',7)");
  await conn.query('CREATE TABLE ext_ui_legacy.payroll (id INT PRIMARY KEY, salary INT)');
  for (const h of ['127.0.0.1', 'localhost']) await conn.query("GRANT SELECT ON ext_ui_legacy.* TO 'ext_ui_reader'@'" + h + "' IDENTIFIED BY 'Ui#2026ext'");
  await conn.end();
  await mysqlInstance.ensureAppDatabase(secrets);
  fs.mkdirSync(path.join(SERVER_ROOT, 'logs'), { recursive: true });
  const logFile = fs.openSync(path.join(SERVER_ROOT, 'logs', 'ide-test-server.log'), 'w');
  await new Promise((resolve, reject) => {
    server = fork(path.join(SERVER_ROOT, 'src', 'main.js'), [], { cwd: SERVER_ROOT, env: Object.assign({}, process.env, { EAGLE_CONFIG: TEST_CONFIG }), stdio: ['ignore', logFile, logFile, 'ipc'] });
    const startMs = Number(process.env.IDE_TEST_ENGINE_START) || 60000; // longer on a busy computer
    const t = setTimeout(() => reject(new Error('Test Eagle Engine did not start in ' + startMs / 1000 + ' s')), startMs);
    server.on('message', (m) => { if (m && m.type === 'ready') { clearTimeout(t); resolve(); } });
    server.on('exit', (code) => { clearTimeout(t); reject(new Error('Test Eagle Engine exited with ' + code + ' (see IDE/server/logs/ide-test-server.log)')); });
  });
}
async function stopEngine() {
  if (server) {
    const s = server; server = null; s.removeAllListeners('exit');
    await new Promise((r) => { const t = setTimeout(() => { s.kill('SIGKILL'); r(); }, 15000); s.once('exit', () => { clearTimeout(t); r(); }); s.send({ type: 'shutdown' }); });
  }
  if (startedMysql && mysqlInstance) { try { await mysqlInstance.stop(); } catch (e) { /* already stopped */ } }
  try { fs.unlinkSync(TEST_CONFIG); } catch (e) { /* removed */ }
  try { fs.unlinkSync(TEST_LICENSE); } catch (e) { /* removed */ }
  void serverConfig;
}

async function endToEnd(u) {
  console.log('\nEnd to end (isolated Eagle Engine on port ' + API + ')');
  const { EagleClient } = require(path.join(ROOT, '..', 'shared', 'node', 'eagle-client'));
  const messages = [];
  const client = new EagleClient({ client: 'ide', host: '127.0.0.1', apiPort: API, onMessage: (m) => messages.push(m), onState: () => undefined });
  const api = async (method, p, body, ct) => { const r = await client.request(method, '/api' + p, body, ct ? { contentType: ct } : undefined); return r; };
  const ok = (r, code) => { assert.strictEqual(r.status, code || 200, 'HTTP ' + r.status + ': ' + JSON.stringify(r.body || r.text).slice(0, 400)); return r.body; };
  const ids = {};
  const runExec = async (type, target, input) => {
    const e = ok(await api('POST', '/executions', { type, target, input: input || {} }), 201);
    return waitFor(async () => { const x = ok(await api('GET', '/executions/' + e.id)); return ['completed', 'failed', 'cancelled'].indexOf(x.status) >= 0 ? x : null; }, 30000, type + ' ' + target);
  };

  // First run in the window: Eagle Engine without a license and without users. The sign-in card installs the license,
  // creates the first System Administrator and opens the IDE signed in (test/first-run-scenario.js).
  let setupByWindow = false;
  if (!NO_UI) {
    await test('first run in the IDE window: license from the sign-in card, then the first administrator, then signed in', async () => {
      const code = fs.readFileSync(TEST_LICENSE, 'utf8').trim();
      fs.unlinkSync(TEST_LICENSE); await sleep(6000); // Eagle Engine re-reads its license file within 5 s
      assert.strictEqual(ok(await client.request('GET', '/api/license', null, { noAuth: true })).licensed, false);
      const script = path.join(os.tmpdir(), 'ide-first-run-' + process.pid + '.js');
      fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'first-run-scenario.js'), 'utf8')
        .split('__LICENSE__').join(code).split('__USER__').join(ADMIN.username).split('__PASS__').join(ADMIN.password));
      const outFile = path.join(os.tmpdir(), 'ide-first-run-' + process.pid + '.json');
      const env = Object.assign({}, process.env, { IDE_SMOKE_SERVER: '127.0.0.1:' + API, IDE_SMOKE_SCRIPT: script });
      delete env.ELECTRON_RUN_AS_NODE; delete env.IDE_SMOKE_USER; delete env.IDE_SMOKE_PASS; delete env.IDE_SMOKE_LOOKS;
      await new Promise((resolve) => { const c = spawn(require('electron'), [ROOT, '--smoke-test=' + outFile], { cwd: ROOT, env, stdio: 'ignore', windowsHide: true }); c.on('exit', resolve); });
      const r = JSON.parse(fs.readFileSync(outFile, 'utf8')); fs.unlinkSync(outFile); fs.unlinkSync(script);
      if (r.scenarios) r.scenarios.results.forEach((s) => console.log('        ' + (s.ok ? 'ok   ' : 'FAIL ') + s.name + (s.ok ? (s.detail ? ' (' + s.detail + ')' : '') : ': ' + s.error + '\n             screen: ' + String(s.screen).replace(/\s+/g, ' ').slice(0, 240))));
      setupByWindow = !(await client.identity()).setupRequired; // what the window did, even if a check failed
      if (!r.ok) throw new Error(JSON.stringify({ error: r.error, failedScenarios: r.scenarios && r.scenarios.failed }));
      assert.strictEqual(ok(await client.request('GET', '/api/license', null, { noAuth: true })).license.role, 'advanced');
    });
  }

  await test('client: identity, first-run setup, login and live WebSocket', async () => {
    const id = await client.identity();
    assert.strictEqual(id.setupRequired, !setupByWindow);
    if (!setupByWindow) {
      // The IDE's first-run setup through the client: an IDE session (token), not a browser cookie.
      const s = await client.setup({ username: ADMIN.username, password: ADMIN.password, displayName: 'IDE Tester' });
      assert.strictEqual(s.user.username, ADMIN.username); assert.ok(client.token, 'IDE session token');
      assert.ok(s.user.roles.indexOf('system_admin') >= 0 || JSON.stringify(s.user).indexOf('system_admin') >= 0, JSON.stringify(s.user).slice(0, 300));
      await client.logout();
    }
    await assert.rejects(client.setup({ username: 'second', password: ADMIN.password }), /already been completed/);
    await assert.rejects(client.login(ADMIN.username, 'wrong-password'));
    const s = await client.login(ADMIN.username, ADMIN.password);
    assert.strictEqual(s.user.username, 'admin');
    await waitFor(() => client.wsState === 'open' || messages.length > 0 || (client.ws && client.ws.readyState === 1), 10000, 'WebSocket');
  });

  await test('client: the IDE on this computer signs in without a password with its installation key; a wrong key cannot', async () => {
    const other = new (require(path.join(ROOT, '..', 'shared', 'node', 'eagle-client')).EagleClient)({ client: 'ide', host: '127.0.0.1', apiPort: API });
    const secrets = JSON.parse(fs.readFileSync(path.join(SERVER_ROOT, 'config', 'secrets.json'), 'utf8'));
    await assert.rejects(other.localLogin('0'.repeat(64)), /cannot sign in without a password/);
    assert.strictEqual(other.token, null);
    const r = await other.localLogin(secrets.masterKey);
    assert.ok(r && r.user.username === 'admin' && other.token, JSON.stringify(r));
    assert.strictEqual((await other.request('GET', '/api/users')).status, 200);
    await other.logout();
  });

  await test('client: two-step sign-in in the IDE: the password gives a challenge, the code from the app the session', async () => {
    const mfa = require(path.join(SERVER_ROOT, 'src', 'security', 'mfa'));
    ok(await api('POST', '/users', { username: 'ide_mfa', displayName: 'IDE two-step', password: 'IdeMfa#2026x', roleIds: [], mustChangePassword: false }), 201);
    const c = new (require(path.join(ROOT, '..', 'shared', 'node', 'eagle-client')).EagleClient)({ client: 'ide', host: '127.0.0.1', apiPort: API });
    await c.login('ide_mfa', 'IdeMfa#2026x');
    const su = await c.request('POST', '/api/auth/mfa/setup', { password: 'IdeMfa#2026x' });
    assert.strictEqual(su.status, 200, JSON.stringify(su.body));
    assert.strictEqual((await c.request('POST', '/api/auth/mfa/enable', { code: mfa.totp(su.body.secret) })).status, 200);
    await c.logout();
    const first = await c.login('ide_mfa', 'IdeMfa#2026x');
    assert.ok(first.mfaRequired && first.mfaToken && !c.token, JSON.stringify(first));
    await assert.rejects(c.loginMfa(first.mfaToken, '12345x'), /code is not right/);
    const r = await c.loginMfa(first.mfaToken, mfa.totp(su.body.secret, Date.now() + 30000));
    assert.ok(r.user.username === 'ide_mfa' && c.token, 'IDE session after the code');
    assert.strictEqual((await c.request('GET', '/api/auth/me')).body.user.mfaEnabled, true);
    await c.logout();
  });

  await test('project studio: create a project; business script with version history', async () => {
    ids.project = ok(await api('POST', '/projects', { code: 'IdeDemo', name: 'IDE demo', domain: 'erp' }), 201);
    const s = ok(await api('POST', '/scripts', { code: 'BS_Total', name: 'Order total', projectId: ids.project.id, source: 'const total = input.lines.reduce((s, l) => s + l.qty * l.price, 0);\neagle.progress(50);\nreturn { total, count: input.lines.length };\n' }), 201);
    const s2 = ok(await api('PUT', '/scripts/' + s.id, Object.assign({}, s, { source: s.source + '// reviewed\n' })));
    assert.strictEqual(s2.version, 2);
    const versions = ok(await api('GET', '/scripts/' + s.id + '/versions')).items;
    assert.deepStrictEqual(versions.map((v) => v.version), [2, 1]);
    ids.script = s2;
  });

  await test('activity studio: scripting activity runs on the ECU with live execution events', async () => {
    ok(await api('POST', '/activities', { code: 'BA_Total', name: 'Order total', type: 'scripting', script: 'BS_Total', projectId: ids.project.id, inputArgs: [{ name: 'lines', type: 'array', required: true }], outputArgs: [{ name: 'total', type: 'number' }] }), 201);
    ok(await api('POST', '/projects/' + ids.project.id + '/deploy'));
    const before = messages.length;
    const e = await runExec('activity', 'BA_Total', { lines: [{ qty: 2, price: 10 }, { qty: 1, price: 5.5 }] });
    assert.strictEqual(e.status, 'completed', e.error); assert.deepStrictEqual(e.output, { total: 25.5, count: 2 });
    await waitFor(() => messages.slice(before).some((m) => m.topic === 'execution' && m.data && m.data.id === e.id && m.data.status === 'completed'), 5000, 'execution event over WebSocket');
  });

  await test('workflow studio: the designer\'s definition runs on the server along the simulated path', async () => {
    const def = u.autoLayout({
      nodes: [{ id: 'start', type: 'start', name: 'Start' }, { id: 'calc', type: 'activity', name: 'Total', ref: 'BA_Total', input: { lines: 'vars.lines' }, output: 'calc' },
        { id: 'gw', type: 'exclusive', name: 'Big order?' }, { id: 'big', type: 'assign', name: 'Approve', assign: { route: '"approve"' } },
        { id: 'small', type: 'assign', name: 'Auto', assign: { route: '"auto"' } }, { id: 'end', type: 'end', name: 'End' }],
      flows: [{ id: 'f1', from: 'start', to: 'calc' }, { id: 'f2', from: 'calc', to: 'gw' }, { id: 'f3', from: 'gw', to: 'big', condition: 'vars.calc.total > 100' },
        { id: 'f4', from: 'gw', to: 'small', isDefault: true }, { id: 'f5', from: 'big', to: 'end' }, { id: 'f6', from: 'small', to: 'end' }]
    });
    const v = ok(await api('POST', '/workflows/validate', { definition: def }));
    assert.ok(v.valid !== false && !(v.errors && v.errors.length), JSON.stringify(v));
    ok(await api('POST', '/workflows', { code: 'WF_Order', name: 'Order routing', projectId: ids.project.id, definition: def }), 201);
    for (const lines of [[{ qty: 30, price: 10 }], [{ qty: 1, price: 3 }]]) {
      const total = lines[0].qty * lines[0].price;
      const local = u.simulate(def, { lines }, { calc: { total, count: 1 } });
      const e = await runExec('workflow', 'WF_Order', { lines });
      assert.strictEqual(e.status, 'completed', e.error);
      const serverPath = (e.state.history || []).map((h) => h.node);
      assert.deepStrictEqual(serverPath.filter((n) => n !== 'start'), local.path.filter((n) => n !== 'start'), 'server path ' + serverPath + ' vs simulated ' + local.path);
      assert.strictEqual(e.state.vars.route, local.vars.route);
      assert.ok(e.logs.some((l) => l.step === 'calc'), 'log lines carry the step id');
    }
  });

  await test('database studio: data model applied to BizDB; business data edited and queried', async () => {
    const model = { tables: [
      { name: 'customer', label: 'Customer', category: 'master', x: 40, y: 40, columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true, nullable: false }, { name: 'name', type: 'varchar', length: 100, nullable: false }, { name: 'city', type: 'varchar', length: 60, nullable: true }] },
      { name: 'sales_order', label: 'Order', category: 'transaction', x: 340, y: 40, columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true, nullable: false }, { name: 'customer_id', type: 'int', nullable: false }, { name: 'amount', type: 'decimal', precision: 12, scale: 2, nullable: false }] }],
    relations: [{ id: 'r1', from: { table: 'sales_order', column: 'customer_id' }, to: { table: 'customer', column: 'id' } }] };
    const dm = ok(await api('POST', '/resources', { kind: 'datamodel', code: 'DM_Sales', name: 'Sales', projectId: ids.project.id, content: model }), 201);
    const plan = ok(await api('POST', '/datamodels/plan', { content: model }));
    assert.ok(plan.statements.length >= 2, JSON.stringify(plan));
    ok(await api('POST', '/resources/' + dm.id + '/apply'));
    const c1 = ok(await api('POST', '/data/tables/customer/rows', { values: { name: 'ACME', city: 'Berlin' } }), 201);
    const cid = c1.insertId || c1.id || (c1.row && c1.row.id);
    assert.ok(cid, JSON.stringify(c1));
    for (const amt of [120, 80.5]) ok(await api('POST', '/data/tables/sales_order/rows', { values: { customer_id: cid, amount: amt } }), 201);
    const q = ok(await api('POST', '/data/query', { table: 'sales_order', groupBy: ['customer_id'], aggregates: [{ fn: 'sum', column: 'amount', as: 'total' }, { fn: 'count', column: 'id', as: 'n' }] }));
    assert.strictEqual(Number(q.items[0].total), 200.5); assert.strictEqual(Number(q.items[0].n), 2);
    ids.dm = dm;
  });

  await test('resource studios: every designer\'s content is saved, versioned and protected against stale saves', async () => {
    const kinds = {
      form: { title: 'Customer', width: 720, height: 480, controls: [{ id: 'c1', type: 'text', x: 20, y: 20, w: 300, h: 56, label: 'Name', bind: 'name' }, { id: 'c2', type: 'button', x: 20, y: 90, w: 120, h: 34, label: 'Save', action: 'submit' }], submit: { activity: 'BA_Total', resultTo: 'result' } },
      page: { title: 'Home', width: 1000, height: 640, controls: [{ id: 'h', type: 'heading', x: 20, y: 20, w: 400, h: 40, label: 'Welcome' }] },
      dashboard: { title: 'Sales', width: 1100, height: 640, refreshSec: 30, controls: [{ id: 'k', type: 'kpi', x: 20, y: 20, w: 200, h: 90, label: 'Orders', source: { table: 'sales_order', aggregate: 'count', column: 'id' } }, { id: 't', type: 'table', x: 20, y: 130, w: 600, h: 300, source: { table: 'customer' } }] },
      report: { title: 'Orders', subtitle: '', source: { table: 'sales_order', fields: [], filters: [], groupBy: [], aggregates: [], orderBy: 'id', desc: false, limit: 1000 }, columns: [{ field: 'id', label: 'No.' }, { field: 'amount', label: 'Amount', format: 'number' }], chart: { type: 'bar', x: 'id', y: 'amount' }, totals: ['amount'], landscape: false, footer: 'IDE test' },
      spreadsheet: { cells: { A1: 'Qty', B1: 'Price', A2: '3', B2: '9.5', C2: '=A2*B2' }, cols: 12, rows: 40, widths: { A: 120 } },
      map: { center: [31.23, 121.47], zoom: 5, layers: [{ id: 'l1', name: 'Sites', visible: true, features: [{ id: 'f1', type: 'marker', name: 'Plant', coords: [[31.2, 121.5]] }, { id: 'f2', type: 'zone', name: 'Yard', coords: [[31, 121], [31.1, 121], [31.1, 121.1]] }] }] },
      ioconfig: { device: 'SIM-01', points: [{ id: 'p1', code: 'TEMP', name: 'Temperature', direction: 'in', dataType: 'float', address: 'temp', scale: 1, offset: 0, unit: '°C', lowLimit: '', highLimit: '80', minValue: '', maxValue: '' }] },
      testsuite: { cases: [{ id: 't1', name: 'Total of two lines', type: 'activity', target: 'BA_Total', input: { lines: [{ qty: 1, price: 2 }, { qty: 2, price: 3 }] }, expect: { total: 8 }, expectStatus: 'completed' }], load: { target: 'BA_Total', type: 'activity', input: { lines: [] }, count: 5, concurrency: 2 } }
    };
    ids.res = {};
    for (const kind of Object.keys(kinds)) {
      const r = ok(await api('POST', '/resources', { kind, code: kind.toUpperCase() + '_Demo', name: kind + ' demo', projectId: ids.project.id, content: kinds[kind] }), 201);
      ids.res[kind] = r;
    }
    const sheet = ids.res.spreadsheet;
    const v2 = ok(await api('PUT', '/resources/' + sheet.id, { baseVersion: sheet.version, content: Object.assign({}, kinds.spreadsheet, { cells: Object.assign({}, kinds.spreadsheet.cells, { D2: '=C2*2' }) }) }));
    assert.strictEqual(v2.version, sheet.version + 1);
    const stale = await api('PUT', '/resources/' + sheet.id, { baseVersion: sheet.version, content: kinds.spreadsheet });
    assert.strictEqual(stale.status, 409, 'a stale save is refused');
    const vs = ok(await api('GET', '/resources/' + sheet.id + '/versions')).items;
    assert.strictEqual(vs.length, 2);
    const old = ok(await api('GET', '/resources/' + sheet.id + '/versions/' + sheet.version));
    assert.ok(!old.content.cells.D2, 'earlier version kept');
    assert.strictEqual(u.computeAll(v2.content.cells).D2, 57);
  });

  await test('simulation studio: the saved test case passes against the server', async () => {
    const tc = ids.res.testsuite.content.cases[0];
    const e = await runExec(tc.type, tc.target, tc.input);
    assert.strictEqual(e.status, tc.expectStatus);
    assert.deepStrictEqual(u.partialMatch(tc.expect, e.output), []);
  });

  await test('API designer: endpoints of the saved definition answer at /api/app/<project>/...', async () => {
    ok(await api('POST', '/activities', { code: 'BA_ListCustomers', name: 'List customers', type: 'simple', handler: 'data.query', projectId: ids.project.id, config: { table: 'customer', orderBy: 'id' } }), 201);
    const content = { basePath: '', endpoints: [{ method: 'GET', path: '/customers', activity: 'BA_ListCustomers', description: 'All customers' }, { method: 'POST', path: '/total', activity: 'BA_Total', description: '' }] };
    assert.deepStrictEqual(u.validateEndpoints(content.endpoints), []);
    ok(await api('POST', '/resources', { kind: 'api', code: 'API_Demo', name: 'Demo API', projectId: ids.project.id, content }), 201);
    ok(await api('POST', '/projects/' + ids.project.id + '/deploy'));
    const list = await client.request('GET', '/api/app/IdeDemo/customers');
    assert.strictEqual(list.status, 200, list.text); assert.ok(list.body.items.some((x) => x.name === 'ACME'));
    assert.ok(list.headers['x-execution-id'], 'execution id header passed through the client');
    const tot = await client.request('POST', '/api/app/IdeDemo/total', { lines: [{ qty: 4, price: 2.5 }] });
    assert.strictEqual(tot.status, 200, tot.text); assert.strictEqual(tot.body.total, 10);
  });

  await test('hardware studio: simulated device and channels; commands need devices.command and a reason', async () => {
    const d = ok(await api('POST', '/devices', { code: 'SIM-01', name: 'Line sensor', type: 'sensor', protocol: 'sim', config: {} }), 201);
    ok(await api('POST', '/devices/' + d.id + '/channels', { code: 'TEMP', name: 'Temperature', direction: 'in', dataType: 'float', address: 'temp', unit: '°C', highLimit: 80 }), 201);
    const valve = ok(await api('POST', '/devices/' + d.id + '/channels', { code: 'VALVE', name: 'Valve', direction: 'out', dataType: 'float', address: 'valve', minValue: 0, maxValue: 100 }), 201);
    assert.strictEqual((await api('POST', '/devices/' + d.id + '/channels', { code: 'BAD', name: 'bad', direction: 'out', dataType: 'float', address: 'x' })).status, 400, 'outputs need limits');
    await waitFor(async () => { const x = ok(await api('GET', '/devices/' + d.id)); return x.status === 'online' || x.status === 'warning' ? x : null; }, 15000, 'device online');
    await waitFor(() => messages.some((m) => m.topic === 'channels'), 10000, 'live channel values over WebSocket');
    assert.strictEqual((await api('POST', '/channels/' + valve.id + '/command', { value: 50 })).status, 400, 'reason required');
    assert.strictEqual((await api('POST', '/channels/' + valve.id + '/command', { value: 500, reason: 'range test' })).status >= 400, true, 'out-of-range refused');
    const cmd = ok(await api('POST', '/channels/' + valve.id + '/command', { value: 42, reason: 'IDE test' }));
    assert.strictEqual(cmd.status, 'verified', JSON.stringify(cmd));
  });

  await test('package manager: build, export, re-import and install the project', async () => {
    const p = ok(await api('POST', '/packages/build', { projectId: ids.project.id, name: 'ide-demo', version: '1.0.0', description: 'IDE test', dependencies: {} }), 201);
    const exp = await client.request('GET', '/api/packages/' + p.id + '/export');
    assert.strictEqual(exp.status, 200);
    const doc = exp.body;
    assert.ok(doc && doc.contents && doc.contents.resources.length >= 9, 'resources packaged: ' + (doc && doc.contents ? doc.contents.resources.length : 'none'));
    const again = await api('POST', '/packages/import', JSON.stringify(doc), 'text/plain');
    assert.ok(again.status === 200 && again.body.alreadyRegistered, 'same checksum recognised: ' + again.status);
    const ins = ok(await api('POST', '/packages/' + p.id + '/install'));
    assert.strictEqual(ins.status, 'installed');
    const hist = ok(await api('GET', '/packages/history')).items;
    assert.ok(hist.some((h) => h.name === 'ide-demo' && h.action === 'install'));
  });

  await test('visual logic on Eagle Engine: a script built from blocks runs in the sandbox and changes business data', async () => {
    const lib = await bundleUnits();
    const source = lib.compile(visualLogic()).code;
    const s = ok(await api('POST', '/scripts', { code: 'BS_Logic', name: 'Logic of a city', projectId: ids.project.id, source }), 201);
    assert.ok(ok(await api('POST', '/scripts/validate', { source })).ok, 'Eagle Engine validates the generated code');
    const before = ok(await api('GET', '/data/tables/customer/rows?limit=500')).items;
    const city = before[0].city || 'Nowhere';
    const e = await runExec('script', s.code, { city });
    assert.strictEqual(e.status, 'completed', e.error);
    const r = e.output;
    const expected = before.filter((c) => String(c.city) === String(city)).map((c) => c.name);
    assert.deepStrictEqual(r.matches, expected); assert.strictEqual(r.matched, expected.length);
    assert.ok(r.added > 0 && typeof r.failed === 'string' && /NO_SUCH_ACTIVITY|not found|exist/i.test(r.failed), JSON.stringify(r));
    assert.deepStrictEqual([r.loops, r.n, r.idSum, r.upper, r.rounded, r.who], [6, 5, before.reduce((a, c) => a + c.id, 0), String(city).toUpperCase(), 2.35, 'admin']);
    const after = ok(await api('GET', '/data/tables/customer/rows?limit=500')).items;
    assert.strictEqual(after.length, before.length, 'the temporary row was added, changed and deleted');
  });

  await test('build & publish: Windows exe and web edition for the chosen server; the exe signs in; publish on /get/; no apk', async () => {
    const SHARED_BUILD = path.join(ROOT, '..', 'shared', 'node', 'build');
    const buildService = require(path.join(SHARED_BUILD, 'service'));
    ok(await api('POST', '/resources', { kind: 'app', code: 'APP_DevDemo', name: 'Customers app', projectId: ids.project.id, content: {
      title: 'Customer desk', domain: 'erp', branding: { color: '#2a7a3b' }, home: 'cust',
      screens: [{ id: 'cust', type: 'table', table: 'customer', title: 'Customers', create: true, edit: true }],
      offline: { enabled: true, tables: [{ table: 'customer' }] } } }), 201);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-idebuild-'));
    // The IDE's main process, with Electron's app and dialogs replaced by plain objects.
    const settings = { server: { host: '127.0.0.1', apiPort: API } };
    const progress = [];
    const h = buildService({ mode: 'release', app: { getPath: (n) => path.join(tmp, n) }, dialog: {}, shell: {}, win: () => null, send: (c, d) => progress.push(d.text), settings: () => settings, save: () => undefined, client: () => client });
    let published = false;
    try {
      assert.deepStrictEqual(Object.keys(h).sort(), ['app:build', 'app:buildInfo', 'app:chooseDir', 'app:showBuild', 'server:build', 'server:buildInfo', 'server:chooseDist'], 'application and server builds');
      const info = h['app:buildInfo']({ code: 'APP_DevDemo' });
      assert.deepStrictEqual([info.mode, info.canPublish, info.editions], ['release', true, ['web', 'windows']], JSON.stringify(info));
      assert.ok(info.servers.indexOf('http://127.0.0.1:' + API) >= 0 && /Eagle Apps$/.test(info.outDir), JSON.stringify(info));
      const base = { code: 'APP_DevDemo', title: 'Customer desk', version: '1.2.0', color: '#2a7a3b', locked: true, icons: {} };
      await assert.rejects(h['app:build'](Object.assign({}, base, { server: 'http://127.0.0.1:' + API, targets: ['android'] })), /Choose at least one edition/); // no APK engine given: no Android edition
      // With the IDE's APK engine the Android edition is offered; phones cannot reach 127.0.0.1, so that is refused
      // before anything is built (android-app-scenario.js builds the APK itself).
      const ha = buildService({ mode: 'release', app: { getPath: (n) => path.join(tmp, n) }, dialog: {}, shell: {}, win: () => null, send: () => undefined, settings: () => settings, save: () => undefined, client: () => client,
        android: () => ({ toolchain: () => ({ ok: true }) }) });
      assert.deepStrictEqual(ha['app:buildInfo']({ code: 'APP_DevDemo' }).editions, ['web', 'windows', 'android']);
      await assert.rejects(ha['app:build'](Object.assign({}, base, { server: 'http://127.0.0.1:' + API, targets: ['android'] })), /network address/);
      // A release may point at any server address (the site's), unlike a test build.
      const site = await h['app:build'](Object.assign({}, base, { server: 'http://10.9.9.9:3001', targets: ['web'] }));
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(site.results[0].path, 'eagle-app.json'), 'utf8')).server, 'http://10.9.9.9:3001');
      const r = await h['app:build'](Object.assign({}, base, { server: 'http://127.0.0.1:' + API, targets: ['web', 'windows'], publish: true }));
      published = true;
      assert.ok(!r.test && progress.some((p) => /Fetching the Eagle App Runtime/.test(p)) && progress.some((p) => /Publishing the Windows edition/.test(p)), progress.join(' | '));
      const [web, w] = r.results;
      assert.ok(/APP_DevDemo-web$/.test(web.path), web.path);
      const boot = JSON.parse(fs.readFileSync(path.join(web.path, 'eagle-app.json'), 'utf8'));
      assert.deepStrictEqual([boot.app, boot.test, boot.title, boot.server, boot.edition, boot.version], ['APP_DevDemo', undefined, 'Customer desk', 'http://127.0.0.1:' + API, 'web', '1.2.0']);
      assert.ok(fs.existsSync(path.join(web.path, 'index.html')), 'web edition has its page');
      assert.ok(/Customer desk\.exe$/.test(w.exe) && /APP_DevDemo-windows$/.test(w.path) && fs.existsSync(w.exe) && w.branded, w.exe);
      assert.ok(fs.existsSync(path.join(w.path, 'resources', 'app', 'www', 'eagle-app.json')) && !fs.existsSync(path.join(w.path, 'resources', 'default_app.asar')));
      // Published for the local network: listed for administrators and on the public download page.
      assert.strictEqual(w.published.edition, 'windows'); assert.strictEqual(w.published.version, '1.2.0');
      const dl = ok(await api('GET', '/app-downloads')).items.find((d) => d.code === 'APP_DevDemo');
      assert.ok(dl && dl.edition === 'windows' && dl.bytes > 1000000 && !dl.unsupported, JSON.stringify(dl));
      const page = await new Promise((resolve, reject) => require('http').get('http://127.0.0.1:' + CONSOLE + '/get/', (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b)); }).on('error', reject));
      assert.ok(/Customer desk/.test(page) && /APP_DevDemo-1\.2\.0-windows\.zip/.test(page), page.slice(0, 400));
      assert.strictEqual((await api('PUT', '/app-downloads/APP_DevDemo/android?version=1.0.0', 'PK', 'application/octet-stream')).status, 400, 'no apk is published');
      if (!NO_UI) {
        const res = path.join(tmp, 'smoke.json');
        const env = Object.assign({}, process.env, { EAGLE_APP_SMOKE: res, EAGLE_APP_SMOKE_USER: ADMIN.username, EAGLE_APP_SMOKE_PASS: ADMIN.password });
        delete env.ELECTRON_RUN_AS_NODE;
        await new Promise((resolve) => spawn(w.exe, [], { env, stdio: 'ignore', windowsHide: true }).on('exit', resolve));
        const s = JSON.parse(fs.readFileSync(res, 'utf8'));
        assert.ok(s.ok, JSON.stringify(s));
        assert.strictEqual(s.origin, 'eagle-app://app'); assert.strictEqual(s.shell, 'windows'); assert.strictEqual(s.asksServer, false);
        assert.strictEqual(s.screen, 'Customers'); assert.strictEqual(s.brand, '#2a7a3b'); assert.strictEqual(s.testMark, false, 'a release is not marked TEST');
        assert.deepStrictEqual(s.errors, []);
        console.log('        ' + path.basename(w.exe) + ' signed in: ' + s.title + ' / ' + s.screen + ' (' + s.rows + ' rows)');
      }
    } finally {
      // The test server shares Eagle Engine's data folder: take the published download away again.
      if (published) await api('DELETE', '/app-downloads/APP_DevDemo/windows');
      fs.rmdirSync(tmp, { recursive: true });
    }
  });
  await test('permissions: an operator cannot change designs or control equipment', async () => {
    const roles = ok(await api('GET', '/roles')).items;
    const opRole = roles.find((r) => r.code === 'production_operator');
    ok(await api('POST', '/users', { username: 'devop', displayName: 'Operator', password: 'Operator#2026x', roleIds: opRole ? [opRole.id] : [], mustChangePassword: false }), 201);
    const op = new EagleClient({ client: 'ide', host: '127.0.0.1', apiPort: API, onMessage: () => undefined, onState: () => undefined });
    await op.login('devop', 'Operator#2026x');
    op.closeWs();
    const sheet = ids.res.spreadsheet;
    assert.strictEqual((await op.request('PUT', '/api/resources/' + sheet.id, { content: {} })).status, 403);
    const ch = ok(await api('GET', '/channels')).items.find((c) => c.code === 'VALVE');
    assert.strictEqual((await op.request('POST', '/api/channels/' + ch.id + '/command', { value: 1, reason: 'not allowed' })).status, 403);
    await op.logout();
  });

  if (!NO_UI) {
    // Items the window edits (outside any package, so they are editable).
    await test('UI test items are prepared in project UiTests', async () => {
      const p = ok(await api('POST', '/projects', { code: 'UiTests', name: 'UI tests', domain: 'common' }), 201);
      ids.ui = p;
      // A user whose row access the Users page limits (Administer › Users & Personnel › Row Access).
      ok(await api('POST', '/users', { username: 'ui_clerk', displayName: 'UI Clerk', password: 'UiClerk#2026x', roleIds: [], mustChangePassword: false }), 201);
      ok(await api('POST', '/scripts', { code: 'BS_UiSum', name: 'Sum', projectId: p.id, source: 'let total = 0;\nfor (const x of input.items) {\n  total += x;\n}\neagle.log(\'sum \' + total);\nreturn { total };\n' }), 201);
      ok(await api('POST', '/scripts', { code: 'BS_UiHello', name: 'Hello', projectId: p.id, source: "return { greeting: 'Hello ' + input.name };\n" }), 201);
      ok(await api('POST', '/activities', { code: 'BA_UiHello', name: 'Hello', type: 'scripting', script: 'BS_UiHello', projectId: p.id, inputArgs: [{ name: 'name', type: 'string', required: true }], outputArgs: [{ name: 'greeting', type: 'string' }] }), 201);
      ok(await api('POST', '/resources', { kind: 'form', code: 'FORM_UiHello', name: 'Hello form', projectId: p.id, content: { title: 'Hello', width: 600, height: 300,
        controls: [{ id: 'c1', type: 'text', x: 20, y: 20, w: 260, h: 56, label: 'Name', bind: 'name', required: true }, { id: 'c2', type: 'button', x: 20, y: 90, w: 140, h: 34, label: 'Say hello', action: 'submit' }],
        submit: { activity: 'BA_UiHello', resultTo: 'result' } } }), 201);
      ok(await api('POST', '/resources', { kind: 'spreadsheet', code: 'SHEET_Ui', name: 'UI sheet', projectId: p.id, content: { cells: { A1: '2', A2: '3' }, cols: 12, rows: 40, widths: {} } }), 201);
      ok(await api('POST', '/workflows', { code: 'WF_UiFlow', name: 'UI flow', projectId: p.id, definition: {
        nodes: [{ id: 'start', type: 'start', name: 'Start', x: 60, y: 120 }, { id: 'calc', type: 'assign', name: 'Double', assign: { y: 'vars.x * 2' }, x: 220, y: 110 }, { id: 'end', type: 'end', name: 'End', x: 480, y: 120 }],
        flows: [{ id: 'f1', from: 'start', to: 'calc' }, { id: 'f2', from: 'calc', to: 'end' }] } }), 201);
      ok(await api('POST', '/resources', { kind: 'datamodel', code: 'DM_UiStock', name: 'UI stock', projectId: p.id, content: { tables: [
        { name: 'ui_wh', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 40 }] },
        { name: 'ui_stock', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'wh_id', type: 'int' }, { name: 'qty', type: 'int' }] }],
        relations: [{ id: 'r1', from: { table: 'ui_stock', column: 'wh_id' }, to: { table: 'ui_wh', column: 'id' } }] } }), 201);
      // An order and its lines without the relation yet: the Behaviour tab makes the lines, adds the relation and a total.
      ok(await api('POST', '/resources', { kind: 'datamodel', code: 'DM_UiDocs', name: 'UI documents', projectId: p.id, content: { tables: [
        { name: 'ui_doc', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'no', type: 'varchar', length: 20 }, { name: 'total', type: 'decimal', precision: 12, scale: 2 }] },
        { name: 'ui_doc_line', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'ui_doc_id', type: 'int' }, { name: 'amount', type: 'decimal', precision: 12, scale: 2 }] }],
        relations: [] } }), 201);
      // Measurements a prediction model learns from in the Models studio: pressure = 2*temp + 0.5*speed + 10.
      const press = ok(await api('POST', '/resources', { kind: 'datamodel', code: 'DM_UiPress', name: 'UI press', projectId: p.id, content: { tables: [
        { name: 'ui_press', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'temp', type: 'decimal', precision: 8, scale: 2 },
          { name: 'speed', type: 'decimal', precision: 8, scale: 2 }, { name: 'pressure', type: 'decimal', precision: 10, scale: 2 }] }] } }), 201);
      ok(await api('POST', '/resources/' + press.id + '/apply'));
      for (let i = 0; i < 30; i++) {
        const temp = 10 + (i * 7) % 40; const speed = 20 + (i * 13) % 120;
        ok(await api('POST', '/data/tables/ui_press/rows', { values: { temp, speed, pressure: 2 * temp + 0.5 * speed + 10 } }), 201);
      }
      // A page with tabs, a control shown only on one tab, a search over a table, an upload and a signature pad.
      ok(await api('POST', '/resources', { kind: 'page', code: 'PG_UiBehave', name: 'Behaviour page', projectId: p.id, content: { title: 'Behaviour', width: 900, height: 600, controls: [
        { id: 't1', type: 'tabs', x: 20, y: 20, w: 400, h: 40, bind: 'tab', options: 'General, Details' },
        { id: 'l1', type: 'label', x: 20, y: 80, w: 300, h: 28, text: 'Only on Details', visibleIf: "tab == 'Details'" },
        { id: 's1', type: 'search', x: 20, y: 120, w: 280, h: 58, label: 'Find', bind: 'find', change: { assign: { searched: "concat('q=', value)" } } },
        { id: 'g1', type: 'table', x: 20, y: 190, w: 600, h: 240, source: 'table', table: 'ui_press', columns: 'temp, speed', searchVar: 'find', searchFields: 'temp', pageSize: 50 },
        { id: 'u1', type: 'upload', x: 640, y: 20, w: 240, h: 90, label: 'Photo', bind: 'photo', accept: 'image/*' },
        { id: 'p1', type: 'signature', x: 640, y: 130, w: 240, h: 200, label: 'Sign', bind: 'sign' }] } }), 201);
      // A reusable component placed twice on a page, the second time with the variable prefix ship.
      ok(await api('POST', '/resources', { kind: 'component', code: 'C_UiAddr', name: 'Address block', projectId: p.id, content: { title: 'Address', width: 300, height: 140, controls: [
        { id: 'st', type: 'text', x: 10, y: 10, w: 280, h: 58, label: 'Street', bind: 'street' },
        { id: 'ci', type: 'text', x: 10, y: 74, w: 280, h: 58, label: 'City', bind: 'city' }] } }), 201);
      ok(await api('POST', '/resources', { kind: 'page', code: 'PG_UiComp', name: 'Component page', projectId: p.id, content: { title: 'Components', width: 700, height: 220, controls: [
        { id: 'a1', type: 'component', component: 'C_UiAddr', x: 20, y: 20, w: 300, h: 140 },
        { id: 'a2', type: 'component', component: 'C_UiAddr', bind: 'ship', x: 360, y: 20, w: 300, h: 140 }] } }), 201);
      // A report the Report Schedules page runs on a schedule (Excel file in Documents).
      ok(await api('POST', '/resources', { kind: 'report', code: 'RPT_UiPress', name: 'UI press report', projectId: p.id, content: { title: 'UI press report',
        source: { table: 'ui_press', fields: ['temp', 'speed', 'pressure'], filters: [], groupBy: [], aggregates: [], orderBy: 'temp', desc: false, limit: 1000 },
        columns: [], totals: ['pressure'], pivot: { rows: 'temp', cols: '', value: 'pressure', fn: 'avg', totals: true } } }), 201);
      ok(await api('POST', '/projects/' + p.id + '/deploy'));
      // A module in the module store folder (config paths.packages): the window installs it from the Module Store.
      const store = path.join(SERVER_ROOT, 'data', 'ide-test', 'packages');
      fs.mkdirSync(store, { recursive: true });
      fs.readdirSync(store).forEach((f) => fs.unlinkSync(path.join(store, f)));
      const manifest = { name: 'StoreDemo', version: '1.0.0', description: 'Module store demo', category: 'Demo', summary: 'A demo module from the module store', author: 'Eagle tests',
        project: { code: 'STORE_DEMO', name: 'Store demo', domain: 'common' }, requires: { eagleEngine: '*' }, dependencies: {} };
      const contents = { resources: [{ kind: 'datamodel', code: 'DM_StoreDemo', name: 'Store demo data', domain: 'common', content: { tables: [{ name: 'store_demo', columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'label', type: 'varchar', length: 40 }] }] } }],
        setup: { applyDataModels: true } };
      const { checksum } = require(path.join(SERVER_ROOT, 'src', 'packages', 'manager'));
      fs.writeFileSync(path.join(store, 'StoreDemo-1.0.0.epkg'), JSON.stringify({ format: 'eagle-package', formatVersion: 2, manifest, contents, checksum: checksum(manifest, contents) }));
    });

    const runWindow = async (exe, withScenarios, extraEnv) => {
      const outFile = path.join(os.tmpdir(), 'ide-walk-' + process.pid + '.json');
      const cmd = exe || require('electron');
      const env = Object.assign({}, process.env, { IDE_SMOKE_SERVER: '127.0.0.1:' + API, IDE_SMOKE_USER: ADMIN.username, IDE_SMOKE_PASS: ADMIN.password });
      if (withScenarios) {
        env.IDE_SMOKE_SCRIPT = path.join(__dirname, withScenarios === true ? 'ui-scenarios.js' : withScenarios);
        if (TEST_DB_PORT !== 3317) { // the scenarios connect to the test MySQL as an external database
          const copy = path.join(os.tmpdir(), 'ide-scenarios-' + process.pid + '.js');
          fs.writeFileSync(copy, fs.readFileSync(env.IDE_SMOKE_SCRIPT, 'utf8').replace(/3317/g, String(TEST_DB_PORT)));
          env.IDE_SMOKE_SCRIPT = copy;
        }
      }
      delete env.ELECTRON_RUN_AS_NODE; delete env.IDE_SMOKE_LOOKS;
      Object.assign(env, extraEnv || {});
      await new Promise((resolve) => { const c = spawn(cmd, (exe ? [] : [ROOT]).concat(['--smoke-test=' + outFile]), { cwd: ROOT, env, stdio: 'ignore', windowsHide: true }); c.on('exit', resolve); });
      const r = JSON.parse(fs.readFileSync(outFile, 'utf8')); fs.unlinkSync(outFile);
      if (r.scenarios) r.scenarios.results.forEach((s) => console.log('        ' + (s.ok ? 'ok   ' : 'FAIL ') + s.name + (s.ok ? (s.detail ? ' (' + s.detail + ')' : '') : ': ' + s.error + '\n             screen: ' + String(s.screen).replace(/\s+/g, ' ').slice(0, 240))));
      if (!r.ok) throw new Error(JSON.stringify({ error: r.error, errors: r.walk && r.walk.errors, pageErrors: r.pageErrors, failedScenarios: r.scenarios && r.scenarios.failed }, null, 1).slice(0, 3000));
      assert.ok(r.walk.studios.length >= 20, 'rail entries: ' + r.walk.studios.length);
      // Administer is one rail entry; its sections (Organization, Applications, Eagle Engine, Compliance) are all opened.
      assert.ok((r.walk.sub || []).filter((x) => /^Administer \/ /.test(x)).length >= 15, 'Administer sections: ' + (r.walk.sub || []).join(', '));
      console.log('        ' + r.walk.studios.length + ' rail entries (Develop, Operate, Administer, Publish), ' + (r.walk.sub || []).length + ' tabs and sections, ' + r.walk.tabs.length + ' items opened');
      return r;
    };

    await test('IDE window: opens every studio, administration page and item, then types, clicks, drags and debugs in them', async () => {
      await runWindow(null, true);
    });

    // The IDE shell: a message and an approval task wait for the administrator; the AI assistant is answered by a fake
    // local model (OpenAI-compatible, like llama.cpp's server) that reports what it was sent.
    await test('IDE shell: notification centre, AI assistant on the open design, new palette commands, tabs reopened', async () => {
      const http = require('http');
      const fake = http.createServer((req, res) => {
        let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
          const b = JSON.parse(body || '{}'); const msgs = b.messages || [];
          const sys = (msgs[0] && msgs[0].role === 'system' ? msgs[0].content : '') || '';
          const last = msgs[msgs.length - 1] || {};
          const tab = (sys.match(/tab "([^"]+)"/) || [])[1] || '?';
          const design = /The design open in that tab \(JSON\)/.test(sys) ? ((sys.match(/"code":"([^"]+)"/) || [])[1] || 'yes') : 'none';
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ model: 'local-test', choices: [{ index: 0, message: { role: 'assistant', content: 'pong: ' + last.content + ' | tab: ' + tab + ' | design: ' + design + ' | history: ' + msgs.filter((m) => m.role !== 'system').length + ' | kb: ' + (msgs.some((m) => m.role === 'system' && /local knowledge base/.test(m.content)) ? 'yes' : 'no') } }] }));
        });
      });
      await new Promise((r) => fake.listen(0, '127.0.0.1', r));
      try {
        ok(await api('PUT', '/settings', { ai: { enabled: true, endpoint: 'http://127.0.0.1:' + fake.address().port, model: 'local-test', timeoutMs: 10000, maxTokens: 200, temperature: 0.2 } }));
        ok(await api('POST', '/messages/read-all'));
        ok(await api('POST', '/messages', { to: 'admin', title: 'UiShell note', body: 'the body of the note' }), 201);
        ok(await api('POST', '/tasks', { kind: 'approval', title: 'UiShell approval', assignee: 'user:admin' }), 201);
        await runWindow(null, 'shell-scenario.js');
        const done = ok(await api('GET', '/tasks?status=completed&limit=50')).items.find((t) => t.title === 'UiShell approval');
        assert.ok(done && done.decision === 'approved', 'approved from the notification centre: ' + JSON.stringify(done));
        assert.strictEqual(ok(await api('GET', '/messages/counts')).unread, 0, 'all read');
      } finally {
        await api('PUT', '/settings', { ai: { enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2 } });
        fake.close();
      }
    });

    // LOOK_SHOTS=<folder>: also screenshots of a few pages in every theme and layout (visual review).
    await test('appearance: color themes, density, text size, side panels, left rail, corners and tabs change the whole IDE at once', async () => {
      await runWindow(null, 'appearance-scenario.js', process.env.LOOK_SHOTS ? { IDE_SMOKE_LOOKS: process.env.LOOK_SHOTS } : null);
    });

    await test('changes made in the window reached Eagle Engine', async () => {
      const scripts = ok(await api('GET', '/scripts')).items;
      assert.ok(scripts.some((s) => s.code === 'BS_UiNew'), 'script created from the New dialog');
      // Built with blocks in the window: the blocks are stored with the script, and Eagle Engine runs them.
      const uiNew = ok(await api('GET', '/scripts/' + scripts.find((s) => s.code === 'BS_UiNew').id));
      const blocks = (await bundleUnits()).parseSource(uiNew.source);
      assert.ok(blocks && uiNew.version === 2, 'blocks saved: ' + uiNew.source.slice(0, 200));
      assert.deepStrictEqual(blocks.steps.map((s) => s.t), ['log', 'log', 'set', 'return']);
      assert.deepStrictEqual([blocks.steps[0].v, blocks.steps[2].name, blocks.steps[2].v], [{ k: 'text', v: 'built with blocks' }, 'answer', { k: 'num', v: 42 }]);
      const ran = await runExec('script', 'BS_UiNew', { x: 1 });
      assert.strictEqual(ran.status, 'completed', ran.error); assert.deepStrictEqual(ran.output, { ok: true });
      const sum = scripts.find((s) => s.code === 'BS_UiSum');
      const full = ok(await api('GET', '/scripts/' + sum.id));
      assert.strictEqual(full.version, 2); assert.ok(/edited in the IDE/.test(full.source), 'edited source saved');
      const sheet = ok(await api('GET', '/resources?kind=spreadsheet')).items.find((x) => x.code === 'SHEET_Ui');
      const sc = ok(await api('GET', '/resources/' + sheet.id)).content;
      assert.strictEqual(sc.cells.A3, '=SUM(A1:A2)*10');
      const wf = ok(await api('GET', '/workflows')).items.find((x) => x.code === 'WF_UiFlow');
      const wd = ok(await api('GET', '/workflows/' + wf.id));
      assert.strictEqual(wd.version, 2); assert.strictEqual(wd.definition.flows.length, 2);
      assert.ok(wd.definition.flows.some((f) => f.from === 'calc' && f.to === 'end'), 'redrawn flow saved');
      assert.ok(wd.definition.nodes.find((n) => n.id === 'calc').x > 220, 'dragged step saved at its new position');
      const rows = ok(await api('GET', '/data/tables/customer/rows')).items;
      assert.ok(rows.some((x) => x.name === 'UiCustomer'), 'row added in the data browser');
      const execs = ok(await api('GET', '/executions?limit=50')).items;
      assert.ok(execs.some((e) => e.targetCode === 'BA_UiHello' && e.status === 'completed' && e.input.name === 'Ada'), 'form submit ran the activity');
      // The view designed in the window: a join found from the relation and a total; applied, it answers with the sums.
      const dm = ok(await api('GET', '/resources?kind=datamodel')).items.find((x) => x.code === 'DM_UiStock');
      const view = ok(await api('GET', '/resources/' + dm.id)).content.views[0];
      assert.deepStrictEqual(view.joins[0].on, [{ left: 'ui_wh.id', right: 'ui_stock.wh_id' }], JSON.stringify(view));
      assert.ok(view.columns.some((c) => c.fn === 'sum' && c.source === 'ui_stock.qty') && (view.key || [])[0] === 'id', JSON.stringify(view));
      ok(await api('POST', '/resources/' + dm.id + '/apply'));
      const wh = ok(await api('POST', '/data/tables/ui_wh/rows', { values: { name: 'Main' } }), 201).insertId;
      for (const q of [3, 4]) ok(await api('POST', '/data/tables/ui_stock/rows', { values: { wh_id: wh, qty: q } }), 201);
      // The check typed in the Behaviour tab is enforced by Eagle Engine once applied.
      const stockT = ok(await api('GET', '/resources/' + dm.id)).content.tables.find((x) => x.name === 'ui_stock');
      assert.deepStrictEqual(stockT.checks, [{ expr: 'qty > 0', message: 'Quantity must be positive' }], JSON.stringify(stockT));
      const zero = await api('POST', '/data/tables/ui_stock/rows', { values: { wh_id: wh, qty: 0 } });
      assert.strictEqual(zero.status, 400); assert.ok(/Quantity must be positive/.test(JSON.stringify(zero.body)), JSON.stringify(zero.body));
      const tot = ok(await api('GET', '/data/tables/' + view.name + '/rows')).items;
      const sumCol = view.columns.find((c) => c.fn === 'sum').name;
      assert.strictEqual(Number(tot[0][sumCol]), 7, JSON.stringify(tot));
      // Lines and a total made in the Behaviour tab: applied, saving a document with its lines keeps the total.
      const dd = ok(await api('GET', '/resources?kind=datamodel')).items.find((x) => x.code === 'DM_UiDocs');
      const ddc = ok(await api('GET', '/resources/' + dd.id)).content;
      assert.deepStrictEqual(ddc.tables.find((x) => x.name === 'ui_doc_line').childOf, { table: 'ui_doc', column: 'ui_doc_id', label: 'Lines' }, JSON.stringify(ddc));
      assert.deepStrictEqual(ddc.tables.find((x) => x.name === 'ui_doc').columns.find((c) => c.name === 'total').rollup, { table: 'ui_doc_line', fn: 'sum', column: 'amount' }, JSON.stringify(ddc));
      assert.strictEqual(ddc.tables.find((x) => x.name === 'ui_doc').print.note, 'Thank you for order {no}', JSON.stringify(ddc));
      assert.ok(ddc.relations.some((r) => r.from.table === 'ui_doc_line' && r.from.column === 'ui_doc_id' && r.to.table === 'ui_doc' && r.to.column === 'id'), JSON.stringify(ddc.relations));
      ok(await api('POST', '/resources/' + dd.id + '/apply'));
      assert.deepStrictEqual(ddc.tables.find((x) => x.name === 'ui_doc').columns.find((c) => c.name === 'no').sequence, { prefix: 'UI-', pad: 5 }, JSON.stringify(ddc));
      const docSaved = ok(await api('POST', '/data/tables/ui_doc/document', { values: {}, lines: { ui_doc_line: { insert: [{ amount: 2.5 }, { amount: 4 }] } } }), 201);
      const docRow = ok(await api('GET', '/data/tables/ui_doc/rows')).items.find((x) => x.no === 'UI-00001');
      assert.strictEqual(Number(docRow.total), 6.5, JSON.stringify([docSaved, docRow]));
      // The decision table made in the window: rule 1 edited, saved as version 2, evaluated by Eagle Engine.
      const dtRow = ok(await api('GET', '/resources?kind=decision')).items.find((x) => x.code === 'DT_UiDisc');
      const dt = ok(await api('GET', '/resources/' + dtRow.id));
      assert.strictEqual(dt.version, 2); assert.strictEqual(dt.content.rules[0].inputEntries[0], '>= 500', JSON.stringify(dt.content));
      assert.deepStrictEqual(ok(await api('POST', '/decisions/DT_UiDisc/evaluate', { context: { amount: 600 } })).result, { result: 'high' });
      // The plugin made in the window serves its handler; the activity made from it runs it.
      assert.ok(ok(await api('GET', '/handlers')).items.some((h) => h.name === 'uihello.hello' && h.plugin === 'PLG_UiHello'));
      const helloAct = ok(await api('GET', '/activities')).items.find((a) => a.code === 'BA_uihello_hello');
      assert.ok(helloAct && helloAct.handler === 'uihello.hello', JSON.stringify(helloAct));
      // The external database connected in the window, limited to its parts table.
      const src = ok(await api('GET', '/datasources')).items.find((x) => x.code === 'uilegacy');
      assert.ok(src && src.tables.join() === 'parts' && src.hasPassword, JSON.stringify(src));
      assert.strictEqual(ok(await api('POST', '/data/query', { table: 'ext:uilegacy.parts', aggregates: [{ fn: 'sum', column: 'qty', as: 'q' }] })).items[0].q * 1, 59);
      // The row access given in the window.
      const clerk = ok(await api('GET', '/users')).items.find((u) => u.username === 'ui_clerk');
      const ra = ok(await api('GET', '/users/' + clerk.id + '/row-access')).items;
      assert.ok(ra.length === 1 && ra[0].column === 'customer_id' && ok(await api('GET', '/data/tables/customer/rows')).items.some((c) => String(c.id) === ra[0].value), JSON.stringify(ra));
      // The 3D scene made in the window: a floor and a box bound to a count of customer, with a threshold.
      const scRow = ok(await api('GET', '/resources?kind=scene')).items.find((x) => x.code === 'SC_UiPlant');
      const scene = ok(await api('GET', '/resources/' + scRow.id));
      assert.strictEqual(scene.version, 2);
      const box = scene.content.objects.find((o) => o.type === 'box');
      assert.deepStrictEqual([scene.content.objects.length, box.name, box.bind.table, box.bind.agg, box.bind.column, box.bind.unit, box.thresholds.length], [2, 'Stock bin', 'customer', 'count', 'name', 'rows', 1], JSON.stringify(scene.content));
      // The CPS program made in the window: an alarm and a cooling loop, activated and running on the simulator.
      const cpsRow = ok(await api('GET', '/resources?kind=cpsconfig')).items.find((x) => x.code === 'CPS_UiLine');
      const cps = ok(await api('GET', '/resources/' + cpsRow.id)).content;
      assert.deepStrictEqual([cps.alarms[0].name, cps.alarms[0].channel, cps.alarms[0].levels[0].value, cps.controls[0].name, cps.controls[0].mode, cps.controls[0].input, cps.controls[0].output, cps.controls[0].setpoint, cps.controls[0].onValue],
        ['Line temperature', 'SIM-01/TEMP', 70, 'Cooling valve', 'above', 'SIM-01/TEMP', 'SIM-01/VALVE', 60, 80], JSON.stringify(cps));
      const cpsLive = ok(await api('GET', '/cps/programs'));
      const loop = cpsLive.programs.find((p) => p.code === 'CPS_UiLine').controls[0];
      assert.ok(['auto', 'starting'].indexOf(loop.state) >= 0 && cpsLive.items.find((x) => x.code === 'CPS_UiLine').active, JSON.stringify(loop));
      ok(await api('POST', '/cps/programs/CPS_UiLine/deactivate', {}));
      // The prediction model made in the Models studio: trained on ui_press, deployed, and answering.
      const model = ok(await api('GET', '/models/M_UiPress'));
      assert.deepStrictEqual([model.algorithm, model.spec.table, model.spec.features, model.spec.target, model.deployedVersion], ['linear', 'ui_press', ['temp', 'speed'], 'pressure', 1], JSON.stringify(model));
      assert.ok(model.versions[0].status === 'trained' && model.versions[0].metrics.r2 > 0.999, JSON.stringify(model.versions[0]));
      const pred = ok(await api('POST', '/models/M_UiPress/predict', { row: { temp: 20, speed: 100 } }));
      assert.ok(Math.abs(pred.prediction - 100) < 0.5, JSON.stringify(pred));
      // The page built from a template in the designer: themed, responsive, edited and saved.
      const pgRow = ok(await api('GET', '/resources?kind=page')).items.find((x) => x.code === 'PG_UiModern');
      assert.ok(pgRow, 'page created in the window');
      const pg = ok(await api('GET', '/resources/' + pgRow.id));
      const kpis = pg.content.controls.filter((c) => c.type === 'kpi');
      assert.deepStrictEqual([pg.version, pg.content.theme, pg.content.responsive, pg.content.controls.length, kpis.length, pg.content.controls.filter((c) => c.type === 'hero').length], [2, 'midnight', true, 8, 4, 1], JSON.stringify(pg.content).slice(0, 400));
      assert.ok(kpis.every((k) => k.shadow === 'glow'), 'the shadow set for all four selected KPI cards: ' + JSON.stringify(kpis.map((k) => k.shadow)));
      // The package built in the window carries the setup typed there (format 2).
      const built = ok(await api('GET', '/packages')).items.find((x) => x.name === 'uitests');
      const builtFull = ok(await api('GET', '/packages/' + built.id + '/export'));
      assert.deepStrictEqual(builtFull.contents.setup.permissions, [{ code: 'uitests.view', description: 'See the UI tests' }], JSON.stringify(builtFull.contents.setup));
      assert.deepStrictEqual(builtFull.contents.setup.roles, [{ code: 'ui_viewer', name: 'UI viewer', permissions: ['uitests.view', 'executions.view'] }]);
      // The module installed from the Module Store in the window, with its data model applied.
      const demo = ok(await api('GET', '/packages?status=installed')).items.find((x) => x.name === 'StoreDemo');
      assert.ok(demo && demo.version === '1.0.0', 'StoreDemo installed from the module store');
      const erpMods = ok(await api('GET', '/packages?status=installed')).items.filter((x) => /^ERP_/.test(x.name)).map((x) => x.name).sort();
      assert.deepStrictEqual(erpMods, ['ERP_Accounts', 'ERP_Base', 'ERP_Selling', 'ERP_Stock'], 'standard ERP modules installed from the window');
      assert.ok(ok(await api('GET', '/data/tables/store_demo')).columns.some((c) => c.name === 'label'), 'its data model applied');
    });

    // License role and number of users (QR code license of Eagle Engine, re-read by the server within 5 s).
    const switchLicense = async (role) => { testLicense(role); await sleep(6000); };
    await test('Beginner license: the IDE locks the medium and advanced studios; Eagle Engine refuses their changes', async () => {
      await switchLicense('beginner');
      const lic = ok(await api('GET', '/license'));
      assert.strictEqual(lic.license.role, 'beginner');
      const denied = await api('POST', '/scripts', { code: 'BS_Locked', name: 'x', source: 'return 1;' });
      assert.strictEqual(denied.status, 403); assert.ok(/license role/.test(denied.body.error), denied.body.error);
      await runWindow(null, 'license-scenario.js');
    });
    await test('license without a number of users: the IDE accepts it and shows only the role', async () => {
      await switchLicense('advanced');
      const { EagleClient } = require(path.join(ROOT, '..', 'shared', 'node', 'eagle-client'));
      const local = new EagleClient({ client: 'ide', host: '127.0.0.1', apiPort: API });
      const l = await local.checkLicense();
      assert.ok(l.usable, l.reason);
      assert.ok(l.license.role === 'advanced' && !('users' in l.license) && !('localOnly' in l.license), JSON.stringify(l.license));
    });

    const exe = path.join(ROOT, 'dist', 'EagleIDE-win32-x64', 'EagleIDE.exe');
    if (fs.existsSync(exe)) {
      await test('packaged EagleIDE.exe: signs in and opens every studio, administration page and item without errors', async () => { await runWindow(exe, false); });
    }
  }
  client.closeWs();
}

// ---------------------------------------------------------------- branded server (Build › Server)
// Made the way the IDE makes it: the IDE's Electron, the server's window (shared/shells/server) and the staged
// Eagle Engine (IDE/build/server, npm run stage). It must start with its own MySQL, show its applications page and stop cleanly.
async function brandedServer() {
  console.log('\nBranded server');
  await test('branded server: the IDE\'s Electron, server window and Eagle Engine; starts its own MySQL, shows its applications page, stops cleanly', async () => {
    const serverBuild = require(path.join(ROOT, '..', 'shared', 'node', 'build', 'server-build'));
    const staged = serverBuild.findServer();
    assert.ok(staged, 'staged Eagle Engine (run npm run stage in IDE)');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-branded-'));
    try {
      const r = await serverBuild.buildServer({ code: 'TESTSRV', name: 'Test Plant', company: 'Eagle Test', version: '1.2.0', ports: { console: 3260, api: 3261, ws: 3262 }, dbPort: 3318, packages: [], out });
      const dir = r.path;
      assert.ok(fs.existsSync(r.exe) && /Test Plant Server\.exe$/.test(r.exe), r.exe);
      ['main.js', 'preload.js', 'splash.html', 'package.json'].forEach((f) => assert.ok(fs.existsSync(path.join(dir, 'resources', 'app', f)), 'app/' + f));
      ['bin/eagle-engine.js', 'runtime/node.exe', 'mysql/bin/mysqld.exe', 'runtime/dist/index.html', 'provision/provision.json'].forEach((f) => assert.ok(fs.existsSync(path.join(dir, 'resources', 'server', f)), 'server/' + f));
      assert.ok(!fs.existsSync(path.join(dir, 'resources', 'server', 'web')), 'no separate engine console (the IDE administers the engine)');
      ['config', 'data', 'logs'].forEach((f) => assert.ok(!fs.existsSync(path.join(dir, 'resources', 'server', f)), 'no live state: ' + f));
      assert.ok(!fs.existsSync(path.join(dir, 'resources', 'app.asar')) && !fs.existsSync(path.join(dir, 'resources', 'shells')), 'not the IDE application');
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'resources', 'app', 'package.json'), 'utf8')).productName, 'Test Plant Server');
      // Start it: provisioning creates its configuration and database, the window shows its applications page (/run/), then it stops.
      const shot = path.join(out, 'console.png');
      const outText = await new Promise((resolve, reject) => {
        const p = spawn(r.exe, ['--smoke-test=' + shot], { cwd: dir, windowsHide: true });
        let text = ''; p.stdout.on('data', (d) => { text += d; }); p.stderr.on('data', () => undefined);
        const t = setTimeout(() => { p.kill(); reject(new Error('no answer in 4 minutes: ' + text)); }, 240000);
        p.on('exit', (code) => { clearTimeout(t); resolve({ code, text }); });
      });
      assert.ok(/SMOKE OK http:\/\/127\.0\.0\.1:3260/.test(outText.text) && outText.code === 0, outText.text);
      assert.ok(fs.statSync(shot).size > 10000, 'window captured');
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'resources', 'server', 'config', 'server.json'), 'utf8'));
      assert.deepStrictEqual([cfg.general.serverName, cfg.general.apiPort, cfg.database.port], ['Test Plant', 3261, 3318], 'identity and ports from provisioning');
      assert.strictEqual(await require(path.join(ROOT, 'lib', 'local-server')).control(path.join(dir, 'resources', 'server'), 'status', 1500), null, 'stopped');
    } finally {
      try { fs.rmdirSync(out, { recursive: true }); } catch (e) { /* MySQL may still hold a file a moment */ }
      // The test server's window profile (%APPDATA%/Eagle Servers/TESTSRV), and the parent folder when nothing else is in it.
      const profiles = path.join(process.env.APPDATA || os.homedir(), 'Eagle Servers');
      try { fs.rmdirSync(path.join(profiles, 'TESTSRV'), { recursive: true }); if (!fs.readdirSync(profiles).length) fs.rmdirSync(profiles); } catch (e) { /* not created */ }
    }
  });
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'web', 'dist', 'index.html')) && !NO_UI) { console.error('Build the IDE first: npm run build'); process.exit(1); }
  const u = await bundleUnits();
  await units(u);
  await modbusProbe();
  await brandedServer();
  console.log('\nPreparing the isolated Eagle Engine (database bizdb_ide)');
  try { await startEngine(); await endToEnd(u); }
  catch (e) { results.push({ name: 'end-to-end setup', ok: false, error: e.message }); console.log('  FAIL  ' + e.message); }
  finally { await stopEngine(); }
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); stopEngine().then(() => process.exit(1)); });
