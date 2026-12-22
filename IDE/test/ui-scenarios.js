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

  await step('Spreadsheet: enter a formula in a cell, see the value; build one with the Function panel from selected cells; save', async () => {
    await open('Spreadsheet', 'SHEET_Ui');
    const td = pane().querySelectorAll('.sheet tbody tr')[2].querySelectorAll('td')[0]; // A3
    mouse(td, 'mousedown', 0, 0);
    const grid = pane().querySelector('.sheet-layout');
    key(grid, 'Enter'); await sleep(150);
    const input = await waitFor(() => pane().querySelector('.cell-input'), 3000, 'cell editor');
    setValue(input, '=SUM(A1:A2)*10'); await sleep(50);
    key(input, 'Enter');
    await waitFor(() => pane().querySelectorAll('.sheet tbody tr')[2].querySelectorAll('td')[0].innerText.trim() === '50', 3000, 'A3 = 50');
    // Without typing: Function, choose "Total of the numbers", select A1:A2 in the sheet, take it, put it into A4.
    const cellAt = (r) => pane().querySelectorAll('.sheet tbody tr')[r].querySelectorAll('td')[0];
    mouse(cellAt(3), 'mousedown', 0, 0); await sleep(50);
    button(pane().querySelector('.toolbar-row'), 'Function').click();
    const fw = await waitFor(() => pane().querySelector('.formula-wizard'), 3000, 'function panel');
    const sumFn = Array.from(fw.querySelectorAll('.fw-fn')).find((b) => /Total of the numbers/.test(b.innerText));
    if (!sumFn) throw new Error('no "Total of the numbers" function to choose');
    sumFn.click(); await sleep(100);
    mouse(cellAt(0), 'mousedown', 0, 0); await sleep(50);
    cellAt(1).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey: true })); await sleep(100);
    const take = await waitFor(() => Array.from(pane().querySelectorAll('.formula-wizard .fw-arg button')).find((b) => /A1:A2/.test(b.innerText)), 3000, 'the selected cells A1:A2 offered');
    take.click(); await sleep(100);
    await waitFor(() => pane().querySelector('.fw-result b').innerText.trim() === '5', 3000, 'the result 5 shown before it is put in');
    button(pane().querySelector('.formula-wizard'), 'Put into A4').click();
    await waitFor(() => cellAt(3).innerText.trim() === '5' && !pane().querySelector('.formula-wizard'), 3000, 'A4 = 5 from =SUM(A1:A2)');
    if (cellAt(3).title !== '=SUM(A1:A2)') throw new Error('A4 holds ' + cellAt(3).title);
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

  await step('Decision table: created in the Workflow studio, a rule edited, tested on Eagle Engine, saved; a workflow Business Rule step uses it', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Workflow');
    nav.click();
    const newBtn = await waitFor(() => Array.from(pane().querySelectorAll('button')).find((b) => b.innerText.trim() === 'New Decision Table'), 8000, 'New Decision Table button');
    newBtn.click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
    setValue(Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input'), 'DT_UiDisc');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    const opt = Array.from(proj.options).find((o) => /UiTests/.test(o.text)); if (opt) setValue(proj, opt.value);
    await sleep(100);
    button(modal, 'Create').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('DT_UiDisc') >= 0), 10000, 'decision table tab');
    const grid = await waitFor(() => pane().querySelector('table.dt-grid'), 10000, 'decision grid');
    if (grid.querySelectorAll('tbody tr').length !== 2) throw new Error('the new table should start with 2 rules');
    // Rule 1: amount >= 500 -> "high" (was >= 1000), chosen and filled in, not typed as a test.
    const cell = grid.querySelector('tbody tr td.dt-in');
    const test = cell.querySelector('select.dt-k');
    if (!test || test.value !== '>=') throw new Error('rule 1 should show the test ≥ to choose, not text: ' + cell.innerHTML.slice(0, 200));
    const amount = cell.querySelector('input.dt-v');
    if (!amount || amount.value !== '1000' || amount.type !== 'number') throw new Error('rule 1 should show the number 1000 in a number field');
    const then = grid.querySelector('tbody tr td.dt-out');
    if (then.querySelector('select.dt-k').value !== 'value' || then.querySelector('input.dt-v').value !== 'high') throw new Error('rule 1 should give the value high');
    setValue(amount, '500'); key(amount, 'Enter');
    await sleep(200);
    if (cell.querySelector('input.dt-v').value !== '500') throw new Error('the amount was not kept');
    const side = pane().querySelector('.dt-side');
    const amountRow = await waitFor(() => Array.from(side.querySelectorAll('.vf-row')).find((r) => /amount/.test(r.innerText)), 5000, 'amount field of the test form');
    setValue(amountRow.querySelector('input'), '700');
    await sleep(200);
    button(side, 'Run').click();
    await waitFor(() => side.querySelector('.dt-result') && /"high"/.test(side.querySelector('.dt-result').innerText), 10000, 'result "high" from Eagle Engine');
    const hits = Array.from(pane().querySelectorAll('tr.dt-hit')); if (hits.length !== 1 || !/^1/.test(hits[0].innerText.trim())) throw new Error('hit policy First marks rule 1 only; marked ' + hits.length);
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'decision table saved as v2');
    // A Business Rule step in a workflow chooses the table.
    await open('Workflow', 'WF_UiFlow');
    const n0 = pane().querySelectorAll('g.wf-node').length;
    button(document.querySelector('.toolbox'), 'Business Rule').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0 + 1, 3000, 'Business Rule step added');
    const row = await waitFor(() => Array.from(pane().querySelectorAll('.prop-row, .field')).find((r) => /Decision table/.test(r.innerText) && r.querySelector('select')), 5000, 'Decision table property');
    const sel = row.querySelector('select');
    setValue(sel, Array.from(sel.options).find((o) => /DT_UiDisc/.test(o.text)).value);
    await waitFor(() => Array.from(pane().querySelectorAll('button')).some((b) => b.innerText.trim() === 'Open decision table'), 3000, 'Open decision table button');
    if (!Array.from(pane().querySelectorAll('g.wf-node')).some((g) => /DT_UiDisc/.test(g.textContent))) throw new Error('the step does not show its table');
    key(document.body, 'z', { ctrlKey: true }); key(document.body, 'z', { ctrlKey: true });
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0, 3000, 'undo removed the step');
    // An Approval step: a role does it, escalation after 30 minutes to a user, due after 60.
    button(document.querySelector('.toolbox'), 'Approval').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0 + 1, 3000, 'Approval step added');
    const prop = (label) => Array.from(pane().querySelectorAll('.prop-row')).find((r) => r.querySelector('span') && r.querySelector('span').innerText.trim() === label);
    const must = (label) => { const r = prop(label); if (!r) throw new Error('no property row ' + label + '; rows: ' + Array.from(pane().querySelectorAll('.prop-row > span')).map((x) => x.innerText.trim()).join(' | ') + '; sections: ' + Array.from(pane().querySelectorAll('.prop-section')).map((x) => x.querySelector('.prop-section-head').innerText.trim() + (x.classList.contains('open') ? ' (open)' : ' (closed)')).join(' | ')); return r; };
    const who = (await waitFor(() => prop('Assignee'), 3000, 'Assignee property')).querySelectorAll('select')[1];
    const roleOpt = Array.from(who.options).find((o) => o.value); if (!roleOpt) throw new Error('no roles to choose');
    setValue(who, roleOpt.value);
    await waitFor(() => Array.from(pane().querySelectorAll('g.wf-node')).some((g) => g.textContent.indexOf('role:' + roleOpt.value) >= 0), 3000, 'step shows its role');
    setValue(must('Escalate after (min)').querySelector('input'), '30');
    const escTo = await waitFor(() => prop('Escalate to'), 3000, 'Escalate to appears');
    setValue(escTo.querySelectorAll('select')[0], 'user'); await sleep(100);
    const userSel = must('Escalate to').querySelectorAll('select')[1];
    setValue(userSel, Array.from(userSel.options).find((o) => o.value === 'admin').value);
    setValue(must('Due after (min)').querySelector('input'), '20');
    button(pane().querySelector('.designer-head'), 'Validate').click();
    await waitFor(() => /must escalate before it is due/.test(text()), 5000, 'escalation after the due time is reported');
    for (let i = 0; i < 10 && pane().querySelectorAll('g.wf-node').length !== n0; i++) { key(document.body, 'z', { ctrlKey: true }); await sleep(50); }
    if (pane().querySelectorAll('g.wf-node').length !== n0) throw new Error('undo did not remove the Approval step');
  });

  await step('Workflow designer: Loop, Notify and Error End steps from the toolbox; their properties; Validate reports what they still need', async () => {
    await open('Workflow', 'WF_UiFlow');
    const n0 = pane().querySelectorAll('g.wf-node').length;
    const prop = (label) => Array.from(pane().querySelectorAll('.prop-row')).find((r) => r.querySelector('span') && r.querySelector('span').innerText.trim() === label);
    button(document.querySelector('.toolbox'), 'Loop').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0 + 1, 3000, 'Loop step added');
    const repeat = await waitFor(() => prop('Repeat'), 3000, 'Repeat property');
    if (!Array.from(repeat.querySelector('select').options).some((o) => /While a condition holds/.test(o.text))) throw new Error('no while mode');
    if (!prop('Item variable')) throw new Error('no item variable for a for-each loop');
    setValue(repeat.querySelector('select'), 'while'); await sleep(150);
    if (prop('Item variable')) throw new Error('a while loop has no item variable');
    button(document.querySelector('.toolbox'), 'Notify').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0 + 2, 3000, 'Notify step added');
    const rec = await waitFor(() => prop('Recipients'), 3000, 'Recipients property');
    const sels = rec.querySelectorAll('select');
    const roleOpt = Array.from(sels[1].options).find((o) => o.value); if (!roleOpt) throw new Error('no roles to choose');
    setValue(sels[1], roleOpt.value); await sleep(100);
    button(rec, 'Add').click();
    await waitFor(() => Array.from(rec.querySelectorAll('.chip')).some((c) => c.innerText.indexOf('role:' + roleOpt.value) >= 0), 3000, 'recipient added');
    button(document.querySelector('.toolbox'), 'Error End').click();
    await waitFor(() => pane().querySelectorAll('g.wf-node').length === n0 + 3, 3000, 'Error End step added');
    button(pane().querySelector('.designer-head'), 'Validate').click();
    await waitFor(() => /a loop needs one body flow and one default flow/.test(text()) && /give the message a title/.test(text()), 8000, 'loop flows and notification title reported');
    for (let i = 0; i < 20 && pane().querySelectorAll('g.wf-node').length !== n0; i++) { key(document.body, 'z', { ctrlKey: true }); await sleep(50); }
    if (pane().querySelectorAll('g.wf-node').length !== n0) throw new Error('undo did not remove the new steps');
  });

  await step('Plugin: created in the Business Script studio, prefix renamed, saved; an activity is made from its handler', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Business Script');
    nav.click();
    const newBtn = await waitFor(() => Array.from(pane().querySelectorAll('button')).find((b) => b.innerText.trim() === 'New Plugin'), 8000, 'New Plugin button');
    newBtn.click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'New dialog');
    setValue(Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Code').querySelector('input'), 'PLG_UiHello');
    const proj = Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Project').querySelector('select');
    setValue(proj, (await waitFor(() => Array.from(proj.options).find((o) => /UiTests/.test(o.text)), 8000, 'project UiTests')).value);
    await sleep(100);
    button(modal, 'Create').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('PLG_UiHello') >= 0), 10000, 'plugin tab');
    const side = await waitFor(() => pane().querySelector('.plugin-side'), 10000, 'plugin designer');
    const prefix = Array.from(side.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText === 'Prefix').querySelector('input');
    setValue(prefix, 'uihello');
    await waitFor(() => /uihello\.hello/.test(side.innerText), 3000, 'handler renamed with the prefix');
    // The handler is built with blocks; JavaScript is only for expert mode.
    await waitFor(() => pane().querySelectorAll('.plugin-blocks .logic-block').length >= 2, 5000, 'the handler shown as blocks');
    if (pane().querySelector('.plugin-code')) throw new Error('the handler code is shown outside expert mode');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'plugin saved as v2');
    button(pane().querySelector('.plugin-head'), 'Make an activity').click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf('BA_uihello_hello') >= 0), 10000, 'activity opened');
  });

  await step('Form preview: fill a field, submit, the activity result appears', async () => {
    await open('Business Interface', 'FORM_UiHello');
    button(pane().querySelector('.tabs'), 'Preview (live)').click();
    const input = await waitFor(() => pane().querySelector('.ui-canvas.run input'), 5000, 'form input');
    setValue(input, 'Ada');
    button(pane().querySelector('.ui-canvas.run'), 'Say hello').click();
    await waitFor(() => /Hello Ada/.test(pane().querySelector('.ui-vars pre').textContent), 20000, 'result Hello Ada');
  });

  await step('Page behaviour: new components in the toolbox; in the live preview tabs show a control only on its tab, search narrows a table, a change sets a variable, upload and signature fill variables', async () => {
    await open('Business Interface', 'PG_UiBehave');
    const tb = await waitFor(() => pane().querySelector('.palette'), 5000, 'component palette');
    ['Tabs', 'Search', 'Signature', 'File / image upload'].forEach((t) => { if (!Array.from(tb.querySelectorAll('button')).some((b) => b.title === t)) throw new Error('palette lacks ' + t); });
    // No typed syntax: the label's Show when is shown as blocks read back in words.
    const lab = await waitFor(() => Array.from(pane().querySelectorAll('.ui-canvas .ui-ctl.t-label')).find((x) => /Only on Details/.test(x.innerText)), 5000, 'the Details label on the canvas');
    const lc = center(lab); mouse(lab, 'mousedown', lc.x, lc.y); mouse(pane().querySelector('.ui-canvas-wrap'), 'mouseup', lc.x, lc.y);
    const showWhen = await waitFor(() => Array.from(pane().querySelectorAll('.props-panel .field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim() === 'Show when'), 5000, 'Show when field');
    const say = await waitFor(() => showWhen.querySelector('.xb-say'), 3000, 'Show when as blocks');
    if (showWhen.querySelector('input.xb-src')) throw new Error('Show when is a text box');
    button(pane().querySelector('.tabs'), 'Preview (live)').click();
    const run = await waitFor(() => pane().querySelector('.ui-canvas.run'), 5000, 'live preview');
    const label = () => Array.from(run.querySelectorAll('.ui-ctl.t-label')).find((x) => /Only on Details/.test(x.innerText));
    await waitFor(() => run.querySelector('.ctl-tabs button.on'), 5000, 'tabs');
    if (label()) throw new Error('the Details label shows on the first tab');
    button(run.querySelector('.ctl-tabs'), 'Details').click();
    await waitFor(() => label(), 3000, 'label shown on Details');
    button(run.querySelector('.ctl-tabs'), 'General').click();
    await waitFor(() => !label(), 3000, 'label hidden again');
    const rows = () => run.querySelectorAll('.ui-ctl.t-table tbody tr').length;
    const all = await waitFor(() => rows() > 5 ? rows() : 0, 10000, 'table rows');
    setValue(run.querySelector('.ctl-search-box input'), '17');
    await waitFor(() => rows() > 0 && rows() < all && Array.from(run.querySelectorAll('.ui-ctl.t-table tbody tr')).every((r) => /17/.test(r.cells[0].innerText)), 8000, 'search narrows the rows to temp containing 17');
    await waitFor(() => /"searched": "q=17"/.test(pane().querySelector('.ui-vars pre').textContent), 3000, 'change behaviour set searched');
    const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'photo.png', { type: 'image/png' }));
    const fi = run.querySelector('.ctl-upload input[type=file]'); fi.files = dt.files; fi.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => /"name": "photo.png"/.test(pane().querySelector('.ui-vars pre').textContent), 5000, 'upload in the variable');
    const pad = run.querySelector('.ctl-sig canvas'); const r = pad.getBoundingClientRect();
    const ev = (type, x, y) => pad.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: r.left + x, clientY: r.top + y }));
    ev('pointerdown', 10, 20); for (let i = 1; i < 12; i++) ev('pointermove', 10 + i * 12, 20 + (i % 2 ? 30 : 0)); ev('pointerup', 150, 40);
    await waitFor(() => /"sign": "iVBORw0KGgo/.test(pane().querySelector('.ui-vars pre').textContent), 5000, 'signature PNG in the variable');
    return all + ' rows, search kept ' + rows();
  });

  await step('Reusable components: a component placed twice is drawn on the canvas; in the live preview the second keeps its variables under its prefix', async () => {
    await open('Business Interface', 'PG_UiComp');
    await waitFor(() => pane().querySelectorAll('.t-component .comp-inner .t-text').length === 4, 8000, 'the component controls drawn inside both frames');
    const frame = pane().querySelectorAll('.ui-ctl.t-component')[1];
    frame.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    pane().querySelector('.ui-canvas-wrap').dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 5, clientY: 5 }));
    const props = await waitFor(() => { const p = pane().querySelector('.props-panel'); return p && /Variable prefix/.test(p.innerText) ? p : null; }, 5000, 'component properties');
    const pre = Array.from(props.querySelectorAll('.field')).find((f) => /Variable prefix/.test(f.innerText)).querySelector('input');
    if (pre.value !== 'ship') throw new Error('prefix shown as ' + pre.value);
    button(pane().querySelector('.tabs'), 'Preview (live)').click();
    const run = await waitFor(() => { const r = pane().querySelector('.ui-canvas.run'); return r && r.querySelectorAll('input').length === 4 ? r : null; }, 8000, 'four inputs in the live preview');
    const inputs = run.querySelectorAll('input');
    setValue(inputs[0], 'Main St 1');
    setValue(inputs[2], 'Dock Rd 9');
    await waitFor(() => { const t = pane().querySelector('.ui-vars pre').textContent.replace(/\s+/g, ' '); return /"street": "Main St 1"/.test(t) && /"ship": \{ "street": "Dock Rd 9"/.test(t); }, 5000, 'street at the top, ship.street under the prefix');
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

  await step('External database: connected from the Database studio, wrong password reported, one table chosen, rows previewed', async () => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Database'); nav.click(); await sleep(800);
    const panel = await waitFor(() => pane().querySelector('.ds-panel'), 5000, 'External databases panel');
    button(panel, 'Connect a database').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'connect dialog');
    const field = (label) => Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim() === label).querySelector('input');
    setValue(field('Code'), 'uilegacy'); setValue(field('Name'), 'Legacy parts'); setValue(field('Port'), '3317');
    setValue(field('Database'), 'ext_ui_legacy'); setValue(field('User'), 'ext_ui_reader'); setValue(field('Password'), 'wrong');
    await sleep(100);
    button(modal, 'Try the connection').click();
    await waitFor(() => modal.querySelector('.ds-msg.c-red') && /Access denied/.test(modal.querySelector('.ds-msg').innerText), 10000, 'wrong password reported');
    setValue(field('Password'), 'Ui#2026ext'); await sleep(100);
    button(modal, 'Try the connection').click();
    await waitFor(() => modal.querySelector('.ds-msg.c-green'), 10000, 'connected');
    const chip = await waitFor(() => Array.from(modal.querySelectorAll('.ds-chip')).find((c) => c.innerText.trim() === 'parts'), 5000, 'parts table');
    if (!Array.from(modal.querySelectorAll('.ds-chip')).some((c) => c.innerText.trim() === 'payroll')) throw new Error('payroll should be listed before choosing');
    chip.querySelector('input').click(); await sleep(100);
    button(modal, 'Save').click();
    await waitFor(() => !document.querySelector('.modal'), 10000, 'dialog closed after save');
    const row = await waitFor(() => Array.from(panel.querySelectorAll('tbody tr')).find((r) => /uilegacy/.test(r.innerText)), 5000, 'source listed');
    if (!/ext_ui_reader@127\.0\.0\.1:3317\/ext_ui_legacy/.test(row.innerText)) throw new Error('server column: ' + row.innerText);
    row.click();
    const tchip = await waitFor(() => Array.from(panel.querySelectorAll('.ds-detail .ds-chip')).find((c) => /parts/.test(c.innerText)), 8000, 'allowed table shown');
    if (panel.querySelectorAll('.ds-detail .ds-chip').length !== 1) throw new Error('only the chosen table may be shown');
    tchip.click();
    await waitFor(() => panel.querySelector('.ds-preview') && /Bearing 6204/.test(panel.querySelector('.ds-preview').innerText) && /ext:uilegacy\.parts · 3 row/.test(panel.querySelector('.ds-preview').innerText), 8000, 'rows previewed');
  });

  await step('Row access: a user limited to one value of a column in Administer › Users & Personnel; your own cannot be changed', async () => {
    const rail = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Administer');
    rail.click();
    await waitFor(() => pane() && pane().querySelector('.hub.sectioned > .tabs.vertical'), 8000, 'Administer section menu');
    const sec = Array.from(pane().querySelectorAll('.hub.sectioned > .tabs button')).find((x) => x.textContent.trim() === 'Users & Personnel');
    sec.click(); await waitFor(() => sec.classList.contains('on'), 3000, 'Users & Personnel shown');
    const search = await waitFor(() => Array.from(pane().querySelectorAll('.list-panel input')).find((i) => /Search user/.test(i.placeholder)), 8000, 'user search');
    setValue(search, 'ui_clerk'); await sleep(200);
    const item = await waitFor(() => Array.from(pane().querySelectorAll('.list-item')).find((x) => /UI Clerk/.test(x.innerText)), 5000, 'UI Clerk listed');
    item.click();
    const tab = await waitFor(() => Array.from(pane().querySelectorAll('.tabs button')).find((b) => b.textContent.trim() === 'Row Access'), 5000, 'Row Access tab');
    tab.click();
    let sel;
    try { sel = await waitFor(() => Array.from(pane().querySelectorAll('select')).find((s) => s.options.length > 1 && s.options[0].text === 'Choose a column...'), 15000, 'column choice'); }
    catch (e) {
      const body = pane().querySelector('.hub-body') || pane();
      throw new Error(e.message + ' | page: ' + body.innerText.replace(/\s+/g, ' ').slice(0, 900) + ' | selects: ' + Array.from(pane().querySelectorAll('select')).map((s) => s.options.length + ':' + (s.options[0] ? s.options[0].text : '')).join(', '));
    }
    // customer_id links to the customer table: its keys are offered as the values.
    const opt = Array.from(sel.options).find((o) => o.value === 'customer_id');
    if (!opt) throw new Error('the link column customer_id is not offered: ' + Array.from(sel.options).map((o) => o.value).join(', '));
    setValue(sel, opt.value); await sleep(300);
    const val = await waitFor(() => { const i = pane().querySelector('input[list="ra-values"]'); return i && !i.disabled ? i : null; }, 3000, 'value input');
    const first = await waitFor(() => { const o = pane().querySelector('datalist#ra-values option'); return o ? o.value : null; }, 5000, 'customer keys offered');
    setValue(val, first); await sleep(100);
    button(pane(), 'Add').click();
    await waitFor(() => Array.from(pane().querySelectorAll('.ra-value')).some((v) => v.innerText.trim().indexOf(first) === 0), 3000, 'restriction listed');
    button(pane(), 'Save Row Access').click();
    await waitFor(() => { const b = Array.from(pane().querySelectorAll('button')).find((x) => x.innerText.trim() === 'Save Row Access'); return b && b.disabled; }, 8000, 'row access saved');
    window.__uiRowAccessColumn = opt.value;
    // Your own row access is not yours to change.
    setValue(search, 'admin'); await sleep(200);
    const me = await waitFor(() => Array.from(pane().querySelectorAll('.list-item')).find((x) => /u0001/.test(x.innerText)), 5000, 'admin listed (u0001)');
    me.click();
    await waitFor(() => /You cannot change your own row access/.test(text()), 5000, 'own row access refused');
  });

  await step('My account: two-step sign-in set up with a QR code, turned on with the app code (recovery codes shown) and off again', async () => {
    if (!window.__smokePass) throw new Error('the test did not pass the password');
    // The code the authenticator app would show (RFC 6238, HMAC-SHA1), computed with the browser's crypto.
    const totp = async (b32) => {
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const bytes = [];
      for (const ch of b32.replace(/\s/g, '')) { v = (v << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((v >>> (bits - 8)) & 255); bits -= 8; } }
      const k = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
      const msg = new DataView(new ArrayBuffer(8)); msg.setUint32(4, Math.floor(Date.now() / 30000));
      const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg.buffer));
      const o = h[19] & 15;
      return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0');
    };
    const fileMenu = Array.from(document.querySelectorAll('.menu-root > button')).find((b) => b.textContent.trim() === 'File');
    fileMenu.click();
    const item = await waitFor(() => Array.from(document.querySelectorAll('.menu button')).find((b) => /My account/.test(b.innerText)), 3000, 'My account in the File menu');
    item.click();
    const modal = await waitFor(() => Array.from(document.querySelectorAll('.modal')).find((m) => /My account/.test(m.innerText)), 5000, 'account dialog');
    await waitFor(() => /Off/.test((modal.querySelector('.mfa-box .server-line') || {}).innerText || ''), 8000, 'two-step sign-in off');
    const pw = () => modal.querySelector('input[name="mfa-password"]');
    setValue(pw(), 'not-the-password'); await sleep(100);
    button(modal, 'Set up two-step sign-in').click();
    await waitFor(() => /Current password is incorrect/.test(modal.innerText), 8000, 'wrong password refused');
    setValue(pw(), window.__smokePass); await sleep(100);
    button(modal, 'Set up two-step sign-in').click();
    const secretEl = await waitFor(() => modal.querySelector('.mfa-secret'), 8000, 'key shown');
    const qr = modal.querySelector('.qr-svg path');
    if (!qr || qr.getAttribute('d').length < 500) throw new Error('no QR code drawn');
    setValue(modal.querySelector('input[name="mfa-enable-code"]'), await totp(secretEl.innerText)); await sleep(100);
    button(modal, 'Turn on').click();
    await waitFor(() => modal.querySelectorAll('.mfa-codes span').length === 10, 8000, '10 recovery codes shown');
    await waitFor(() => /On · 10 recovery codes left/.test(modal.innerText.replace(/\s+/g, ' ')), 5000, 'status on');
    // Off again (password), so the test administrator keeps signing in with the password alone.
    setValue(pw(), window.__smokePass); await sleep(100);
    button(modal, 'Turn off').click();
    await waitFor(() => !modal.querySelector('.mfa-codes') && /Off/.test(modal.querySelector('.mfa-box .server-line').innerText), 8000, 'turned off');
    button(modal, 'Close').click();
    await sleep(200);
  });

  await step('Documents: a folder, an uploaded file with a title, found by the text inside it, then moved to the trash', async () => {
    const rail = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Documents');
    if (!rail) throw new Error('no Documents in the rail');
    rail.click();
    const page = await waitFor(() => { const p = pane(); return p && p.querySelector('.docs-page'); }, 10000, 'Documents page');
    button(page, 'Folder').click();
    let m = await waitFor(() => Array.from(document.querySelectorAll('.modal')).find((x) => /Name of the new folder/.test(x.innerText)), 5000, 'folder dialog');
    setValue(m.querySelector('input'), 'UI Folder'); await sleep(100);
    button(m, 'Create folder').click();
    await waitFor(() => Array.from(page.querySelectorAll('.docs-folder.on')).some((x) => /UI Folder/.test(x.innerText)), 8000, 'new folder chosen');
    // Upload: the file input of the page gets a file, as when the user picks one.
    const input = page.querySelector('input[type=file][multiple]');
    const dt = new DataTransfer();
    dt.items.add(new File(['Scenario checklist: torque the bolts to 45 Nm.\n'], 'ui-note.txt', { type: 'text/plain' }));
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    const row = await waitFor(() => Array.from(page.querySelectorAll('.docs-list tbody tr')).find((r) => /ui-note\.txt/.test(r.innerText)), 10000, 'uploaded file listed');
    row.click();
    const title = await waitFor(() => page.querySelector('input[name="doc-title"]'), 5000, 'details form');
    setValue(title, 'UI torque note'); await sleep(100);
    button(page, 'Save details').click();
    await waitFor(() => Array.from(page.querySelectorAll('.docs-list tbody tr')).some((r) => /UI torque note/.test(r.innerText)), 8000, 'title shown in the list');
    // Search by a word inside the file.
    const search = page.querySelector('.docs-search input');
    setValue(search, 'torque the bolts'); key(search, 'Enter');
    await waitFor(() => /Found: torque the bolts/.test(page.innerText) && Array.from(page.querySelectorAll('.docs-list tbody tr')).some((r) => /UI torque note/.test(r.innerText)), 8000, 'found by its text');
    button(page.querySelector('.docs-detail'), 'Trash').click();
    await waitFor(() => !Array.from(page.querySelectorAll('.docs-list tbody tr')).some((r) => /UI torque note/.test(r.innerText)), 8000, 'gone from the list');
    Array.from(page.querySelectorAll('.docs-folder')).find((x) => x.innerText.trim() === 'Trash').click();
    await waitFor(() => Array.from(page.querySelectorAll('.docs-list tbody tr')).some((r) => /UI torque note/.test(r.innerText)), 8000, 'in the trash');
  });

  await step('Report Schedules: a report is scheduled, run now, its Excel file saved in Documents, then the schedule is deleted', async () => {
    const rail = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Report Schedules');
    if (!rail) throw new Error('no Report Schedules in the rail');
    rail.click();
    const page = await waitFor(() => { const p = pane(); return p && /Reports that run by themselves/.test(p.innerText) && Array.from(p.querySelectorAll('button')).find((b) => b.innerText.trim() === 'New Schedule' && !b.disabled) ? p : null; }, 10000, 'Report Schedules page');
    button(page, 'New Schedule').click();
    let m = await waitFor(() => Array.from(document.querySelectorAll('.modal')).find((x) => /New Report Schedule/.test(x.innerText) && x.querySelector('select')), 5000, 'report choice');
    const sel = m.querySelector('select');
    const opt = Array.from(sel.options).find((o) => /RPT_UiPress/.test(o.text));
    if (!opt) throw new Error('RPT_UiPress not offered: ' + Array.from(sel.options).map((o) => o.text).join(' | '));
    setValue(sel, opt.value); await sleep(100);
    button(m, 'Next').click();
    m = await waitFor(() => Array.from(document.querySelectorAll('.modal')).find((x) => /New Report Schedule: UI press report/.test(x.innerText)), 5000, 'schedule dialog');
    setValue(m.querySelector('input'), 'UI press daily'); await sleep(100);
    button(m, 'Create').click();
    const row = await waitFor(() => Array.from(page.querySelectorAll('tbody tr')).find((r) => /UI press daily/.test(r.innerText)), 8000, 'schedule listed');
    if (!/Excel/.test(row.innerText) || !/RPT_UiPress/.test(row.innerText)) throw new Error('row: ' + row.innerText);
    row.querySelector('button[title="Run now"]').click();
    await waitFor(() => { const r = Array.from(page.querySelectorAll('tbody tr')).find((x) => /UI press daily/.test(x.innerText)); return r && /30 row\(s\)/.test(r.innerText); }, 15000, 'run recorded with 30 rows');
    // The workbook is in Documents › Reports.
    Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Documents').click();
    const docs = await waitFor(() => { const p = pane(); return p && p.querySelector('.docs-page'); }, 10000, 'Documents page');
    const folder = await waitFor(() => Array.from(docs.querySelectorAll('.docs-folder')).find((x) => /^Reports/.test(x.innerText.trim())), 8000, 'Reports folder');
    folder.click();
    await waitFor(() => Array.from(docs.querySelectorAll('.docs-list tbody tr')).some((r) => /UI press report .*\.xlsx/.test(r.innerText)), 8000, 'the Excel file in Reports');
    Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Report Schedules').click();
    const page2 = await waitFor(() => { const p = pane(); return p && /Reports that run by themselves/.test(p.innerText) ? p : null; }, 10000, 'back to schedules');
    const row2 = await waitFor(() => Array.from(page2.querySelectorAll('tbody tr')).find((r) => /UI press daily/.test(r.innerText)), 8000, 'schedule row');
    row2.querySelector('button[title="Delete"]').click();
    m = await waitFor(() => Array.from(document.querySelectorAll('.modal')).find((x) => /Delete Report Schedule/.test(x.innerText)), 5000, 'delete confirm');
    button(m, 'Delete').click();
    await waitFor(() => !Array.from(page2.querySelectorAll('tbody tr')).some((r) => /UI press daily/.test(r.innerText)), 8000, 'schedule deleted');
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

  await step('Data model behaviour: a table becomes the lines of a document (relation added in one click) and the document gets a total of its lines', async () => {
    await open('Database', 'DM_UiDocs');
    button(pane().querySelector('.tabs'), 'Behaviour').click();
    const pick = async (re) => (await waitFor(() => Array.from(pane().querySelectorAll('.behaviour-list .list-row')).find((r) => re.test(r.innerText.trim())), 5000, 'table ' + re)).click();
    const panel = () => Array.from(pane().querySelectorAll('.behaviour .panel')).find((p) => p.querySelector('header').innerText.trim() === 'Document lines');
    await pick(/^ui_doc_line/);
    (await waitFor(() => panel(), 5000, 'Document lines panel')).querySelector('header button.toggle').click();
    await waitFor(() => panel() && panel().querySelectorAll('.form-grid select').length >= 2, 5000, 'Document lines settings');
    const sel = panel().querySelectorAll('.form-grid select');
    if (sel[0].value !== 'ui_doc' || sel[1].value !== 'ui_doc_id') throw new Error('document and link column guessed: ' + sel[0].value + ' / ' + sel[1].value);
    await waitFor(() => /need the relation ui_doc_line\.ui_doc_id → ui_doc\.id/.test(panel().innerText), 3000, 'missing relation shown');
    button(panel(), 'Add the relation').click();
    await waitFor(() => !panel().querySelector('.warn-box'), 3000, 'relation added');
    await pick(/^ui_doc\d*$/); await sleep(150);
    await waitFor(() => /ui_doc_line hold its lines/.test(panel().innerText), 3000, 'the document knows its lines');
    setValue(panel().querySelector('.rel-add select'), 'total'); await sleep(200);
    const row = await waitFor(() => Array.from(panel().querySelectorAll('tbody tr')).find((r) => r.querySelector('td').innerText.trim() === 'total'), 3000, 'total row');
    const rs = row.querySelectorAll('select');
    if (rs[0].value !== 'sum' || rs[1].value !== 'ui_doc_line' || rs[2].value !== 'amount') throw new Error('total defaults: ' + Array.from(rs).map((x) => x.value).join(' '));
    // The document number: the next number of a sequence, set without code.
    const cv = Array.from(pane().querySelectorAll('.behaviour .panel')).find((p) => p.querySelector('header').innerText.trim() === 'Computed values');
    const noRow = () => Array.from(cv.querySelectorAll('tbody tr')).find((r) => r.querySelector('td').innerText.trim() === 'no');
    setValue(noRow().querySelector('.value-source select'), 'sequence'); await sleep(150);
    setValue(await waitFor(() => noRow().querySelector('.value-source input'), 3000, 'prefix box'), 'UI-'); await sleep(150);
    if (!/UI-00001/.test(noRow().innerText)) throw new Error('number preview: ' + noRow().innerText);
    // Print layout: turned on, a note typed; the preview shows the lines table and the total.
    const pp = () => Array.from(pane().querySelectorAll('.behaviour .panel')).find((p) => p.querySelector('header').innerText.trim().indexOf('Print layout') === 0);
    pp().querySelector('header button.toggle').click(); await sleep(200);
    // The note is text plus a document value picked from "+ value" (no typed {column}).
    const noteField = () => Array.from(pp().querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').textContent.trim() === 'Note at the bottom');
    const noteIn = await waitFor(() => noteField() && noteField().querySelector('input'), 3000, 'note box');
    if (noteIn.classList.contains('xb-in')) {
      setValue(noteIn, 'Thank you for order '); await sleep(150);
      setValue(await waitFor(() => noteField().querySelector('select.xb-add'), 3000, 'note value picker'), 'no'); await sleep(150);
      if (!noteField().querySelector('.xb-chip')) throw new Error('the note shows no value chip');
    } else { setValue(noteIn, 'Thank you for order {{ no }}'); await sleep(150); } // expert mode: the template as text
    button(pp(), 'Preview').click();
    const frame = await waitFor(() => pp().querySelector('iframe.print-preview'), 3000, 'preview');
    const html = frame.getAttribute('srcdoc') || frame.srcdoc;
    if (!/<h3>Lines<\/h3>/.test(html) || !/Thank you for order NO/.test(html) || !/class="totals"/.test(html)) throw new Error('print preview: ' + html.replace(/<style>[\s\S]*<\/style>/, '').slice(0, 400));
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'model saved as v2');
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
    // No JSON: a filter line from pickers (temp is not empty: every row) and the algorithm's setting as a number field.
    button(modal, 'Add filter').click();
    const fl = await waitFor(() => modal.querySelector('.model-filters .row'), 3000, 'filter line');
    setValue(fl.querySelectorAll('select')[0], 'temp'); await sleep(50);
    setValue(fl.querySelectorAll('select')[1], 'notnull'); await sleep(50);
    if (fl.querySelector('input')) throw new Error('"is not empty" still asks for a value');
    if (modal.querySelector('.jsonbox, .vf-group')) throw new Error('the model dialog still shows a JSON box');
    const smooth = Array.from(modal.querySelectorAll('.model-params label')).find((l) => /Smoothing/.test(l.innerText));
    if (!smooth) throw new Error('no Smoothing setting for the linear model');
    setValue(smooth.querySelector('input'), '0.001'); await sleep(50);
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
    setValue(proj, (await waitFor(() => Array.from(proj.options).find((o) => /UiTests/.test(o.text)), 8000, 'project UiTests in the build dialog')).value);
    await waitFor(() => /Setup on install/i.test(modal.innerText), 3000, 'setup editor');
    await sleep(1200); // the newest version's setup (none yet) has loaded
    button(modal, 'Add permission').click(); await sleep(100);
    const setupBox = modal.querySelector('.pkg-setup');
    const pin = setupBox.querySelectorAll('table.grid-table')[0].querySelectorAll('input');
    setValue(pin[0], 'uitests.view'); setValue(pin[1], 'See the UI tests'); await sleep(100);
    button(modal, 'Add role').click(); await sleep(100);
    const rin = setupBox.querySelectorAll('table.grid-table')[1].querySelectorAll('input');
    setValue(rin[0], 'ui_viewer'); setValue(rin[1], 'UI viewer'); await sleep(100);
    // The role's permissions are picked, not typed as a list: this package's own, then one Eagle Engine already has.
    const permPick = () => setupBox.querySelectorAll('table.grid-table')[1].querySelector('select');
    setValue(await waitFor(() => { const s = permPick(); return s && Array.from(s.options).some((o) => o.value === 'uitests.view') && s; }, 3000, 'permission picker'), 'uitests.view'); await sleep(100);
    setValue(await waitFor(() => { const s = permPick(); return s && Array.from(s.options).some((o) => o.value === 'executions.view') && s; }, 5000, 'known permissions'), 'executions.view'); await sleep(100);
    if (!/uitests\.view/.test(setupBox.innerText) || !/executions\.view/.test(setupBox.innerText)) throw new Error('role permissions: ' + setupBox.innerText);
    if (!modal.querySelector('.dep-picker')) throw new Error('no dependency picker in the build dialog');
    button(modal, 'Build').click();
    await waitFor(() => !document.querySelector('.modal'), 15000, 'package built');
  });
  await step('Module Store: a module from the store folder is installed with its install plan; extensions are listed', async () => {
    const tab = (label) => Array.from(pane().querySelectorAll('.packages > .tabs button')).find((b) => b.textContent.trim() === label);
    await waitFor(() => tab('Module Store'), 5000, 'Module Store tab'); tab('Module Store').click();
    const card = await waitFor(() => Array.from(pane().querySelectorAll('.store-card')).find((c) => /StoreDemo/.test(c.innerText) && /A demo module from the module store/.test(c.innerText)), 8000, 'StoreDemo card');
    if (!/Demo/.test(card.innerText) || !/new/i.test(card.innerText)) throw new Error('card: ' + card.innerText);
    button(card, 'Install').click();
    const modal = await waitFor(() => { const m = document.querySelector('.modal'); return m && /Nothing else is needed/.test(m.innerText) && m; }, 8000, 'install plan');
    button(modal, 'Install').click();
    await waitFor(() => !document.querySelector('.modal'), 20000, 'installed');
    await waitFor(() => Array.from(pane().querySelectorAll('.store-card')).some((c) => /StoreDemo/.test(c.innerText) && /installed/i.test(c.innerText)), 8000, 'card shows installed');
    // A standard ERP module: it ships with Eagle Engine; installing Selling installs the modules it needs first.
    const erp = await waitFor(() => Array.from(pane().querySelectorAll('.store-card')).find((c) => /ERP_Selling/.test(c.innerText)), 8000, 'ERP_Selling card');
    if (!erp.querySelector('.store-standard') || !/needs ERP_Base \^1\.0\.0/.test(erp.innerText)) throw new Error('standard card: ' + erp.innerText);
    button(erp, 'Install').click();
    const pm = await waitFor(() => { const m = document.querySelector('.modal'); return m && /ERP_Stock/.test(m.innerText) && m; }, 15000, 'ERP install plan');
    const order = Array.from(pm.querySelectorAll('tbody tr')).map((r) => r.querySelectorAll('td')[1].innerText.trim()).join(' > ');
    if (order !== 'ERP_Base > ERP_Accounts > ERP_Stock > ERP_Selling') throw new Error('install order: ' + order);
    button(pm, 'Install 4 packages').click();
    await waitFor(() => !document.querySelector('.modal'), 120000, 'ERP modules installed');
    await waitFor(() => Array.from(pane().querySelectorAll('.store-card')).some((c) => /ERP_Accounts/.test(c.innerText) && /installed/i.test(c.innerText)), 8000, 'ERP_Accounts installed');
    tab('Extensions').click();
    await waitFor(() => /DM_Erp/.test(pane().innerText) && /ERP_Selling/.test(pane().innerText), 8000, 'ERP extensions listed');
    tab('Packages').click();
    // The build dialog offers extensions of installed packages' resources.
    button(pane(), 'Build from project').click();
    const bm = await waitFor(() => document.querySelector('.modal'), 5000, 'build dialog');
    const ext = await waitFor(() => Array.from(bm.querySelectorAll('.pkg-setup')).find((x) => x.querySelector('h4') && /^extensions/i.test(x.querySelector('h4').innerText.trim())), 5000, 'extension editor');
    await waitFor(() => Array.from(ext.querySelectorAll('select option')).some((o) => /StoreDemo › datamodel DM_StoreDemo/.test(o.text)), 8000, 'StoreDemo data model offered');
    button(bm, 'Cancel').click(); await sleep(200);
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
