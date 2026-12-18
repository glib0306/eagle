'use strict';
// Browser scenario for the SRS MVP acceptance (step 12): the generated application is opened in the Eagle App Runtime
// and used without the network (Chromium's offline emulation); the change made offline reaches Eagle Engine later.
const kit = require('./runtime-kit');

const PRELUDE = `
const button = (root, label) => {
  const b = Array.from((root || document).querySelectorAll('button')).find((x) => text(x).indexOf(label) === 0 && !x.disabled);
  if (!b) throw new Error('No enabled button "' + label + '"');
  return b;
};
const nav = async (title) => {
  const b = await waitFor(() => Array.from(document.querySelectorAll('.nav-item')).find((x) => text(x).indexOf(title) === 0), 10000, 'menu item ' + title);
  b.click();
  await waitFor(() => text(document.querySelector('.screen-title')) === title, 10000, 'screen ' + title);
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
  const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + what); await new Promise((r) => setTimeout(r, 300)); } };

  await step('the clerk signs in and opens the generated application', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/');
    return ui(`await waitFor(() => document.querySelector('.login-card') || document.querySelector('.app-card'), 15000, 'sign-in form or applications');
      if (document.querySelector('.login-card')) { setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)}); button(document, 'Sign in').click(); }
      const card = await waitFor(() => Array.from(document.querySelectorAll('.app-card')).find((x) => /Purchase Requests/.test(x.innerText)), 15000, 'application card');
      card.click();
      await nav('Suppliers');
      await waitFor(() => rowWith(/Acme Parts/), 15000, 'supplier rows');
      return text(document.querySelector('.content')).slice(0, 120);`);
  });

  await step('without the network: rows from the device, a new supplier is kept on the device', async () => {
    await page.offline(true);
    return ui(`await waitFor(() => pill().classList.contains('off'), 10000, 'offline state');
      await nav('Suppliers');
      await waitFor(() => rowWith(/Acme Parts/), 8000, 'rows on the device');
      button(document.querySelector('.toolbar'), 'New').click(); const m = await modal();
      setValue(field('Name', m), 'Offline Supplies'); button(m, 'Save').click();
      await toast(/Saved on this device/);
      await waitFor(() => rowWith(/Offline Supplies/) && waiting() === 1, 8000, 'kept on the device, one change waiting');
      return 'waiting ' + waiting();`);
  });

  await step('back online: the change is sent to Eagle Engine', async () => {
    await page.offline(false);
    await ui(`await waitFor(() => pill().classList.contains('on') && waiting() === 0, 30000, 'online and sent');`);
    const r = await until(async () => (await admin('POST', '/data/query', { table: 'mvp_supplier', filters: [{ column: 'name', value: 'Offline Supplies' }] })).body.items[0], 15000, 'row on the server');
    return { id: r.id };
  });

  // SRS 6.2: each form and dashboard screen measures how long it took until its data was shown and reports it to
  // Eagle Engine (Administer › Performance).
  await step('the dashboard and the form are timed until their data is shown (SRS 6.2) and the times reach Eagle Engine', async () => {
    const t = await ui(`window.__eagleScreenTiming = null;
      await nav('New request');
      const f = await waitFor(() => window.__eagleScreenTiming && window.__eagleScreenTiming.kind === 'form' && window.__eagleScreenTiming, 15000, 'form timed');
      window.__eagleScreenTiming = null;
      await nav('Overview');
      const d = await waitFor(() => window.__eagleScreenTiming && window.__eagleScreenTiming.kind === 'dashboard' && window.__eagleScreenTiming, 15000, 'dashboard timed');
      return { dashboard: d, form: f };`);
    if (!(t.dashboard.ms < 3000)) throw new Error('dashboard took ' + t.dashboard.ms + ' ms');
    if (!(t.form.ms < 1500)) throw new Error('form took ' + t.form.ms + ' ms');
    const rows = await until(async () => { const r = await admin('POST', '/performance/check'); const x = r.body.results || []; const d = x.find((y) => y.id === 'dashboard'); const f = x.find((y) => y.id === 'form'); return d && d.n >= 1 && f && f.n >= 1 && x; }, 15000, 'timings saved');
    return 'dashboard ' + t.dashboard.ms + ' ms (' + t.dashboard.requests + ' requests), form ' + t.form.ms + ' ms; saved: ' + rows.filter((y) => y.id === 'dashboard' || y.id === 'form').map((y) => y.id + ' n=' + y.n).join(', ');
  });

  return { results, consoleErrors: page.consoleErrors() };
};
