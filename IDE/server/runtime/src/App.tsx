// Eagle App Runtime: signs the user in, lists the applications they may open (or opens the one an exe or web folder was built
// for) and renders an application from its definition: menu, screens, connection state and offline sync.
import React, { useCallback, useEffect, useReducer, useState } from 'react';
import { Icon } from '@shared/icons';
import { loadBoot, bootInfo, serverBase, setServerBase, servedByServer, session, login, loginMfa, logout, changePassword, isOnline, isExpired, onConnChange, watchConnection, get, errorText, Boot } from './conn';
import { kvGet, kvSet } from './store';
import { LocalDb } from './local';
import { AppSource, AppDef, AppSummary, Screen, announce } from './source';
import { Btn, ErrorBox, Empty, Field, Loading, Note, Toasts, toast } from './ui';
import { TableScreen } from './screens/Table';
import { ActivityScreen, TasksScreen, MessagesScreen, CatalogScreen, HistoryScreen } from './screens/Work';
import { InterfaceScreen, ReportScreen, SheetScreen, MapScreen, SceneScreen } from './screens/Views';
import { MyViewsScreen, ViewPage, useViews } from './screens/MyViews';
import { SyncScreen } from './screens/Sync';
import { AlarmsScreen, ControlsScreen } from './screens/Plant';
import { PredictScreen } from './screens/Predict';

const TYPE_ICON: Record<string, string> = { table: 'table', form: 'form', dashboard: 'chart', report: 'report', map: 'map', scene: 'cube', spreadsheet: 'grid', activity: 'play', tasks: 'list', messages: 'bell', catalog: 'zap', history: 'history', alarms: 'alert', controls: 'gauge', predict: 'flask' };
const VIEW_ICON: Record<string, string> = { dashboard: 'chart', report: 'report', map: 'map' };

function useHash(): string[] {
  const [h, setH] = useState(location.hash);
  useEffect(() => { const f = () => setH(location.hash); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return h.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}
export const go = (...parts: string[]) => { location.hash = '#/' + parts.map(encodeURIComponent).join('/'); };

function brand(color?: string | null) {
  const c = color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#1f6fb2';
  const st = document.documentElement.style;
  const rgb = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).join(', ');
  st.setProperty('--brand', c); st.setProperty('--brand-soft', 'rgba(' + rgb + ', .4)'); st.setProperty('--brand-faint', 'rgba(' + rgb + ', .08)');
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', c);
}

export default function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { loadBoot().then((b) => { brand(b.color); if (b.title) document.title = b.title; setBoot(b); }); return watchConnection(); }, []);
  useEffect(() => onConnChange(force), []);
  if (!boot) return <Loading />;
  const s = session();
  let body: React.ReactNode;
  if (!serverBase() || !s) body = <Login onDone={force} />;
  else if (s.user.mustChangePassword) body = <ChangePassword onDone={force} />;
  else body = <Home key={s.server + '|' + s.user.username} />;
  return <>{body}{s && isExpired() ? <div className="overlay"><Login relogin onDone={force} /></div> : null}<Toasts /></>;
}

function Login({ onDone, relogin }: { onDone(): void; relogin?: boolean }) {
  const boot = bootInfo();
  const s = session();
  const [server, setServer] = useState(serverBase());
  const [username, setUsername] = useState(s ? s.user.username : localStorage.getItem('eagle.lastUser') || '');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const askServer = !servedByServer() && !boot.locked;
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (mfaToken) {
        try { await loginMfa(mfaToken, code.trim()); } catch (e: any) {
          setCode('');
          if (/expired|again/i.test(String(e && e.message))) { setMfaToken(null); setPassword(''); }
          throw e;
        }
      } else {
        if (askServer) setServerBase(server);
        const r = await login(username.trim(), password);
        if ('mfaToken' in r) { setMfaToken(r.mfaToken); setCode(''); return; }
      }
      localStorage.setItem('eagle.lastUser', username.trim());
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <form className="card login-card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="login-brand">{boot.logo ? <img src={boot.logo} alt="" /> : <Icon name="cube" size={40} />}<div><h1>{boot.title || 'Eagle Applications'}{boot.test ? <span className="test-mark">TEST</span> : null}</h1><small>{relogin ? 'Your session ended. Sign in again; nothing on this device is lost.' : 'Sign in to continue'}</small></div></div>
        {mfaToken ? <>
          <Note kind="info">Two-step sign-in: enter the 6-digit code that the authenticator app on your phone shows, or one of your recovery codes.</Note>
          <Field label="Sign-in code"><input name="mfa-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" /></Field>
          <ErrorBox error={err} />
          <Btn kind="primary" type="submit" busy={busy} disabled={!code.trim()}>Verify and sign in</Btn>
          <Btn type="button" onClick={() => { setMfaToken(null); setCode(''); setPassword(''); setErr(null); }}>Back</Btn>
        </> : <>
        {askServer ? <Field label="Server address" hint="Eagle Engine on your network, e.g. http://192.168.1.10:46101"><input value={server} onChange={(e) => setServer(e.target.value)} placeholder="http://server:3001" autoCapitalize="off" autoCorrect="off" /></Field> : null}
        <Field label="User name"><input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" autoCorrect="off" disabled={!!relogin} /></Field>
        <Field label="Password"><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        <ErrorBox error={err} />
        {!isOnline() ? <Note kind="warn">No connection to the server. Signing in needs the network once; afterwards applications that work offline open without it.</Note> : null}
        <Btn kind="primary" type="submit" busy={busy} disabled={!username || !password}>Sign in</Btn>
        </>}
      </form>
    </div>
  );
}

function ChangePassword({ onDone }: { onDone(): void }) {
  const [cur, setCur] = useState(''); const [p1, setP1] = useState(''); const [p2, setP2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<any>(null);
  const submit = async () => {
    if (p1 !== p2) { setErr('The new passwords differ'); return; }
    setBusy(true); setErr(null);
    try { await changePassword(cur, p1); toast('Password changed', 'ok'); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <form className="card login-card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h2>Choose a new password</h2>
        <p className="dim">Your administrator asks you to change your password before you continue.</p>
        <Field label="Current password"><input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></Field>
        <Field label="New password"><input type="password" value={p1} onChange={(e) => setP1(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="New password again"><input type="password" value={p2} onChange={(e) => setP2(e.target.value)} autoComplete="new-password" /></Field>
        <ErrorBox error={err} />
        <div className="actions"><Btn onClick={() => logout().then(onDone)}>Sign out</Btn><Btn kind="primary" type="submit" busy={busy}>Change password</Btn></div>
      </form>
    </div>
  );
}

function Home() {
  const route = useHash();
  const boot = bootInfo();
  useEffect(() => { if (!route.length && boot.app) go(boot.app); }, [route.length, boot.app]);
  if (route[0]) return <AppShell key={route[0]} code={route[0]} screenId={route[1] || null} />;
  return <AppList />;
}

function AppList() {
  const s = session()!;
  const key = 'apps|' + s.server + '|' + s.user.username;
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [err, setErr] = useState<any>(null);
  const [cached, setCached] = useState(false);
  useEffect(() => {
    brand(bootInfo().color);
    get<{ items: AppSummary[] }>('/apps').then((r) => { setApps(r.items); kvSet(key, r.items).catch(() => undefined); })
      .catch(async (e) => { const c = await kvGet<AppSummary[]>(key).catch(() => undefined); if (c) { setApps(c); setCached(true); } else setErr(e); });
  }, [key]);
  return (
    <div className="page">
      <header className="topbar"><Icon name="cube" size={24} /><b>Applications</b><span className="grow" /><ConnPill /><UserMenu /></header>
      <main className="app-list">
        <ErrorBox error={err} />
        {cached ? <Note kind="warn">Offline: the applications you opened before on this device.</Note> : null}
        {!apps && !err ? <Loading /> : null}
        {apps && !apps.length ? <Empty icon="cube">No application is available to you. Ask your administrator for access.</Empty> : null}
        <div className="cards">
          {(apps || []).map((a) => (
            <button key={a.code} className="app-card" style={{ borderTopColor: a.color || undefined }} onClick={() => go(a.code)}>
              {a.logo ? <img src={a.logo} alt="" /> : <span className="app-mark" style={{ background: a.color || undefined }}>{(a.title || a.name).slice(0, 1)}</span>}
              <div><b>{a.title || a.name}</b><small>{a.description || a.code}</small><span className="tags"><i>{a.domain.toUpperCase()}</i>{a.offline ? <i>offline</i> : null}</span></div>
            </button>
          ))}
        </div>
      </main>
    </div>
  );
}

function ConnPill({ counts, onClick, syncing }: { counts?: { pending: number; conflict: number; rejected: number }; onClick?: () => void; syncing?: boolean }) {
  const on = isOnline();
  const waiting = counts ? counts.pending + counts.conflict + counts.rejected : 0;
  return (
    <button className={'conn ' + (on ? 'on' : 'off') + (counts && (counts.conflict || counts.rejected) ? ' attn' : '')} onClick={onClick} title={on ? 'Connected to the server' : 'Offline'}>
      {syncing ? <span className="spin" /> : <Icon name={on ? 'wifi' : 'alert'} size={16} />}<span>{on ? 'Online' : 'Offline'}</span>{waiting ? <b>{waiting}</b> : null}
    </button>
  );
}

function UserMenu() {
  const s = session()!;
  const [open, setOpen] = useState(false);
  return (
    <div className="user-menu">
      <button className="icon-btn" onClick={() => setOpen(!open)} aria-label="User"><Icon name="user" size={20} /></button>
      {open ? (
        <div className="menu-pop" onMouseLeave={() => setOpen(false)}>
          <div className="who"><b>{s.user.displayName}</b><small>{s.user.username} · {s.server}</small></div>
          {!bootInfo().app ? <button onClick={() => { setOpen(false); go(); }}><Icon name="cube" size={16} />All applications</button> : null}
          <button onClick={() => { setOpen(false); logout().then(() => location.reload()); }}><Icon name="logout" size={16} />Sign out</button>
        </div>
      ) : null}
    </div>
  );
}

function AppShell({ code, screenId }: { code: string; screenId: string | null }) {
  const s = session()!;
  const [src, setSrc] = useState<AppSource | null>(null);
  const [err, setErr] = useState<any>(null);
  const [fromCache, setFromCache] = useState(false);
  const [version, setVersion] = useState(0);
  const [syncErr, setSyncErr] = useState<any>(null);
  const [nav, setNav] = useState(false);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const my = useViews(src);

  const sync = useCallback((a: AppSource) => {
    if (!a.local || !isOnline()) return;
    setSyncErr(null);
    a.local.sync(a.def.code).then((rep) => {
      setVersion((v) => v + 1);
      announce(rep);
    }).catch((e) => {
      // Blocked by an administrator: the offline copy of this application is removed from the device.
      if (e && e.details && e.details.code === 'DEVICE_REVOKED') LocalDb.forget(s.server, a.def.code, s.user.username).catch(() => undefined);
      setSyncErr(e);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true; let off: (() => void) | null = null;
    (async () => {
      const key = 'def|' + s.server + '|' + code + '|' + s.user.username;
      let def: AppDef | undefined;
      try { def = await get<AppDef>('/apps/' + encodeURIComponent(code)); kvSet(key, def).catch(() => undefined); } catch (e: any) {
        if (!e.offline) throw e;
        def = await kvGet<AppDef>(key);
        if (!def) throw new Error('Connect to the server once to open this application on this device');
        setFromCache(true);
      }
      brand(def.color || (def.branding && def.branding.color)); document.title = def.title;
      const local = def.offline && def.offline.enabled ? await LocalDb.open(s.server, def.code, s.user.username) : null;
      if (!alive) return;
      const a = new AppSource(def, local);
      if (local) off = local.onChange(force);
      setSrc(a);
      sync(a);
    })().catch((e) => { if (alive) setErr(e); });
    return () => { alive = false; if (off) off(); };
  }, [code, s.server, s.user.username, sync]);

  // Back online: send what waits and refresh. Online: refresh the device copy every two minutes.
  useEffect(() => {
    if (!src || !src.local) return undefined;
    let was = isOnline();
    const offConn = onConnChange(() => { const now = isOnline(); if (now && !was) sync(src); was = now; force(); });
    const t = setInterval(() => sync(src), 120000);
    return () => { offConn(); clearInterval(t); };
  }, [src, sync]);

  if (err) return <div className="page"><header className="topbar"><b>{code}</b><span className="grow" /><UserMenu /></header><main className="screen narrow"><ErrorBox error={err} />{!bootInfo().app ? <Btn onClick={() => go()}>All applications</Btn> : null}</main></div>;
  if (!src) return <Loading text="Opening the application…" />;
  const def = src.def;
  const screens = def.screens;
  // Routes of the user's own views: _views (the list) and _view-<id>.
  const viewId = screenId && /^_view-\d+$/.test(screenId) ? Number(screenId.slice(6)) : null;
  const special = screenId === '_sync' || screenId === '_views' || viewId !== null;
  const myView = viewId !== null && my.views ? my.views.find((v) => v.id === viewId) || null : null;
  const current: Screen | null = special ? null : screens.find((x) => x.id === screenId) || screens.find((x) => x.id === def.home) || screens[0] || null;
  const counts = src.local ? src.local.counts() : undefined;
  const open = (id: string) => { setNav(false); go(def.code, id); };
  const needsFirstSync = src.local && !src.local.ready;
  const logo = def.logo || (def.branding && def.branding.logo);
  return (
    <div className={'page shell' + (nav ? ' nav-open' : '')}>
      <header className="topbar brand">
        <button className="icon-btn burger" onClick={() => setNav(!nav)} aria-label="Menu"><Icon name="menu" size={22} /></button>
        {logo ? <img className="logo" src={logo} alt="" /> : null}
        <b className="title">{def.title}</b>
        {bootInfo().test ? <span className="test-mark" title="Test build from the Eagle IIMS IDE: not for production use">TEST</span> : null}
        <span className="grow" />
        <ConnPill counts={counts} syncing={!!(src.local && src.local.busy)} onClick={src.local ? () => open('_sync') : undefined} />
        <UserMenu />
      </header>
      <nav className="side" onClick={(e) => { if (e.target === e.currentTarget) setNav(false); }}>
        <div className="side-inner">
          {def.menu.map((g) => (
            <div key={g.label} className="group">
              <div className="group-label">{g.label}</div>
              {g.screens.map((id) => { const sc = screens.find((x) => x.id === id); if (!sc) return null; return (
                <button key={id} className={'nav-item' + (current && current.id === id ? ' on' : '')} onClick={() => open(id)}><Icon name={sc.icon || TYPE_ICON[sc.type] || 'file'} size={18} /><span>{sc.title || sc.id}</span></button>
              ); })}
            </div>
          ))}
          {my.enabled ? (
            <div className="group my-views-nav">
              <div className="group-label">My views</div>
              {(my.views || []).filter((v) => v.mine).map((v) => (
                <button key={v.id} className={'nav-item' + (viewId === v.id ? ' on' : '')} onClick={() => open('_view-' + v.id)}><Icon name={VIEW_ICON[v.kind] || 'file'} size={18} /><span>{v.name}</span></button>
              ))}
              <button className={'nav-item' + (screenId === '_views' ? ' on' : '')} onClick={() => open('_views')}><Icon name="plus" size={18} /><span>All my views…</span></button>
            </div>
          ) : null}
          {src.local ? <div className="group"><div className="group-label">Device</div><button className={'nav-item' + (screenId === '_sync' ? ' on' : '')} onClick={() => open('_sync')}><Icon name="refresh" size={18} /><span>Sync</span>{counts && counts.pending + counts.conflict + counts.rejected ? <b className="badge">{counts.pending + counts.conflict + counts.rejected}</b> : null}</button></div> : null}
        </div>
      </nav>
      <main className="content">
        {fromCache ? <Note kind="warn">Offline: showing this application as it was last opened on this device.</Note> : null}
        {def.problems && def.problems.length ? <Note kind="warn">Some screens could not be prepared: {def.problems.join('; ')}</Note> : null}
        {needsFirstSync && !isOnline() ? <Note kind="warn">The data has not been copied to this device yet. Connect to the server once.</Note> : null}
        {needsFirstSync && isOnline() && !syncErr ? <Loading text="Copying the data to this device…" /> : null}
        {screenId === '_sync' ? <SyncScreen src={src} syncError={syncErr} onSync={() => sync(src)} onForget={async () => { await LocalDb.forget(s.server, def.code, s.user.username); location.reload(); }} />
          : screenId === '_views' ? <><h1 className="screen-title">My views</h1>{my.enabled ? <MyViewsScreen src={src} views={my.views} onChanged={my.reload} onOpen={(id) => open('_view-' + id)} /> : <Empty icon="alert">This application does not let users make their own views.</Empty>}</>
          : viewId !== null ? (myView ? <><h1 className="screen-title">{myView.name}</h1><ViewPage key={myView.id} src={src} view={myView} version={version} onChanged={my.reload} onDeleted={() => { my.reload(); open('_views'); }} /></>
            : my.views || !my.enabled ? <Empty icon="alert">This view does not exist or is no longer shared with you.</Empty> : <Loading />)
          : current && !(needsFirstSync && isOnline() && !syncErr) ? <>
            <h1 className="screen-title">{current.title || current.id}</h1>
            <ScreenView key={current.id} src={src} screen={current} version={version} />
          </> : !current ? <Empty icon="cube">This application has no screens you can use.</Empty> : null}
      </main>
    </div>
  );
}

function ScreenView({ src, screen, version }: { src: AppSource; screen: Screen; version: number }) {
  try {
    switch (screen.type) {
      case 'table': return <TableScreen src={src} screen={screen} version={version} />;
      case 'form': case 'dashboard': return <InterfaceScreen src={src} screen={screen} version={version} />;
      case 'report': return <ReportScreen src={src} screen={screen} version={version} brand={src.def.branding.company || src.def.title} />;
      case 'spreadsheet': return <SheetScreen screen={screen} />;
      case 'map': return <MapScreen src={src} screen={screen} version={version} />;
      case 'scene': return <SceneScreen src={src} screen={screen} version={version} />;
      case 'activity': return <ActivityScreen src={src} screen={screen} />;
      case 'tasks': return <TasksScreen />;
      case 'messages': return <MessagesScreen />;
    case 'catalog': return <CatalogScreen src={src} />;
    case 'history': return <HistoryScreen />;
    case 'alarms': return <AlarmsScreen screen={screen} />;
    case 'controls': return <ControlsScreen screen={screen} />;
    case 'predict': return <PredictScreen screen={screen} />;
      default: return <Empty icon="alert">Unknown screen type {screen.type}</Empty>;
    }
  } catch (e) { return <ErrorBox error={errorText(e)} />; }
}
