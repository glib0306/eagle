'use strict';
// Browser scenario for what end users look at in the Eagle App Runtime (run by test/browser.js, started by test/run.js):
// a map with a data layer (colour by value, legend, popup that opens the record), a 3D scene coloured from the data
// (labels with live values, tap an object, open its row, refresh), and the views users make themselves (a dashboard
// and a map made in the browser, a view shared by another user). Eagle Engine is checked over HTTP.
const kit = require('./runtime-kit');
// Page helpers of this scenario, after the shared ones (runtime-kit.js).
const PRELUDE = `
const button = (root, label) => {
  const b = Array.from((root || document).querySelectorAll('button')).find((x) => text(x).indexOf(label) === 0 && !x.disabled);
  if (!b) throw new Error('No enabled button "' + label + '"');
  return b;
};
const navTo = async (label, title) => {
  const b = await waitFor(() => Array.from(document.querySelectorAll('.nav-item')).find((x) => text(x).indexOf(label) === 0), 10000, 'menu item ' + label);
  b.click();
  await waitFor(() => text(document.querySelector('.screen-title')) === (title || label), 10000, 'screen ' + (title || label));
  await sleep(300);
};
const toast = (re, ms) => waitFor(() => Array.from(document.querySelectorAll('.toast')).find((t) => re.test(t.innerText)), ms || 15000, 'message ' + re);
const modal = () => waitFor(() => document.querySelector('.modal'), 8000, 'dialog');
const closeModal = async () => { const m = document.querySelector('.modal'); if (!m) return; m.querySelector('button.x').click(); await waitFor(() => !document.querySelector('.modal'), 5000, 'dialog closed'); };
const markers = () => Array.from(document.querySelectorAll('path.data-marker'));
const tap = (el, x, y) => {
  const o = { clientX: x, clientY: y, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 1, bubbles: true, isPrimary: true };
  el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, o, { buttons: 0 })));
};
const label = (re) => Array.from(document.querySelectorAll('.scene-label')).find((x) => re.test(x.innerText));
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  // a: { api, adminToken, userToken, user, password, app }

  await step('sign in; the map shows the sites of the data layer coloured by status, with a legend', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/#/' + a.app);
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      await navTo('Site map');
      await waitFor(() => markers().length === 3, 15000, 'three site markers');
      const legend = await waitFor(() => document.querySelector('.map-legend'), 8000, 'legend');
      if (!/ok \\(2\\)/.test(legend.innerText) || !/alarm \\(1\\)/.test(legend.innerText)) throw new Error('legend ' + legend.innerText);
      const fills = Array.from(new Set(markers().map((m) => m.getAttribute('fill'))));
      if (fills.indexOf('#d64545') < 0 || fills.length !== 2) throw new Error('colours ' + fills);
      return text(legend);`);
  });

  await step('a marker opens a popup with the chosen columns; Open shows the record', async () => {
    return ui(`const red = markers().find((m) => m.getAttribute('fill') === '#d64545');
      red.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const pop = await waitFor(() => document.querySelector('.leaflet-popup .map-pop'), 8000, 'popup');
      if (!/Oven/.test(pop.innerText) || !/temp: 85/.test(pop.innerText)) throw new Error('popup ' + pop.innerText);
      pop.querySelector('button.map-open').click();
      const m = await modal();
      if (field('Code', m).value !== 'OVEN') throw new Error('record ' + field('Code', m).value);
      await closeModal();
      return text(pop);`);
  });

  await step('the 3D scene draws the plant with live values and threshold colours on its labels', async () => {
    return ui(`await navTo('Plant 3D');
      const canvas = await waitFor(() => document.querySelector('.scene-host canvas'), 8000, 'canvas');
      if (document.querySelector('.scene-screen .error, .scene-screen .err')) throw new Error(text(document.querySelector('.scene-screen .error, .scene-screen .err')));
      await waitFor(() => label(/Oven: 85 °C/) && label(/Sites: 3/), 15000, 'labels with values');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) throw new Error('no WebGL');
      const px = new Uint8Array(4); gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Array.from(document.querySelectorAll('.scene-label')).map((x) => x.innerText).join(' | ') + ' · centre pixel ' + Array.from(px).join(',');`);
  });

  await step('tapping the oven shows its value and opens its row; Refresh reads the new value', async () => {
    const out = await ui(`const l = label(/Oven/); const r = l.getBoundingClientRect();
      const canvas = document.querySelector('.scene-host canvas');
      tap(canvas, r.left + r.width / 2, r.bottom + 25);
      const info = await waitFor(() => document.querySelector('.scene-info'), 8000, 'info panel');
      if (!/Oven/.test(info.innerText) || !/85 °C/.test(info.innerText)) throw new Error('info ' + info.innerText);
      const colour = getComputedStyle(info.querySelector('.scene-value')).color;
      button(info, 'Open').click();
      const m = await modal();
      if (field('Code', m).value !== 'OVEN') throw new Error('record ' + field('Code', m).value);
      await closeModal();
      return text(info) + ' · ' + colour;`);
    const oven = (await admin('POST', '/data/query', { table: 'vs_site', filters: [{ column: 'code', value: 'OVEN' }] })).body.items[0];
    const up = await admin('PUT', '/data/tables/vs_site/rows', { key: oven.id, values: { temp: 42 } });
    if (up.status !== 200) throw new Error('update ' + up.text);
    await ui(`Array.from(document.querySelectorAll('.scene-screen .toolbar button')).find((b) => b.title === 'Refresh').click();
      await waitFor(() => label(/Oven: 42 °C/), 10000, 'refreshed value');`);
    return out;
  });

  await step('My views: a dashboard made in the browser shows its KPI and chart', async () => {
    const out = await ui(`await navTo('All my views', 'My views');
      button(document, 'New dashboard').click();
      const m = await modal();
      setValue(field('Name', m), 'Site board');
      setValue(field('Table', m), 'vs_site');
      await sleep(200);
      setValue(field('Title', m), 'Sites');
      button(m, 'Add tile').click();
      await waitFor(() => m.querySelectorAll('.tile-editor').length === 2, 5000, 'second tile');
      const t2 = m.querySelectorAll('.tile-editor')[1];
      setValue(field('Shows', t2), 'chart');
      await sleep(200);
      setValue(field('Title', t2), 'By status');
      await waitFor(() => Array.from(field('By', t2).options).some((o) => o.value === 'status'), 8000, 'columns of vs_site');
      setValue(field('By', t2), 'status');
      button(m, 'Save').click();
      await toast(/Saved/);
      await waitFor(() => text(document.querySelector('.screen-title')) === 'Site board', 8000, 'the new view');
      const kpi = await waitFor(() => document.querySelector('.tile-kpi') && /^3/.test(text(document.querySelector('.tile-kpi'))) && document.querySelector('.tile-kpi'), 10000, 'KPI 3');
      await waitFor(() => document.querySelector('.tile-chart svg'), 10000, 'chart');
      if (!Array.from(document.querySelectorAll('.nav-item')).some((x) => text(x) === 'Site board')) throw new Error('not in the menu');
      return text(kpi);`);
    const views = (await kit.request(a.api, 'GET', '/apps/' + a.app + '/views', undefined, a.userToken)).body.items;
    const v = views.find((x) => x.name === 'Site board');
    if (!v || v.kind !== 'dashboard' || v.content.tiles.length !== 2 || v.content.tiles[1].xField !== 'status') throw new Error('server ' + J(views));
    return out;
  });

  await step('My views: a map view guesses the coordinates and shows the sites; a view shared by another user opens read-only', async () => {
    return ui(`await navTo('All my views', 'My views');
      button(document, 'New map').click();
      const m = await modal();
      setValue(field('Name', m), 'My sites');
      setValue(field('Table', m), 'vs_site');
      await waitFor(() => field('Latitude', m).value === 'lat' && field('Longitude', m).value === 'lng', 8000, 'guessed coordinates');
      button(m, 'Save').click();
      await toast(/Saved/);
      await waitFor(() => text(document.querySelector('.screen-title')) === 'My sites', 8000, 'the map view');
      await waitFor(() => markers().length === 3, 15000, 'three markers');
      await navTo('All my views', 'My views');
      const shared = await waitFor(() => Array.from(document.querySelectorAll('tr.clickable')).find((r) => /Hot sites/.test(r.innerText)), 8000, 'shared view');
      if (!/by clerk2/.test(shared.innerText)) throw new Error('owner ' + shared.innerText);
      shared.click();
      await waitFor(() => text(document.querySelector('.screen-title')) === 'Hot sites', 8000, 'shared view page');
      await waitFor(() => document.querySelector('.report-frame, .report-screen table, .report-screen iframe'), 10000, 'report');
      if (Array.from(document.querySelectorAll('.view-bar button')).some((b) => /Edit|Delete/.test(b.innerText))) throw new Error('others may not edit');
      return text(document.querySelector('.view-bar'));`);
  });

  return { results, consoleErrors: page.consoleErrors() };
};
