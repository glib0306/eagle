'use strict';
// Browser scenario for the board, calendar and signature of an Eagle App Runtime table screen (run by test/browser.js
// inside Electron's Chromium, started by test/run.js): a card is dragged to another column, rows are found on the
// month calendar and a signature is drawn and saved; Eagle Engine is checked over HTTP after each step.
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
const toast = (re, ms) => waitFor(() => Array.from(document.querySelectorAll('.toast')).find((t) => re.test(t.innerText)), ms || 15000, 'message ' + re);
const modal = () => waitFor(() => document.querySelector('.modal'), 8000, 'dialog');
const lane = (v) => document.querySelector('.lane[data-lane="' + v + '"]');
const cardIn = (v, re) => { const l = lane(v); return l ? Array.from(l.querySelectorAll('.bcard')).find((c) => re.test(c.innerText)) : null; };
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  const task = async (title) => (await admin('POST', '/data/query', { table: 'board_task', filters: [{ column: 'title', value: title }] })).body.items[0] || null;
  const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + what); await new Promise((r) => setTimeout(r, 300)); } };

  await step('sign in and open the Tasks screen', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/');
    return ui(`await waitFor(() => document.querySelector('.login-card') || document.querySelector('.app-card'), 15000, 'sign-in form or applications');
      if (document.querySelector('.login-card')) { setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)}); button(document, 'Sign in').click(); }
      const card = await waitFor(() => Array.from(document.querySelectorAll('.app-card')).find((x) => /Setup desk/.test(x.innerText)), 15000, 'application card');
      card.click();
      await nav('Tasks');
      const sw = await waitFor(() => document.querySelector('.view-switch'), 8000, 'view switch');
      return text(sw);`);
  });

  await step('board: a column per choice; a card dragged to Doing changes its status on the server', async () => {
    const out = await ui(`button(document.querySelector('.view-switch'), 'Board').click();
      await waitFor(() => lane('todo') && lane('doing') && lane('done'), 8000, 'lanes todo / doing / done');
      const card = await waitFor(() => cardIn('todo', /Write manual/), 8000, 'card in todo');
      const dt = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      await sleep(100);
      lane('doing').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      lane('doing').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      await toast(/moved to doing/);
      await waitFor(() => cardIn('doing', /Write manual/), 8000, 'card in doing');
      return Array.from(document.querySelectorAll('.lane-head')).map((h) => text(h)).join(' | ');`);
    const t = await until(async () => { const r = await task('Write manual'); return r && r.status === 'doing' ? r : null; }, 10000, 'status doing on the server');
    return { lanes: out, status: t.status };
  });

  await step('calendar: rows on their due day; a click opens the row; a signature is drawn and saved', async () => {
    const shown = await ui(`button(document.querySelector('.view-switch'), 'Calendar').click();
      const cell = await waitFor(() => document.querySelector('.cal-day[data-day=${J(a.dueDay)}]'), 8000, 'due day cell');
      await waitFor(() => cell.querySelectorAll('.cal-item').length === 2, 8000, 'two tasks on the day');
      const names = Array.from(cell.querySelectorAll('.cal-item')).map((b) => text(b)).join(', ');
      Array.from(cell.querySelectorAll('.cal-item')).find((b) => /Check stock/.test(b.innerText)).click();
      const m = await modal();
      const pad = await waitFor(() => m.querySelector('canvas.sig-pad'), 5000, 'signature pad');
      const r = pad.getBoundingClientRect();
      const ev = (type, x, y) => pad.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: r.left + x, clientY: r.top + y, buttons: type === 'pointerup' ? 0 : 1 }));
      ev('pointerdown', 20, 40); for (let i = 1; i <= 20; i++) ev('pointermove', 20 + i * 10, 40 + (i % 2 ? 30 : -10)); ev('pointerup', 230, 60);
      await sleep(100);
      button(m, 'Save').click();
      await waitFor(() => !document.querySelector('.modal'), 10000, 'dialog closed after saving');
      return names;`);
    const t = await until(async () => { const r = await task('Check stock'); return r && r.sign ? r : null; }, 10000, 'signature on the server');
    if (String(t.sign).indexOf('iVBORw0KGgo') !== 0) throw new Error('the signature is not a PNG: ' + String(t.sign).slice(0, 20));
    return { day: shown, bytes: Buffer.from(t.sign, 'base64').length };
  });

  await step('table view shows the signature as a picture', async () => {
    return ui(`button(document.querySelector('.view-switch'), 'Table').click();
      const img = await waitFor(() => document.querySelector('img.sig-thumb'), 8000, 'signature picture in the table');
      return img.getAttribute('alt');`);
  });

  return { results, consoleErrors: page.consoleErrors() };
};
