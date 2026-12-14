// Runs inside the QR Generator window (test/run.js puts window.__T = { mid, here, fingerprint } in front of it): issue a
// license for another computer without any passphrase, save the QR code picture, find it in Issued Licenses.
(async () => {
  const T = window.__T;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const text = () => document.body.innerText;
  const results = [];
  let code = null;
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, error: ok ? undefined : detail, screen: ok ? '' : ($('.content') || document.body).innerText.slice(0, 300) });
  const set = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const wait = async (fn, ms) => { for (let i = 0; i < (ms || 6000) / 100; i++) { const r = fn(); if (r) return r; await sleep(100); } return null; };
  const nav = async (page) => { document.querySelector('.side-nav button[data-page="' + page + '"]').click(); await sleep(500); };

  try {
    check('only Issue License and Issued Licenses; no key or passphrase to handle', document.querySelectorAll('.side-nav button[data-page]').length === 2 && !/Verify|Unlock|passphrase|locked/i.test(text()), $('.side-nav').innerText);
    check('the signing key is named in the status bar', $('.status-bar').innerText.indexOf(T.fingerprint.slice(0, 19)) >= 0, $('.status-bar').innerText);
    check('machine ID of this computer is shown', new RegExp(T.here).test($('.status-bar').innerText), $('.status-bar').innerText);

    // machine ID typed in lower case without dashes is accepted and written the usual way
    const mid = $('#f-mid'); set(mid, T.mid.toLowerCase().replace(/-/g, '')); mid.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); await sleep(200);
    check('machine ID is normalised', mid.value === T.mid, mid.value);
    check('no number of users to enter; any number may work', !$('#f-users') && /Any number of users/.test($('.users-note').innerText), $('.users-note') ? $('.users-note').innerText : 'no note');
    set($('#f-licensee'), 'Test Plant 7');
    $('.role-card[data-role="beginner"]').click(); await sleep(200);
    check('beginner role chosen', $('.role-card.on').getAttribute('data-role') === 'beginner', $('.role-card.on').getAttribute('data-role'));

    $('.generate-btn').click();
    const img = await wait(() => $('.qr-result .qr-img'), 10000);
    check('QR code is drawn', img && img.naturalWidth > 200, img ? img.naturalWidth + ' px' : 'no picture');
    const meta = ($('.qr-meta') || document.body).innerText;
    check('license details are shown', !/at the same time|Users/.test(meta) && /Beginner/.test(meta) && meta.indexOf(T.mid) >= 0 && /Test Plant 7/.test(meta), meta.slice(0, 200));
    code = $('.qr-meta .code-box').textContent.trim();
    check('license code shown', /^EGL1-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(code), code.slice(0, 40));

    $('.save-btn').click();
    const saved = await wait(() => Array.from(document.querySelectorAll('.toast')).find((t) => /QR code saved/.test(t.textContent)));
    check('QR code picture saved', saved, 'no toast');

    await nav('history');
    const row = await wait(() => $('.history-list tr[data-id]'));
    check('license listed in Issued Licenses', row && row.innerText.indexOf(T.mid) >= 0 && /Test Plant 7/.test(row.innerText), row ? row.innerText : 'no rows');
    const pic = await wait(() => { const p = $('.history-detail img.qr-img'); return p && p.naturalWidth ? p : null; });
    check('history shows the QR code again', pic, 'no picture');
    check('history shows where it was saved', /\.bmp/.test($('.history-detail').innerText), $('.history-detail').innerText.slice(0, 300));

  } catch (e) { results.push({ name: 'scenario', ok: false, error: e.message, screen: document.body.innerText.slice(0, 300) }); }
  return { results, failed: results.filter((r) => !r.ok).length, code };
})()
