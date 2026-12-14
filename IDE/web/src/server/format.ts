// Formatting helpers. Times are shown in the server's configured time zone.
let timeZone: string | undefined;
export function setTimeZone(tz: string | undefined) {
  try { if (tz) new Intl.DateTimeFormat('en', { timeZone: tz }); timeZone = tz; } catch (e) { timeZone = undefined; }
}

function parts(d: Date) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const o: Record<string, string> = {};
  f.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
  if (o.hour === '24') o.hour = '00';
  return o;
}

export function dt(v: string | number | Date | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '—';
  const p = parts(d);
  return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second;
}

export function time(v: string | number | Date | null | undefined): string {
  if (!v) return '—';
  const p = parts(new Date(v));
  return p.hour + ':' + p.minute + ':' + p.second;
}

export function ago(v: string | number | Date | null | undefined): string {
  if (!v) return '—';
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 0) return 'in ' + dur(-s * 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

export function dur(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return ms + ' ms';
  const s = Math.floor(ms / 1000);
  if (s < 60) return (ms / 1000).toFixed(1) + ' s';
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  if (d) return d + 'd ' + h + 'h ' + m + 'm';
  if (h) return h + 'h ' + m + 'm';
  return m + 'm ' + (s % 60) + 's';
}

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (i ? v.toFixed(1) : String(v)) + ' ' + u[i];
}

export function num(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(Number(n))) return '—';
  return Number(n).toLocaleString('en-US');
}

// Parses a JSON text box: empty or blank text is {}; invalid JSON gives undefined.
export function parseJsonBox(text: string): any {
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch (e) { return undefined; }
}

export function json(v: unknown): string {
  if (v === undefined || v === null) return '';
  try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
}

// Business domains of Eagle IIMS (same list as the server's packages/manager.js).
export const DOMAINS = ['common', 'erp', 'mes', 'cps'];
