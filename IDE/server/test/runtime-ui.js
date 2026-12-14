'use strict';
// Browser scenario for the Eagle App Runtime (run by test/browser.js inside Electron's Chromium, started by test/run.js).
// A clerk signs in, opens the SetupDemo application, works online and offline (network cut by Chromium's emulation),
// reloads while offline, syncs, resolves a conflict and runs an activity; Eagle Engine is checked over HTTP after each step.
const kit = require('./runtime-kit');

// Page helpers of this scenario, after the shared ones (runtime-kit.js).
const PRELUDE = `
const button = (root, label) => {
  const b = Array.from((root || document).querySelectorAll('button')).find((x) => text(x).indexOf(label) === 0 && !x.disabled);
  if (!b) throw new Error('No enabled button "' + label + '"');
  return b;
};
const nav = async (title) => {
  const b = await waitFor(() => Array.from(document.querySelectorAll('.nav-item')).find((x) => text(x).indexOf(title) === 0), 10000, 'menu item ' + title);
  b.click();
  await waitFor(() => text(document.querySelector('.screen-title')) === title || (title === 'Sync' && document.querySelector('.stats')), 10000, 'screen ' + title);
  await sleep(300);
};
const pill = () => document.querySelector('.conn');
const waiting = () => { const b = pill() && pill().querySelector('b'); return b ? Number(b.innerText) : 0; };
const toast = (re, ms) => waitFor(() => Array.from(document.querySelectorAll('.toast')).find((t) => re.test(t.innerText)), ms || 15000, 'message ' + re);
const rowWith = (re) => Array.from(document.querySelectorAll('tr.clickable')).find((r) => re.test(r.innerText));
const modal = () => waitFor(() => document.querySelector('.modal'), 8000, 'dialog');
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  const cat = async (code) => (await admin('POST', '/data/query', { table: 'setup_cat', filters: [{ column: 'code', value: code }] })).body.items[0] || null;
  const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + what); await new Promise((r) => setTimeout(r, 300)); } };

  await step('sign in; the applications the user may open are listed', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/');
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      if (document.querySelector('.login-card').innerText.indexOf('Server address') >= 0) throw new Error('served by Eagle Engine: no server address to ask');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      const card = await waitFor(() => Array.from(document.querySelectorAll('.app-card')).find((x) => /Setup desk/.test(x.innerText)), 15000, 'application card');
      return text(document.querySelector('.cards'));`);
  });

  await step('open the application: menu from its definition, data copied to the device', async () => {
    return ui(`Array.from(document.querySelectorAll('.app-card')).find((x) => /Setup desk/.test(x.innerText)).click();
      await waitFor(() => rowWith(/Gamma/), 20000, 'category rows');
      const groups = Array.from(document.querySelectorAll('.group-label')).map((g) => g.textContent);
      if (groups.join(',') !== 'Data,Actions,Work,Reports,Dashboards,Device') throw new Error('menu groups ' + groups);
      if (!/on this device/.test(document.querySelector('.toolbar').innerText)) throw new Error('rows should come from the device copy');
      if (getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() !== '#1f6fb2') throw new Error('brand colour not applied');
      return { title: text(document.querySelector('.topbar .title')), rows: document.querySelectorAll('tr.clickable').length, location: location.hash };`);
  });

  await step('online: a new row is saved on the device, sent at once and stamped by the server', async () => {
    await ui(`button(document, 'New').click(); const m = await modal();
      setValue(field('Code', m), 'F'); setValue(field('Name', m), 'Foxtrot'); button(m, 'Save').click();
      await toast(/Saved on this device/); await waitFor(() => rowWith(/Foxtrot/), 5000, 'new row');`);
    const row = await until(() => cat('F'), 15000, 'row F on the server');
    await ui(`await waitFor(() => waiting() === 0, 15000, 'nothing waiting');`);
    return { id: row.id, name: row.name };
  });

  await step('offline: a row waits on the device; read-only tables and online-only actions say so', async () => {
    await page.offline(true);
    return ui(`await waitFor(() => pill().classList.contains('off'), 10000, 'offline state');
      button(document, 'New').click(); const m = await modal();
      setValue(field('Code', m), 'G'); setValue(field('Name', m), 'Golf'); button(m, 'Save').click();
      await toast(/Saved on this device/); await waitFor(() => rowWith(/Golf/), 5000, 'offline row');
      await waitFor(() => waiting() === 1, 5000, 'one change waiting');
      await nav('Notes'); await waitFor(() => rowWith(/first/), 8000, 'notes from the device');
      if (Array.from(document.querySelectorAll('.toolbar button')).some((b) => text(b) === 'New')) throw new Error('notes are read-only in this application');
      await nav('Add note');
      if (!/needs the connection/.test(document.querySelector('.content').innerText)) throw new Error('offline note missing');
      if (!button(document.querySelector('.content'), 'Clear') || !Array.from(document.querySelectorAll('.content button')).find((b) => text(b) === 'Run').disabled) throw new Error('Run should be disabled offline');
      return 'ok';`);
  });

  await step('offline reload: the application and the waiting change come back from the device', async () => {
    await page.reload();
    return ui(`await waitFor(() => document.querySelector('.nav-item'), 20000, 'application from the device');
      await nav('Categories'); await waitFor(() => rowWith(/Golf/), 10000, 'offline row after reload');
      if (!/last opened on this device/.test(document.querySelector('.content').innerText)) throw new Error('cached-definition note missing');
      if (waiting() !== 1) throw new Error('waiting count ' + waiting());
      return 'ok';`);
  });

  await step('back online: the waiting row is sent and numbered by the server', async () => {
    await page.offline(false);
    await ui(`await waitFor(() => pill().classList.contains('on') && waiting() === 0, 30000, 'online and sent');`);
    const g = await until(() => cat('G'), 10000, 'row G on the server');
    return { id: g.id };
  });

  await step('conflict assistant: the name was changed on the device and in the office; column by column, the user keeps theirs', async () => {
    await page.offline(true);
    await ui(`await waitFor(() => pill().classList.contains('off'), 10000, 'offline');
      (await waitFor(() => rowWith(/Beta/), 5000, 'row Beta')).click(); const m = await modal();
      setValue(field('Name', m), 'Beta (phone)'); button(m, 'Save').click(); await toast(/Saved on this device/);`);
    const b = await cat('B');
    const put = await admin('PUT', '/data/tables/setup_cat/rows', { key: b.id, values: { name: 'Beta (office)' } });
    if (put.status !== 200) throw new Error(put.text);
    await page.offline(false);
    const shown = await ui(`await toast(/conflict with the server/, 30000);
      pill().click(); const box = await waitFor(() => document.querySelector('.out-item.conflict .assist'), 8000, 'conflict assistant on the Sync screen');
      const row = box.querySelector('tr.assist-clash');
      if (!row || !/^name/.test(text(row.querySelector('td'))) || !/Beta \\(phone\\)/.test(text(row)) || !/Beta \\(office\\)/.test(text(row))) throw new Error('clash row: ' + text(box));
      if (box.querySelector('tr.assist-mine, tr.assist-server')) throw new Error('only the name was changed');
      const radios = Array.from(row.querySelectorAll('input[type=radio]'));
      if (radios.length !== 3 || !radios[0].checked) throw new Error('mine / server / other value, mine suggested');
      button(box, 'Send the combined row').click();
      await waitFor(() => !document.querySelector('.out-item') && waiting() === 0, 20000, 'conflict resolved and sent');
      return text(row);`);
    const after = await cat('B');
    if (after.name !== 'Beta (phone)') throw new Error('server has ' + after.name);
    return shown;
  });

  await step("conflict assistant: another value typed by the user is sent; choosing the server's sends nothing", async () => {
    await page.offline(true);
    await ui(`await waitFor(() => pill().classList.contains('off'), 10000, 'offline');
      await nav('Categories');
      (await waitFor(() => rowWith(/Alpha/), 5000, 'row Alpha')).click(); let m = await modal();
      setValue(field('Name', m), 'Alpha (phone)'); button(m, 'Save').click(); await toast(/Saved on this device/);
      await sleep(300);
      (await waitFor(() => rowWith(/Delta/), 5000, 'row Delta')).click(); m = await modal();
      setValue(field('Name', m), 'Delta (phone)'); button(m, 'Save').click(); await toast(/Saved on this device/);`);
    const a1 = await cat('A'); const d1 = await cat('D');
    for (const [k, v] of [[a1.id, 'Alpha (office)'], [d1.id, 'Delta (office)']]) { const r = await admin('PUT', '/data/tables/setup_cat/rows', { key: k, values: { name: v } }); if (r.status !== 200) throw new Error(r.text); }
    await page.offline(false);
    const out = await ui(`await toast(/conflict with the server/, 30000);
      await nav('Sync');
      await waitFor(() => document.querySelectorAll('.out-item.conflict .assist').length === 2, 10000, 'two conflicts');
      const boxOf = (re) => Array.from(document.querySelectorAll('.out-item.conflict')).find((x) => re.test(x.innerText));
      let box = boxOf(/Alpha \\(phone\\)/);
      const radios = Array.from(box.querySelectorAll('tr.assist-clash input[type=radio]'));
      radios[2].click(); await sleep(200);
      const input = await waitFor(() => boxOf(/Alpha \\(phone\\)/).querySelector('.assist-choices input:not([type=radio])'), 3000, 'other value box');
      setValue(input, 'Alpha (agreed)'); await sleep(200);
      button(boxOf(/Alpha \\(phone\\)/), 'Send the combined row').click();
      box = boxOf(/Delta \\(phone\\)/);
      Array.from(box.querySelectorAll('tr.assist-clash input[type=radio]'))[1].click(); await sleep(200);
      button(boxOf(/Delta \\(phone\\)/), 'Accept (the server already has it)').click();
      await waitFor(() => !document.querySelector('.out-item') && waiting() === 0, 20000, 'both resolved');
      await nav('Categories');
      await waitFor(() => rowWith(/Alpha \\(agreed\\)/) && rowWith(/Delta \\(office\\)/), 10000, 'device shows the decided values');
      return 'ok';`);
    const a2 = await cat('A'); const d2 = await cat('D');
    if (a2.name !== 'Alpha (agreed)') throw new Error('server has ' + a2.name);
    if (d2.name !== 'Delta (office)') throw new Error('server has ' + d2.name);
    return out;
  });

  await step('an activity runs on Eagle Engine and its result is shown', async () => {
    const out = await ui(`await nav('Add note');
      setValue(field('cat'), 'A'); setValue(field('text'), 'from the runtime'); await sleep(300);
      button(document.querySelector('.content'), 'Run').click();
      await waitFor(() => document.querySelector('.result.completed'), 20000, 'completed result');
      return text(document.querySelector('.result'));`);
    const notes = (await admin('POST', '/data/query', { table: 'setup_note', filters: [{ column: 'text', value: 'from the runtime' }] })).body.items;
    if (notes.length !== 1 || notes[0].created_by !== a.user) throw new Error('note on the server: ' + JSON.stringify(notes));
    return out;
  });

  await step('report and dashboard are drawn from the application data', async () => {
    return ui(`await nav('Category list');
      const f = await waitFor(() => { const x = document.querySelector('.report-frame'); return x && x.contentDocument && /Foxtrot/.test(x.contentDocument.body.innerText) ? x : null; }, 15000, 'report rows');
      const rep = f.contentDocument.body.innerText;
      await nav('Overview');
      const kpi = await waitFor(() => { const k = document.querySelector('.ctl-kpi b'); return k && /^\\d+$/.test(k.innerText) ? k.innerText : null; }, 10000, 'KPI value');
      await waitFor(() => document.querySelector('.ctl-chart svg rect'), 10000, 'chart bars');
      return { reportHasGolf: /Golf/.test(rep), kpi };`);
  });

  await step('operator screens: the activity catalog runs an activity; My runs shows it and runs it again', async () => {
    const out = await ui(`await nav('All activities');
      const item = await waitFor(() => Array.from(document.querySelectorAll('.list-item')).find((x) => /BA_SetupNote/.test(x.innerText)), 10000, 'BA_SetupNote in the catalog');
      item.click();
      await waitFor(() => field('text'), 8000, 'input form');
      button(document.querySelector('.detail-pane'), 'Add to favourites').click();
      await waitFor(() => Array.from(document.querySelectorAll('.detail-pane button')).find((b) => /Remove favourite/.test(b.innerText)), 8000, 'favourite saved');
      setValue(field('cat'), 'A'); setValue(field('text'), 'from the catalog'); await sleep(300);
      button(document.querySelector('.detail-pane'), 'Run').click();
      await waitFor(() => document.querySelector('.detail-pane .result.completed'), 20000, 'completed result');
      await nav('My runs');
      const run = await waitFor(() => Array.from(document.querySelectorAll('.list-item')).find((x) => /completed/.test(x.innerText)), 10000, 'a completed run');
      const before = document.querySelectorAll('.list-item').length;
      run.click();
      await waitFor(() => document.querySelector('.detail-pane h3') && /Result/.test(document.querySelector('.detail-pane').innerText), 8000, 'run detail');
      button(document.querySelector('.detail-pane'), 'Run again').click();
      await waitFor(() => document.querySelectorAll('.list-item').length > before, 15000, 'the new run in the list');
      return { runs: document.querySelectorAll('.list-item').length };`);
    // the run started again may still be running: wait for its note
    const count = async () => (await admin('POST', '/data/query', { table: 'setup_note', filters: [{ column: 'text', value: 'from the catalog' }] })).body.items.length;
    await until(async () => (await count()) >= 2, 15000, 'catalog run + run again add 2 notes');
    if ((await count()) !== 2) throw new Error('expected exactly 2 notes from the catalog, found ' + (await count()));
    return out;
  });

  await step('phone width: the menu becomes a drawer and rows become cards', async () => {
    page.resize(390, 800);
    return ui(`await sleep(500); await nav('Categories');
      if (getComputedStyle(document.querySelector('.side')).display !== 'none') throw new Error('menu should be hidden');
      document.querySelector('.burger').click(); await sleep(200);
      if (getComputedStyle(document.querySelector('.side')).display === 'none') throw new Error('drawer did not open');
      document.querySelector('.burger').click();
      const td = document.querySelector('tr.clickable td');
      if (getComputedStyle(td).display !== 'flex') throw new Error('rows should be cards');
      return 'ok';`);
  });

  return { results, consoleErrors: page.consoleErrors() };
};
