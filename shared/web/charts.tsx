// Small SVG charts (bar, line, pie) for dashboards, reports and monitors (the Eagle IIMS IDE and the Eagle App Runtime).
// Also rendered to static SVG for PDF.
const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface Datum { label: string; value: number }
const PALETTE = ['#2f8cff', '#22d36b', '#a065ff', '#ff8a2b', '#2ad4e6', '#f5c518', '#ff4d5e', '#ff6fb5', '#7aa2ff', '#5fd1a0'];

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
function short(v: number) { const a = Math.abs(v); return a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e4 ? (v / 1e3).toFixed(0) + 'k' : String(Math.round(v * 100) / 100); }

// Returns SVG markup (used both on screen and in PDF reports).
export function chartSvg(type: string, data: Datum[], color?: string, w?: number, h?: number, light?: boolean): string {
  const W = w || 600; const H = h || 300;
  const fg = light ? '#334' : '#9fb6d8'; const grid = light ? '#dde3ee' : '#1b3458';
  if (!data.length) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '"><text x="' + W / 2 + '" y="' + H / 2 + '" fill="' + fg + '" text-anchor="middle" font-size="13">No data</text></svg>';
  if (type === 'pie') {
    const total = data.reduce((s, d) => s + Math.max(0, d.value), 0) || 1;
    const r = Math.min(W * 0.32, H * 0.42); const cx = r + 20; const cy = H / 2;
    let a0 = -Math.PI / 2; let out = '';
    data.forEach((d, i) => {
      const a1 = a0 + (Math.max(0, d.value) / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = data.length === 1 ? '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + PALETTE[0] + '"/>'
        : '<path d="M' + cx + ',' + cy + ' L' + (cx + r * Math.cos(a0)) + ',' + (cy + r * Math.sin(a0)) + ' A' + r + ',' + r + ' 0 ' + large + ' 1 ' + (cx + r * Math.cos(a1)) + ',' + (cy + r * Math.sin(a1)) + ' Z" fill="' + PALETTE[i % PALETTE.length] + '" stroke="' + (light ? '#fff' : '#08162c') + '" stroke-width="1.5"/>';
      out += p; a0 = a1;
    });
    const lx = cx + r + 30;
    data.slice(0, 12).forEach((d, i) => {
      out += '<rect x="' + lx + '" y="' + (24 + i * 20) + '" width="11" height="11" rx="2" fill="' + PALETTE[i % PALETTE.length] + '"/><text x="' + (lx + 18) + '" y="' + (34 + i * 20) + '" fill="' + fg + '" font-size="12">' + esc(d.label) + ' · ' + short(d.value) + ' (' + Math.round((d.value / total) * 100) + '%)</text>';
    });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '">' + out + '</svg>';
  }
  const L = 48; const R = 12; const T = 14; const B = 42;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const min = Math.min(0, ...data.map((d) => d.value));
  const span = max - min || 1;
  const y = (v: number) => T + (H - T - B) * (1 - (v - min) / span);
  const bw = (W - L - R) / data.length;
  let out = '';
  for (let i = 0; i <= 4; i++) { const v = min + (span * i) / 4; out += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="' + grid + '"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" fill="' + fg + '" font-size="11" text-anchor="end">' + short(v) + '</text>'; }
  const c = color || PALETTE[0];
  if (type === 'line') {
    const pts = data.map((d, i) => (L + bw * i + bw / 2) + ',' + y(d.value)).join(' ');
    out += '<polyline points="' + pts + '" fill="none" stroke="' + c + '" stroke-width="2.5"/>';
    data.forEach((d, i) => { out += '<circle cx="' + (L + bw * i + bw / 2) + '" cy="' + y(d.value) + '" r="3.5" fill="' + c + '"><title>' + esc(d.label) + ': ' + d.value + '</title></circle>'; });
  } else {
    data.forEach((d, i) => {
      const x = L + bw * i + bw * 0.15; const yy = y(Math.max(0, d.value)); const h0 = Math.abs(y(d.value) - y(0));
      out += '<rect x="' + x + '" y="' + (d.value >= 0 ? yy : y(0)) + '" width="' + bw * 0.7 + '" height="' + h0 + '" rx="3" fill="' + c + '"><title>' + esc(d.label) + ': ' + d.value + '</title></rect>';
    });
  }
  const every = Math.ceil(data.length / 12);
  data.forEach((d, i) => { if (i % every === 0) out += '<text x="' + (L + bw * i + bw / 2) + '" y="' + (H - B + 16) + '" fill="' + fg + '" font-size="11" text-anchor="middle">' + esc(d.label.length > 12 ? d.label.slice(0, 11) + '…' : d.label) + '</text>'; });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' + out + '</svg>';
}

export function BarChart({ type, data, color, height }: { type: string; data: Datum[]; color?: string; height?: number }) {
  return <div className="chart" style={height ? { height } : undefined} dangerouslySetInnerHTML={{ __html: chartSvg(type, data, color) }} />;
}

// Live trend line for monitors (values over time).
export function Sparkline({ values, color, height }: { values: number[]; color?: string; height?: number }) {
  const H = height || 60; const W = 300;
  if (values.length < 2) return <svg viewBox={'0 0 ' + W + ' ' + H} className="spark" />;
  const min = Math.min(...values); const max = Math.max(...values); const span = max - min || 1;
  const pts = values.map((v, i) => (i * W) / (values.length - 1) + ',' + (H - 4 - ((v - min) / span) * (H - 8))).join(' ');
  return <svg viewBox={'0 0 ' + W + ' ' + H} className="spark" preserveAspectRatio="none"><polyline points={pts} fill="none" stroke={color || '#2ad4e6'} strokeWidth="2" /></svg>;
}
