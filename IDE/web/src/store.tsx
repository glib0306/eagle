// Workspace state shared by every studio: session, open editor tabs, output log, live server events.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { bridge, onTopic, ServerLicense, Settings, User } from './api';

export interface Tab { id: string; kind: string; ref: string; title: string; icon: string; dirty?: boolean }
export interface LogLine { id: number; ts: number; level: 'info' | 'warn' | 'error' | 'success'; source: string; text: string }
export interface StatusInfo { [k: string]: string }
// Tool palette a studio shows under the Project Explorer ("Script Tools", "Workflow Tools", ...).
export interface ToolItem { icon: string; label: string; run(): void; disabled?: boolean; title?: string }
export interface Toolbox { title: string; groups: { label?: string; items: ToolItem[] }[] }

interface Ctx {
  user: User;
  settings: Settings;
  setSettings(p: Partial<Settings>): Promise<void>;
  can(perm: string): boolean;
  tabs: Tab[];
  active: string;
  open(kind: string, ref: string | number, title: string, icon?: string): void;
  close(id: string): void;
  activate(id: string): void;
  setDirty(id: string, dirty: boolean): void;
  rename(id: string, title: string): void;
  logs: LogLine[];
  log(level: LogLine['level'], source: string, text: string): void;
  clearLogs(): void;
  on(topic: string, fn: (data: any) => void): () => void;
  ws: string;
  revision: number;
  refresh(): void;
  status: StatusInfo;
  setStatus(s: StatusInfo): void;
  setStatusFor(tab: string, s: StatusInfo): void;
  toolbox: Toolbox | null;
  setToolbox(tb: Toolbox | null): void;
  setToolboxFor(tab: string, tb: Toolbox | null): void;
  tabOf: string;
  projectId: number | null;
  setProjectId(id: number | null): void;
  logout(): void;
  toast(text: string, level?: 'info' | 'error' | 'success'): void;
  toasts: { id: number; text: string; level: string }[];
  // License role of Eagle Engine: allows('script'), allows('kind:datamodel'), ... (see shared/node/license.js).
  license: ServerLicense | null;
  allows(feature: string): boolean;
  needs(feature: string): string;
}

const C = createContext<Ctx>(null as any);
// The editor tab a component belongs to: its status-bar fields and toolbox are kept per tab.
const TabIdCtx = createContext<string>('');
export function TabScope({ id, children }: { id: string; children: React.ReactNode }) { return <TabIdCtx.Provider value={id}>{children}</TabIdCtx.Provider>; }
export const useWs = (): Ctx => {
  const c = useContext(C);
  const tid = useContext(TabIdCtx);
  return useMemo(() => (tid ? Object.assign({}, c, { tabOf: tid, setStatus: (st: StatusInfo) => c.setStatusFor(tid, st), setToolbox: (tb: Toolbox | null) => c.setToolboxFor(tid, tb) }) : c), [c, tid]);
};

export function tabId(kind: string, ref: string | number) { return kind + ':' + ref; }

let logSeq = 0;

export function WorkspaceProvider({ user, initialSettings, onLogout, children }: { user: User; initialSettings: Settings; onLogout(): void; children: React.ReactNode }) {
  const [settings, setSettingsState] = useState(initialSettings);
  const [tabs, setTabs] = useState<Tab[]>([{ id: 'dashboard:home', kind: 'dashboard', ref: 'home', title: 'Start Page', icon: 'home' }]);
  const [active, setActive] = useState('dashboard:home');
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [ws, setWsState] = useState('connecting');
  const [revision, setRevision] = useState(0);
  const [statusMap, setStatusMap] = useState<Record<string, StatusInfo>>({});
  const [toolboxMap, setToolboxMap] = useState<Record<string, Toolbox | null>>({});
  const [projectId, setProjectIdState] = useState<number | null>(() => Number(localStorage.getItem('ide.project')) || null);
  const [toasts, setToasts] = useState<{ id: number; text: string; level: string }[]>([]);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const off = bridge.onConnState((s) => {
      if (s.ws) setWsState(s.ws);
      if (s.session === 'expired') onLogout();
    });
    bridge.authState().then((s) => setWsState(s.ws));
    return off;
  }, [onLogout]);

  const log = useCallback((level: LogLine['level'], source: string, text: string) => {
    setLogs((l) => l.concat([{ id: ++logSeq, ts: Date.now(), level, source, text }]).slice(-1000));
  }, []);

  const toast = useCallback((text: string, level?: 'info' | 'error' | 'success') => {
    const id = ++logSeq;
    setToasts((t) => t.concat([{ id, text, level: level || 'info' }]));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), level === 'error' ? 7000 : 3500);
  }, []);

  const open = useCallback((kind: string, ref: string | number, title: string, icon?: string) => {
    const id = tabId(kind, ref);
    setTabs((t) => (t.some((x) => x.id === id) ? t : t.concat([{ id, kind, ref: String(ref), title, icon: icon || 'file' }])));
    setActive(id);
  }, []);

  const close = useCallback((id: string) => {
    setTabs((t) => {
      const tab = t.find((x) => x.id === id);
      if (tab && tab.dirty && !window.confirm(tab.title + ' has unsaved changes. Close it anyway?')) return t;
      const i = t.findIndex((x) => x.id === id);
      const next = t.filter((x) => x.id !== id);
      setActive((a) => (a === id ? (next[Math.max(0, i - 1)] || next[0] || { id: '' }).id : a));
      return next;
    });
  }, []);

  const setDirty = useCallback((id: string, dirty: boolean) => setTabs((t) => t.map((x) => (x.id === id && !!x.dirty !== dirty ? Object.assign({}, x, { dirty }) : x))), []);
  const rename = useCallback((id: string, title: string) => setTabs((t) => t.map((x) => (x.id === id && x.title !== title ? Object.assign({}, x, { title }) : x))), []);

  const on = onTopic;

  const can = useCallback((perm: string) => user.isSystemAdmin || user.permissions.indexOf(perm) >= 0, [user]);
  const [license, setLicense] = useState<ServerLicense | null | undefined>(undefined); // undefined while loading
  useEffect(() => {
    // Reloaded when the License page changes it (event 'eagle-license-changed') and every minute for changes made elsewhere.
    const load = () => { bridge.license().then(setLicense).catch(() => setLicense(null)); };
    load();
    window.addEventListener('eagle-license-changed', load);
    const t = setInterval(load, 60000);
    return () => { window.removeEventListener('eagle-license-changed', load); clearInterval(t); };
  }, []);
  // Functions not limited by a license role are always allowed; the others need the role (Eagle Engine checks it too).
  const allows = useCallback((f: string) => license === undefined || (!!license && (!license.featureRoles || !license.featureRoles[f] || (license.features || []).indexOf(f) >= 0)), [license]);
  const needs = useCallback((f: string) => (license && license.featureRoles ? license.featureRoles[f] || '' : ''), [license]);
  const setSettings = useCallback(async (p: Partial<Settings>) => { setSettingsState(await bridge.setSettings(p)); }, []);
  const setProjectId = useCallback((id: number | null) => { setProjectIdState(id); localStorage.setItem('ide.project', id ? String(id) : ''); }, []);

  const setStatusFor = useCallback((tab: string, st: StatusInfo) => setStatusMap((m) => (JSON.stringify(m[tab]) === JSON.stringify(st) ? m : Object.assign({}, m, { [tab]: st }))), []);
  const setToolboxFor = useCallback((tab: string, tb: Toolbox | null) => setToolboxMap((m) => (m[tab] === tb ? m : Object.assign({}, m, { [tab]: tb }))), []);
  const setActiveStatus = useCallback((st: StatusInfo) => setStatusFor(activeRef.current, st), [setStatusFor]);
  const setActiveToolbox = useCallback((tb: Toolbox | null) => setToolboxFor(activeRef.current, tb), [setToolboxFor]);

  const value = useMemo<Ctx>(() => ({
    user, settings, setSettings, can, tabs, active, open, close, activate: setActive, setDirty, rename, logs, log, clearLogs: () => setLogs([]), on, ws,
    revision, refresh: () => setRevision((r) => r + 1), status: statusMap[active] || {}, setStatus: setActiveStatus, setStatusFor, toolbox: toolboxMap[active] || null, setToolbox: setActiveToolbox, setToolboxFor, tabOf: '', projectId, setProjectId, logout: onLogout, toast, toasts, license: license || null, allows, needs
  }), [user, settings, setSettings, can, tabs, active, open, close, setDirty, rename, logs, log, on, ws, revision, statusMap, toolboxMap, setActiveStatus, setStatusFor, setActiveToolbox, setToolboxFor, projectId, setProjectId, onLogout, toast, toasts, license, allows, needs]);

  return <C.Provider value={value}>{children}</C.Provider>;
}

// Live subscription helper.
export function useTopic(topic: string, fn: (data: any) => void) {
  const { on } = useWs();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => on(topic, (d) => ref.current(d)), [on, topic]);
}

// Loads data with fn and reloads it when deps or the workspace revision change.
export function useLoad<T>(fn: () => Promise<T>, deps: any[]): { data: T | null; error: string | null; loading: boolean; reload(): void; setData(d: T): void } {
  const { revision } = useWs();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn().then((d) => { if (alive) { setData(d); setError(null); } }).catch((e) => { if (alive) setError(e.message || String(e)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps.concat([revision, n]));
  return { data, error, loading, reload: () => setN((x) => x + 1), setData };
}
