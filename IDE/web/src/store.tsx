// Workspace state shared by every studio: session, open editor tabs, output log, live server events.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { bridge, errorText, onTopic, ServerLicense, Settings, User } from './api';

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
  // Closes several tabs at once (unsaved ones ask first); the Start Page stays.
  closeMany(ids: string[]): void;
  // Reopens the tab closed last (Ctrl+Shift+T); false when none is left.
  reopenClosed(): boolean;
  activate(id: string): void;
  // Split editor: primary is the tab shown on the left, split the tab shown on the right (null: one editor).
  primary: string;
  split: string | null;
  splitRatio: number;
  setSplitRatio(r: number): void;
  splitEditor(id?: string): boolean;
  unsplit(): void;
  swapSplit(): void;
  // Named workspaces: sets of open tabs (with the split) kept per user; one is open at a time, switching keeps the other.
  workspace: string;
  workspaces: string[];
  saveWorkspace(name: string): void;
  openWorkspace(name: string): boolean;
  deleteWorkspace(name: string): void;
  // Editors in windows of their own: popout is this window's tab when it is one; popped the tabs moved out of the main window.
  popout: Tab | null;
  popped: Tab[];
  popOut(id?: string): void;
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

// Open tabs are kept per user on this computer and reopened at the next sign-in (View › Reopen tabs at start).
const HOME: Tab = { id: 'dashboard:home', kind: 'dashboard', ref: 'home', title: 'Start Page', icon: 'home' };
const MAX_RESTORED = 15;
export const reopenTabsEnabled = () => localStorage.getItem('ide.reopenTabs') !== '0';
export const setReopenTabs = (v: boolean) => localStorage.setItem('ide.reopenTabs', v ? '1' : '0');
const tabsKey = (u: User) => 'ide.tabs:' + u.username;
type SavedTab = { kind: string; ref: string; title: string; icon: string };
interface SavedWorkspace { tabs: SavedTab[]; active: string; split: string | null }
function restoreTabs(list: any[]): Tab[] {
  return [HOME].concat((Array.isArray(list) ? list : []).filter((t: any) => t && typeof t.kind === 'string' && typeof t.ref === 'string' && t.kind !== 'dashboard').slice(0, MAX_RESTORED)
    .map((t: any) => ({ id: tabId(t.kind, t.ref), kind: t.kind, ref: t.ref, title: String(t.title || t.ref), icon: String(t.icon || 'file') })));
}
const workspacesKey = (u: User) => 'ide.workspaces:' + u.username;
const workspaceKey = (u: User) => 'ide.workspace:' + u.username;
function readWorkspaces(u: User): Record<string, SavedWorkspace> {
  try { const v = JSON.parse(localStorage.getItem(workspacesKey(u)) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; }
}
function savedTabs(u: User): { tabs: Tab[]; active: string; split: string | null } {
  const none = { tabs: [HOME], active: HOME.id, split: null };
  if (!reopenTabsEnabled()) return none;
  try {
    const v = JSON.parse(localStorage.getItem(tabsKey(u)) || 'null');
    if (!v || !Array.isArray(v.tabs)) return none;
    const tabs = restoreTabs(v.tabs);
    return { tabs, active: tabs.some((t) => t.id === v.active) ? v.active : HOME.id, split: typeof v.split === 'string' && tabs.some((t) => t.id === v.split) ? v.split : null };
  } catch (e) { return none; }
}

export function WorkspaceProvider({ user, initialSettings, onLogout, popout, children }: { user: User; initialSettings: Settings; onLogout(): void; popout?: Tab; children: React.ReactNode }) {
  const [settings, setSettingsState] = useState(initialSettings);
  const [restored] = useState(() => (popout ? { tabs: [popout], active: popout.id, split: null } : savedTabs(user)));
  const [popped, setPopped] = useState<Tab[]>([]);
  const poppedRef = useRef(popped); poppedRef.current = popped;
  const [tabs, setTabs] = useState<Tab[]>(restored.tabs);
  const [active, setActive] = useState(restored.active);
  const [split, setSplit] = useState<string | null>(restored.split);
  const [primary, setPrimary] = useState(restored.split && restored.active === restored.split ? HOME.id : restored.active);
  const [splitRatio, setRatio] = useState(() => { const r = Number(localStorage.getItem('ide.splitRatio')); return r >= 0.2 && r <= 0.8 ? r : 0.5; });
  const [workspace, setWorkspace] = useState(() => localStorage.getItem(workspaceKey(user)) || '');
  const [workspaces, setWorkspaces] = useState(() => Object.keys(readWorkspaces(user)).sort());
  const snapshot = (t: Tab[], a: string, s: string | null): SavedWorkspace => ({ tabs: t.filter((x) => x.id !== HOME.id).map((x) => ({ kind: x.kind, ref: x.ref, title: x.title, icon: x.icon })), active: a, split: s });
  const stateRef = useRef({ tabs, active, split, workspace });
  stateRef.current = { tabs, active, split, workspace };
  useEffect(() => {
    if (popout) return; // an editor window keeps nothing: its tab belongs to the main window
    if (!reopenTabsEnabled()) { localStorage.removeItem(tabsKey(user)); return; }
    // Tabs in windows of their own are reopened in the main window next time.
    localStorage.setItem(tabsKey(user), JSON.stringify(snapshot(tabs.concat(popped.filter((p) => !tabs.some((t) => t.id === p.id))), active, split)));
  }, [tabs, popped, active, split, user]); // eslint-disable-line react-hooks/exhaustive-deps
  // The left editor follows the focused tab unless the focus is on the right one; a closed tab leaves its side.
  useEffect(() => { if (active !== split) setPrimary(active); }, [active, split]);
  useEffect(() => {
    if (split && !tabs.some((t) => t.id === split)) { setSplit(null); return; }
    if (!tabs.some((t) => t.id === primary) || (split && primary === split)) { const o = tabs.filter((t) => t.id !== split); setPrimary((o[o.length - 1] || HOME).id); }
  }, [tabs, split, primary]);
  const setSplitRatio = useCallback((r: number) => { const v = Math.max(0.2, Math.min(0.8, r)); setRatio(v); localStorage.setItem('ide.splitRatio', String(v)); }, []);
  const splitEditor = useCallback((id?: string) => {
    const cur = stateRef.current;
    const target = id || cur.active;
    if (cur.tabs.length < 2) return false;
    if (cur.split === target) return true;
    setPrimary((p) => {
      if (p !== target) return p;
      const i = cur.tabs.findIndex((t) => t.id === target);
      const o = cur.tabs.filter((t) => t.id !== target);
      return (o[Math.max(0, i - 1)] || o[0] || HOME).id;
    });
    setSplit(target);
    setActive(target);
    return true;
  }, []);
  const unsplit = useCallback(() => setSplit(null), []);
  const swapSplit = useCallback(() => {
    const s = stateRef.current.split;
    if (!s) return;
    setPrimary((p) => { setSplit(p); return s; });
  }, []);
  const writeWorkspaces = (all: Record<string, SavedWorkspace>) => { localStorage.setItem(workspacesKey(user), JSON.stringify(all)); setWorkspaces(Object.keys(all).sort()); };
  const saveWorkspace = useCallback((name: string) => {
    const n = String(name || '').trim().slice(0, 60);
    if (!n) return;
    const cur = stateRef.current;
    const all = readWorkspaces(user); all[n] = snapshot(cur.tabs, cur.active, cur.split);
    writeWorkspaces(all);
    setWorkspace(n); localStorage.setItem(workspaceKey(user), n);
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  const openWorkspace = useCallback((name: string) => {
    const all = readWorkspaces(user);
    const w = all[name];
    if (!w) return false;
    const cur = stateRef.current;
    const dirty = cur.tabs.filter((t) => t.dirty);
    if (dirty.length && !window.confirm(dirty.map((t) => t.title).join(', ') + ' ' + (dirty.length > 1 ? 'have' : 'has') + ' unsaved changes. Switch the workspace anyway?')) return false;
    // The workspace being left keeps its tabs as they are now.
    if (cur.workspace && all[cur.workspace] && cur.workspace !== name) { all[cur.workspace] = snapshot(cur.tabs, cur.active, cur.split); writeWorkspaces(all); }
    const t = restoreTabs(w.tabs);
    const s = typeof w.split === 'string' && t.some((x) => x.id === w.split) ? w.split : null;
    const a = t.some((x) => x.id === w.active) ? w.active : HOME.id;
    setTabs(t); setSplit(s); setPrimary(a === s ? HOME.id : a); setActive(a);
    setWorkspace(name); localStorage.setItem(workspaceKey(user), name);
    return true;
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  const deleteWorkspace = useCallback((name: string) => {
    const all = readWorkspaces(user); delete all[name]; writeWorkspaces(all);
    if (stateRef.current.workspace === name) { setWorkspace(''); localStorage.removeItem(workspaceKey(user)); }
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  const closedRef = useRef<Tab[]>([]);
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
    // In an editor window, other items open in the main window; there, a tab already in its own window comes to the front.
    if (popout) { if (id !== popout.id) bridge.popoutOpenInMain({ id, kind, ref: String(ref), title, icon: icon || 'file' }).catch(() => undefined); return; }
    if (poppedRef.current.some((p) => p.id === id)) { bridge.popoutFocus(id).catch(() => undefined); return; }
    setTabs((t) => (t.some((x) => x.id === id) ? t : t.concat([{ id, kind, ref: String(ref), title, icon: icon || 'file' }])));
    setActive(id);
  }, []);

  const close = useCallback((id: string) => {
    if (popout) { bridge.window('close'); return; } // the window asks about unsaved changes itself
    setTabs((t) => {
      const tab = t.find((x) => x.id === id);
      if (tab && tab.dirty && !window.confirm(tab.title + ' has unsaved changes. Close it anyway?')) return t;
      if (tab && tab.id !== HOME.id) closedRef.current = closedRef.current.filter((x) => x.id !== id).concat([Object.assign({}, tab, { dirty: false })]).slice(-20);
      const i = t.findIndex((x) => x.id === id);
      const next = t.filter((x) => x.id !== id);
      setActive((a) => (a === id ? (next[Math.max(0, i - 1)] || next[0] || { id: '' }).id : a));
      return next;
    });
  }, []);

  const closeMany = useCallback((ids: string[]) => {
    setTabs((t) => {
      const go = t.filter((x) => x.id !== HOME.id && ids.indexOf(x.id) >= 0);
      const dirty = go.filter((x) => x.dirty);
      if (dirty.length && !window.confirm(dirty.map((x) => x.title).join(', ') + ' ' + (dirty.length > 1 ? 'have' : 'has') + ' unsaved changes. Close anyway?')) return t;
      closedRef.current = closedRef.current.filter((x) => !go.some((g) => g.id === x.id)).concat(go.map((x) => Object.assign({}, x, { dirty: false }))).slice(-20);
      const next = t.filter((x) => go.indexOf(x) < 0);
      setActive((a) => (next.some((x) => x.id === a) ? a : (next[next.length - 1] || HOME).id));
      return next;
    });
  }, []);
  const reopenClosed = useCallback(() => {
    const tab = closedRef.current.pop();
    if (!tab) return false;
    setTabs((t) => (t.some((x) => x.id === tab.id) ? t : t.concat([tab])));
    setActive(tab.id);
    return true;
  }, []);

  // Moves a tab to a window of its own; closing that window brings it back. Unsaved tabs are saved first.
  const popOut = useCallback((id?: string) => {
    if (popout) return;
    const tid = id || activeRef.current;
    const tab = stateRef.current.tabs.find((t) => t.id === tid);
    if (!tab || tab.id === HOME.id) { toast('The Start Page stays in the main window'); return; }
    if (tab.dirty) { toast('Save ' + tab.title + ' before moving it to a new window', 'error'); return; }
    bridge.popoutOpen({ id: tab.id, kind: tab.kind, ref: tab.ref, title: tab.title, icon: tab.icon }).then(() => {
      setPopped((p) => (p.some((x) => x.id === tab.id) ? p : p.concat([tab])));
      setTabs((t) => {
        const i = t.findIndex((x) => x.id === tab.id);
        const next = t.filter((x) => x.id !== tab.id);
        setActive((a) => (a === tab.id ? (next[Math.max(0, i - 1)] || next[0] || HOME).id : a));
        return next;
      });
    }).catch((e) => toast(errorText(e), 'error'));
  }, [popout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (popout || !bridge.onPopoutDocked) return;
    const offDock = bridge.onPopoutDocked(({ tab, focus }) => {
      setPopped((p) => p.filter((x) => x.id !== tab.id));
      const t = restoreTabs([tab])[1];
      if (!t) return;
      setTabs((list) => (list.some((x) => x.id === t.id) ? list : list.concat([t])));
      if (focus) setActive(t.id);
    });
    const offOpen = bridge.onPopoutOpen(({ tab }) => {
      const t = restoreTabs([tab])[1];
      if (!t) return;
      if (poppedRef.current.some((p) => p.id === t.id)) { bridge.popoutFocus(t.id).catch(() => undefined); return; }
      setTabs((list) => (list.some((x) => x.id === t.id) ? list : list.concat([t])));
      setActive(t.id);
    });
    return () => { offDock(); offOpen(); };
  }, [popout]);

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
    user, settings, setSettings, can, tabs, active, open, close, closeMany, reopenClosed, activate: setActive, primary, split, splitRatio, setSplitRatio, splitEditor, unsplit, swapSplit, workspace, workspaces, saveWorkspace, openWorkspace, deleteWorkspace, popout: popout || null, popped, popOut, setDirty, rename, logs, log, clearLogs: () => setLogs([]), on, ws,
    revision, refresh: () => setRevision((r) => r + 1), status: statusMap[active] || {}, setStatus: setActiveStatus, setStatusFor, toolbox: toolboxMap[active] || null, setToolbox: setActiveToolbox, setToolboxFor, tabOf: '', projectId, setProjectId, logout: onLogout, toast, toasts, license: license || null, allows, needs
  }), [user, settings, setSettings, can, tabs, active, primary, split, splitRatio, setSplitRatio, splitEditor, unsplit, swapSplit, workspace, workspaces, saveWorkspace, openWorkspace, deleteWorkspace, popout, popped, popOut, open, close, closeMany, reopenClosed, setDirty, rename, logs, log, on, ws, revision, statusMap, toolboxMap, setActiveStatus, setStatusFor, setActiveToolbox, setToolboxFor, projectId, setProjectId, onLogout, toast, toasts, license, allows, needs]);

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
