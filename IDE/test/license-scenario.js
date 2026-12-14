// Runs inside the Eagle IIMS IDE window (test/run.js, Eagle Engine licensed for the Beginner role): every studio is opened and
// the studios the role does not open must show the locked page, with a lock in the studio bar.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = () => Array.from(document.querySelectorAll('.editor-pane')).find((p) => p.style.display !== 'none');
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: ok ? detail : undefined, error: ok ? undefined : detail, screen: ok ? '' : (visible() || document.body).innerText.slice(0, 300) });
  for (let i = 0; i < 30 && !document.querySelector('.license-pill'); i++) await sleep(200);
  check('license role shown in the toolbar', /License: Beginner/.test((document.querySelector('.toolbar') || document.body).innerText), (document.querySelector('.license-pill') || {}).innerText || 'no license pill');
  const expected = ['Business Script', 'Workflow', 'Database', 'API Designer', 'Simulation', 'Hardware Integration', 'Models', 'Geospatial', '3D Scene'];
  const locked = []; const open = [];
  for (const b of Array.from(document.querySelectorAll('.studio-nav button[data-group="develop"]')).slice(1)) {
    const name = b.textContent.trim();
    b.click(); await sleep(900);
    const p = visible();
    (p && p.querySelector('.lic-locked') ? locked : open).push(name);
  }
  check('locked studios are exactly the medium and advanced ones', JSON.stringify(locked.slice().sort()) === JSON.stringify(expected.slice().sort()), 'locked: ' + locked.join(', ') + ' | open: ' + open.join(', '));
  check('studio bar marks the locked studios', document.querySelectorAll('.studio-nav .nav-lock').length === expected.length, document.querySelectorAll('.studio-nav .nav-lock').length + ' locks');
  // Packages: installing and versions are administration and stay open; building and importing are the licensed function.
  Array.from(document.querySelectorAll('.studio-nav button[data-group="develop"]')).find((b) => b.textContent.trim() === 'Package Manager').click(); await sleep(1200);
  const pk = visible();
  const pkBtn = (t) => Array.from(pk.querySelectorAll('button')).find((b) => b.innerText.trim() === t);
  check('package manager opens with building and importing locked', pk.querySelector('.hub .packages') && pkBtn('Build from project') && pkBtn('Build from project').disabled && pkBtn('Import file').disabled && /higher license role\s*\(Advanced\)/.test(pk.innerText),
    pk ? pk.innerText.slice(0, 200) : 'no page');
  const scriptStudio = Array.from(document.querySelectorAll('.studio-nav button')).find((b) => b.textContent.trim() === 'Business Script');
  scriptStudio.click(); await sleep(600);
  check('locked page names the role needed', /Medium license role/.test(visible().innerText) && /Beginner role/.test(visible().innerText), visible().innerText.slice(0, 200));
  return { results, failed: results.filter((r) => !r.ok).length };
})()
