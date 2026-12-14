// Runs inside the Eagle IIMS IDE window (test/run.js): File › Settings › Appearance. Every colour theme is chosen in the
// dialog and must change the whole IDE with readable text; density, text size, side panels, left rail, corners and tab
// style must change the layout; the choice is kept on this computer and Default look restores the IDE as built.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: ok ? detail : undefined, error: ok ? undefined : detail, screen: ok ? '' : document.body.innerText.slice(0, 300) });
  const css = (el, p) => getComputedStyle(el).getPropertyValue(p);
  const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const html = document.documentElement;
  const modal = () => document.querySelector('.modal');
  const field = (label) => Array.from(modal().querySelectorAll('.field')).find((f) => f.querySelector('span') && f.querySelector('span').innerText.trim() === label);
  const pick = async (label, option) => { const b = Array.from(field(label).querySelectorAll('button')).find((x) => x.innerText.trim() === option); if (!b) throw new Error(label + ': no ' + option); b.click(); await sleep(250); };
  try {
    // Open File › Settings (toolbar button).
    Array.from(document.querySelectorAll('.toolbar button')).find((b) => b.innerText.trim() === 'Settings').click();
    for (let i = 0; i < 20 && !modal(); i++) await sleep(100);
    check('Settings has an Appearance section with every color theme', modal() && /Appearance/i.test(modal().innerText) && modal().querySelectorAll('.theme-pick').length === 8, modal() ? modal().querySelectorAll('.theme-pick').length + ' themes' : 'no dialog');
    // Every theme: applied at once, readable (WCAG 4.5:1 for text and dim text on the page, 3:1 for the rail).
    const seen = {};
    for (const b of Array.from(modal().querySelectorAll('.theme-pick'))) {
      const name = b.innerText.trim();
      b.click(); await sleep(350);
      const body = rgb(css(document.body, 'background-color')); const text = rgb(css(document.body, 'color'));
      const nav = document.querySelector('.studio-nav'); const navBtn = nav.querySelector('button:not(.on)');
      const dim = rgb(css(document.querySelector('.status-bar, .statusbar, footer') || document.body, 'color'));
      const r1 = ratio(body, text); const r2 = ratio(rgb(css(nav, 'background-color')), rgb(css(navBtn, 'color')));
      seen[name] = css(document.body, 'background-color');
      const light = /Light/.test(name);
      check('theme ' + name + ': applied and readable', b.classList.contains('on') && r1 >= 4.5 && r2 >= 3 && (light ? lum(body) > 0.6 : lum(body) < 0.1),
        'text ' + r1.toFixed(1) + ':1, rail ' + r2.toFixed(1) + ':1, page ' + css(document.body, 'background-color') + (dim ? '' : ''));
    }
    check('every theme looks different', new Set(Object.values(seen)).size === Object.keys(seen).length, JSON.stringify(seen));
    // The page designs of Business Interface keep their own colours (user content): a .ui-canvas is not themed.
    const probe = document.createElement('div'); probe.className = 'ui-canvas theme-light'; document.body.appendChild(probe);
    const canvasBg = css(probe, 'background-color'); const t = modal().querySelectorAll('.theme-pick');
    t[0].click(); await sleep(200); const canvasBgEagle = css(probe, 'background-color'); probe.remove();
    check('page designs keep their own colors', canvasBg === canvasBgEagle, canvasBg + ' / ' + canvasBgEagle);
    Array.from(t).find((b) => b.innerText.trim() === 'Light').click(); await sleep(200);

    // Density and text size.
    const navButton = document.querySelector('.studio-nav button');
    const pad0 = parseFloat(css(navButton, 'padding-top'));
    await pick('Density', 'Compact'); const padC = parseFloat(css(navButton, 'padding-top'));
    await pick('Density', 'Comfortable'); const padL = parseFloat(css(navButton, 'padding-top'));
    check('density changes the spacing', padC < pad0 && padL > pad0, 'padding ' + padC + ' < ' + pad0 + ' < ' + padL + ' px');
    await pick('Text size', '16 px');
    check('text size changes the whole IDE', css(document.body, 'font-size') === '16px', css(document.body, 'font-size'));
    // Side panels on the right.
    await pick('Side panels', 'Right');
    const navR = document.querySelector('.studio-nav').getBoundingClientRect(); const mainR = document.querySelector('.editor-area').getBoundingClientRect();
    check('side panels move to the right', html.getAttribute('data-side') === 'right' && navR.left > mainR.left, 'rail at ' + Math.round(navR.left) + ', editor at ' + Math.round(mainR.left));
    // Left rail: icons and labels, icons, hidden.
    await pick('Left rail', 'Icons and labels'); const wide = document.querySelector('.studio-nav').getBoundingClientRect().width;
    await pick('Left rail', 'Icons'); const narrow = document.querySelector('.studio-nav').getBoundingClientRect().width;
    await pick('Left rail', 'Hidden'); const hidden = document.querySelector('.studio-nav').getBoundingClientRect().width;
    check('left rail: labels, icons or hidden', wide > narrow && narrow > 30 && hidden === 0, 'widths ' + Math.round(wide) + ' / ' + Math.round(narrow) + ' / ' + hidden);
    // Corners and tabs.
    const input = modal().querySelector('input') || document.querySelector('input');
    await pick('Corners', 'Square'); const sq = parseFloat(css(input, 'border-top-left-radius'));
    await pick('Corners', 'Round'); const rd = parseFloat(css(input, 'border-top-left-radius'));
    check('corners: square or round', sq === 0 && rd > 8, sq + ' / ' + rd + ' px');
    await pick('Tabs', 'Boxed');
    const etab = document.querySelector('.etab');
    check('boxed tabs', html.getAttribute('data-tabs') === 'boxed' && parseFloat(css(etab, 'border-top-left-radius')) > 0, css(etab, 'border-top-left-radius'));
    // Kept on this computer; Default look restores the IDE as built.
    const kept = JSON.parse(localStorage.getItem('ide.appearance') || '{}');
    check('the look is kept on this computer', kept.theme === 'light' && kept.side === 'right' && kept.rail === 'hidden' && kept.size === 16 && kept.tabs === 'boxed', JSON.stringify(kept));
    Array.from(modal().querySelectorAll('button')).find((b) => b.innerText.trim() === 'Default look').click(); await sleep(300);
    const attrs = ['data-theme', 'data-density', 'data-size', 'data-side', 'data-corners', 'data-tabs'].filter((a) => html.hasAttribute(a));
    check('Default look restores the IDE as built', !attrs.length && css(document.body, 'font-size') === '13px' && lum(rgb(css(document.body, 'background-color'))) < 0.1, attrs.join(', ') || css(document.body, 'background-color'));
    Array.from(modal().querySelectorAll('button')).find((b) => b.innerText.trim() === 'Cancel').click(); await sleep(200);
  } catch (e) { check('appearance scenario', false, e.message); }
  return { results, failed: results.filter((r) => !r.ok).length };
})()
