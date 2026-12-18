'use strict';
// Browser scenario for documents with lines in the Eagle App Runtime (run by test/browser.js, started by test/run.js):
// a clerk opens a sales document, sees its lines in a grid inside the form, adds a line and saves the document with it;
// the server's totals follow. A submitted document shows its lines read-only. With a.amend: a cancelled document is
// amended from its form into a new draft with its lines. Eagle Engine is checked over HTTP.
const kit = require('./runtime-kit');
const PRELUDE = `
const button = (root, label) => {
  const b = Array.from((root || document).querySelectorAll('button')).find((x) => text(x).indexOf(label) === 0 && !x.disabled);
  if (!b) throw new Error('No enabled button "' + label + '"');
  return b;
};
const toast = (re, ms) => waitFor(() => Array.from(document.querySelectorAll('.toast')).find((t) => re.test(t.innerText)), ms || 15000, 'message ' + re);
const rowWith = (re) => Array.from(document.querySelectorAll('.table-screen tr.clickable')).find((r) => re.test(r.innerText));
const modal = () => waitFor(() => document.querySelector('.modal'), 8000, 'dialog');
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  // a: { api, adminToken, user, password, docId (draft SO-APP) }
  const doc = async () => (await admin('POST', '/data/query', { table: 'doc_order', filters: [{ column: 'id', value: a.docId }] })).body.items[0];

  await step('sign in and open the sales documents: totals kept by the server are listed', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/');
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      const card = await waitFor(() => Array.from(document.querySelectorAll('.app-card')).find((x) => /Sales documents/.test(x.innerText)), 15000, 'application card');
      card.click();
      const row = await waitFor(() => rowWith(/SO-APP/), 15000, 'document SO-APP');
      return row.innerText.replace(/\\s+/g, ' ');`);
  });

  if (a.amend) {
    await step('a cancelled document is amended from its form: a new draft with its lines', async () => {
      const out = await ui(`rowWith(/SO-APP\\b/).click(); const m = await modal();
        await waitFor(() => /Cancelled|cancelled/.test(m.innerText), 8000, 'cancelled state');
        button(m, 'Amend').click();
        await toast(/Amended as/);
        await waitFor(() => !document.querySelector('.modal'), 8000, 'dialog closed');
        const row = await waitFor(() => rowWith(/SO-APP-1/), 10000, 'amendment listed');
        return row.innerText.replace(/\\s+/g, ' ');`);
      const n = (await admin('POST', '/data/query', { table: 'doc_order', filters: [{ column: 'code', value: 'SO-APP-1' }] })).body.items[0];
      if (!n || n.status !== 'draft' || String(n.amended_from) !== String(a.docId) || Number(n.total) !== 17 || n.line_count !== 2) throw new Error('amendment ' + JSON.stringify(n));
      return out;
    });
    await step('the document prints with its print layout: title, lines, totals and note', async () => {
      return ui(`rowWith(/SO-APP-1/).click(); const m = await modal();
        button(m, 'Print').click();
        const f = await waitFor(() => document.querySelector('iframe.print-frame'), 8000, 'print preview');
        const html = f.getAttribute('srcdoc');
        const need = ['Sales order SO-APP-1', '<h3>Items</h3>', 'Gear', 'Shaft', 'Thanks, clerk', 'class="totals"', '17.00'];
        const miss = need.filter((x) => html.indexOf(x) < 0);
        if (miss.length) throw new Error('print misses ' + miss.join(', ') + ': ' + html.replace(/<style>[\\s\\S]*<\\/style>/, '').slice(0, 600));
        const body = await waitFor(() => f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText.length > 20 && f.contentDocument.body, 5000, 'printed page');
        return body.innerText.replace(/\\s+/g, ' ').slice(0, 160);`);
    });
    return { results, consoleErrors: page.consoleErrors() };
  }

  await step('the document form shows its lines; a new line is saved with the document', async () => {
    const out = await ui(`rowWith(/SO-APP\\b/).click(); const m = await modal();
      const box = await waitFor(() => m.querySelector('.doc-lines') && m.querySelectorAll('.doc-lines tbody tr').length === 1 && m.querySelector('.doc-lines'), 8000, 'lines grid');
      if (!/Items/.test(box.innerText)) throw new Error('lines label: ' + box.innerText);
      if (!field('Total', m).disabled || !field('Line count', m).disabled) throw new Error('rollups must be read-only');
      button(box, 'Add line').click(); await sleep(150);
      const cells = Array.from(box.querySelectorAll('tbody tr')).pop().querySelectorAll('input');
      setValue(cells[0], 'Shaft'); setValue(cells[1], '1'); setValue(cells[2], '10'); await sleep(100);
      button(m, 'Save').click();
      await toast(/Saved/);
      await waitFor(() => !document.querySelector('.modal'), 8000, 'dialog closed');
      const row = await waitFor(() => rowWith(/SO-APP/) && /17/.test(rowWith(/SO-APP/).innerText) && rowWith(/SO-APP/), 10000, 'new total listed');
      return row.innerText.replace(/\\s+/g, ' ');`);
    const d = await doc();
    if (Number(d.total) !== 17 || d.line_count !== 2) throw new Error('server totals ' + d.total + ' / ' + d.line_count);
    return out;
  });

  await step('a submitted document shows its lines read-only', async () => {
    return ui(`const row = await waitFor(() => rowWith(/SO-1\\b/), 10000, 'submitted document');
      row.click(); const m = await modal();
      const box = await waitFor(() => m.querySelector('.doc-lines') && m.querySelectorAll('.doc-lines tbody tr').length >= 1 && m.querySelector('.doc-lines'), 8000, 'lines grid');
      if (box.querySelector('input')) throw new Error('lines of a submitted document must be read-only');
      if (Array.from(box.querySelectorAll('button')).some((b) => /Add line/.test(b.innerText))) throw new Error('no Add line on a submitted document');
      const n = box.querySelectorAll('tbody tr').length;
      button(m, 'Close').click();
      return n + ' lines, read-only';`);
  });
  return { results, consoleErrors: page.consoleErrors() };
};
