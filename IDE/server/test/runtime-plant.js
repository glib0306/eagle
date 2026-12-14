'use strict';
// Browser scenario for the plant screens of the Eagle App Runtime (run by test/browser.js, started by test/run.js):
// an operator acknowledges an equipment alarm with a note, sees the control loops live but cannot command them,
// and sees the emergency stop raised and reset by a supervisor. Eagle Engine is checked over HTTP.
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
const toast = (re, ms) => waitFor(() => Array.from(document.querySelectorAll('.toast')).find((t) => re.test(t.innerText)), ms || 15000, 'message ' + re);
`;

module.exports = async (page, a) => {
  const { results, ui, admin, step, J } = kit.scenario(page, a, PRELUDE);
  // a: { api, adminToken, user, password, app }

  await step('sign in; the open alarm is listed with its level, value and limit', async () => {
    await page.goto('http://127.0.0.1:' + a.api + '/run/#/' + a.app);
    return ui(`await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
      setValue(field('User name'), ${J(a.user)}); setValue(field('Password'), ${J(a.password)});
      button(document, 'Sign in').click();
      await navTo('Oven alarms');
      const card = await waitFor(() => Array.from(document.querySelectorAll('.alarm-card.active.unacked')).find((c) => /Oven temperature/.test(c.innerText)), 15000, 'open alarm');
      if (!/^H\\b/.test(text(card.querySelector('.alarm-level'))) || !/Value 35 \\(limit 30/.test(card.innerText)) throw new Error('card ' + text(card));
      return text(card);`);
  });

  await step('acknowledge it with a note; the server records who and why', async () => {
    const out = await ui(`const card = Array.from(document.querySelectorAll('.alarm-card')).find((c) => /Oven temperature/.test(c.innerText));
      button(card, 'Acknowledge').click();
      const m = await waitFor(() => document.querySelector('.modal'), 8000, 'dialog');
      setValue(m.querySelector('textarea'), 'Door left open, closed it');
      button(m, 'Acknowledge').click();
      await toast(/Alarm acknowledged/);
      const done = await waitFor(() => Array.from(document.querySelectorAll('.alarm-card')).find((c) => /Acknowledged by ${a.user}/.test(c.innerText)), 10000, 'acknowledged card');
      if (buttonAny(done, 'Acknowledge')) throw new Error('still offers Acknowledge');
      return text(done);`);
    const al = (await admin('GET', '/cps/alarms?state=all&program=CPS_Oven')).body.items[0];
    if (al.ackedBy !== a.user || al.ackNote !== 'Door left open, closed it') throw new Error('server ' + J(al));
    return out;
  });

  await step('the control screen shows the loop live; an operator without devices.command cannot override or stop', async () => {
    return ui(`await navTo('Oven control');
      const card = await waitFor(() => Array.from(document.querySelectorAll('.loop-card')).find((c) => /Heater/.test(c.innerText) && /\\bauto\\b/.test(c.innerText)), 15000, 'heater loop in auto');
      if (!/Input\\s*35/.test(card.innerText) || !/Output\\s*0/.test(card.innerText)) throw new Error('values ' + text(card));
      const manual = buttonAny(card, 'Manual'); const stop = buttonAny(document, 'Emergency stop');
      if (!manual || !manual.disabled || !stop || !stop.disabled) throw new Error('commands should be disabled');
      return text(card);`);
  });

  await step('an emergency stop by a supervisor shows on the screen and the loop holds its safe value; reset resumes it', async () => {
    const s = await admin('POST', '/cps/estop', { reason: 'Gas alarm hall 1' });
    if (s.status !== 200) throw new Error('estop ' + s.text);
    const out = await ui(`const banner = await waitFor(() => { const b = document.querySelector('.estop-banner.on'); return b && /Gas alarm hall 1/.test(b.innerText) && b; }, 15000, 'e-stop banner');
      await waitFor(() => Array.from(document.querySelectorAll('.loop-card')).find((c) => /Heater/.test(c.innerText) && /\\bstopped\\b/.test(c.innerText)), 15000, 'loop stopped');
      return text(banner);`);
    const r = await admin('POST', '/cps/estop/reset', {});
    if (r.status !== 200) throw new Error('reset ' + r.text);
    await ui(`await waitFor(() => !document.querySelector('.estop-banner.on'), 15000, 'banner cleared');
      await waitFor(() => Array.from(document.querySelectorAll('.loop-card')).find((c) => /Heater/.test(c.innerText) && /\\bauto\\b/.test(c.innerText)), 15000, 'loop back in auto');`);
    return out;
  });

  return { results, consoleErrors: page.consoleErrors() };
};
