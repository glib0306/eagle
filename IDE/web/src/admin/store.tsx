// Administration session of the Eagle IIMS IDE : signed-in user and permissions, the enterprise
// being administered, live Eagle Engine messages and navigation (the connection, settings and live messages are the
// IDE workspace's, see ../store). Every administration page is an IDE tab: go() opens
// (or focuses) the page's tab through the IDE, and each tab sees its own page and argument through PageScope.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { get, onTopic, Enterprise, Settings, User } from './api';
import { useWs } from '../store';

export type PageId = 'dashboard' | 'enterprise' | 'organization' | 'users' | 'groups' | 'roles' | 'business' | 'packages' | 'erp' | 'mes' | 'devices' | 'apps' | 'monitoring' | 'backup' | 'updates' | 'audit' | 'system' | 'license' | 'build' | 'iso' | 'documents' | 'reportSchedules' | 'accessPolicies' | 'traceability' | 'docs' | 'performance' | 'aiModels';

export interface Toast { id: number; text: string; kind: 'success' | 'error' | 'info' }

interface Session {
  user: User;
  can(perm: string): boolean;
  page: PageId; arg: any;
  go(page: PageId, arg?: any): void;
  toast(text: string, kind?: Toast['kind']): void;
  conn: { ws: string };
  settings: Settings;
  enterprises: Enterprise[]; enterprise: Enterprise | null; setEnterprise(id: number | null): void; reloadEnterprises(): Promise<void>;
  subscribe(topic: string | string[], fn: (data: any) => void): () => void;
  logout(): void;
}

const Ctx = createContext<Session | null>(null);
export function useSession(): Session { const s = useContext(Ctx); if (!s) throw new Error('No session'); return s; }

// Re-runs fn whenever one of the topics arrives (live Eagle Engine messages).
export function useTopic(topic: string | string[], fn: (data: any) => void, deps: any[]) {
  const { subscribe } = useSession();
  useEffect(() => subscribe(topic, fn), deps); // eslint-disable-line react-hooks/exhaustive-deps
}

export function SessionProvider({ user, onLogout, onGo, onToast, children }: {
  user: User; onLogout(): void; onGo(page: PageId): void; onToast(text: string, kind: Toast['kind']): void; children: React.ReactNode;
}) {
  const ws = useWs();
  const settings = ws.settings;
  const conn = useMemo(() => ({ ws: ws.ws }), [ws.ws]);
  const [args, setArgs] = useState<Record<string, any>>({});
  const [enterprises, setEnterprises] = useState<Enterprise[]>([]);
  const perms = useMemo(() => new Set(user.permissions), [user]);
  const can = useCallback((p: string) => user.isSystemAdmin || perms.has(p), [user, perms]);
  const toast = useCallback((text: string, kind?: Toast['kind']) => onToast(text, kind || 'info'), [onToast]);

  const reloadEnterprises = useCallback(async () => {
    if (!can('enterprise.view')) return;
    try { const r = await get<{ items: Enterprise[] }>('/enterprises'); setEnterprises(r.items); } catch (e) { /* shown by the pages */ }
  }, [can]);
  useEffect(() => { reloadEnterprises(); }, [reloadEnterprises]);

  const enterprise = useMemo(() => enterprises.find((e) => e.id === settings.enterpriseId) || enterprises[0] || null, [enterprises, settings.enterpriseId]);
  const { setSettings } = ws;
  const setEnterprise = useCallback((id: number | null) => { setSettings({ enterpriseId: id }).catch(() => {}); }, [setSettings]);

  const go = useCallback((p: PageId, a?: any) => { setArgs((o) => Object.assign({}, o, { [p]: a === undefined ? null : a })); onGo(p); }, [onGo]);

  const value = useMemo<Session & { args: Record<string, any> }>(() => ({ user, can, page: 'dashboard', arg: null, args, go, toast, conn, settings, enterprises, enterprise, setEnterprise, reloadEnterprises, subscribe: onTopic, logout: onLogout }),
    [user, can, args, go, toast, conn, settings, enterprises, enterprise, setEnterprise, reloadEnterprises, onLogout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// One administration tab: the shared session seen as this page, with the argument the last go() gave it.
export function PageScope({ page, children }: { page: PageId; children: React.ReactNode }) {
  const s = useContext(Ctx) as (Session & { args: Record<string, any> }) | null;
  if (!s) throw new Error('No session');
  const value = useMemo(() => Object.assign({}, s, { page, arg: s.args[page] === undefined ? null : s.args[page] }), [s, page]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
