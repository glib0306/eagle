// Runs inside the Eagle IIMS IDE window (test/run.js): the IDE shell. The notification centre (inbox messages and open
// tasks, live), the AI assistant (answered by the fake local model test/run.js starts, with the open design sent),
// the new command palette commands, a closed tab reopened, and the open tabs reopened after signing out and in.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const pane = () => Array.from(document.querySelectorAll('.editor-pane')).find((p) => p.style.display !== 'none');
  const waitFor = async (fn, ms, what) => {
    const until = Date.now() + (ms || 15000);
    for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() > until) throw new Error('Timed out: ' + what); await sleep(100); }
  };
  const setValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (el, k, o) => el.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, o || {})));
  const button = (root, label) => {
    const b = Array.from(root.querySelectorAll('button')).find((x) => x.innerText.trim() === label && !x.disabled);
    if (!b) throw new Error('No enabled button "' + label + '"');
    return b;
  };
  const step = async (name, fn) => {
    const t = Date.now();
    try { const detail = await fn(); results.push({ name, ok: true, ms: Date.now() - t, detail: detail || null }); }
    catch (e) { results.push({ name, ok: false, error: e.message, screen: document.body.innerText.slice(0, 300) }); }
  };
  const open = async (studio, code) => {
    const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === studio);
    nav.click();
    const row = await waitFor(() => Array.from(pane().querySelectorAll('tr.clickable')).find((r) => r.innerText.indexOf(code) >= 0), 10000, code + ' in ' + studio);
    row.click();
    await waitFor(() => Array.from(document.querySelectorAll('.etab.on')).some((t) => t.innerText.indexOf(code) >= 0), 8000, 'tab ' + code);
    await sleep(500);
  };
  const tabTitles = () => Array.from(document.querySelectorAll('.etab')).map((t) => t.innerText.trim());
  const activeTab = () => { const t = document.querySelector('.etab.on'); return t ? t.innerText.trim() : ''; };
  const palette = async (q) => {
    key(window, 'P', { ctrlKey: true, shiftKey: true });
    const input = await waitFor(() => document.querySelector('.cmdpal-input input'), 3000, 'command palette');
    setValue(input, '>' + q); await sleep(150);
    return input;
  };
  const paletteLabels = () => Array.from(document.querySelectorAll('.cmdpal-item .pl-label')).map((x) => x.innerText.trim());

  await step('Notification centre: unread messages and open tasks counted on the bell; a message read, an approval approved, a new message arrives live, all read', async () => {
    const count = await waitFor(() => document.querySelector('.notif-count'), 10000, 'count on the bell');
    if (!(Number(count.innerText) >= 2)) throw new Error('count ' + count.innerText);
    document.querySelector('.notif-root .notif-bell').click();
    const panel = await waitFor(() => document.querySelector('.notif-panel'), 3000, 'panel');
    await waitFor(() => /UiShell note/.test(panel.innerText) && /UiShell approval/.test(panel.innerText), 8000, 'message and task listed');
    const msg = Array.from(panel.querySelectorAll('.notif-item.msg')).find((x) => /UiShell note/.test(x.innerText));
    if (!msg.classList.contains('unread')) throw new Error('the new message is not unread');
    msg.click();
    await waitFor(() => { const m = Array.from(document.querySelectorAll('.notif-item.msg')).find((x) => /UiShell note/.test(x.innerText)); return m && !m.classList.contains('unread') && /the body of the note/.test(m.innerText); }, 8000, 'message read and its text shown');
    const task = Array.from(panel.querySelectorAll('.notif-item.task')).find((x) => /UiShell approval/.test(x.innerText));
    button(task, 'Approve').click();
    await waitFor(() => !Array.from(document.querySelectorAll('.notif-panel .notif-item.task')).some((x) => /UiShell approval/.test(x.innerText)), 8000, 'approved task gone');
    // A message sent now (as another sender would) arrives without reopening anything.
    await window.eagleide.api('POST', '/api/messages', { to: 'admin', title: 'UiShell live', body: 'sent while the panel is open' });
    await waitFor(() => /UiShell live/.test(document.querySelector('.notif-panel').innerText), 8000, 'live message listed');
    await waitFor(() => Array.from(document.querySelectorAll('.toast')).some((t) => /New message: UiShell live/.test(t.innerText)), 5000, 'toast for the live message');
    button(document.querySelector('.notif-panel'), 'Mark all read').click();
    await waitFor(() => !document.querySelector('.notif-item.unread'), 8000, 'all read');
    document.querySelector('.statusbar').click();
    await waitFor(() => !document.querySelector('.notif-panel'), 3000, 'closed by a click outside');
    return 'bell count was ' + count.innerText;
  });

  await step('Command palette: the new commands (tabs, notifications, AI assistant, tests, reports, Generate App) are listed and run', async () => {
    const want = ['File: Reopen closed tab', 'File: Close other tabs', 'File: Close all tabs', 'View: Notifications', 'View: Show AI assistant', 'Build: Run tests (Simulation)', 'Build: New report…', 'Build: Scheduled reports', 'Build: Generate application with AI…'];
    const input = await palette('');
    const all = paletteLabels();
    const missing = want.filter((w) => all.indexOf(w) < 0);
    if (missing.length) throw new Error('missing commands: ' + missing.join(', '));
    setValue(input, '>run tests'); await sleep(150);
    key(input, 'Enter');
    await waitFor(() => /Simulation/.test(activeTab()), 8000, 'Simulation studio opened by Run tests');
    await palette('scheduled reports'); key(document.querySelector('.cmdpal-input input'), 'Enter');
    await waitFor(() => /Report/i.test(activeTab()) && pane() && /schedule/i.test(pane().innerText), 8000, 'scheduled reports page');
    return want.length + ' commands';
  });

  await step('AI assistant: opened from the palette, the local model answers about the open design, then without it; copy and a new conversation', async () => {
    await open('Business Script', 'BS_UiSum');
    const input = await palette('ai assistant');
    key(input, 'Enter');
    const panel = await waitFor(() => document.querySelector('.assistant'), 3000, 'assistant panel');
    const ctx = panel.querySelector('.assistant-ctx:not(.kb)');
    if (!/BS_UiSum/.test(ctx.innerText) || !ctx.querySelector('input').checked) throw new Error('the open design is not offered: ' + ctx.innerText);
    if (!Array.from(panel.querySelectorAll('.assistant-ctx')).some((l) => /knowledge base/.test(l.innerText) && l.querySelector('input').checked)) throw new Error('knowledge base not offered');
    setValue(panel.querySelector('textarea'), 'How do I make an approval workflow?');
    button(panel, 'Send').click();
    const a1 = await waitFor(() => { const l = panel.querySelectorAll('.assistant-line.assistant:not(.wait)'); return l.length === 1 && l[0]; }, 15000, 'first answer');
    if (!/pong: How do I make an approval workflow\?/.test(a1.innerText) || !/design: BS_UiSum/.test(a1.innerText) || !/tab: BS_UiSum/.test(a1.innerText) || !/kb: yes/.test(a1.innerText)) throw new Error('first answer: ' + a1.innerText);
    // The passages the knowledge base gave the model are listed under the answer (the how-to article on workflows).
    const srcs = a1.querySelector('.assistant-sources');
    if (!srcs || !/Workflows and approvals/.test(srcs.innerText)) throw new Error('sources: ' + (srcs ? srcs.innerText : 'none'));
    ctx.querySelector('input').click(); await sleep(100);
    panel.querySelector('.assistant-ctx.kb input').click(); await sleep(100);
    setValue(panel.querySelector('textarea'), 'And now?');
    key(panel.querySelector('textarea'), 'Enter', { ctrlKey: true });
    const a2 = await waitFor(() => { const l = panel.querySelectorAll('.assistant-line.assistant:not(.wait)'); return l.length === 2 && l[1]; }, 15000, 'second answer (Ctrl+Enter)');
    if (!/pong: And now\?/.test(a2.innerText) || !/design: none/.test(a2.innerText) || !/history: 3/.test(a2.innerText) || !/kb: no/.test(a2.innerText)) throw new Error('second answer: ' + a2.innerText);
    panel.querySelector('.assistant-meta button').click();
    await waitFor(() => Array.from(document.querySelectorAll('.toast')).some((t) => /Copied/.test(t.innerText)), 3000, 'copied');
    panel.querySelector('button[title="Start a new conversation"]').click();
    await waitFor(() => !panel.querySelector('.assistant-line') && panel.querySelector('.assistant-hint'), 3000, 'conversation cleared');
    key(window, 'A', { ctrlKey: true, shiftKey: true });
    await waitFor(() => !document.querySelector('.assistant'), 3000, 'closed with Ctrl+Shift+A');
    return 'two answers';
  });

  await step('Tabs: a closed tab comes back with Ctrl+Shift+T; after signing out and in again the open tabs and the active one are reopened', async () => {
    await open('Workflow', 'WF_UiFlow');
    const sum = Array.from(document.querySelectorAll('.etab')).find((t) => /BS_UiSum/.test(t.innerText));
    if (!sum) throw new Error('BS_UiSum tab not open: ' + tabTitles().join(' | '));
    sum.querySelector('.x').click();
    await waitFor(() => !tabTitles().some((t) => /BS_UiSum/.test(t)), 3000, 'tab closed');
    key(window, 'T', { ctrlKey: true, shiftKey: true });
    await waitFor(() => /BS_UiSum/.test(activeTab()), 3000, 'reopened and active');
    Array.from(document.querySelectorAll('.etab')).find((t) => /WF_UiFlow/.test(t.innerText)).click();
    await sleep(300);
    const before = tabTitles();
    const fileMenu = Array.from(document.querySelectorAll('.menubar .menu-root > button')).find((b) => b.innerText.trim() === 'File');
    fileMenu.click(); await sleep(150);
    Array.from(document.querySelectorAll('.menubar .menu button')).find((b) => /^Sign out/.test(b.innerText.trim())).click();
    const card = await waitFor(() => document.querySelector('.login-card input[type=password]') && document.querySelector('.login-card'), 10000, 'sign-in form');
    const user = card.querySelector('input[autocomplete=username]');
    if (user && !user.value) setValue(user, 'admin');
    setValue(card.querySelector('input[type=password]'), window.__smokePass); await sleep(100);
    button(card, 'Sign in').click();
    await waitFor(() => document.querySelector('.app .etab'), 15000, 'signed in again');
    await sleep(800);
    const after = tabTitles();
    if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error('tabs ' + JSON.stringify(after) + ' instead of ' + JSON.stringify(before));
    if (!/WF_UiFlow/.test(activeTab())) throw new Error('active tab ' + activeTab());
    await waitFor(() => pane() && pane().innerText.length > 50, 8000, 'the reopened workflow is shown');
    return after.length + ' tabs reopened: ' + after.join(', ');
  });

  await step('User Groups: a group added in Administer, a role and a member ticked and saved; the member holds the role', async () => {
    const api = async (m, u, b) => { const r = await window.eagleide.api(m, '/api' + u, b); return r.body !== undefined ? r.body : r; };
    const pw = 'UiGroup#Member2026';
    await window.eagleide.api('POST', '/api/users', { username: 'ui_grp_member', displayName: 'UI Group Member', password: pw, roleIds: [], mustChangePassword: false });
    const rail = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Administer');
    rail.click();
    await waitFor(() => pane() && pane().querySelector('.hub.sectioned > .tabs.vertical'), 8000, 'Administer section menu');
    const sec = await waitFor(() => Array.from(pane().querySelectorAll('.hub.sectioned > .tabs button')).find((x) => x.textContent.trim() === 'User Groups'), 5000, 'User Groups section');
    sec.click();
    const page = await waitFor(() => pane().querySelector('.groups-page'), 8000, 'User Groups page');
    button(page.querySelector('.page-head') || page, 'Add Group').click();
    const modal = await waitFor(() => document.querySelector('.modal'), 5000, 'Add dialog');
    const field = (label) => Array.from(modal.querySelectorAll('.field')).find((f) => f.querySelector('span').innerText.replace(' *', '').trim() === label).querySelector('input, textarea');
    setValue(field('Group code'), 'ui_shift_leads'); setValue(field('Group name'), 'UI shift leads');
    button(modal, 'Add Group').click();
    await waitFor(() => !document.querySelector('.modal') && /UI shift leads/.test(page.innerText), 8000, 'group created and shown');
    const row = (cls, re) => Array.from(page.querySelectorAll(cls + ' .tree-row')).find((r) => re.test(r.innerText));
    (await waitFor(() => row('.group-roles', /^Developer/), 5000, 'Developer role row')).querySelector('input').click();
    (await waitFor(() => row('.group-members', /UI Group Member/), 5000, 'member row')).querySelector('input').click();
    await sleep(150);
    button(page, 'Save').click();
    let saved = null;
    for (let i = 0; i < 80 && !saved; i++) { const list = await api('GET', '/user-groups'); saved = (list.items || []).find((x) => x.code === 'ui_shift_leads' && x.members.length === 1 && x.roles.length === 1); if (!saved) await sleep(100); }
    if (!saved || saved.roles[0].code !== 'developer' || saved.members[0].username !== 'ui_grp_member') throw new Error('saved: ' + JSON.stringify(saved));
    await window.eagleide.api('DELETE', '/api/user-groups/' + saved.id);
    return 'group ' + saved.code + ' gives ' + saved.roles[0].name + ' to ' + saved.members[0].username;
  });

  await step('Relationships: many to many adds a link table with a key to each table; one to one makes the key unique', async () => {
    const pr = await window.eagleide.api('GET', '/api/projects');
    const projects = (pr.body || pr).items || pr.body || [];
    const pid = Array.isArray(projects) && projects.length ? projects[0].id : null;
    const idc = { name: 'id', type: 'int', unsigned: true, primary: true, autoIncrement: true };
    await window.eagleide.api('POST', '/api/resources', { kind: 'datamodel', code: 'DM_UiRel', name: 'UI relations', projectId: pid, content: { tables: [
      { name: 'ui_rel_emp', columns: [idc, { name: 'name', type: 'varchar', length: 60 }, { name: 'badge_id', type: 'int', unsigned: true, nullable: true }] },
      { name: 'ui_rel_course', columns: [idc, { name: 'title', type: 'varchar', length: 60 }] },
      { name: 'ui_rel_badge', columns: [idc, { name: 'code', type: 'varchar', length: 20 }] }], relations: [] } });
    await open('Database', 'DM_UiRel');
    const tab = await waitFor(() => Array.from(pane().querySelectorAll('.tabs button')).find((b) => /^Relationships/.test(b.textContent.trim())), 5000, 'Relationships tab');
    tab.click();
    const bar = await waitFor(() => pane().querySelector('.rel-types'), 5000, 'relationship form');
    const sel = () => Array.from(pane().querySelector('.rel-types').querySelectorAll('select'));
    const choose = (el, v) => { const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value'); d.set.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); };
    choose(sel()[0], 'many-to-many'); await sleep(100);
    choose(sel()[1], 'ui_rel_emp'); await sleep(100);
    choose(sel()[2], 'ui_rel_course'); await sleep(100);
    button(pane().querySelector('.rel-types'), 'Add relationship').click();
    await waitFor(() => pane().querySelectorAll('tr.rel-row').length === 2 && /N : M/.test(pane().querySelector('tr.rel-row .rel-card').innerText), 5000, 'two link relationships');
    if (!/ui_rel_emp_ui_rel_course\.ui_rel_emp_id/.test(pane().innerText)) throw new Error('link table: ' + pane().querySelector('.grid-table').innerText);
    choose(sel()[0], 'one-to-one'); await sleep(100);
    choose(sel()[1], 'ui_rel_emp'); await sleep(100);
    choose(sel()[2], 'badge_id'); await sleep(100);
    choose(sel()[3], 'ui_rel_badge'); await sleep(100);
    choose(sel()[4], 'id'); await sleep(100);
    button(pane().querySelector('.rel-types'), 'Add relationship').click();
    await waitFor(() => Array.from(pane().querySelectorAll('tr.rel-row .rel-card')).some((c) => c.innerText.trim() === '1 : 1'), 5000, 'one to one listed');
    button(pane().querySelector('.designer-head'), 'Save').click();
    await waitFor(() => /· v2/.test(pane().querySelector('.designer-head').innerText), 10000, 'model saved as v2');
    const list = await window.eagleide.api('GET', '/api/resources?kind=datamodel');
    const dm = ((list.body || list).items || []).find((x) => x.code === 'DM_UiRel');
    const full = await window.eagleide.api('GET', '/api/resources/' + dm.id);
    const c = (full.body || full).content;
    const link = c.tables.find((t) => t.junction);
    const emp = c.tables.find((t) => t.name === 'ui_rel_emp');
    if (!link || c.relations.length !== 3 || !emp.columns.find((x) => x.name === 'badge_id').unique || !c.relations.some((r) => r.kind === 'one-to-one')) throw new Error('saved model: ' + JSON.stringify(c).slice(0, 600));
    const plan = await window.eagleide.api('POST', '/api/datamodels/sql', { content: c });
    if (((plan.body || plan).errors || []).length) throw new Error('model errors: ' + JSON.stringify((plan.body || plan).errors));
    return 'link table ' + link.name + ', ' + c.relations.length + ' relationships, valid';
  });

  await step('Split editor and workspaces: two tabs side by side, focus follows the click, sides swapped and resized; a workspace saved, another opened, then back', async () => {
    const confirm0 = window.confirm; window.confirm = () => true;
    const shown = () => Array.from(document.querySelectorAll('.editor-pane')).filter((p) => p.style.display !== 'none');
    const title = (side) => { const g = document.querySelector('.editor-pane.group-' + side + ' .group-title'); return g ? g.innerText.trim() : ''; };
    const run = async (label) => { const input = await palette(label); await sleep(100); key(input, 'Enter'); await sleep(250); };
    try {
      await open('Workflow', 'WF_UiFlow');
      key(window, '\\', { ctrlKey: true });
      await waitFor(() => document.querySelector('.editor-host.split'), 3000, 'the editor split');
      if (shown().length !== 2) throw new Error(shown().length + ' editors shown');
      if (!/WF_UiFlow/.test(title('right'))) throw new Error('right side shows ' + title('right'));
      const leftName = title('left');
      if (!leftName || /WF_UiFlow/.test(leftName)) throw new Error('left side shows ' + leftName);
      document.querySelector('.editor-pane.group-left').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await waitFor(() => document.querySelector('.editor-pane.group-left.focused') && activeTab().indexOf(leftName) >= 0, 3000, 'focus on the left editor');
      await run('Move editor to the other side');
      await waitFor(() => /WF_UiFlow/.test(title('left')) && title('right').indexOf(leftName) >= 0, 3000, 'sides swapped');
      const host = document.querySelector('.editor-host'); const r = host.getBoundingClientRect();
      document.querySelector('.split-bar').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.left + r.width / 2 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width * 0.3 }));
      window.dispatchEvent(new MouseEvent('mouseup', {}));
      await waitFor(() => /^(29|30|31)/.test(document.querySelector('.editor-pane.group-right').style.left), 3000, 'widths changed by dragging');
      // Workspace "Flow work": these tabs with the split.
      await run('Workspaces…');
      let modal = await waitFor(() => document.querySelector('.modal'), 3000, 'Workspaces dialog');
      setValue(modal.querySelector('.ws-save input'), 'Flow work'); await sleep(100);
      button(modal, 'Save the open tabs').click();
      await waitFor(() => modal.querySelector('tr[data-workspace="Flow work"]'), 3000, 'Flow work listed');
      modal.querySelector('.modal-head .x').click(); await sleep(200);
      const flowTabs = tabTitles();
      // Workspace "Data work": only the Database studio.
      await run('Close all tabs');
      await waitFor(() => !document.querySelector('.editor-host.split') && tabTitles().length === 1, 3000, 'tabs closed, split gone');
      const nav = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Database'); nav.click();
      await waitFor(() => tabTitles().length === 2, 5000, 'Database opened');
      await run('Workspaces…');
      modal = await waitFor(() => document.querySelector('.modal'), 3000, 'Workspaces dialog');
      setValue(modal.querySelector('.ws-save input'), 'Data work'); await sleep(100);
      button(modal, 'Save the open tabs').click();
      await waitFor(() => modal.querySelector('tr[data-workspace="Data work"]'), 3000, 'Data work listed');
      button(modal.querySelector('tr[data-workspace="Flow work"]'), 'Open').click();
      await waitFor(() => !document.querySelector('.modal') && document.querySelector('.editor-host.split'), 5000, 'Flow work opened with its split');
      if (JSON.stringify(tabTitles()) !== JSON.stringify(flowTabs)) throw new Error('tabs ' + JSON.stringify(tabTitles()) + ' instead of ' + JSON.stringify(flowTabs));
      if (!/Flow work/.test(document.querySelector('.statusbar').innerText)) throw new Error('status bar does not name the workspace');
      await run('Workspaces…');
      modal = await waitFor(() => document.querySelector('.modal'), 3000, 'Workspaces dialog');
      button(modal.querySelector('tr[data-workspace="Data work"]'), 'Open').click();
      await waitFor(() => tabTitles().length === 2 && !document.querySelector('.editor-host.split'), 5000, 'Data work opened');
      await run('Workspaces…');
      modal = await waitFor(() => document.querySelector('.modal'), 3000, 'Workspaces dialog');
      button(modal.querySelector('tr[data-workspace="Flow work"]'), 'Open').click();
      await waitFor(() => JSON.stringify(tabTitles()) === JSON.stringify(flowTabs), 5000, 'back to Flow work');
      key(window, '\\', { ctrlKey: true });
      await waitFor(() => !document.querySelector('.editor-host.split') && shown().length === 1, 3000, 'split closed');
      await run('Workspaces…');
      modal = await waitFor(() => document.querySelector('.modal'), 3000, 'Workspaces dialog');
      button(modal.querySelector('tr[data-workspace="Data work"]'), 'Delete').click();
      button(modal.querySelector('tr[data-workspace="Flow work"]'), 'Delete').click();
      await waitFor(() => !modal.querySelector('tr[data-workspace]'), 3000, 'workspaces deleted');
      modal.querySelector('.modal-head .x').click();
      return flowTabs.length + ' tabs in Flow work';
    } finally { window.confirm = confirm0; }
  });

  await step('Editor in a new window: a tab moved out of the main window shows its designer there, opening it again brings that window forward, Back to the main window returns the tab', async () => {
    const run = async (label) => { const input = await palette(label); await sleep(100); key(input, 'Enter'); await sleep(250); };
    const probe = async (o) => window.eagleide.popoutProbe(o);
    const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(250); } };
    await open('Workflow', 'WF_UiFlow');
    const before = tabTitles().length;
    // The Start Page stays in the main window.
    const home = Array.from(document.querySelectorAll('.etab')).find((t) => /Start Page/.test(t.innerText));
    await run('Move editor to a new window');
    await waitFor(() => !tabTitles().some((t) => /WF_UiFlow/.test(t)) && tabTitles().length === before - 1, 5000, 'tab left the main window');
    const list = await window.eagleide.popoutList();
    if (list.length !== 1 || !/^workflow:/.test(list[0])) throw new Error('editor windows ' + JSON.stringify(list));
    const shown = await until(async () => (await probe()).find((p) => /WF_UiFlow/.test(p.text) && /Back to the main window/.test(p.text) && /Connected/.test(p.text)), 20000, 'the designer in its window');
    if (!/WF_UiFlow/.test(shown.title)) throw new Error('window title ' + shown.title);
    // Opening the item again does not make a second editor in the main window.
    await open('Workflow', 'WF_UiFlow').catch(() => undefined);
    await sleep(800);
    if (tabTitles().some((t) => /WF_UiFlow/.test(t))) throw new Error('a second WF_UiFlow tab opened in the main window');
    if ((await window.eagleide.popoutList()).length !== 1) throw new Error('a second window opened');
    await probe({ id: list[0], click: 'Back to the main window' });
    await waitFor(() => /WF_UiFlow/.test(activeTab()), 8000, 'tab back in the main window and active');
    await until(async () => (await window.eagleide.popoutList()).length === 0, 5000, 'window closed');
    if (home) { home.click(); await sleep(200); key(window, 'O', { ctrlKey: true, shiftKey: true }); await sleep(600); if ((await window.eagleide.popoutList()).length) throw new Error('the Start Page was moved out'); }
    return 'moved out and back: ' + list[0];
  });

  await step('Screen readers (SRS 5.4): every visible icon button and field has a name, dialogs are announced as dialogs, the activity bar, editor area and editor tabs are landmarks', async () => {
    const visible = (el) => el.offsetParent !== null;
    const named = (el) => (el.textContent || '').trim() || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.labels && Array.from(el.labels).some((l) => l.textContent.trim()));
    await sleep(300);
    const bad = Array.from(document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')).filter((el) => visible(el) && !named(el));
    if (bad.length) throw new Error(bad.length + ' unnamed: ' + bad.slice(0, 5).map((b) => b.outerHTML.slice(0, 120)).join(' | '));
    if (document.querySelector('.studio-nav').getAttribute('aria-label') !== 'Activity bar') throw new Error('activity bar not named');
    if (document.querySelector('.editor-tabs').getAttribute('role') !== 'tablist') throw new Error('editor tabs are not a tab list');
    const on = document.querySelector('.etab.on');
    if (on.getAttribute('role') !== 'tab' || on.getAttribute('aria-selected') !== 'true') throw new Error('the active tab is not announced as selected');
    await palette('Keyboard shortcuts'); key(document.querySelector('.cmdpal-input input'), 'Enter');
    const dlg = await waitFor(() => document.querySelector('.modal[role=dialog]'), 5000, 'a dialog with role dialog');
    const label = dlg.getAttribute('aria-label') || '';
    key(window, 'Escape'); await sleep(300);
    const x = document.querySelector('.modal button.x'); if (x) x.click();
    return 'checked; dialog "' + label + '"';
  });

  return { results, failed: results.filter((r) => !r.ok).length };
})()
