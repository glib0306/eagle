// Runs on the sign-in page of the Eagle IIMS IDE (test/run.js), against an isolated Eagle Engine that has no license and
// no users yet: the license is installed from the sign-in card, then the first System Administrator is created there,
// and the IDE opens signed in as that user. run.js fills in __LICENSE__, __USER__ and __PASS__ before it runs.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => { for (let i = 0; i < ms / 200; i++) { const v = fn(); if (v) return v; await sleep(200); } return null; };
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: ok && String(detail || '').length < 80 ? detail : undefined, error: ok ? undefined : detail, screen: ok ? '' : document.body.innerText.slice(0, 400) });
  const card = () => document.querySelector('.login-card');
  const section = (title) => Array.from(document.querySelectorAll('.first-run')).find((s) => s.querySelector('h3') && s.querySelector('h3').innerText.indexOf(title) >= 0);
  const button = (root, text) => Array.from((root || document).querySelectorAll('button')).find((b) => b.innerText.trim() === text);
  const setValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const field = (name) => document.querySelector('input[name="' + name + '"]');

  try {
    const lic = await until(() => section('Install the license'), 30000);
    const setup = section('Create the first administrator');
    check('sign-in card asks for the license first; the administrator form waits for it', lic && setup && setup.classList.contains('off') && field('setup-password').disabled && !button(card(), 'Sign in'),
      lic ? (setup ? 'license section and a disabled setup form' : 'no setup form') : 'no license section');
    const mid = lic && lic.querySelector('.lic-mid b');
    check('the machine ID is shown for the license issuer', mid && /\w{5}-\w{5}/.test(mid.innerText), mid ? mid.innerText : 'none');
    // Copy puts the machine ID on the Windows clipboard (to paste it into QR Generator).
    // Windows refuses the clipboard to every program while the screen is locked: then this check is skipped.
    await window.eagleide.copyText('probe-' + Date.now());
    const usable = /^probe-/.test(await window.eagleide.readText());
    if (!usable) check('Copy puts the machine ID on the clipboard (skipped: Windows clipboard not available, screen locked?)', true, 'skipped');
    else {
      await window.eagleide.copyText('');
      button(lic, 'Copy').click();
      const copied = await until(() => /Copied|Copy failed/.test(lic.querySelector('.lic-mid').innerText), 3000);
      const clip = await window.eagleide.readText();
      check('Copy puts the machine ID on the clipboard', copied && mid && clip === mid.innerText.trim(), 'clipboard: "' + clip + '"');
    }

    setValue(lic.querySelector('.lic-paste textarea'), '__LICENSE__');
    await sleep(100);
    button(lic, 'Install code').click();
    const enabled = await until(() => !section('Install the license') && field('setup-password') && !field('setup-password').disabled, 20000);
    check('the pasted license is installed from the sign-in card', enabled, enabled ? 'setup form enabled' : 'license section still shown: ' + ((section('Install the license') || {}).innerText || '').slice(0, 200));

    setValue(field('setup-username'), '__USER__');
    setValue(field('setup-display'), 'First Administrator');
    setValue(field('setup-email'), 'admin@example.test');
    setValue(field('setup-password'), '__PASS__');
    setValue(field('setup-confirm'), '__PASS__x');
    await sleep(100);
    button(card(), 'Create administrator and sign in').click();
    const mismatch = await until(() => /not the same/.test(card().innerText), 3000);
    check('different passwords are refused before anything is sent', mismatch, card().innerText.slice(0, 200));

    setValue(field('setup-password'), 'short');
    setValue(field('setup-confirm'), 'short');
    await sleep(100);
    button(card(), 'Create administrator and sign in').click();
    const weak = await until(() => /at least \d+ characters/.test(card().innerText), 10000);
    check('the password policy of Eagle Engine is applied', weak, card().innerText.slice(0, 300));

    setValue(field('setup-password'), '__PASS__');
    setValue(field('setup-confirm'), '__PASS__');
    await sleep(100);
    button(card(), 'Create administrator and sign in').click();
    const signedIn = await until(() => document.querySelector('.studio-nav'), 40000);
    const who = signedIn ? document.body.innerText : '';
    check('the administrator is created and the IDE opens signed in', signedIn && /First Administrator|__USER__/.test(who), signedIn ? 'signed in' : (card() ? card().innerText.slice(0, 300) : 'no card'));
  } catch (e) {
    check('first-run scenario ran to the end', false, e && e.message ? e.message : String(e));
  }
  return { results, failed: results.filter((r) => !r.ok).length };
})()
