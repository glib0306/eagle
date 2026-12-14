// Launcher and window icons of an application or branded server, drawn from its logo (any size, PNG / JPEG / SVG data
// URL): square, centred, transparent around. Sent with a build (Eagle IIMS IDE) as { <size>: PNG data URL }.
export const ICON_SIZES = [16, 24, 32, 48, 64, 72, 96, 128, 144, 192, 256];

export async function iconsFrom(logo: string | undefined): Promise<Record<string, string>> {
  if (!logo) return {};
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('The logo cannot be read')); img.src = logo; });
  const out: Record<string, string> = {};
  ICON_SIZES.forEach((s) => {
    const c = document.createElement('canvas'); c.width = s; c.height = s;
    const g = c.getContext('2d')!;
    const w = img.naturalWidth || s; const h = img.naturalHeight || s; const k = Math.min(s / w, s / h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, (s - w * k) / 2, (s - h * k) / 2, w * k, h * k);
    out[s] = c.toDataURL('image/png');
  });
  return out;
}
