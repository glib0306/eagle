// Connection to Eagle Engine: server address, signed-in session, this device's identity and online / offline state.
// Served by Eagle Engine the runtime talks to its own origin; in an application's exe the address comes from
// eagle-app.json (written by the Eagle IIMS IDE when it builds the application) or from the user.
export const RUNTIME_VERSION = '2.0.0';

// What the Windows or Android shell offers the page (window.eagleShell); absent in a browser.
export interface Shell { platform: 'windows' | 'android'; print?(html: string): void; saveFile?(name: string, content: string, base64?: boolean): Promise<boolean> }
declare global { interface Window { eagleShell?: Shell } }

// eagle-app.json next to index.html in a built exe or web folder: the application it opens and the server it uses.
// test: a test build from the IDE (marked on screen; installed beside the released application, never over it).
export interface Boot { app?: string; server?: string; title?: string; color?: string; logo?: string; locked?: boolean; test?: boolean }
let boot: Boot = {};
export async function loadBoot(): Promise<Boot> {
  try {
    const r = await fetch('./eagle-app.json', { cache: 'no-store' });
    if (r.ok) boot = Object.assign({}, await r.json());
  } catch (e) { /* served without a boot file */ }
  return boot;
}
export const bootInfo = () => boot;
export const platform = (): 'web' | 'windows' | 'android' => (window.eagleShell ? window.eagleShell.platform : 'web');

const clean = (u: string) => String(u || '').trim().replace(/\/+$/, '');
export function serverBase(): string {
  const saved = localStorage.getItem('eagle.server');
  if (saved) return saved;
  if (boot.server) return clean(boot.server);
  if (/^https?:$/.test(location.protocol) && location.hostname !== 'app.eagle.local') return location.origin;
  return '';
}
export function setServerBase(u: string) {
  const v = clean(u);
  if (!/^https?:\/\/[^\s/]+$/.test(v)) throw new Error('Enter the server address like http://192.168.1.10:46101');
  localStorage.setItem('eagle.server', v);
}
// The page is served by Eagle Engine itself (no address to choose).
export const servedByServer = () => /^https?:$/.test(location.protocol) && location.hostname !== 'app.eagle.local' && !boot.server;

export function deviceId(): string {
  let id = localStorage.getItem('eagle.device');
  if (!id) {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    id = 'dev-' + Array.from(a).map((b) => ('0' + b.toString(16)).slice(-2)).join('');
    localStorage.setItem('eagle.device', id);
  }
  return id;
}

export function newId(prefix: string): string {
  const a = new Uint8Array(10); crypto.getRandomValues(a);
  return prefix + '-' + Date.now().toString(36) + '-' + Array.from(a).map((b) => ('0' + b.toString(16)).slice(-2)).join('');
}

// ---- session ----
export interface User { id: number; username: string; displayName: string; permissions: string[]; isSystemAdmin?: boolean; mustChangePassword?: boolean; roles?: { code: string; name: string }[] }
export interface Session { token: string; user: User; server: string }
const SESSION_KEY = 'eagle.session';
export function session(): Session | null {
  try { const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); return s && s.server === serverBase() ? s : null; } catch (e) { return null; }
}
function saveSession(s: Session | null) { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); }
export const can = (perm: string) => { const s = session(); return !!s && (s.user.permissions.indexOf('*') >= 0 || s.user.permissions.indexOf(perm) >= 0); };

// ---- online state ----
let online = typeof navigator === 'undefined' ? true : navigator.onLine;
let expired = false;
const listeners = new Set<() => void>();
export const isOnline = () => online;
export const isExpired = () => expired;
export function onConnChange(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
function emit() { listeners.forEach((fn) => { try { fn(); } catch (e) { /* listener failed */ } }); }
// offlineSince counts the times the connection was lost: a response to a request sent before that (still in flight
// when the network went away) does not make the application online again.
let offlineSince = 0;
function setOnline(v: boolean) { if (!v) offlineSince++; if (v !== online) { online = v; emit(); } }

export class ApiError extends Error {
  status: number; details: any; offline: boolean;
  constructor(status: number, message: string, details?: any, offline?: boolean) { super(message); this.status = status; this.details = details; this.offline = !!offline; }
}

export async function api<T = any>(method: string, path: string, body?: any, timeoutMs?: number): Promise<T> {
  const base = serverBase();
  if (!base) throw new ApiError(0, 'Set the server address first', null, true);
  const s = session();
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 30000) : null;
  let r: Response;
  const sentAt = offlineSince;
  try {
    r = await fetch(base + '/api' + path, {
      method, signal: ctl ? ctl.signal : undefined, cache: 'no-store',
      headers: (s ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token } : { 'Content-Type': 'application/json' }) as Record<string, string>,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (e) {
    setOnline(false);
    throw new ApiError(0, 'No connection to the server', null, true);
  } finally { if (timer) clearTimeout(timer); }
  if (sentAt === offlineSince && (typeof navigator === 'undefined' || navigator.onLine !== false)) setOnline(true);
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  if (r.status === 401 && path.indexOf('/auth/login') !== 0 && s) { expired = true; emit(); }
  if (r.status >= 400) throw new ApiError(r.status, (data && data.error) || text || 'HTTP ' + r.status, data && data.details);
  return data as T;
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: any) => api<T>('POST', p, b === undefined ? {} : b);
export const put = <T = any>(p: string, b?: any) => api<T>('PUT', p, b === undefined ? {} : b);
export const del = <T = any>(p: string, b?: any) => api<T>('DELETE', p, b);

export function errorText(e: any): string {
  if (!e) return 'Unknown error';
  const d = e.details;
  if (Array.isArray(d) && d.length && typeof d[0] === 'string' && e.message.indexOf(d[0]) < 0) return e.message + ': ' + d.join('; ');
  return e.message || String(e);
}

// Returns { mfaToken } instead of a session when the user has two-step sign-in on: loginMfa with the app's code follows.
export async function login(username: string, password: string): Promise<Session | { mfaToken: string }> {
  const r = await api<{ user: User; token: string; mfaRequired?: boolean; mfaToken?: string }>('POST', '/auth/login', { username, password, client: 'runtime' });
  if (r.mfaRequired && r.mfaToken) return { mfaToken: r.mfaToken };
  const s = { token: r.token, user: r.user, server: serverBase() };
  saveSession(s); expired = false; emit();
  return s;
}
export async function loginMfa(mfaToken: string, code: string): Promise<Session> {
  const r = await api<{ user: User; token: string }>('POST', '/auth/mfa', { mfaToken, code });
  const s = { token: r.token, user: r.user, server: serverBase() };
  saveSession(s); expired = false; emit();
  return s;
}
export async function logout() {
  try { if (online) await post('/auth/logout'); } catch (e) { /* signed out locally anyway */ }
  saveSession(null); emit();
}
export async function changePassword(currentPassword: string, newPassword: string) {
  await post('/auth/password', { currentPassword, newPassword });
  const s = session();
  if (s) { s.user = Object.assign({}, s.user, { mustChangePassword: false }); saveSession(s); emit(); }
}

// Checks the server now and then while offline, so work resumes by itself when the network is back.
export function watchConnection(): () => void {
  const ping = () => { if (!online || navigator.onLine === false) api('GET', '/health', undefined, 5000).catch(() => undefined); };
  const t = setInterval(ping, 15000);
  const on = () => ping(); const off = () => setOnline(false);
  window.addEventListener('online', on); window.addEventListener('offline', off);
  return () => { clearInterval(t); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
}
