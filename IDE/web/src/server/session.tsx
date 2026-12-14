// Signed-in user and permission checks shared by every page.
import { createContext, useContext } from 'react';

export interface User {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  mustChangePassword: boolean;
  roles: Array<{ id: number; code: string; name: string }>;
  permissions: string[];
  isSystemAdmin: boolean;
}

export interface Identity {
  serverName: string;
  serverId: string;
  version: string;
  language: string;
  timeZone: string;
  wsPort: number;
  startedAt: string;
  setupRequired: boolean;
  setupAllowed: boolean;
}

export interface Session {
  user: User;
  identity: Identity;
  can: (perm: string) => boolean;
  navigate: (page: string) => void;
  refreshUser: () => void;
  // Inside the Eagle IIMS IDE: page tabs the IDE shows on its own pages ("security/users"), with the link that opens them there.
  elsewhere?: Record<string, string>;
  // Inside the IDE: opens an execution in the IDE's execution trace (Debugger) instead of the console's detail dialog.
  openExecution?: (id: number) => void;
}

export const SessionCtx = createContext<Session>(null as any);
export const useSession = () => useContext(SessionCtx);

// Tab named in the address (#/page/tab), for pages opened on a given tab; dflt otherwise. Inside the Eagle IIMS IDE
// (Server section) the pages are tabs of the IDE: the tab comes from the link that opened the page (setNextTab).
let nextTab: string | null = null;
export function setNextTab(t: string | null) { nextTab = t; }
export function hashTab(dflt: string): string {
  const t = nextTab; nextTab = null;
  return t || (location.hash || '').replace(/^#\/?/, '').split('/')[1] || dflt;
}

export function canFor(user: User | null) {
  return (perm: string) => !!user && (user.isSystemAdmin || user.permissions.indexOf(perm) >= 0);
}
