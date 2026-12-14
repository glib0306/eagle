// QR Generator session: current page, toasts, information about this computer and the signing key.
import React, { createContext, useCallback, useContext, useState } from 'react';
import { AppInfo } from './api';

export type PageId = 'issue' | 'history';
export interface Toast { id: number; text: string; kind: 'success' | 'error' | 'info' }

interface Session {
  page: PageId; go(p: PageId): void;
  info: AppInfo;
  toast(text: string, kind?: Toast['kind']): void; toasts: Toast[];
  revision: number; bump(): void;
}

const Ctx = createContext<Session | null>(null);
export function useSession(): Session { const s = useContext(Ctx); if (!s) throw new Error('No session'); return s; }

let seq = 1;
export function SessionProvider({ info, children }: { info: AppInfo; children: React.ReactNode }) {
  const [page, setPage] = useState<PageId>('issue');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [revision, setRevision] = useState(0);
  const toast = useCallback((text: string, kind?: Toast['kind']) => {
    const id = seq++;
    setToasts((t) => t.concat([{ id, text, kind: kind || 'info' }]).slice(-4));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  const value: Session = { page, go: setPage, info, toast, toasts, revision, bump: () => setRevision((r) => r + 1) };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
