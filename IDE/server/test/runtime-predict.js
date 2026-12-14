'use strict';
// Browser scenario for the prediction screen and offline answers of the Eagle App Runtime (run by test/browser.js,
// started by test/run.js): a planner asks a deployed model for answers, then goes offline (network cut by Chromium's
// emulation) and still gets a query activity answered from the rows kept on the device, while predictions say they
// need the server. Eagle Engine is checked over HTTP.
const kit = require('./runtime-kit');
// Page helpers of this scenario, after the shared ones (runtime-kit.js).
const PRELUDE = `
const buttonAny = (root, label) => Array.from((root || document).querySelectorAll('button')).find((x) => text(x).indexOf(label) === 0);
const button = (root, label) => { const b = buttonAny(root, label); if (!b || b.disabled) throw new Error('No enabled button "' + label + '"'); return b; };
const navTo = async (label) => {
  const b = await waitFor(() => Array.from(document.querySelectorAll('.nav-item')).find((x) => text(x).indexOf(label) === 0), 10000, 'menu item ' + label);
  b.click();
  await waitFor(() => text(document.querySelector('.screen-title')) === label, 10000, 'screen ' + label);
  await sleep(300);
};
const pill = () => document.querySelector('.conn');
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  // a: { api, adminToken, user, password, app, rows }

  await step('sign in; the prediction screen asks for the values the model looks at and shows its answer', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/#/' + a.app);
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      await navTo('Pressure check');
      const predict = await waitFor(() => buttonAny(document.querySelector('.predict-screen'), 'Predict'), 10000, 'Predict button');
      if (!predict.disabled) throw new Error('Predict must wait for every value');
      setValue(field('temp'), '20'); setValue(field('speed'), '100'); await sleep(100);
      button(document.querySelector('.predict-screen'), 'Predict').click();
      const ans = await waitFor(() => { const x = document.querySelector('.predict-answer'); return x && /pressure = (99\\.[5-9]|100\\.[0-4])/.test(x.innerText) && x; }, 15000, 'answer');
      return text(ans);`);
  });

  await step('a second answer; both are listed for comparison, and a value that is not a number is refused', async () => {
    return ui(`setValue(field('temp'), '30'); setValue(field('speed'), '40'); await sleep(100);
      button(document.querySelector('.predict-screen'), 'Predict').click();
      await waitFor(() => /pressure = (89\\.[5-9]|90\\.[0-4])/.test(text(document.querySelector('.predict-answer'))), 15000, 'second answer');
      const rows = document.querySelectorAll('.predict-history tbody tr');
      if (rows.length !== 2) throw new Error('history rows ' + rows.length);
      setValue(field('speed'), 'fast'); await sleep(100);
      if (!buttonAny(document.querySelector('.predict-screen'), 'Predict').disabled || !/must be a number/.test(document.querySelector('.predict-screen').innerText)) throw new Error('non-number accepted');
      return text(rows[0]) + ' | ' + text(rows[1]);`);
  });

  await step('offline: a query activity is answered from the rows on this device, without the server', async () => {
    const before = (await admin('GET', '/executions?q=BA_PressCount&limit=50')).body.items.length;
    await ui(`await navTo('Press runs');
      await waitFor(() => document.querySelectorAll('tr.clickable').length > 0 && /on this device/.test(document.querySelector('.toolbar').innerText), 20000, 'rows copied to the device');`);
    await page.offline(true);
    const out = await ui(`await waitFor(() => pill().classList.contains('off'), 10000, 'offline state');
      await navTo('Run count');
      if (!/answered from the data kept on this device/.test(document.querySelector('.content').innerText)) throw new Error('offline note missing');
      button(document.querySelector('.content'), 'Run').click();
      const card = await waitFor(() => { const c = document.querySelector('.result.completed'); return c && /Answered on this device/.test(c.innerText) && c; }, 10000, 'local answer');
      if (card.innerText.indexOf(${J(String(a.rows))}) < 0) throw new Error('count ' + text(card));
      return text(card);`);
    const after = (await admin('GET', '/executions?q=BA_PressCount&limit=50')).body.items.length;
    if (after !== before) throw new Error('the server ran it: ' + before + ' -> ' + after);
    return out;
  });

  await step('offline: predictions say they need the server; back online they work again', async () => {
    const out = await ui(`await navTo('Pressure check');
      if (!/Predictions are made on the server/.test(document.querySelector('.predict-screen').innerText)) throw new Error('offline note missing');
      setValue(field('temp'), '10'); setValue(field('speed'), '20'); await sleep(100);
      if (!buttonAny(document.querySelector('.predict-screen'), 'Predict').disabled) throw new Error('Predict should be disabled offline');
      return 'disabled offline';`);
    await page.offline(false);
    await ui(`await waitFor(() => !pill().classList.contains('off'), 15000, 'online again');
      (await waitFor(() => { const b = buttonAny(document.querySelector('.predict-screen'), 'Predict'); return b && !b.disabled && b; }, 15000, 'Predict enabled online')).click();
      await waitFor(() => /pressure = (39\\.[5-9]|40\\.[0-4])/.test(text(document.querySelector('.predict-answer'))), 15000, 'answer online');`);
    return out;
  });

  return { results, consoleErrors: page.consoleErrors() };
};
