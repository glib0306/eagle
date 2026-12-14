// Clipboard of the Eagle programs (IDE, QR Generator). Their windows refuse the browser's clipboard permission, so
// navigator.clipboard fails there (asynchronously, past any try/catch); the text goes through the program's main
// process (Electron's clipboard) instead, then a copy command as fallback. Resolves whether the text was copied.
export async function copyText(text: string): Promise<boolean> {
  const w: any = window;
  try {
    if (w.eagleide && w.eagleide.copyText) { await w.eagleide.copyText(text); return true; }
    if (w.qrgen && w.qrgen.copy) { await w.qrgen.copy(text); return true; }
  } catch (e) { /* fall back below */ }
  try {
    const t = document.createElement('textarea');
    t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    if (ok) return true;
  } catch (e) { /* not available */ }
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { return false; }
}

// Text on the clipboard, or null when it cannot be read.
export async function readText(): Promise<string | null> {
  const w: any = window;
  try { if (w.eagleide && w.eagleide.readText) return String(await w.eagleide.readText()); } catch (e) { /* fall back below */ }
  try { return await navigator.clipboard.readText(); } catch (e) { return null; }
}
