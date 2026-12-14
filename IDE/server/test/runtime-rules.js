'use strict';
// Browser scenario for data model behaviour in the Eagle App Runtime (run by test/browser.js, started by test/run.js):
// a clerk opens the Orders application; computed, state and ledger-kept columns are read-only, the state changes with
// the transition buttons the clerk may use, and the row's history is shown. Eagle Engine is checked over HTTP.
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
  // a: { api, adminToken, user, password, orderId (a draft order ORD-UI), itemId }
  const order = async (id) => (await admin('POST', '/data/query', { table: 'rl_order', filters: [{ column: 'id', value: id }] })).body.items[0] || null;

  await step('sign in and open the Orders application: states shown in the list', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/');
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      const card = await waitFor(() => Array.from(document.querySelectorAll('.app-card')).find((x) => /Orders/.test(x.innerText)), 15000, 'application card');
      card.click();
      await waitFor(() => document.querySelector('.state-chip'), 15000, 'state chips');
      return Array.from(document.querySelectorAll('.state-chip')).map((x) => x.innerText).join(',');`);
  });

  await step('a draft order: total and state read-only, only the allowed transitions offered; Submit changes the state', async () => {
    const out = await ui(`const row = await waitFor(() => rowWith(/ORD-UI/), 10000, 'the draft order');
      row.click(); const m = await modal();
      if (!field('Total', m).disabled || !field('Status', m).disabled) throw new Error('total and status must be read-only');
      if (field('Qty', m).disabled) throw new Error('qty is editable in draft');
      const labels = Array.from(m.querySelectorAll('.modal-foot button, footer button, button')).map((b) => text(b));
      if (labels.indexOf('Approve') >= 0) throw new Error('approve needs a permission the clerk lacks: ' + labels);
      if (labels.indexOf('Cancel order') < 0) throw new Error('cancel order should be offered: ' + labels);
      button(m, 'Submit').click();
      await toast(/Submit: submitted/);
      return labels.join('|');`);
    const o = await order(a.orderId);
    if (o.status !== 'submitted') throw new Error('server state ' + o.status);
    return out;
  });

  await step('the submitted order shows its history; a new order form has no computed or state fields', async () => {
    const out = await ui(`await waitFor(() => !document.querySelector('.modal'), 5000, 'dialog closed');
      const row = await waitFor(() => rowWith(/ORD-UI/) && /submitted/.test(rowWith(/ORD-UI/).innerText) && rowWith(/ORD-UI/), 10000, 'submitted row');
      row.click(); const m = await modal();
      const h = await waitFor(() => m.querySelector('.state-history'), 8000, 'history');
      if (!/Submit: draft → submitted/.test(h.innerText)) throw new Error('history ' + h.innerText);
      Array.from(m.querySelectorAll('button')).find((b) => /^(Cancel|Close)$/.test(text(b))).click();
      await waitFor(() => !document.querySelector('.modal'), 5000, 'dialog closed');
      button(document, 'New').click(); const n = await modal();
      const names = Array.from(n.querySelectorAll('.field span')).map((s) => text(s));
      if (names.some((x) => /^(Total|Status)/.test(x))) throw new Error('new form shows ' + names);
      setValue(field('Order no', n), 'ORD-UI2'); setValue(field('Qty', n), '2'); setValue(field('Price', n), '4');
      setValue(field('Item id', n), String(${J(a.itemId)}));
      button(n, 'Save').click();
      await toast(/Saved/);
      return names.join(',');`);
    const rows = (await admin('POST', '/data/query', { table: 'rl_order', filters: [{ column: 'order_no', value: 'ORD-UI2' }] })).body.items;
    if (rows.length !== 1 || Number(rows[0].total) !== 8 || rows[0].status !== 'draft') throw new Error('server row ' + J(rows));
    return out;
  });

  await step('ledger-kept balance: the item stock is read-only', async () => {
    return ui(`await nav('Items');
      const row = await waitFor(() => rowWith(/BOLT/), 10000, 'item row');
      row.click(); const m = await modal();
      if (!field('Stock', m).disabled) throw new Error('stock must be read-only');
      return field('Stock', m).value;`);
  });

  return { results, consoleErrors: page.consoleErrors() };
};