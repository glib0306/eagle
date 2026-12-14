// Interaction scenarios run inside the Eagle IIMS IDE window by test/run.js (through main.js smoke mode).
// They type, click, drag and debug in the real React UI against the isolated test Eagle Engine, using the
// items test/run.js prepared in project UiTests. The value of this file is one async expression.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const pane = () => Array.from(document.querySelectorAll('.editor-pane')).find((p) => p.style.display !== 'none');
  const waitFor = async (fn, ms, what) => {
    const until = Date.now() + (ms || 15000);
    for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() > until) throw new Error('Timed out: ' + what); await sleep(100); }
  };
  const setValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const key = (el, k, o) => el.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, o || {})));
  const mouse = (el, type, x, y) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: y }));
  const center = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const button = (root, text) => {
    const b = Array.from(root.querySelectorAll('button')).find((x) => x.innerText.trim() === text && !x.disabled);
    if (!b) throw new Error('No enabled button "' + text + '"');
    return b;
  };
  const text = () => (pane() ? pane().innerText : '');
  const open = async (studio, code) => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === studio);
    nav.click();
    const row = await waitFor(() => Array.from(pane().querySelectorAll('tr.clickable')).find((r) => r.innerText.indexOf(code) >= 0), 10000, code + ' in ' + studio);
    row.click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf(code) >= 0), 8000, 'tab ' + code);
    await sleep(800);
  };
  const step = async (name, fn) => {
    const t = Date.now();
    try { const detail = await fn(); results.push({ name, ok: true, ms: Date.now() - t, detail: detail || null }); }
    catch (e) { results.push({ name, ok: false, error: e.message, screen: text().slice(0, 300) }); }
  };

  await step('New dialog creates a Business Script and opens it', async () => {
    button(document.querySelector('.toolbar'), 'New').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
    const kindBtn = Array.from(modal.querySelectorAll('.kind-grid button')).find((b) => b.innerText.trim() === 'Business Script');
    kindBtn.click(); await sleep(200);
    const code = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input');
    setValue(code, 'BS_UiNew');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    const opt = Array.from(proj.options).find((o) => /UiTests/.test(o.text)); if (opt) setValue(proj, opt.value);
    await sleep(100);
    button(modal, 'Create').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('BS_UiNew') >= 0), 10000, 'new script tab');
  });

  await step('Visual logic: a new script opens as blocks; click and drag blocks in, fill them, save', async () => {
    await waitFor(() => pane().querySelector('.logic-block'), 8000, 'blocks of the new script');
    if (pane().querySelector('.code-input')) throw new Error('code is shown without expert mode');
    const startBlocks = pane().querySelectorAll('.logic-block').length;
    // Click a palette block: it goes before the final "Finish with result" and is selected.
    button(pane().querySelector('.logic-palette'), 'Set value').click();
    const added = await waitFor(() => pane().querySelector('.logic-block.sel'), 3000, 'added block selected');
    setValue(added.querySelector('input.logic-name'), 'answer');
    setValue(added.querySelector('.logic-chip.k-num input'), '42');
    // Drag a palette block onto the first drop zone of the flow.
    const dt = new DataTransfer(); dt.setData('text/eagle-logic', 'new:log');
    const zone = pane().querySelector('.logic-canvas .logic-drop');
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await waitFor(() => pane().querySelectorAll('.logic-block').length === startBlocks + 2, 3000, 'dragged block in the flow');
    const first = pane().querySelector('.logic-canvas .logic-block');
    if (!/Write to log/.test(first.innerText)) throw new Error('dragged block is not first: ' + first.innerText.slice(0, 80));
    setValue(first.querySelector('.logic-chip.k-text input'), 'built with blocks');
    await waitFor(() => pane().innerText.indexOf('Unsaved') >= 0, 3000, 'dirty marker');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText) && pane().innerText.indexOf('Unsaved') < 0, 10000, 'saved as v2');
    return pane().querySelectorAll('.logic-block').length + ' blocks';
  });

  // The steps below work on hand-written JavaScript: expert mode shows code.
  localStorage.setItem('ide.expert', '1'); window.dispatchEvent(new Event('ide-expert'));

  await step('Script editor: type, save a new version', async () => {
    await open('Business Script', 'BS_UiSum');
    const ta = pane().querySelector('.code-input');
    setValue(ta, ta.value + '// edited in the IDE\n');
    await waitFor(() => pane().innerText.indexOf('Unsaved') >= 0, 3000, 'dirty marker');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText) && pane().innerText.indexOf('Unsaved') < 0, 10000, 'saved as v2');
  });

  await step('Script debugger: breakpoint, pause, variables, step, continue to the result', async () => {
    button(pane().querySelector('.script-bottom .tabs'), 'Test Input').click(); await sleep(200);
    // The input is a form; expert mode also offers it as JSON.
    button(pane().querySelector('.script-bottom .vf'), 'JSON').click(); await sleep(150);
    setValue(await waitFor(() => pane().querySelector('.script-bottom .vf textarea'), 3000, 'input as JSON (expert)'), '{ "items": [1, 2, 3] }');
    pane().querySelectorAll('.gutter .ln')[2].click(); // breakpoint on line 3
    await waitFor(() => pane().querySelector('.gutter .ln.bp'), 3000, 'breakpoint mark');
    button(pane().querySelector('.designer-head'), 'Debug').click();
    await waitFor(() => { const c = pane().querySelector('.gutter .ln.cur'); return c && c.innerText.trim() === '3'; }, 15000, 'paused on line 3');
    const vars1 = pane().querySelector('.var-panel').innerText;
    if (!/total/.test(vars1) || !/x/.test(vars1)) throw new Error('variables not shown: ' + vars1.slice(0, 200));
    // Stepping in the loop body pauses again on line 3 for the next item: the variables must advance.
    button(pane().querySelector('.designer-head'), 'Step').click();
    await waitFor(() => { const c = pane().querySelector('.gutter .ln.cur'); return c && pane().querySelector('.var-panel').innerText !== vars1; }, 5000, 'variables advanced after a step');
    const after = pane().querySelector('.gutter .ln.cur').innerText.trim() + ', variables: ' + pane().querySelector('.var-panel').innerText.replace(/\s+/g, ' ').slice(0, 80);
    for (let i = 0; i < 6 && pane().querySelector('.gutter .ln.cur'); i++) { button(pane().querySelector('.designer-head'), 'Continue').click(); await sleep(400); }
    try { await waitFor(() => !pane().querySelector('.gutter .ln.cur') && /total[\s\S]*6/.test(pane().querySelector('.var-panel').innerText), 8000, 'result total 6'); }
    catch (e) { throw new Error(e.message + ' | panel: ' + pane().querySelector('.var-panel').innerText.replace(/\s+/g, ' ').slice(0, 300) + ' | console: ' + pane().querySelector('.script-bottom').innerText.replace(/\s+/g, ' ').slice(0, 400)); }
    return 'stepped to line ' + after;
  });

  await step('Script run on Eagle Engine shows the server result', async () => {
    button(pane().querySelector('.designer-head'), 'Run').click();
    await waitFor(() => /execution #\d+/.test(text()) && /"total": 6/.test(text()), 20000, 'server result');
  });

  await step('Spreadsheet: enter a formula in a cell, see the value, save', async () => {
    await open('Spreadsheet', 'SHEET_Ui');
    const td = pane().querySelectorAll('.sheet tbody tr')[2].querySelectorAll('td')[0]; // A3
    mouse(td, 'mousedown', 0, 0);
    const grid = pane().querySelector('.sheet-layout');
    key(grid, 'Enter'); await sleep(150);
    const input = await waitFor(() => pane().querySelector('.cell-input'), 3000, 'cell editor');
    setValue(input, '=SUM(A1:A2)*10'); await sleep(50);
    key(input, 'Enter');
    await waitFor(() => pane().querySelectorAll('.sheet tbody tr')[2].querySelectorAll('td')[0].innerText.trim() === '50', 3000, 'A3 = 50');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'spreadsheet saved');
  });

  await step('Workflow designer: select, delete and undo a step; reconnect a flow; drag a step', async () => {
    await open('Workflow', 'WF_UiFlow');
    const svg = pane().querySelector('svg.wf-canvas');
    const nodes = () => pane().querySelectorAll('g.wf-node').length;
    const flows = () => pane().querySelectorAll('g.wf-flow').length;
    const n0 = nodes(); const f0 = flows();
    const calc = Array.from(pane().querySelectorAll('g.wf-node')).find((g) => g.textContent.indexOf('Double') >= 0);
    const c = center(calc.querySelector('.shape'));
    mouse(calc.querySelector('.shape'), 'mousedown', c.x, c.y); mouse(svg, 'mouseup', c.x, c.y);
    await waitFor(() => pane().querySelector('g.wf-node.sel'), 3000, 'step selected');
    key(document.body, 'Delete');
    await waitFor(() => nodes() === n0 - 1 && flows() < f0, 3000, 'step deleted');
    key(document.body, 'z', { ctrlKey: true });
    await waitFor(() => nodes() === n0 && flows() === f0, 3000, 'undo restored');
    // delete the flow into the end step, then draw it again from the port
    const endNode = Array.from(pane().querySelectorAll('g.wf-node')).find((g) => g.textContent.indexOf('End') >= 0);
    const lastFlow = Array.from(pane().querySelectorAll('g.wf-flow')).pop();
    mouse(lastFlow.querySelector('.hit'), 'mousedown', 0, 0); await sleep(100);
    key(document.body, 'Delete');
    await waitFor(() => flows() === f0 - 1, 3000, 'flow deleted');
    const calc2 = Array.from(pane().querySelectorAll('g.wf-node')).find((g) => g.textContent.indexOf('Double') >= 0);
    const port = calc2.querySelector('.port'); const pc = center(port); const ec = center(endNode.querySelector('.shape'));
    mouse(port, 'mousedown', pc.x, pc.y); mouse(svg, 'mousemove', ec.x, ec.y);
    mouse(Array.from(pane().querySelectorAll('g.wf-node')).find((g) => g.textContent.indexOf('End') >= 0).querySelector('.shape'), 'mouseup', ec.x, ec.y);
    await waitFor(() => flows() === f0, 3000, 'flow reconnected');
    // drag the calc step 100 px to the right
    const g = Array.from(pane().querySelectorAll('g.wf-node')).find((x) => x.textContent.indexOf('Double') >= 0);
    const before = g.getAttribute('transform'); const s = center(g.querySelector('.shape'));
    mouse(g.querySelector('.shape'), 'mousedown', s.x, s.y); mouse(svg, 'mousemove', s.x + 100, s.y); mouse(svg, 'mouseup', s.x + 100, s.y);
    await waitFor(() => Array.from(pane().querySelectorAll('g.wf-node')).find((x) => x.textContent.indexOf('Double') >= 0).getAttribute('transform') !== before, 3000, 'step moved');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'workflow saved as v2');
  });

  await step('Workflow designer: simulate locally and run on the server with the path highlighted', async () => {
    button(pane().querySelector('.designer-head'), 'Simulate').click();
    await waitFor(() => /Double/.test(pane().querySelector('.wf-bottom').innerText) && /vars/.test(pane().querySelector('.wf-bottom').innerText), 5000, 'simulation output');
    button(pane().querySelector('.designer-head'), 'Run').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node.visited').length >= 3, 20000, 'server path highlighted');
  });

  await step('Form preview: fill a field, submit, the activity result appears', async () => {
    await open('Business Interface', 'FORM_UiHello');
    button(pane().querySelector('.tabs'), 'Preview (live)').click();
    const input = await waitFor(() => pane().querySelector('.ui-canvas.run input'), 5000, 'form input');
    setValue(input, 'Ada');
    button(pane().querySelector('.ui-canvas.run'), 'Say hello').click();
    await waitFor(() => /Hello Ada/.test(pane().querySelector('.ui-vars pre').textContent), 20000, 'result Hello Ada');
  });

  await step('Page designer: template, drag and undo, multi-select styling, phone reflow, save', async () => {
    button(document.querySelector('.toolbar'), 'New').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
    Array.from(modal.querySelectorAll('.kind-grid button')).find((b) => b.innerText.trim() === 'UI Page').click(); await sleep(200);
    setValue(Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input'), 'PG_UiModern');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    const opt = Array.from(proj.options).find((o) => /UiTests/.test(o.text)); if (opt) setValue(proj, opt.value);
    await sleep(100); button(modal, 'Create').click();
    (await waitFor(() => pane() && pane().querySelector('.tpl-card[data-template="dashboard"]'), 10000, 'template gallery')).click();
    await waitFor(() => pane().querySelectorAll('.ui-ctl.t-kpi').length === 4 && pane().querySelector('.ui-ctl.t-hero'), 3000, 'dashboard template applied');
    if (!pane().querySelector('.ui-canvas.themed')) throw new Error('theme not applied on the canvas');
    // Drag the first KPI card, then undo the move.
    const kpi = () => pane().querySelectorAll('.ui-ctl.t-kpi')[0];
    const wrap = pane().querySelector('.ui-canvas-wrap');
    const p = center(kpi()); const left0 = kpi().style.left;
    mouse(kpi(), 'mousedown', p.x, p.y); mouse(wrap, 'mousemove', p.x + 30, p.y); mouse(wrap, 'mousemove', p.x + 57, p.y + 3); mouse(wrap, 'mouseup', p.x + 57, p.y + 3);
    await waitFor(() => kpi().style.left !== left0, 2000, 'KPI moved');
    key(document.body, 'z', { ctrlKey: true });
    await waitFor(() => kpi().style.left === left0, 2000, 'move undone');
    // The form's own size: drag its corner handle 100 px right and 60 px down (10 px steps), then undo.
    const page = () => pane().querySelector('.ui-canvas-wrap > .ui-canvas');
    const w0 = parseInt(page().style.width, 10); const h0 = parseInt(page().style.height, 10);
    const hc = center(page().querySelector('.page-handle.se'));
    mouse(page().querySelector('.page-handle.se'), 'mousedown', hc.x, hc.y); mouse(wrap, 'mousemove', hc.x + 50, hc.y + 30); mouse(wrap, 'mousemove', hc.x + 103, hc.y + 58); mouse(wrap, 'mouseup', hc.x + 103, hc.y + 58);
    await waitFor(() => parseInt(page().style.width, 10) === w0 + 100 && parseInt(page().style.height, 10) === h0 + 60, 2000, 'form resized by its corner handle (' + w0 + '×' + h0 + ' → ' + page().style.width + '×' + page().style.height + ')');
    const he = center(page().querySelector('.page-handle.s'));
    mouse(page().querySelector('.page-handle.s'), 'mousedown', he.x, he.y); mouse(wrap, 'mousemove', he.x + 80, he.y - 40); mouse(wrap, 'mouseup', he.x + 80, he.y - 40);
    await waitFor(() => parseInt(page().style.width, 10) === w0 + 100 && parseInt(page().style.height, 10) === h0 + 20, 2000, 'bottom handle changes only the height');
    key(document.body, 'z', { ctrlKey: true }); key(document.body, 'z', { ctrlKey: true });
    await waitFor(() => parseInt(page().style.width, 10) === w0 && parseInt(page().style.height, 10) === h0, 2000, 'form size undone');
    // Select all four KPI cards (Ctrl+click) and give them the accent glow at once.
    const all = pane().querySelectorAll('.ui-ctl.t-kpi');
    for (let i = 0; i < all.length; i++) { const c = center(all[i]); all[i].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ctrlKey: i > 0, clientX: c.x, clientY: c.y })); mouse(wrap, 'mouseup', c.x, c.y); await sleep(120); }
    await waitFor(() => /4 controls selected/.test(pane().querySelector('.props-panel').innerText), 2000, '4 selected');
    const shadowSel = Array.from(pane().querySelectorAll('.props-panel .prop-row, .props-panel label, .props-panel div')).map((r) => r.querySelector && r.querySelector('select')).find((s) => s && Array.from(s.options).some((o) => o.value === 'glow'));
    setValue(shadowSel, 'glow');
    await waitFor(() => Array.from(pane().querySelectorAll('.ui-ctl.t-kpi')).every((el) => /box-shadow/.test(el.getAttribute('style'))), 2000, 'glow on all four');
    // Phone: the page reflows into the 390 px frame with nothing sticking out.
    pane().querySelector('.dev-btn[title^="Phone"]').click();
    const flow = await waitFor(() => pane().querySelector('.ui-canvas.flow.design'), 3000, 'reflowed phone view');
    const fr = flow.getBoundingClientRect();
    const over = Array.from(flow.querySelectorAll('.ui-ctl')).filter((el) => el.getBoundingClientRect().right > fr.right + 1);
    if (over.length) throw new Error(over.length + ' controls wider than the phone');
    const tops = new Set(Array.from(flow.querySelectorAll('.ui-ctl.t-kpi')).map((el) => Math.round(el.getBoundingClientRect().top)));
    if (tops.size < 2) throw new Error('KPI cards did not wrap on the phone');
    button(pane().querySelector('.tabs'), 'Preview (live)').click();
    await waitFor(() => pane().querySelector('.ui-canvas.run.flow'), 5000, 'live preview reflowed');
    button(pane().querySelector('.tabs'), 'Design').click();
    pane().querySelector('.dev-btn[title^="Desktop"]').click();
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText) && pane().innerText.indexOf('Unsaved') < 0, 10000, 'saved as v2');
    return 'KPI rows on the phone: ' + tops.size;
  });

  await step('Activity test tab: the input is a form of the declared arguments (no JSON), and it runs on the server', async () => {
    await open('Business Activity', 'BA_UiHello');
    button(pane().querySelector('.tabs'), 'Test').click(); await sleep(200);
    if (pane().querySelector('.jsonbox textarea')) throw new Error('JSON is shown without expert mode');
    const row = await waitFor(() => Array.from(pane().querySelectorAll('.vf-row')).find((r) => { const n = r.querySelector('.vf-name'); return n && n.innerText.trim().replace(/\s*\*$/, '') === 'name'; }), 5000, 'field "name" of the input form');
    setValue(row.querySelector('input.vf-text'), 'Bob'); await sleep(150);
    button(pane(), 'Run on Eagle Engine').click();
    await waitFor(() => /Hello Bob/.test(text()), 20000, 'Hello Bob');
  });

  await step('Data browser: add a row to a business table', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Database'); nav.click(); await sleep(800);
    button(pane(), 'Browse business data (BizDB app_ tables)').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => /Business Data/.test(t.innerText)), 5000, 'data tab');
    const item = await waitFor(() => Array.from(pane().querySelectorAll('.table-list button')).find((x) => /customer/.test(x.innerText)), 5000, 'customer table');
    item.click();
    await waitFor(() => /ACME/.test(text()), 5000, 'rows loaded');
    button(pane(), 'New row').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 3000, 'row editor');
    const nameField = Array.from(modal.querySelectorAll('.field')).find((f) => /^name/.test(f.querySelector('span').innerText));
    setValue(nameField.querySelector('input'), 'UiCustomer');
    button(modal, 'Save').click();
    await waitFor(() => /UiCustomer/.test(text()), 8000, 'new row listed');
  });

  await step('Data model: design a view with a join and a total, save it, see it in the migration plan', async () => {
    await open('Database', 'DM_UiStock');
    button(pane().querySelector('.tabs'), 'Views (0)').click();
    (await waitFor(() => Array.from(pane().querySelectorAll('button')).find((b) => b.innerText.trim() === 'Add view' && !b.disabled), 5000, 'views tab')).click();
    await waitFor(() => /View view1/.test(text()), 3000, 'view editor');
    const vt = () => pane().querySelector('.views-tab');
    button(vt(), 'Add join').click(); await sleep(150);
    const join = vt().querySelectorAll('table.grid-table')[0].querySelector('tbody tr');
    const on = join.querySelectorAll('td')[3].querySelectorAll('select');
    if (on[0].value !== 'ui_wh.id' || on[1].value !== 'ui_stock.wh_id') throw new Error('join condition from the relation: ' + on[0].value + ' = ' + on[1].value);
    button(vt(), 'Add column').click(); await sleep(100);
    button(vt(), 'Add column').click(); await sleep(100);
    const rows = () => vt().querySelectorAll('table.grid-table')[1].querySelectorAll('tbody tr');
    setValue(rows()[2].querySelectorAll('select')[0], 'sum'); await sleep(100);
    setValue(rows()[2].querySelectorAll('select')[1], 'ui_stock.qty'); await sleep(100);
    setValue(rows()[2].querySelector('input'), 'total_qty'); await sleep(100);
    rows()[0].querySelector('input[type=checkbox]').click(); await sleep(100);
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'model saved as v2');
    button(pane().querySelector('.tabs'), 'Migrations').click(); await sleep(300);
    await waitFor(() => /VIEW `app_view1` AS SELECT .*SUM\(`ui_stock`\.`qty`\) AS `total_qty`/.test(text()), 10000, 'view in the plan');
  });

  await step('Data model behaviour: a check is built from blocks (field, comparison, number), read back in words and saved with the model', async () => {
    button(pane().querySelector('.tabs'), 'Behaviour').click();
    const item = await waitFor(() => Array.from(pane().querySelectorAll('.behaviour-list .list-row')).find((r) => /ui_stock/.test(r.innerText)), 5000, 'table list');
    item.click(); await sleep(150);
    button(pane(), 'Add check').click(); await sleep(150);
    const panel = Array.from(pane().querySelectorAll('.behaviour .panel')).find((p) => /^Checks/.test(p.querySelector('header').innerText.trim()));
    const row = () => panel.querySelectorAll('tbody tr')[0];
    if (row().querySelector('input.xb-src')) throw new Error('an expression box is shown without expert mode');
    button(row(), 'Add condition').click(); await sleep(150);
    setValue(await waitFor(() => row().querySelector('.xb-cmp select.xb-field'), 3000, 'field block'), 'qty'); await sleep(150);
    setValue(row().querySelector('.xb-cmp select.xb-op'), '>'); await sleep(150);
    setValue(row().querySelector('.xb-cmp input.xb-num'), '0'); await sleep(150);
    await waitFor(() => /qty is greater than 0/.test(row().querySelector('.xb-say').innerText), 3000, 'the check in words');
    const msg = Array.from(row().querySelectorAll('td')[1].querySelectorAll('input'))[0];
    setValue(msg, 'Quantity must be positive'); await sleep(150);
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v3/.test(pane().querySelector('.designer-head').innerText), 10000, 'model saved as v3');
  });
  await step('3D scene: create one, add a box, bind it to a table with a threshold, see the live value, save', async () => {
    button(document.querySelector('.toolbar'), 'New').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
    Array.from(modal.querySelectorAll('.kind-grid button')).find((b) => b.innerText.trim() === '3D Scene').click(); await sleep(200);
    setValue(Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input'), 'SC_UiPlant');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    const opt = Array.from(proj.options).find((o) => /UiTests/.test(o.text)); if (opt) setValue(proj, opt.value);
    await sleep(100);
    button(modal, 'Create').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('SC_UiPlant') >= 0), 10000, 'scene tab');
    const st = await waitFor(() => pane().querySelector('.scene-studio canvas') && pane().querySelector('.scene-studio'), 8000, 'scene studio');
    if (st.querySelector('.error-box, .err')) throw new Error('renderer: ' + st.querySelector('.error-box, .err').innerText);
    button(st.querySelector('.toolbar-row'), 'Box').click();
    await waitFor(() => st.querySelectorAll('.side-list .list-item').length === 2 && st.querySelector('.scene-props'), 3000, 'box added and selected');
    const props = () => st.querySelector('.scene-props');
    const fieldIn = (label) => Array.from(props().querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim().indexOf(label) === 0);
    setValue(fieldIn('Name').querySelector('input'), 'Stock bin'); await sleep(100);
    const tableSel = await waitFor(() => { const s = fieldIn('Table').querySelector('select'); return Array.from(s.options).some((o) => o.value === 'customer') && s; }, 8000, 'tables listed');
    setValue(tableSel, 'customer'); await sleep(200);
    setValue(fieldIn('Value').querySelector('select'), 'count'); await sleep(100);
    const colSel = await waitFor(() => { const s = fieldIn('Column').querySelector('select'); return Array.from(s.options).some((o) => o.value === 'name') && s; }, 8000, 'columns of customer');
    setValue(colSel, 'name'); await sleep(100);
    setValue(fieldIn('Unit').querySelector('input'), 'rows'); await sleep(100);
    button(props(), 'Threshold').click(); await sleep(100);
    const now = await waitFor(() => { const n = props().querySelector('.scene-now'); return n && /Now: \d+ rows/.test(n.innerText) && n; }, 10000, 'live value');
    await waitFor(() => Array.from(st.querySelectorAll('.scene-label')).some((l) => /Stock bin: \d+ rows/.test(l.innerText)), 5000, 'label on the box');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'scene saved as v2');
    return now.innerText.replace(/\s+/g, ' ');
  });

  await step('CPS program: an alarm and a control loop on the simulator, check, activate, see the loop live', async () => {
    const realConfirm = window.confirm;
    window.confirm = () => true;
    try {
      button(document.querySelector('.toolbar'), 'New').click();
      const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
      Array.from(modal.querySelectorAll('.kind-grid button')).find((b) => b.innerText.trim() === 'CPS Program').click(); await sleep(200);
      setValue(Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input'), 'CPS_UiLine');
      const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
      const opt = Array.from(proj.options).find((o) => /UiTests/.test(o.text)); if (opt) setValue(proj, opt.value);
      await sleep(100);
      button(modal, 'Create').click();
      await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('CPS_UiLine') >= 0), 10000, 'program tab');
      const ed = await waitFor(() => pane().querySelector('.cps-program'), 8000, 'CPS program editor');
      const fieldIn = (root, label) => Array.from(root.querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim().indexOf(label) === 0);
      const tab = (name) => Array.from(ed.querySelectorAll('.tabs button, .tabs .tab')).find((b) => b.innerText.trim().indexOf(name) === 0).click();
      button(ed, 'Alarm').click();
      const card = await waitFor(() => ed.querySelector('.cps-card'), 3000, 'alarm card');
      setValue(fieldIn(card, 'Name').querySelector('input'), 'Line temperature'); await sleep(50);
      const ch = await waitFor(() => { const s = fieldIn(card, 'Channel').querySelector('select'); return Array.from(s.options).some((o) => o.value === 'SIM-01/TEMP') && s; }, 8000, 'channels listed');
      setValue(ch, 'SIM-01/TEMP'); await sleep(50);
      setValue(card.querySelector('.cps-sub input[type=number]'), '70'); await sleep(50);
      tab('Control loops'); await sleep(200);
      button(ed, 'Loop').click();
      const loop = await waitFor(() => ed.querySelector('.cps-card'), 3000, 'loop card');
      setValue(fieldIn(loop, 'Name').querySelector('input'), 'Cooling valve'); await sleep(50);
      setValue(fieldIn(loop, 'Switch on when').querySelector('select'), 'above'); await sleep(50);
      setValue(fieldIn(loop, 'Input').querySelector('select'), 'SIM-01/TEMP'); await sleep(50);
      setValue(fieldIn(loop, 'Output').querySelector('select'), 'SIM-01/VALVE'); await sleep(50);
      setValue(fieldIn(loop, 'Setpoint').querySelector('input'), '60'); await sleep(50);
      setValue(fieldIn(loop, 'Minimum switch time').querySelector('input'), '2'); await sleep(50);
      const ov = fieldIn(loop, 'On / off / safe').querySelectorAll('input');
      setValue(ov[0], '80'); await sleep(50);
      button(ed.querySelector('.cps-head'), 'Activate').click();
      await waitFor(() => /active v\d/i.test(ed.querySelector('.cps-head').innerText), 15000, 'activated');
      tab('Live'); await sleep(300);
      const row = await waitFor(() => Array.from(ed.querySelectorAll('.cps-live tr')).find((r) => /Cooling valve/.test(r.innerText) && /\bauto\b/i.test(r.innerText)), 15000, 'loop running in auto');
      return ed.querySelector('.cps-head').innerText.replace(/\s+/g, ' ') + ' | ' + row.innerText.replace(/\s+/g, ' ');
    } finally { window.confirm = realConfirm; }
  });

  await step('Models: create a model on a business table, train it on local Python, deploy it, try a prediction', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Models'); nav.click();
    const st = await waitFor(() => pane().querySelector('.models-studio'), 8000, 'models studio');
    await waitFor(() => /Python 3\.\d+/.test(st.querySelector('.models-runtime').innerText), 15000, 'Python found on Eagle Engine');
    button(st, 'New model').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'model dialog');
    const fieldIn = (root, label) => Array.from(root.querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim().indexOf(label) === 0);
    setValue(fieldIn(modal, 'Code').querySelector('input'), 'M_UiPress'); await sleep(50);
    setValue(fieldIn(modal, 'Name').querySelector('input'), 'Press pressure'); await sleep(50);
    const tableSel = await waitFor(() => { const s = fieldIn(modal, 'Learn from table').querySelector('select'); return Array.from(s.options).some((o) => o.value === 'ui_press') && s; }, 8000, 'tables listed');
    setValue(tableSel, 'ui_press');
    const targetSel = await waitFor(() => { const s = fieldIn(modal, 'Target').querySelector('select'); return Array.from(s.options).some((o) => o.value === 'pressure') && s; }, 8000, 'columns of ui_press');
    setValue(targetSel, 'pressure'); await sleep(100);
    for (const f of ['temp', 'speed']) Array.from(modal.querySelectorAll('.model-cols label')).find((l) => new RegExp('^' + f + '\\b').test(l.innerText.trim())).querySelector('input').click();
    await sleep(100);
    button(modal, 'Create').click();
    await waitFor(() => !document.querySelector('.modal') && /M_UiPress/.test(st.querySelector('.model-detail').innerText), 8000, 'model created and shown');
    button(st.querySelector('.model-detail'), 'Train new version').click();
    const row = await waitFor(() => Array.from(st.querySelectorAll('tr.model-version')).find((r) => /v1/.test(r.innerText) && /\btrained\b/i.test(r.innerText) && /R²/.test(r.innerText)), 30000, 'v1 trained with its quality');
    button(row, 'Deploy').click();
    await waitFor(() => st.querySelector('.model-try'), 8000, 'deployed: try panel');
    const tryBox = st.querySelector('.model-try');
    setValue(fieldIn(tryBox, 'temp').querySelector('input'), '20'); await sleep(50);
    setValue(fieldIn(tryBox, 'speed').querySelector('input'), '100'); await sleep(50);
    button(tryBox, 'Predict').click();
    const ans = await waitFor(() => { const a = tryBox.querySelector('.model-answer'); return a && /pressure = (99\.[5-9]|100\.[0-4])/.test(a.innerText) && a; }, 10000, 'prediction shown');
    return row.innerText.replace(/\s+/g, ' ') + ' | ' + ans.innerText.replace(/\s+/g, ' ');
  });

  await step('Package build: the setup section declares a permission and a role', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => /Package/.test(b.textContent.trim())); nav.click(); await sleep(800);
    button(pane(), 'Build from project').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'build dialog');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    setValue(proj, Array.from(proj.options).find((o) => /UiTests/.test(o.text)).value);
    await waitFor(() => /Setup on install/i.test(modal.innerText), 3000, 'setup editor');
    await sleep(1200); // the newest version's setup (none yet) has loaded
    button(modal, 'Add permission').click(); await sleep(100);
    const setupBox = modal.querySelector('.pkg-setup');
    const pin = setupBox.querySelectorAll('table.grid-table')[0].querySelectorAll('input');
    setValue(pin[0], 'uitests.view'); setValue(pin[1], 'See the UI tests'); await sleep(100);
    button(modal, 'Add role').click(); await sleep(100);
    const rin = setupBox.querySelectorAll('table.grid-table')[1].querySelectorAll('input');
    setValue(rin[0], 'ui_viewer'); setValue(rin[1], 'UI viewer'); setValue(rin[2], 'uitests.view, executions.view'); await sleep(100);
    button(modal, 'Build').click();
    await waitFor(() => !document.querySelector('.modal'), 15000, 'package built');
  });
  await step('Operate: one rail entry per job; Administer: one page with a section menu, no repeated pages; Eagle Engine holds the database and folders', async () => {
    const rail = (label) => Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === label);
    const hubTabs = () => Array.from(pane().querySelectorAll('.hub > .tabs button')).map((b) => b.textContent.trim());
    const section = async (label) => {
      if (!pane() || !pane().querySelector('.hub.sectioned')) { rail('Administer').click(); await waitFor(() => pane() && pane().querySelector('.hub.sectioned > .tabs.vertical'), 8000, 'Administer section menu'); }
      const b = Array.from(pane().querySelectorAll('.hub.sectioned > .tabs button')).find((x) => x.textContent.trim() === label);
      if (!b) throw new Error('no Administer section ' + label + ': ' + hubTabs().join('|'));
      b.click(); await waitFor(() => b.classList.contains('on'), 3000, label + ' shown');
    };
    // Administer: one rail entry; the pages are grouped sections, each once.
    const adminRail = Array.from(document.querySelectorAll('.studio-nav button[data-group="admin"]')).map((b) => b.textContent.trim());
    if (adminRail.join('|') !== 'Administer') throw new Error('Administer rail: ' + adminRail.join('|'));
    ['Logs & Audit', 'Users & Roles', 'Server Settings', 'This Computer', 'ISO Conformance', 'Packages & Updates', 'Overview'].forEach((l) => { if (rail(l)) throw new Error(l + ' is no longer a rail entry'); });
    // (Develop's Package Manager opened Administer on Packages earlier: the tab keeps the section last shown.)
    await section('Needs attention');
    await waitFor(() => /Needs attention/.test(pane().querySelector('.hub-body .page-head, .hub-body h1, .hub-body').innerText), 8000, 'Needs attention');
    const groups = Array.from(pane().querySelectorAll('.hub-group')).map((g) => g.textContent.trim()).join('|');
    if (groups !== 'Organization|Applications|Eagle Engine|Compliance') throw new Error('section groups: ' + groups);
    const secs = hubTabs();
    if (secs.length !== new Set(secs).size) throw new Error('a section is listed twice: ' + secs.join('|'));
    ['Server Settings', 'This Computer', 'Overview', 'Applications, Devices & Sync'].forEach((l) => { if (secs.indexOf(l) >= 0) throw new Error(l + ' is merged away: ' + secs.join('|')); });
    if (secs.filter((l) => /Applications/.test(l)).length) throw new Error('only the group is called Applications: ' + secs.join('|'));
    ['Needs attention', 'Organization & Departments', 'Users & Personnel', 'Sessions & Security', 'ERP Settings', 'MES Settings', 'Devices & Sync', 'Packages', 'Updates', 'Eagle Engine', 'Backup & Recovery', 'License', 'ISO Conformance', 'Audit History'].forEach((l) => { if (secs.indexOf(l) < 0) throw new Error('section ' + l + ' missing: ' + secs.join('|')); });
    if (/Quick Administration|Recent Administrative/.test(pane().innerText)) throw new Error('Needs attention repeats other pages');
    // Operate › Logs: one page (the audit history is in Administer › Compliance).
    rail('Logs').click(); await waitFor(() => pane().querySelector('.hub .srv'), 8000, 'Logs page');
    if (pane().querySelector('.hub > .tabs')) throw new Error('Logs has a single page');
    // Executions: one execution view. Opening one in Operate › Executions opens its trace (live log, how it started).
    rail('Executions').click();
    await waitFor(() => document.querySelector('.etab.on') && /Executions/.test(document.querySelector('.etab.on').innerText) && /Execution Control/.test(text()), 8000, 'Executions tab');
    const execRow = await waitFor(() => pane().querySelector('.srv tr.clickable'), 10000, 'recent executions');
    const execId = execRow.querySelector('td').innerText.trim();
    execRow.click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('Execution #' + execId) >= 0), 5000, 'execution trace tab');
    await waitFor(() => pane().querySelector('.trace') && /Started by/.test(pane().innerText) && new RegExp('#' + execId).test(pane().querySelector('.trace').innerText), 8000, 'execution trace');
    if (document.querySelector('.modal')) throw new Error('no execution dialog in the IDE');
    // Packages: one Package Manager, in Administer › Applications beside Updates; Develop's Package Manager opens the same tab.
    await section('Packages'); await waitFor(() => pane().querySelector('.hub .packages'), 8000, 'Packages section');
    const tabsBefore = document.querySelectorAll('.etab').length;
    rail('Package Manager').click(); await sleep(300);
    if (document.querySelectorAll('.etab').length !== tabsBefore || !pane().querySelector('.hub .packages')) throw new Error('Package Manager opens Administer › Packages');
    if (!/uitests/i.test(pane().querySelector('.packages .side-list').innerText)) throw new Error('built package listed');
    // Health: one page with the host, the execution engine and its active executions, and the server actions.
    rail('Health').click();
    await waitFor(() => /Execution Engine \(ECU\)/.test(pane().innerText) && /Completed today/.test(pane().innerText) && /Restart Eagle Engine/.test(pane().innerText), 8000, 'health page with the ECU');
    if (pane().querySelector('.hub > .tabs')) throw new Error('Health has a single page');
    // The plant device registry is the Hardware Integration studio's one device editor: links open it there, and groups,
    // gateways and bulk moves are done in it.
    Array.from(pane().querySelectorAll('button.link')).find((b) => /View All/.test(b.textContent)).click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => /Hardware Integration/.test(t.innerText)), 5000, 'hardware tab');
    const dv = await waitFor(() => pane().querySelector('.hardware > .tabs button.on') && /Devices & Channels/.test(pane().querySelector('.hardware > .tabs button.on').textContent) && pane().querySelector('.devices-view'), 8000, 'devices in Hardware');
    if (rail('Plant Devices')) throw new Error('Plant Devices is no longer a rail entry');
    if (Array.from(pane().querySelectorAll('.hardware > .tabs button')).some((b) => /Registry/.test(b.textContent))) throw new Error('one device editor, no Registry tab');
    const realConfirm = window.confirm; window.confirm = () => true;
    try {
      const item = () => Array.from(dv.querySelectorAll('.side-list .list-item')).find((r) => /SIM-01/.test(r.innerText));
      await waitFor(item, 8000, 'SIM-01 listed');
      const modal = () => document.querySelector('.modal');
      const field = (label) => Array.from(modal().querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim() === label);
      // A gateway.
      Array.from(dv.querySelectorAll('button')).find((b) => /^Gateways \(\d+\)$/.test(b.innerText.trim())).click(); await waitFor(modal, 3000, 'gateways dialog');
      button(modal(), 'Add gateway').click(); await sleep(100);
      setValue(field('Gateway code').querySelector('input'), 'GW-UI'); setValue(field('Name').querySelector('input'), 'Line gateway'); setValue(field('Host / IP').querySelector('input'), '10.0.0.9'); await sleep(100);
      button(modal(), 'Save gateway').click();
      await waitFor(() => /GW-UI/.test(modal().innerText) && /10\.0\.0\.9/.test(modal().innerText) && !Array.from(modal().querySelectorAll('button')).some((b) => b.innerText.trim() === 'Save gateway'), 8000, 'gateway saved');
      button(modal(), 'Close').click(); await waitFor(() => !modal(), 3000, 'gateways closed');
      // A device group, then SIM-01 moved into it with the bulk move.
      dv.querySelector('.dev-filter button[title="Add device group"]').click(); await waitFor(modal, 3000, 'group dialog');
      setValue(field('Group code').querySelector('input'), 'UI_LINE'); setValue(field('Name').querySelector('input'), 'UI Line'); await sleep(100);
      button(modal(), 'Add').click();
      const sel = dv.querySelector('.dev-filter select');
      await waitFor(() => !modal() && Array.from(sel.options).some((o) => /UI Line \(0\)/.test(o.text)), 8000, 'group added');
      item().querySelector('input[type=checkbox]').click(); await sleep(100);
      button(dv, 'Move to group').click(); await waitFor(modal, 3000, 'move dialog');
      const to = modal().querySelector('select'); setValue(to, Array.from(to.options).find((o) => /UI Line/.test(o.text)).value); await sleep(100);
      button(modal(), 'Move').click();
      await waitFor(() => !modal() && Array.from(sel.options).some((o) => /UI Line \(1\)/.test(o.text)), 8000, 'device moved');
      setValue(sel, Array.from(sel.options).find((o) => /UI Line/.test(o.text)).value);
      await waitFor(() => dv.querySelectorAll('.side-list .list-item').length === 1 && item(), 5000, 'group filter');
      // The device form sets the gateway (and keeps the group); the detail shows both and the audited history.
      item().click();
      await waitFor(() => /Group\s*UI Line/.test(dv.querySelector('.adapter-props').innerText), 8000, 'group in properties');
      button(dv.querySelector('.device-detail'), 'Edit').click(); await waitFor(modal, 3000, 'device dialog');
      const gw = field('Gateway').querySelector('select'); setValue(gw, Array.from(gw.options).find((o) => /GW-UI/.test(o.text)).value); await sleep(100);
      button(modal(), 'Save').click();
      await waitFor(() => !modal() && /Gateway\s*GW-UI/.test(dv.querySelector('.adapter-props').innerText) && /Group\s*UI Line/.test(dv.querySelector('.adapter-props').innerText), 8000, 'gateway in properties');
      await waitFor(() => /device\.group\.assign/.test(dv.querySelector('.device-detail').innerText), 8000, 'registration history');
      setValue(sel, 'all');
    } finally { window.confirm = realConfirm; }
    // The server's Security page inside the IDE leaves users, permissions and the license to their own pages.
    await section('Sessions & Security');
    const sec = await waitFor(() => pane().querySelector('.srv .tabs'), 8000, 'security tabs');
    const secTabs = Array.from(sec.querySelectorAll('button')).map((b) => b.textContent.trim());
    if (secTabs.some((t) => /^(Users & Roles|Permissions|License)$/.test(t)) || secTabs.indexOf('Sessions') < 0) throw new Error('security tabs: ' + secTabs);
    // One Eagle Engine section: the database connection with its live status, and the working folders; the status tiles
    // and resource gauges are on Operate › Health only.
    await section('Eagle Engine');
    const menu = await waitFor(() => pane().querySelector('.hub-body .side-menu'), 8000, 'settings menu');
    if (/Resource Usage/.test(pane().innerText)) throw new Error('Resource Usage is on Health only');
    Array.from(menu.querySelectorAll('button')).find((b) => b.textContent.trim().indexOf('Database') === 0).click();
    await waitFor(() => /MySQL 5\.6\.\d/.test(pane().innerText) && /Connection pool size/.test(pane().innerText), 8000, 'database section with status');
    Array.from(menu.querySelectorAll('button')).find((b) => b.textContent.trim().indexOf('Environment & Folders') === 0).click();
    await waitFor(() => /Working Folders/.test(pane().innerText) && /Backups folder/.test(pane().innerText), 5000, 'working folders');
    return 'BizDB on ' + (pane().innerText.match(/MySQL 5\.6\.[\d.]+/) || [''])[0];
  });

  await step('ISO Conformance: live assessment, a nonconformity reported and contained, an ISO 22400 KPI calculated', async () => {
    Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Administer').click();
    const iso = await waitFor(() => pane() && Array.from(pane().querySelectorAll('.hub.sectioned > .tabs button')).find((b) => b.textContent.trim() === 'ISO Conformance'), 8000, 'ISO Conformance section in Administer › Compliance');
    iso.click();
    await waitFor(() => /ISO\/IEC 27001:2022/.test(text()) && /ISO 9001:2015/.test(text()) && /Tamper-evident audit trail|Needs attention|Every check conforms/.test(text()), 15000, 'assessment');
    const menu = (label) => Array.from(pane().querySelectorAll('.side-menu button')).find((b) => b.textContent.trim() === label);
    menu('ISO/IEC 27001 Security').click();
    await waitFor(() => /Tamper-evident audit trail/.test(text()) && /A\.8\.15/.test(text()), 5000, '27001 checks');
    menu('Nonconformities & CAPA').click();
    (await waitFor(() => { try { return button(pane(), 'Report'); } catch (e) { return null; } }, 8000, 'Report button')).click();
    const modal = () => document.querySelector('.modal');
    await waitFor(modal, 3000, 'report dialog');
    const field = (label) => Array.from(modal().querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.replace(/\s*\*$/, '').trim() === label);
    setValue(field('What does not meet the requirement').querySelector('input'), 'Label misprint on carton');
    setValue(field('Severity').querySelector('select'), 'major'); await sleep(100);
    button(modal(), 'Report').click();
    await waitFor(() => !modal() && /NCR-\d{4}/.test(text()) && /Label misprint on carton/.test(text()), 8000, 'nonconformity listed');
    await waitFor(() => pane().querySelector('.iso-step textarea'), 5000, 'containment step');
    // The detail may render again after it opens: type into the box shown now until its button is enabled.
    (await waitFor(() => {
      try { return button(pane(), 'Record and move to contained'); } catch (e) { /* not yet */ }
      const ta = pane().querySelector('.iso-step textarea');
      if (ta) setValue(ta, 'Cartons on hold');
      return null;
    }, 8000, 'containment button enabled')).click();
    await waitFor(() => pane().querySelector('.iso-flow .now') && /contained/i.test(pane().querySelector('.iso-flow .now').textContent), 8000, 'contained');
    menu('ISO 22400 KPIs').click();
    await waitFor(() => /KPI Calculator/.test(text()), 5000, 'calculator');
    button(pane(), 'Calculate').click();
    const res = await waitFor(() => pane().querySelector('.iso-kpi-result b') && /%/.test(pane().querySelector('.iso-kpi-result b').textContent) && pane().querySelector('.iso-kpi-result b').textContent, 8000, 'OEE result');
    if (res.trim() !== '75.21 %') throw new Error('OEE: ' + res);
    return 'OEE ' + res.trim();
  });

  await step('Interface language: Chinese in one click everywhere, user content untouched, back to English exactly', async () => {
    const CJK = /[一-鿿]/;
    const menuItem = async (menu, re) => {
      const root = Array.from(document.querySelectorAll('.menubar .menu-root > button')).find((b) => re.menu.test(b.innerText.trim()));
      if (!root) throw new Error('No menu ' + menu);
      root.click(); await sleep(150);
      const item = Array.from(document.querySelectorAll('.menubar .menu button')).find((b) => re.item.test(b.innerText));
      if (!item) throw new Error('No menu item ' + re.item + ' in ' + Array.from(document.querySelectorAll('.menubar .menu button')).map((b) => b.innerText).join(' | '));
      item.click(); await sleep(300);
    };
    // A user page design and the Solution Explorer's item names, in English, before the switch.
    await open('Business Interface', 'PG_UiModern');
    const canvas = () => (pane().querySelector('.ui-canvas') || { innerText: '' }).innerText;
    const design = canvas();
    if (!/[A-Za-z]/.test(design)) throw new Error('the page design shows no text');
    const names = () => Array.from(document.querySelectorAll('.explorer .tree-row.leaf .grow')).map((e) => e.innerText).join('|');
    const explorer = names();
    // textContent: the words themselves, whatever the rail's compact or expanded display shows.
    const rail = () => document.querySelector('.studio-nav').textContent;
    const chrome = () => [rail(), document.querySelector('.menubar').textContent, document.querySelector('.toolbar').textContent].join('\n');
    const english = chrome();
    await menuItem('View', { menu: /^View$/, item: /Language: Chinese/ });
    await waitFor(() => document.documentElement.lang === 'zh-CN', 3000, 'Chinese applied');
    await sleep(300);
    // The shell: every rail entry, menu and toolbar button is Chinese (product names such as AI may stay).
    const railLatin = Array.from(document.querySelectorAll('.studio-nav button, .studio-nav .nav-section, .studio-nav .nav-area')).map((b) => b.innerText.trim()).filter((t) => t && !CJK.test(t));
    if (railLatin.length) throw new Error('rail not translated: ' + railLatin.join(', '));
    const menus = Array.from(document.querySelectorAll('.menubar .menu-root > button')).map((b) => b.innerText.trim()).filter((t) => !CJK.test(t));
    if (menus.length) throw new Error('menus not translated: ' + menus.join(', '));
    const tools = Array.from(document.querySelectorAll('.toolbar button')).map((b) => b.innerText.trim()).filter((t) => t && !CJK.test(t));
    if (tools.length) throw new Error('toolbar not translated: ' + tools.join(', '));
    // User content is never translated.
    if (canvas() !== design) throw new Error('the page design changed: ' + canvas().slice(0, 120));
    if (names() !== explorer) throw new Error('item names changed');
    // Every page of the rail opens in Chinese: its title and most of its words.
    const pages = []; const latinWords = {};
    for (const b of Array.from(document.querySelectorAll('.studio-nav button'))) {
      b.click(); await sleep(900);
      const p = pane(); if (!p) continue;
      const head = p.querySelector('h1, h2, .page-header h1, .studio-head h2, header b, .ph-title');
      const words = (p.innerText.match(/[A-Za-z][A-Za-z ]{2,}/g) || []).length; const zh = (p.innerText.match(/[一-鿿]/g) || []).length;
      pages.push(b.innerText.trim() + ':' + zh + '/' + words);
      if (!zh) throw new Error('page ' + b.innerText.trim() + ' shows no Chinese: ' + p.innerText.slice(0, 160));
      if (head && head.innerText.trim() && !CJK.test(head.innerText) && !/^[A-Z0-9_ ·.-]+$/.test(head.innerText.trim()) && !/^(Eagle IIMS( IDE)?|Eagle Engine)$/.test(head.innerText.trim())) latinWords[b.innerText.trim()] = head.innerText.trim();
    }
    if (Object.keys(latinWords).length) throw new Error('page titles not translated: ' + JSON.stringify(latinWords));
    // Back to English: the same menu, now in Chinese; the shell's English text is exactly what it was.
    await menuItem('View', { menu: /^视图$/, item: /English/ });
    await waitFor(() => document.documentElement.lang === 'en', 3000, 'English applied');
    Array.from(document.querySelectorAll('.etab')).find((t) => /PG_UiModern/.test(t.textContent)).click(); await sleep(400);
    const back = chrome();
    if (back !== english) { let i = 0; while (i < back.length && back[i] === english[i]) i++; throw new Error('English differs after switching back at: "' + english.slice(Math.max(0, i - 30), i + 30) + '" / "' + back.slice(Math.max(0, i - 30), i + 30) + '"'); }
    if (CJK.test(back)) throw new Error('Chinese left after switching back: ' + (back.match(/.{0,20}[一-鿿].{0,20}/) || [''])[0]);
    return pages.length + ' pages in Chinese (Chinese characters / English words): ' + pages.join(' ');
  });
  return { results, failed: results.filter((r) => !r.ok).length };
})()
