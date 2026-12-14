// Server inside the IDE: the Eagle Engine of this computer (start, stop, restart, log, folder) and the server's own
// console pages (Execution Control, Business Services, Logs, Security). The console Dashboard and Settings are the IDE's Health and Administer › Eagle Engine pages. The console pages keep their look:
// their stylesheet (console.css) applies inside .srv only (see vite.config.ts). Pages the IDE already has elsewhere
// (Monitoring, License, devices, packages) open there.
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import { useWs } from '../store';
import { bridge } from '../api';
import { get } from './api';
import { SessionCtx, Session, User, Identity, canFor } from './session';
import { serverPage, openServer, openAdmin } from '../pages';
// Console page tabs the IDE shows on its administration pages (one place per job).
const ELSEWHERE: Record<string, string> = { 'security/users': 'admin:users', 'security/permissions': 'admin:roles', 'security/license': 'admin:license' };
import { UiProvider, PageHeader, Panel, StatusPill, Button, Empty } from './ui';
import { setTimeZone } from './format';
import { setLanguage } from './i18n';
// Each console page is loaded the first time it opens.
const ExecutionControl = lazy(() => import('./pages/ExecutionControl').then((m) => ({ default: m.ExecutionControl })));
const BusinessServices = lazy(() => import('./pages/BusinessServices').then((m) => ({ default: m.BusinessServices })));
const Logs = lazy(() => import('./pages/Logs').then((m) => ({ default: m.Logs })));
const Security = lazy(() => import('./pages/Security').then((m) => ({ default: m.Security })));
// Loads every page in the background (studios/index.tsx preloadEditors), so a page opens at once.
export function preloadPages() { return Promise.all([
  () => import('./pages/ExecutionControl'),
  () => import('./pages/BusinessServices'),
  () => import('./pages/Logs'),
  () => import('./pages/Security')
].map((f) => f().catch(() => null))); }
import './styles.css';

export default function ServerHost({ page }: { page: string }) {
  const ws = useWs();
  const [user, setUser] = useState<User | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    Promise.all([get<{ user: User }>('/auth/me'), get<Identity>('/system/identity')])
      .then(([me, id]) => { setUser(me.user); setIdentity(id); setTimeZone(id.timeZone); setLanguage(id.language); setErr(null); })
      .catch((e) => setErr(e.message));
  }, []);
  const def = serverPage(page);
  useEffect(() => { if (def.id !== 'local') load(); }, [def.id, load]);
  if (def.id === 'local') return <div className="srv"><UiProvider><div className="main srv-main"><LocalServer /></div></UiProvider></div>;
  if (err) return <div className="srv"><div className="main srv-main"><Panel title="Eagle Engine" icon="alert"><div className="error-text"><Icon name="alert" size={16} />{err}</div><Button icon="power" onClick={() => openServer(ws, 'local')}>Eagle Engine on this computer</Button></Panel></div></div>;
  if (!user || !identity) return <div className="srv"><div className="main srv-main"><Empty>Loading…</Empty></div></div>;
  const can = canFor(user);
  const session: Session = { user, identity, can, navigate: (p) => (p.indexOf('admin:') === 0 ? openAdmin(ws, p.slice(6)) : openServer(ws, p)), refreshUser: load, elsewhere: ELSEWHERE, openExecution: (id) => ws.open('debug', id, 'Execution #' + id, 'bug') };
  if (def.perm && !can(def.perm)) return <div className="srv"><div className="main srv-main"><Empty>Your roles do not include the {def.perm} permission needed here.</Empty></div></div>;
  const el = def.id === 'execution' ? <ExecutionControl /> : def.id === 'services' ? <BusinessServices /> : def.id === 'logs' ? <Logs /> : <Security />;
  return (
    <div className="srv">
      <SessionCtx.Provider value={session}>
        <UiProvider><div className="main srv-main"><Suspense fallback={<Empty>Loading…</Empty>}>{el}</Suspense></div></UiProvider>
      </SessionCtx.Provider>
    </div>
  );
}

interface LocalStatus {
  found: boolean; progress: string;
  root?: string; version?: string | null; brand?: string | null; running?: boolean; state?: string; pid?: number | null; serverPid?: number | null; startedAt?: string | null;
  ports?: { console: number; api: number; ws: number }; connected?: boolean;
}
interface LogLine { ts: string; level: string; module: string; message: string }

// The IDE's built-in Eagle Engine: started with the IDE, restarted and stopped here; it stops when the IDE exits.
function LocalServer() {
  const b = bridge as any;
  const [st, setSt] = useState<LocalStatus | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string>('');
  const [err, setErr] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try { const s = await b.localServer(); setSt(s); if (s.found) setLog(await b.localServerLog(80)); } catch (e: any) { setErr(e.message); }
  }, [b]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => (b.onLocalServer ? b.onLocalServer((p: { text: string }) => setMsg(p.text)) : undefined), [b]);
  const act = async (name: string, fn: () => Promise<any>) => {
    setBusy(name); setErr(null);
    try { await fn(); } catch (e: any) { setErr(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { setBusy(null); refresh(); }
  };
  if (!st) return <Empty>Checking Eagle Engine…</Empty>;
  const running = !!st.running;
  const tone = running ? 'green' : st.state === 'starting' || busy === 'start' ? 'yellow' : 'red';
  return (
    <div>
      <PageHeader icon="power" title="Eagle Engine on this computer" subtitle={st.found ? 'Eagle Engine ' + (st.version || '') + ' · ' + st.root : 'This IDE has no Eagle Engine'}
        status={st.found ? <StatusPill tone={tone as any} dot>{running ? 'Running' : busy === 'start' ? 'Starting…' : busy === 'stop' ? 'Stopping…' : st.state === 'starting' ? 'Starting…' : 'Stopped'}</StatusPill> : null}
        actions={st.found ? <>
          {!running ? <Button kind="success" icon="play" disabled={!!busy} onClick={() => act('start', () => b.localServerStart())}>Start</Button> : null}
          {running ? <Button icon="restart" disabled={!!busy} onClick={() => act('restart', () => b.localServerRestart())}>Restart</Button> : null}
          {running ? <Button kind="danger" icon="stop" disabled={!!busy} onClick={() => act('stop', () => b.localServerStop())}>Stop</Button> : null}
        </> : null} />
      {err ? <div className="error-text local-err"><Icon name="alert" size={16} /><pre>{err}</pre></div> : null}
      {msg && busy ? <div className="local-progress"><span className="spin" />{msg}</div> : null}
      <div className="grid g2 mb">
        <Panel title="Server" icon="server">
          {st.found ? (
            <table className="kv"><tbody>
              <tr><th>State</th><td>{running ? 'Running' : st.state}{st.pid ? ' · supervisor pid ' + st.pid : ''}{st.serverPid ? ' · server pid ' + st.serverPid : ''}</td></tr>
              <tr><th>Started</th><td>{st.startedAt ? new Date(st.startedAt).toLocaleString() : '-'}</td></tr>
              <tr><th>Ports</th><td>{st.ports ? 'console ' + st.ports.console + ' · API ' + st.ports.api + ' · live ' + st.ports.ws : '-'}</td></tr>
              <tr><th>This IDE</th><td>{st.connected ? 'connected to this server' : 'connected to another server (File › Settings)'}</td></tr>
              <tr><th>Folder</th><td className="mono">{st.root}</td></tr>
            </tbody></table>
          ) : <Empty>This IDE has no Eagle Engine: reinstall the Eagle IIMS IDE.</Empty>}
          <div className="row-actions">
            {st.found ? <><Button small icon="folder" onClick={() => b.localServerOpen('root')}>Open folder</Button><Button small icon="logs" onClick={() => b.localServerOpen('logs')}>Logs folder</Button></> : null}
          </div>
        </Panel>
        <Panel title="With the IDE" icon="desktop">
          <p className="dim">Eagle Engine is part of the IDE: it starts with the IDE and serves the Windows and web applications, devices and integrations while the IDE is open or in the notification area. Closing the window keeps it serving; Exit in the notification area menu stops it cleanly.</p>
        </Panel>
      </div>
      <Panel title="Log (today)" icon="logs" actions={<Button small kind="ghost" icon="refresh" onClick={refresh}>Refresh</Button>}>
        <div className="local-log">
          {log.length ? log.slice().reverse().map((l, i) => <div key={i} className={'ll ' + l.level}><span>{l.ts.slice(11, 19)}</span><b>{l.level.toUpperCase()}</b><i>{l.module}</i>{l.message}</div>) : <Empty>No log lines today.</Empty>}
        </div>
      </Panel>
    </div>
  );
}

// The Eagle Engine on this computer as one bar at the top of Administer › Eagle Engine: state, ports, folders,
// Start / Restart / Stop. Its log is in Operate › Logs.
export function LocalEngineBar() {
  const b = bridge as any;
  const [st, setSt] = useState<LocalStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string>('');
  const [err, setErr] = useState<string | null>(null);
  const refresh = useCallback(async () => { try { setSt(await b.localServer()); } catch (e: any) { setErr(e.message); } }, [b]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 4000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => (b.onLocalServer ? b.onLocalServer((p: { text: string }) => setMsg(p.text)) : undefined), [b]);
  const act = async (name: string, fn: () => Promise<any>) => {
    setBusy(name); setErr(null);
    try { await fn(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(null); refresh(); }
  };
  if (!st || !st.found) return null;
  const running = !!st.running;
  const tone = running ? 'green' : st.state === 'starting' || busy === 'start' ? 'yellow' : 'red';
  return (
    <div className="srv"><UiProvider><div className="local-bar">
      <Icon name="power" size={20} />
      <div className="grow">
        <b>Eagle Engine on this computer</b>
        <span className="dim">{'Eagle Engine ' + (st.version || '') + (st.ports ? ' · console ' + st.ports.console + ' · API ' + st.ports.api + ' · live ' + st.ports.ws : '') + (st.startedAt ? ' · started ' + new Date(st.startedAt).toLocaleString() : '')}</span>
      </div>
      <StatusPill tone={tone as any} dot>{running ? 'Running' : busy === 'start' ? 'Starting…' : busy === 'stop' ? 'Stopping…' : st.state === 'starting' ? 'Starting…' : 'Stopped'}</StatusPill>
      <Button small icon="folder" onClick={() => b.localServerOpen('root')}>Open folder</Button>
      <Button small icon="logs" onClick={() => b.localServerOpen('logs')}>Logs folder</Button>
      {!running ? <Button small kind="success" icon="play" disabled={!!busy} onClick={() => act('start', () => b.localServerStart())}>Start</Button> : null}
      {running ? <Button small icon="restart" disabled={!!busy} onClick={() => act('restart', () => b.localServerRestart())}>Restart</Button> : null}
      {running ? <Button small kind="danger" icon="stop" disabled={!!busy} onClick={() => act('stop', () => b.localServerStop())}>Stop</Button> : null}
    </div>
    {err ? <div className="error-text local-err"><Icon name="alert" size={16} /><pre>{err}</pre></div> : null}
    {msg && busy ? <div className="local-progress"><span className="spin" />{msg}</div> : null}
    </UiProvider></div>
  );
}
