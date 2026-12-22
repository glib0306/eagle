// Eagle IIMS IDE shell: sign-in, title bar with menu and toolbar, the activity rail (Develop, Operate, Administer, Publish),
// Solution Explorer, tabbed designers, Output / Problems panel, command palette and status bar.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bridge, get, post, ServerLicense, Settings, User, Project, Activity, Script, Workflow, Resource, FoundServer, errorText } from './api';
import { Icon, EagleLogo } from '@shared/icons';
import { WorkspaceProvider, TabScope, useWs, useLoad, Tab, tabId, reopenTabsEnabled, setReopenTabs } from './store';
import { NotificationCenter, AssistantPanel } from './shell';
import GenerateAppDialog from './studios/GenerateApp';
import { Btn, Field, Input, Modal, PromptDialog, Select, ErrorBox, fmtTime, useRun } from './ui';
import { RES_KINDS, CATALOG_KINDS, STUDIOS, DESIGNER_TITLES, kindInfo, defaultContent, commandsFor, Commands } from './kinds';
import { Editor, preloadEditors } from './studios';
import { SessionProvider } from './admin/store';
import { Appearance, setAppearance, resetAppearance, useAppearance, RAILS, SIDES, TAB_STYLES } from './lib/appearance';
import { THEMES, DENSITIES, TEXT_SIZES, CORNERS, themeColor } from './lib/theme-transform';
import { adminPage, HUBS, Hub, hubOf, hubViews, openAdmin, openBuild, openBuildEditions, openServer, openHub, openPackages, openView, pageTitle } from './pages';
import { compile, emptyLogic } from './lib/logic';
import { useExpert, setExpert } from './lib/expert';
import { LANGUAGES, Language, language as currentLanguage, onLanguage, setLanguage } from './lib/i18n';
import { LicenseInstall, MachineId } from '@shared/license';
import { AccountDialog } from './Account';

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    if (!bridge) return;
    bridge.getSettings().then(setSettings);
    bridge.authState().then((s) => { if (s.loggedIn && s.user) setUser(s.user); });
  }, []);
  const logout = useCallback(() => { bridge.logout().finally(() => setUser(null)); }, []);
  if (!bridge) return <div className="login"><div className="login-card"><ErrorBox error="Eagle IIMS IDE must be started as its desktop application (EagleIDE.exe)." /></div></div>;
  if (!settings) return <div className="login" />;
  if (POPOUT) {
    // An editor in a window of its own: signed in through the main window, or closed.
    if (!user) return <div className="login"><div className="login-card"><ErrorBox error="Sign in to the Eagle IIMS IDE in its main window first." /></div></div>;
    return <WorkspaceProvider user={user} initialSettings={settings} onLogout={closeWindow} popout={POPOUT}><AdminSession user={user} onLogout={closeWindow}><PopoutShell /></AdminSession></WorkspaceProvider>;
  }
  if (!user) return <Login settings={settings} onSettings={setSettings} onLogin={setUser} />;
  return <WorkspaceProvider user={user} initialSettings={settings} onLogout={logout}><AdminSession user={user} onLogout={logout}><Shell /></AdminSession></WorkspaceProvider>;
}

// The tab this window shows when the main window moved it to a window of its own (#popout=<tab as JSON>).
const POPOUT: Tab | null = (() => {
  const m = typeof window !== 'undefined' && window.location ? /^#popout=(.+)$/.exec(window.location.hash) : null;
  if (!m) return null;
  try {
    const t = JSON.parse(decodeURIComponent(m[1]));
    return t && typeof t.kind === 'string' && typeof t.ref === 'string' ? { id: tabId(t.kind, t.ref), kind: t.kind, ref: t.ref, title: String(t.title || t.ref), icon: String(t.icon || 'file') } : null;
  } catch (e) { return null; }
})();
const closeWindow = () => bridge.window('close');

function PopoutShell() {
  const ws = useWs();
  const tab = ws.tabs[0];
  const dirty = !!(tab && tab.dirty);
  useEffect(() => { if (tab) document.title = tab.title + ' - Eagle IIMS IDE'; }, [tab]);
  // Unsaved changes: closing the window asks first (main.js shows the question).
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!tab || !e.ctrlKey) return;
      const key = e.key.toLowerCase();
      const c = commandsFor(tab.id);
      const run = (f?: () => void) => { if (f) { e.preventDefault(); f(); } };
      if (key === 's') { e.preventDefault(); run(c.save); }
      else if (key === 'z' && !e.shiftKey) run(c.undo);
      else if (key === 'y' || (key === 'z' && e.shiftKey)) run(c.redo);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [tab]);
  if (!tab) return null;
  const st = ws.status;
  return (
    <div className="app popout-app" data-popout={tab.id}>
      <div className="popout-head">
        <Icon name={tab.icon} size={15} /><b>{tab.title}</b>{dirty ? <i className="dirty" title="Unsaved changes" /> : null}
        <span className="grow" />
        <span className={'popout-conn ' + ws.ws} title="Eagle Engine connection">{ws.ws === 'open' ? 'Connected' : ws.ws === 'connecting' ? 'Connecting…' : 'Not connected'}</span>
        <Btn small icon="columns" onClick={() => { bridge.popoutDock().catch(() => undefined); }}>Back to the main window</Btn>
      </div>
      <main className="editor-area">
        <div className="editor-host"><div className="editor-pane" style={{ display: 'flex' }} data-tab={tab.id}><TabScope id={tab.id}><Editor tab={tab} active /></TabScope></div></div>
      </main>
      {Object.keys(st).length ? <div className="popout-status">{Object.keys(st).map((k) => <span key={k}>{k}: {st[k]}</span>)}</div> : null}
      <div className="toasts">{ws.toasts.map((t) => <div key={t.id} className={'toast ' + t.level}><Icon name={t.level === 'error' ? 'alert' : t.level === 'success' ? 'check' : 'info'} size={16} />{t.text}</div>)}</div>
    </div>
  );
}

// The administration session (users, roles, organisation, server) shares the sign-in; its pages open as IDE tabs.
function AdminSession({ user, onLogout, children }: { user: User; onLogout(): void; children: React.ReactNode }) {
  const ws = useWs();
  const wsRef = useRef(ws); wsRef.current = ws;
  // go('users') opens an administration page; go('server:security/policy') a server page (with its tab).
  const onGo = useCallback((id: string) => (id.indexOf('server:') === 0 ? openServer(wsRef.current, id.slice(7)) : openAdmin(wsRef.current, id)), []);
  const onToast = useCallback((text: string, kind: 'success' | 'error' | 'info') => wsRef.current.toast(text, kind), []);
  return <SessionProvider user={user} onLogout={onLogout} onGo={onGo} onToast={onToast}>{children}</SessionProvider>;
}

export { openAdmin };

// The language of the IDE: English or Chinese only. Applies at once (no reload); the IDE's tray and dialogs follow it.
export function useLanguage(): Language {
  const [l, setL] = useState<Language>(currentLanguage());
  useEffect(() => onLanguage(setL), []);
  return l;
}
export function chooseLanguage(l: Language) {
  setLanguage(l);
  bridge.setSettings({ language: l } as any).catch(() => undefined);
}
function LanguageSwitch() {
  const l = useLanguage();
  // The names stay in their own language (data-no-translate), so each reader finds theirs.
  return (
    <div className="lang-switch" data-no-translate title={l === 'zh' ? '界面语言' : 'Interface language'}>
      <Icon name="globe" size={14} />
      {LANGUAGES.map((x) => <button type="button" key={x.value} className={l === x.value ? 'on' : ''} onClick={() => chooseLanguage(x.value)}>{x.label}</button>)}
    </div>
  );
}

// ---------------------------------------------------------------- login
let localTried = false;
function Login({ settings, onSettings, onLogin }: { settings: Settings; onSettings(s: Settings): void; onLogin(u: User): void }) {
  const [host, setHost] = useState(settings.server.host);
  const [port, setPort] = useState(String(settings.server.apiPort));
  // Eagle Engine servers found on the local network ('searching' while asking).
  const [found, setFound] = useState<FoundServer[] | 'searching' | null>(null);
  const [username, setUsername] = useState(settings.lastUser || '');
  const [password, setPassword] = useState('');
  // Two-step sign-in: after a right password, the challenge and the code from the authenticator app.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [server, setServer] = useState<any>(null);
  const [lic, setLic] = useState<ServerLicense | null | undefined>(undefined); // undefined: not checked yet
  // First-run setup (Eagle Engine has no users yet): the first System Administrator, created on this computer.
  const [first, setFirst] = useState({ username: 'admin', displayName: 'System Administrator', email: '', password: '', confirm: '' });
  // While the Eagle Engine on this computer is still starting (about 20 s after Windows starts the IDE), the sign-in
  // waits for it and says so, instead of showing "not reachable"; it checks again every 2 s and on each start-up step.
  const opened = useRef(Date.now());
  const retry = useRef<any>(null);
  const check = useCallback(async () => {
    clearTimeout(retry.current);
    try { setServer(await bridge.identity()); } catch (e: any) {
      const b: any = bridge;
      let st: any = null;
      try { st = b.localServer ? await b.localServer() : null; } catch (x) { st = null; }
      const starting = !!st && st.found && st.connected !== false && (st.state === 'starting' || st.running || Date.now() - opened.current < 15000);
      if (starting && Date.now() - opened.current < 180000) {
        setServer({ starting: true, progress: st.progress || '' });
        retry.current = setTimeout(() => { check(); }, 2000);
        return;
      }
      setServer({ error: e.message });
    }
    try { setLic(await bridge.license()); } catch (e) { setLic(null); }
  }, []);
  useEffect(() => { check(); return () => clearTimeout(retry.current); }, [check]);
  const find = () => {
    setFound('searching');
    bridge.discover().then(setFound).catch(() => setFound([]));
  };
  const pickServer = (f: FoundServer) => {
    const h = f.address;
    const p = f.apiPort || 46101;
    setHost(h); setPort(String(p)); setFound(null);
    bridge.setSettings({ server: { host: h, apiPort: p } }).then((st) => { onSettings(st); check(); });
  };
  // Eagle Engine on this computer: sign in without a password, once per IDE start (after Sign Out the form stays).
  const [auto, setAuto] = useState<'idle' | 'busy' | 'done'>(localTried ? 'done' : 'idle');
  useEffect(() => {
    // Not before the license is known and usable: without one Eagle Engine refuses it, and the error would stay on screen.
    if (auto !== 'idle' || !server || server.error || server.starting || server.setupRequired || !bridge.localLogin || lic === undefined || (lic && !lic.usable)) return;
    localTried = true; setAuto('busy');
    bridge.localLogin().then((r) => { if (r && r.user) onLogin(r.user); else setAuto('done'); })
      .catch((x: any) => { setErr(x.message); setAuto('done'); });
  }, [server, lic, auto, onLogin]);
  useEffect(() => {
    const b: any = bridge;
    return b.onLocalServer ? b.onLocalServer(() => { setServer((x: any) => { if (x && x.starting) check(); return x; }); }) : undefined;
  }, [check]);
  const ready = !!server && !server.error && !server.starting;
  const needLicense = ready && !!lic && !lic.usable;
  const needSetup = ready && !!server.setupRequired;
  // A license installed meanwhile (here, or with "eagle-engine --license") clears the error it caused;
  // while there is none, check every 5 s (Eagle Engine re-reads its license file within 5 s).
  const usable = !!lic && lic.usable;
  useEffect(() => { if (usable) setErr(null); }, [usable]);
  useEffect(() => {
    if (!needLicense) return undefined;
    const t = setInterval(() => { bridge.license().then(setLic).catch(() => { /* next time */ }); }, 5000);
    return () => clearInterval(t);
  }, [needLicense]);
  const createAdmin = async () => {
    setErr(null);
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(first.username.trim())) { setErr('The user name has 3 to 64 characters: letters, digits, _ . -'); return; }
    if (first.password !== first.confirm) { setErr('The two passwords are not the same'); return; }
    setBusy(true);
    try {
      const r = await bridge.setup({ username: first.username.trim(), password: first.password, displayName: first.displayName.trim() || undefined, email: first.email.trim() || undefined });
      onLogin(r.user);
    } catch (x: any) { setErr(x.message); check(); } finally { setBusy(false); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needSetup) { if (!needLicense && server.setupAllowed) createAdmin(); return; }
    setBusy(true); setErr(null);
    if (mfaToken) {
      try { const r = await bridge.loginMfa(mfaToken, code.trim()); onLogin(r.user); } catch (x: any) {
        setErr(x.message); setCode('');
        if (/expired|again/i.test(x.message)) { setMfaToken(null); setPassword(''); }
      } finally { setBusy(false); }
      return;
    }
    try {
      if (host !== settings.server.host || Number(port) !== settings.server.apiPort) {
        onSettings(await bridge.setSettings({ server: { host: host.trim(), apiPort: Number(port) || 46101 } }));
      }
      const r = await bridge.login(username.trim(), password);
      if (r.mfaRequired) { setMfaToken(r.mfaToken); setCode(''); return; }
      onLogin(r.user);
    } catch (x: any) { setErr(x.message); check(); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="win-controls floating"><WindowButtons /></div>
      <form className="login-card" onSubmit={submit}>
        <LanguageSwitch />
        <div className="login-brand"><EagleLogo size={120} variant="tile" /><div><h1>Eagle IIMS IDE</h1><p>No-code development, administration and build of Windows and web applications · ERP · MES · CPS</p></div></div>
        <div className="form-grid">
          <Field label="Eagle Engine address"><Input value={host} onValue={setHost} onBlur={() => bridge.setSettings({ server: { host, apiPort: Number(port) || 46101 } }).then((s) => { onSettings(s); check(); })} /></Field>
          <Field label="API port"><Input value={port} onValue={setPort} onBlur={() => bridge.setSettings({ server: { host, apiPort: Number(port) || 46101 } }).then((s) => { onSettings(s); check(); })} /></Field>
        </div>
        <div className={'server-line ' + (server && server.starting ? 'wait' : server && !server.error ? 'ok' : 'bad')}>
          <Icon name={server && server.starting ? 'clock' : server && !server.error ? 'check' : 'alert'} size={16} />
          {!server ? 'Checking Eagle Engine…' : server.starting ? <span><span>Starting Eagle Engine on this computer…</span>{server.progress ? <span className="muted"> {server.progress}</span> : null}</span> : server.error ? server.error : server.serverName + ' · Eagle Engine ' + server.version + (server.setupRequired ? ' · no administrator yet' : ' · online')}
          <button type="button" className="link" onClick={check}>Retry</button>
          <button type="button" className="link find-servers" onClick={find} disabled={found === 'searching'}>Find on the network</button>
        </div>
        {found && found !== 'searching' ? (
          <div className="found-servers">
            {found.length ? found.map((f) => (
              <button type="button" key={f.serverId + '@' + f.host} className="found-server" data-server={f.serverId} onClick={() => pickServer(f)}>
                <Icon name="server" size={15} /><b>{f.name}</b><span className="dim">{f.host} · {f.address}:{f.apiPort} · {f.serverId} · {f.version}</span>
              </button>
            )) : <div className="dim small">No Eagle Engine answered. Its administrator turns on network discovery (Security › Policy › Network Access), or type its address.</div>}
          </div>
        ) : null}
        {lic ? <div className={'server-line ' + (lic.usable ? 'ok' : 'bad')}>
          <Icon name={lic.usable ? 'key' : 'lock'} size={16} />
          {lic.usable && lic.license ? 'License: ' + lic.license.roleLabel + ' role' + (lic.license.licensee ? ' · ' + lic.license.licensee : '') : lic.reason}
        </div> : null}
        {needLicense ? <div className="first-run">
          <h3><Icon name="key" size={16} />Install the license</h3>
          <p className="dim">Eagle Engine needs a license from your license issuer before anyone can sign in. Give the issuer this machine ID, then open the QR code picture you receive or paste its code.</p>
          {lic && lic.machineId ? <MachineId id={lic.machineId} label="Machine ID of the Eagle Engine computer" /> : null}
          <LicenseInstall compact onInstall={async (code) => { await post('/license', { code }); await check(); }} />
        </div> : null}
        {auto === 'busy' ? <div className="server-line wait"><Icon name="key" size={16} />Signing in on this computer…</div> : null}
        {needSetup ? (server.setupAllowed ? <div className={'first-run' + (needLicense ? ' off' : '')}>
          <h3><Icon name="user" size={16} />Create the first administrator</h3>
          <p className="dim">Eagle Engine has no users yet. This account becomes the System Administrator; it can only be created here, on the Eagle Engine computer. Keep its password safe: there is no password recovery through the internet.</p>
          <div className="form-grid">
            <Field label="User name" hint="3 to 64 characters: letters, digits, _ . -"><Input name="setup-username" value={first.username} onValue={(v) => setFirst({ ...first, username: v })} autoComplete="username" disabled={needLicense} /></Field>
            <Field label="Display name"><Input name="setup-display" value={first.displayName} onValue={(v) => setFirst({ ...first, displayName: v })} disabled={needLicense} /></Field>
          </div>
          <Field label="E-mail (optional)"><Input name="setup-email" type="email" value={first.email} onValue={(v) => setFirst({ ...first, email: v })} disabled={needLicense} /></Field>
          <div className="form-grid">
            <Field label="Password" hint="By default at least 10 characters, without the user name"><Input name="setup-password" type="password" value={first.password} onValue={(v) => setFirst({ ...first, password: v })} autoComplete="new-password" disabled={needLicense} /></Field>
            <Field label="Repeat the password"><Input name="setup-confirm" type="password" value={first.confirm} onValue={(v) => setFirst({ ...first, confirm: v })} autoComplete="new-password" disabled={needLicense} /></Field>
          </div>
          {err ? <ErrorBox error={err} /> : null}
          <Btn type="submit" kind="primary" busy={busy} disabled={needLicense || !first.username.trim() || !first.password || !first.confirm}>Create administrator and sign in</Btn>
        </div> : <div className="server-line bad"><Icon name="alert" size={16} />Eagle Engine has no users yet. Create the first administrator in the Eagle IIMS IDE on the computer Eagle Engine runs on.</div>) : mfaToken ? <div className="mfa-step">
          <h3><Icon name="shield" size={16} />Two-step sign-in</h3>
          <p className="dim">Enter the 6-digit code that the authenticator app on your phone shows for {username.trim()}. Lost the phone? Enter one of your recovery codes instead.</p>
          <Field label="Sign-in code"><Input name="mfa-code" autoFocus value={code} onValue={setCode} autoComplete="one-time-code" inputMode="numeric" /></Field>
          {err ? <ErrorBox error={err} /> : null}
          <div className="row gap">
            <Btn type="submit" kind="primary" busy={busy} disabled={!code.trim()}>Verify and sign in</Btn>
            <Btn type="button" onClick={() => { setMfaToken(null); setCode(''); setPassword(''); setErr(null); }}>Back</Btn>
          </div>
        </div> : <>
          <Field label="Username"><Input autoFocus={!username} value={username} onValue={setUsername} autoComplete="username" /></Field>
          <Field label="Password"><Input autoFocus={!!username} type="password" value={password} onValue={setPassword} autoComplete="current-password" /></Field>
          {err ? <ErrorBox error={err} /> : null}
          <Btn type="submit" kind="primary" busy={busy} disabled={!username || !password}>Sign in</Btn>
          <small className="dim">Sign in with your Eagle Engine account. Your roles decide what you can design, administer, build and run.</small>
        </>}
      </form>
    </div>
  );
}

function WindowButtons() {
  return (
    <>
      <button className="win-btn" onClick={() => bridge.window('minimize')} title="Minimize"><Icon name="minimize" size={16} /></button>
      <button className="win-btn" onClick={() => bridge.window('maximize')} title="Maximize"><Icon name="maximize" size={16} /></button>
      <button className="win-btn close" onClick={() => bridge.window('close')} title="Close"><Icon name="x" size={16} /></button>
    </>
  );
}

// ---------------------------------------------------------------- shell
function Shell() {
  const ws = useWs();
  useEffect(() => { const t = setTimeout(preloadEditors, 1500); return () => clearTimeout(t); }, []);
  const [dialog, setDialog] = useState<null | 'new' | 'settings' | 'account' | 'about' | 'project' | 'palette' | 'shortcuts' | 'generate' | 'workspaces'>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const canAi = ws.can('ai.use');
  const [assistant, setAssistantState] = useState(() => localStorage.getItem('ide.assistant') === '1');
  const setAssistant = (v: boolean) => { setAssistantState(v); localStorage.setItem('ide.assistant', v ? '1' : ''); };
  const showAssistant = assistant && canAi;
  const [reopenTabs, setReopenTabsState] = useState(reopenTabsEnabled);
  const [newKind, setNewKind] = useState<string>('activity');
  const [menu, setMenu] = useState<string | null>(null);
  const [showOutput, setShowOutputState] = useState(() => localStorage.getItem('ide.output') === '1');
  const setShowOutput = (v: boolean) => { setShowOutputState(v); localStorage.setItem('ide.output', v ? '1' : ''); };
  const look = useAppearance();
  const [showExplorer, setShowExplorer] = useState(() => localStorage.getItem('ide.explorer') !== '0');
  const toggleExplorer = (v: boolean) => { setShowExplorer(v); localStorage.setItem('ide.explorer', v ? '1' : '0'); };
  const [paletteMode, setPaletteMode] = useState<'>' | ''>('>');
  const active = ws.tabs.find((t) => t.id === ws.active);
  const canBuild = ws.can(adminPage('build').perm);
  // Operate and Administer: one rail entry per job, shown when the user may open one of its pages.
  const hubs = HUBS.filter((h) => hubViews(h, ws.can).length);
  const hubsIn = (section: Hub['section']) => hubs.filter((h) => h.section === section);
  const activeHub = active ? (active.kind === 'hub' ? active.ref : active.kind === 'admin' || active.kind === 'server' ? (hubOf(active.kind, active.ref) || { id: '' }).id : '') : '';
  const openPalette = (mode: '>' | '') => { setPaletteMode(mode); setDialog('palette'); };
  const expert = useExpert();
  const lang = useLanguage();

  const cmd = (name: keyof Commands, fallback?: () => void) => {
    const c = commandsFor(ws.active)[name];
    if (c) c(); else if (fallback) fallback(); else ws.toast('Nothing to ' + name + ' in ' + (active ? active.title : 'this tab'));
  };
  // Undo / Redo: the editor's own history, else the focused text field's.
  const history = (name: 'undo' | 'redo') => cmd(name, () => { const el = document.activeElement as HTMLElement | null; if (el && /^(INPUT|TEXTAREA)$/.test(el.tagName)) document.execCommand(name); else ws.toast('Nothing to ' + name); });
  const saveAll = () => { const dirty = ws.tabs.filter((t) => t.dirty); if (!dirty.length) { ws.toast('All changes are saved'); return; } dirty.forEach((t) => { const c = commandsFor(t.id).save; if (c) c(); }); ws.log('info', 'Save All', dirty.length + ' editor(s) saved: ' + dirty.map((t) => t.title).join(', ')); };
  // The left rail (File › Settings › Appearance): automatic (labels on the Start Page, icons elsewhere), icons, icons and labels, or hidden.
  const compactRail = look.rail === 'icons' || (look.rail === 'auto' && !(active && active.kind === 'dashboard'));
  const noRail = look.rail === 'hidden';
  const newItem = (kind: string) => { setNewKind(kind); setDialog('new'); };
  const reopen = () => { if (!ws.reopenClosed()) ws.toast('No closed tab to reopen'); };
  const splitRight = () => { if (!ws.splitEditor()) ws.toast('Open a second tab to split the editor'); };
  const generateApp = () => { if (ws.projectId) setDialog('generate'); else { ws.toast('Choose a business project first (toolbar › Project)'); openStudio(ws, 'project'); } };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.ctrlKey && e.shiftKey && key === 'p') { e.preventDefault(); openPalette('>'); return; }
      if (e.ctrlKey && !e.shiftKey && key === 'p') { e.preventDefault(); openPalette(''); return; }
      if (e.ctrlKey && e.shiftKey && key === 'o') { e.preventDefault(); ws.popOut(); return; }
      if (e.key === 'F1') { e.preventDefault(); openAdmin(ws, 'docs'); return; }
      if (e.ctrlKey && !e.shiftKey && key === 'n') { e.preventDefault(); setDialog('new'); }
      if (e.ctrlKey && e.shiftKey && key === 'n') { e.preventDefault(); setNotifOpen(!notifOpen); }
      if (e.ctrlKey && e.shiftKey && key === 't') { e.preventDefault(); reopen(); }
      if (e.ctrlKey && !e.shiftKey && e.key === '\\') { e.preventDefault(); if (ws.split) ws.unsplit(); else splitRight(); }
      if (e.ctrlKey && e.shiftKey && key === 'a' && canAi) { e.preventDefault(); setAssistant(!assistant); }
      if (e.ctrlKey && e.shiftKey && key === 's') { e.preventDefault(); e.stopImmediatePropagation(); saveAll(); }
      if (e.ctrlKey && e.shiftKey && key === 'b') { e.preventDefault(); if (canBuild) openAdmin(ws, 'build'); }
      if (e.ctrlKey && !e.shiftKey && key === 'b') { e.preventDefault(); toggleExplorer(!showExplorer); }
      if (e.ctrlKey && key === '`') { e.preventDefault(); setShowOutput(!showOutput); }
      if (e.key === 'F11') { e.preventDefault(); bridge.window('fullscreen'); }
      if (e.key === 'F5') { e.preventDefault(); cmd(e.shiftKey ? 'debug' : 'run'); }
      if (e.ctrlKey && key === 'w') { e.preventDefault(); if (ws.active !== 'dashboard:home') ws.close(ws.active); }
      if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); const i = ws.tabs.findIndex((t) => t.id === ws.active); const n = ws.tabs.length; if (n) ws.activate(ws.tabs[(i + (e.shiftKey ? n - 1 : 1)) % n].id); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const menus: Record<string, MenuItem[]> = {
    File: [
      { label: 'New…', icon: 'plus', key: 'Ctrl+N', run: () => setDialog('new') },
      { label: 'Go to anything…', icon: 'search', key: 'Ctrl+P', run: () => openPalette('') },
      { label: 'New Business Project…', icon: 'folder', run: () => setDialog('project'), perm: 'projects.manage' },
      { label: 'Save', icon: 'save', key: 'Ctrl+S', run: () => cmd('save') },
      { label: 'Save All', icon: 'save', key: 'Ctrl+Shift+S', run: saveAll },
      { label: 'Close tab', icon: 'x', key: 'Ctrl+W', run: () => ws.close(ws.active) },
      { label: 'Close other tabs', icon: 'x', run: () => ws.closeMany(ws.tabs.filter((t) => t.id !== ws.active).map((t) => t.id)) },
      { label: 'Close all tabs', icon: 'x', run: () => ws.closeMany(ws.tabs.map((t) => t.id)) },
      { label: 'Reopen closed tab', icon: 'restart', key: 'Ctrl+Shift+T', run: reopen },
      { label: 'Workspaces…', icon: 'layers', run: () => setDialog('workspaces') },
      { label: 'Settings…', icon: 'gear', run: () => setDialog('settings') },
      { label: 'My account: password, two-step sign-in…', icon: 'user', run: () => setDialog('account') },
      { label: 'Sign out', icon: 'logout', run: () => ws.logout() },
      { label: 'Exit', icon: 'power', run: () => bridge.window('close') }
    ],
    Develop: STUDIOS.map((s) => ({ label: s.label, icon: s.icon, run: () => openStudio(ws, s.id) })),
    Operate: hubsIn('Operate').map((h) => ({ label: h.label, icon: h.icon, run: () => openHub(ws, h.id) })),
    // Administer is one page: its menu lists the sections.
    Administer: hubsIn('Administer').reduce((out, h) => out.concat(h.sections ? hubViews(h, ws.can).map((v) => ({ label: v.label, icon: v.icon, run: () => openView(ws, v) })) : [{ label: h.label, icon: h.icon, run: () => openHub(ws, h.id) }]), [] as { label: string; icon: string; run(): void }[]),
    Build: [
      { label: 'Validate', icon: 'check', run: () => cmd('validate') },
      { label: 'Run', icon: 'play', key: 'F5', run: () => cmd('run') },
      { label: 'Debug', icon: 'bug', key: 'Shift+F5', run: () => cmd('debug') },
      { label: 'Deploy current project', icon: 'rocket', run: () => deployProject(ws) },
      { label: 'Build & publish (exe, web)…', icon: 'desktop', key: 'Ctrl+Shift+B', run: () => openAdmin(ws, 'build'), perm: 'packages.deploy' },
      { label: 'Build application APK…', icon: 'phone', run: () => openBuildEditions(ws, ['android']), perm: 'packages.deploy' },
      { label: 'Build Node app…', icon: 'code', run: () => openBuild(ws, 'node'), perm: 'packages.deploy' },
      { label: 'Build Android APK…', icon: 'phone', run: () => openBuild(ws, 'android'), perm: 'packages.deploy' },
      { label: 'Package Manager', icon: 'package', run: () => openPackages(ws) },
      { label: 'Run tests (Simulation)', icon: 'test', run: () => cmd('test', () => openStudio(ws, 'simulation')) },
      { label: 'New report…', icon: 'report', run: () => newItem('report') },
      { label: 'Scheduled reports', icon: 'clock', run: () => openAdmin(ws, 'reportSchedules'), perm: 'reports.manage' },
      { label: 'Generate application with AI…', icon: 'wand', run: generateApp, perm: 'projects.manage' }
    ],
    View: [
      { label: 'Command palette…', icon: 'terminal', key: 'Ctrl+Shift+P', run: () => openPalette('>') },
      { label: 'Notifications', icon: 'bell', key: 'Ctrl+Shift+N', run: () => setNotifOpen(true) },
      { label: (showAssistant ? 'Hide' : 'Show') + ' AI assistant', icon: 'ai', key: 'Ctrl+Shift+A', run: () => setAssistant(!assistant), perm: 'ai.use' },
      { label: (reopenTabs ? 'Turn off' : 'Turn on') + ' reopening tabs at start', icon: 'restart', run: () => { setReopenTabs(!reopenTabs); setReopenTabsState(!reopenTabs); ws.toast(reopenTabs ? 'Tabs will not be reopened at the next sign-in' : 'Open tabs will be reopened at the next sign-in'); } },
      { label: 'Split editor right', icon: 'columns', key: 'Ctrl+\\', run: splitRight },
      { label: 'Close split editor', icon: 'maximize', run: () => { if (ws.split) ws.unsplit(); else ws.toast('The editor is not split'); } },
      { label: 'Move editor to the other side', icon: 'columns', run: () => { if (ws.split) ws.swapSplit(); else ws.toast('The editor is not split'); } },
      { label: 'Move editor to a new window', icon: 'popout', key: 'Ctrl+Shift+O', run: () => ws.popOut() },
      { label: (showExplorer ? 'Hide' : 'Show') + ' Solution Explorer', icon: 'folder', key: 'Ctrl+B', run: () => toggleExplorer(!showExplorer) },
      { label: (showOutput ? 'Hide' : 'Show') + ' Output panel', icon: 'terminal', key: 'Ctrl+`', run: () => setShowOutput(!showOutput) },
      { label: (look.rail === 'labels' ? 'Compact' : 'Expand') + ' activity bar', icon: 'menu', run: () => setAppearance({ rail: look.rail === 'labels' ? 'icons' : 'labels' }) },
      { label: (noRail ? 'Show' : 'Hide') + ' activity bar', icon: 'menu', run: () => setAppearance({ rail: noRail ? 'auto' : 'hidden' }) },
      { label: 'Appearance: theme and layout…', icon: 'brush', run: () => setDialog('settings') },
      { label: 'Next color theme', icon: 'brush', run: () => { const i = THEMES.findIndex((t) => t.id === look.theme); const t = THEMES[(i + 1) % THEMES.length]; setAppearance({ theme: t.id }); ws.toast('Theme: ' + t.label); } },
      { label: 'Full screen', icon: 'maximize', key: 'F11', run: () => bridge.window('fullscreen') },
      { label: lang === 'zh' ? 'Language: English' : 'Language: Chinese (中文)', icon: 'globe', run: () => chooseLanguage(lang === 'zh' ? 'en' : 'zh') },
      { label: (expert ? 'Turn off' : 'Turn on') + ' expert mode (JavaScript)', icon: 'code', run: () => { setExpert(!expert); ws.toast(expert ? 'Expert mode is off: logic is edited as blocks' : 'Expert mode is on: JavaScript is shown beside the blocks'); } },
      { label: 'Refresh', icon: 'refresh', run: () => ws.refresh() },
      { label: 'Reload window', icon: 'restart', run: () => bridge.window('reload') },
      { label: 'Developer tools', icon: 'code', run: () => bridge.window('devtools') }
    ],
    Help: [
      { label: 'Documentation', icon: 'help', key: 'F1', run: () => openAdmin(ws, 'docs') },
      { label: 'Keyboard shortcuts', icon: 'help', run: () => setDialog('shortcuts') },
      { label: 'Open Eagle Engine console', icon: 'server', run: () => bridge.openServerConsole() },
      { label: 'About Eagle IIMS IDE', icon: 'info', run: () => setDialog('about') }
    ]
  };
  if (!hubsIn('Operate').length) delete menus.Operate;
  if (!hubsIn('Administer').length) delete menus.Administer;

  return (
    <div className="app" onClick={() => { if (menu) setMenu(null); if (notifOpen) setNotifOpen(false); }}>
      <header className="titlebar">
        <EagleLogo size={34} />
        <div className="brand">Eagle IIMS <span className="sep" /> <b>IDE</b></div>
        <div className="subtitle" title={subtitle(active)}>{subtitle(active)}</div>
        <button className="cmd-search" title="Go to anything (Ctrl+P) · Commands (Ctrl+Shift+P)" onClick={(e) => { e.stopPropagation(); openPalette(''); }}><Icon name="search" size={14} /><span>Search items, pages and commands</span><kbd>Ctrl+P</kbd></button>
        <nav className="menubar">
          {Object.keys(menus).map((m) => (
            <div key={m} className="menu-root">
              <button className={menu === m ? 'on' : ''} onClick={(e) => { e.stopPropagation(); setMenu(menu === m ? null : m); }} onMouseEnter={() => menu && setMenu(m)}>{m}</button>
              {menu === m ? (
                <div className="menu">
                  {menus[m].filter((i) => !i.perm || ws.can(i.perm)).map((i) => <button key={i.label} onClick={() => { setMenu(null); i.run(); }}>{i.icon ? <Icon name={i.icon} size={15} /> : <span />}<span className="grow">{i.label}</span>{i.key ? <small>{i.key}</small> : null}</button>)}
                </div>
              ) : null}
            </div>
          ))}
        </nav>
        <span className="grow drag" />
        <NotificationCenter open={notifOpen} onToggle={setNotifOpen} />
        {canAi ? <button className={'notif-bell' + (showAssistant ? ' on' : '')} title="AI assistant (Ctrl+Shift+A)" onClick={(e) => { e.stopPropagation(); setAssistant(!assistant); }}><Icon name="ai" size={16} /></button> : null}
        <button className="user-btn" title="Sign out" onClick={() => { if (window.confirm('Sign out of Eagle IIMS IDE?')) ws.logout(); }}><Icon name="user" size={16} />{ws.user.displayName || ws.user.username}</button>
        <WindowButtons />
      </header>

      <div className="toolbar">
        <Btn kind="ghost" icon="plus" onClick={() => setDialog('new')}>New</Btn>
        <Btn kind="ghost" icon="folder" onClick={() => openStudio(ws, 'project')}>Open</Btn>
        <Btn kind="ghost" icon="save" onClick={() => cmd('save')}>Save</Btn>
        <Btn kind="ghost" icon="saveAll" onClick={saveAll}>Save All</Btn>
        <Btn kind="ghost" icon="undo" onClick={() => history('undo')} title="Undo (Ctrl+Z)">Undo</Btn>
        <Btn kind="ghost" icon="redo" onClick={() => history('redo')} title="Redo (Ctrl+Y)">Redo</Btn>
        <span className="tsep" />
        <Btn kind="ghost" icon="check" onClick={() => cmd('validate')}>Validate</Btn>
        <Btn kind="ghost" icon="play" onClick={() => cmd('run')}>Run</Btn>
        <Btn kind="ghost" icon="bug" onClick={() => cmd('debug', () => openStudio(ws, 'debug'))}>Debug</Btn>
        <Btn kind="ghost" icon="test" onClick={() => cmd('test', () => openStudio(ws, 'simulation'))}>Test</Btn>
        <Btn kind="ghost" icon="rocket" onClick={() => cmd('deploy', () => deployProject(ws))}>Deploy</Btn>
        <Btn kind="ghost" icon="package" onClick={() => openPackages(ws)}>Package</Btn>
        {canBuild ? <><span className="tsep" /><Btn kind="primary" small icon="desktop" title="Build the Windows exe and web editions (Ctrl+Shift+B)" onClick={() => openAdmin(ws, 'build')}>Build exe / web</Btn><Btn kind="success" small icon="phone" title="Build the Android APK of the application, offline" onClick={() => openBuildEditions(ws, ['android'])}>Build APK</Btn></> : null}
        <span className="grow" />
        <span className={'pill ' + (ws.ws === 'open' ? 'green' : ws.ws === 'connecting' ? 'yellow' : 'red')}><i />Eagle Engine: {ws.ws === 'open' ? 'Online' : ws.ws === 'connecting' ? 'Connecting' : 'Offline'}</span>
        {ws.license && ws.license.license ? <span className="pill blue license-pill" title={(ws.license.license.roleText || '') + (ws.license.license.licensee ? ' · ' + ws.license.license.licensee : '')}><Icon name="key" size={12} />License: {ws.license.license.roleLabel}</span> : ws.license && !ws.license.licensed ? <span className="pill red license-pill" title={ws.license.message || ''}><Icon name="lock" size={12} />Not licensed</span> : null}
        <ProjectPicker />
        <Btn kind="ghost" icon="gear" onClick={() => setDialog('settings')}>Settings</Btn>
        <Btn kind="ghost" icon="help" onClick={() => setDialog('about')}>Help</Btn>
      </div>

      <div className="work-row">
      <div className={'workbench' + (showExplorer ? '' : ' no-explorer') + (showOutput ? '' : ' no-output') + (noRail ? ' no-rail' : compactRail ? ' compact-rail' : '')}>
        <nav className={'studio-nav' + (compactRail ? ' compact' : '')} hidden={noRail}>
          <div className="nav-section">Develop</div>
          <button data-group="develop" className={active && active.kind === 'dashboard' ? 'on' : ''} onClick={() => ws.activate('dashboard:home')} title="Start page"><Icon name="home" size={18} /><span>Start Page</span></button>
          {STUDIOS.map((s, i) => (
            <React.Fragment key={s.id}>{i === 0 || STUDIOS[i - 1].area !== s.area ? <div className="nav-area">{s.area}</div> : null}
            <button data-group="develop" className={active && ['dashboard', 'admin', 'server', 'hub'].indexOf(active.kind) < 0 && (active.kind === 'studio' ? active.ref === s.id : active.kind === 'packages' ? s.id === 'packages' : active.kind === 'debug' ? s.id === 'debug' : kindInfo(active.kind === 'resource' ? '' : active.kind).studio === s.id) ? 'on' : ''} onClick={() => openStudio(ws, s.id)} title={s.desc}>
              <Icon name={s.icon} size={18} className={'c-' + s.color} /><span>{s.label}</span>
              {!ws.allows(s.id) && s.id !== 'packages' ? <Icon name="lock" size={12} className="nav-lock" /> : null /* the Package Manager opens; only building and importing are licensed */}
            </button></React.Fragment>
          ))}
          {(['Operate', 'Administer'] as Hub['section'][]).map((sec) => hubsIn(sec).length ? (
            <React.Fragment key={sec}><div className="nav-section">{sec}</div>
            {hubsIn(sec).map((h) => (
              <button key={h.id} data-group={sec === 'Operate' ? 'operate' : 'admin'} className={activeHub === h.id ? 'on' : ''} onClick={() => openHub(ws, h.id)} title={h.title}>
                <Icon name={h.icon} size={18} className={sec === 'Operate' ? 'c-green' : 'c-cyan'} /><span>{h.label}</span>
              </button>
            ))}</React.Fragment>) : null)}
          {canBuild ? <div className="nav-section">Publish</div> : null}
          {canBuild ? <button data-group="build" className={active && active.kind === 'admin' && active.ref === 'build' ? 'on' : ''} onClick={() => openAdmin(ws, 'build')} title={adminPage('build').title}><Icon name="rocket" size={18} className="c-orange" /><span>Build &amp; Publish</span></button> : null}
        </nav>
        {showExplorer ? <div className="left-col"><Explorer onNew={newItem} onNewProject={() => setDialog('project')} onClose={() => toggleExplorer(false)} /><ToolboxPanel /></div> : null}
        <main className="editor-area">
          <div className="editor-tabs">
            {ws.tabs.map((t) => (
              <div key={t.id} className={'etab' + (t.id === ws.active ? ' on' : '') + (ws.split && t.id === ws.split ? ' side-right' : ws.split && t.id === ws.primary ? ' side-left' : '')} onClick={() => ws.activate(t.id)} onAuxClick={(e) => { if (e.button === 1 && t.id !== 'dashboard:home') ws.close(t.id); }} title={t.title}>
                <Icon name={t.icon} size={14} /><span>{t.title}</span>{t.dirty ? <i className="dirty" /> : null}
                {t.id !== 'dashboard:home' ? <button className="x" onClick={(e) => { e.stopPropagation(); ws.close(t.id); }}><Icon name="x" size={12} /></button> : null}
              </div>
            ))}
            <span className="grow" />
            <button className="split-btn popout-btn" title="Move editor to a new window (Ctrl+Shift+O)" disabled={ws.active === 'dashboard:home'} onClick={() => ws.popOut()}><Icon name="popout" size={15} /></button>
            <button className={'split-btn' + (ws.split ? ' on' : '')} title={ws.split ? 'Close split editor (Ctrl+\\)' : 'Split editor right (Ctrl+\\)'} onClick={() => (ws.split ? ws.unsplit() : splitRight())}><Icon name="columns" size={15} /></button>
          </div>
          <EditorHost />
        </main>
        {showOutput ? <OutputPanel onClose={() => setShowOutput(false)} /> : null}
      </div>
      {showAssistant ? <AssistantPanel onClose={() => setAssistant(false)} /> : null}
      </div>

      <StatusBar active={active} />
      <div className="toasts">{ws.toasts.map((t) => <div key={t.id} className={'toast ' + t.level}><Icon name={t.level === 'error' ? 'alert' : t.level === 'success' ? 'check' : 'info'} size={16} />{t.text}</div>)}</div>
      {dialog === 'new' ? <NewDialog initialKind={newKind} onClose={() => setDialog(null)} /> : null}
      {dialog === 'project' ? <NewProjectDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'settings' ? <SettingsDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'account' ? <AccountDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'about' ? <Modal title="About Eagle IIMS IDE" icon="info" onClose={() => setDialog(null)}><div className="about"><EagleLogo size={110} variant="tile" /><div><h2>Eagle IIMS IDE</h2><p>No-code integrated development environment for ERP, MES and CPS applications: design a project package by package, administer its users, roles and organisation, and build it as a Windows exe or a web application. Designs are stored in BizDB through Eagle Engine and run by its Execution Control Unit.</p><p className="dim">Electron 22 · React 18 · Node.js 12 runtime · MySQL 5.6 BizDB · Python 3.7 models</p></div></div></Modal> : null}
      {dialog === 'shortcuts' ? <ShortcutsDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'workspaces' ? <WorkspacesDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'generate' && ws.projectId ? <GenerateAppDialog projectId={ws.projectId} onClose={() => setDialog(null)} onDone={() => ws.refresh()} /> : null}
      {dialog === 'palette' ? <CommandPalette mode={paletteMode} menus={menus} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

interface MenuItem { label: string; icon?: string; key?: string; run(): void; perm?: string }

// ---------------------------------------------------------------- command palette
// Ctrl+P: go to any project, activity, script, workflow, design, studio or administration page by code or name.
// Ctrl+Shift+P (or ">" typed first): run any command of the menus.
interface PaletteEntry { id: string; label: string; detail: string; icon: string; group: string; run(): void }
function CommandPalette({ mode, menus, onClose }: { mode: '>' | ''; menus: Record<string, MenuItem[]>; onClose(): void }) {
  const ws = useWs();
  const [q, setQ] = useState<string>(mode);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const { data } = useLoad<PaletteEntry[]>(async () => {
    const safe = <T,>(p: Promise<{ items: T[] }>) => p.then((r) => r.items).catch(() => [] as T[]);
    const [projects, activities, scripts, workflows, resources] = await Promise.all([
      safe(get<{ items: Project[] }>('/projects')), safe(get<{ items: Activity[] }>('/activities')), safe(get<{ items: Script[] }>('/scripts')),
      safe(get<{ items: Workflow[] }>('/workflows')), safe(get<{ items: Resource[] }>('/resources'))]);
    const e: PaletteEntry[] = [];
    projects.forEach((p) => e.push({ id: 'p' + p.id, label: p.code, detail: p.name, icon: 'folder', group: 'Project', run: () => { ws.setProjectId(p.id); ws.open('project', p.id, p.code, 'folder'); } }));
    activities.forEach((a) => e.push({ id: 'a' + a.id, label: a.code, detail: a.name, icon: 'zap', group: 'Activity', run: () => ws.open('activity', a.id, a.code, 'zap') }));
    scripts.forEach((s) => e.push({ id: 's' + s.id, label: s.code, detail: s.name, icon: 'code', group: 'Script', run: () => ws.open('script', s.id, s.code, 'code') }));
    workflows.forEach((w) => e.push({ id: 'w' + w.id, label: w.code, detail: w.name, icon: 'workflow', group: 'Workflow', run: () => ws.open('workflow', w.id, w.code, 'workflow') }));
    resources.forEach((r) => { const k = RES_KINDS[r.kind]; if (k) e.push({ id: 'r' + r.id, label: r.code, detail: r.name, icon: k.icon, group: kindInfo(r.kind).label, run: () => ws.open('resource', r.id, r.code, k.icon) }); });
    return e;
  }, []);
  const pages: PaletteEntry[] = useMemo(() => STUDIOS.map((s) => ({ id: 'st' + s.id, label: s.label + ' Studio', detail: s.desc, icon: s.icon, group: 'Develop', run: () => openStudio(ws, s.id) } as PaletteEntry))
    .concat(HUBS.reduce((out, h) => out.concat(hubViews(h, ws.can).map((v) => ({ id: 'pg' + v.key, label: v.label, detail: h.label, icon: v.icon, group: h.section, run: () => openView(ws, v) } as PaletteEntry))), [] as PaletteEntry[]))
    .concat(ws.can(adminPage('build').perm) ? [{ id: 'adbuild', label: 'Build & Publish', detail: adminPage('build').title, icon: 'rocket', group: 'Publish', run: () => openAdmin(ws, 'build') }, { id: 'adappapk', label: 'Build application APK', detail: 'The application as an Android APK (Android 5.0 or later), built offline', icon: 'phone', group: 'Publish', run: () => openBuildEditions(ws, ['android']) }, { id: 'adnode', label: 'Build Node app', detail: 'Import a Node.js project (Express, Next.js, Vite, three.js) and build it offline', icon: 'code', group: 'Publish', run: () => openBuild(ws, 'node') }, { id: 'adandroid', label: 'Build Android APK', detail: 'Import an Android Studio project and build its APK offline', icon: 'phone', group: 'Publish', run: () => openBuild(ws, 'android') }] : []), [ws]);
  const commands: PaletteEntry[] = useMemo(() => {
    const out: PaletteEntry[] = [];
    Object.keys(menus).forEach((m) => menus[m].filter((i) => !i.perm || ws.can(i.perm)).forEach((i) => out.push({ id: 'c' + m + i.label, label: m + ': ' + i.label, detail: i.key || '', icon: i.icon || 'terminal', group: 'Command', run: i.run })));
    return out;
  }, [menus, ws]);
  const isCmd = q.charAt(0) === '>';
  const text = (isCmd ? q.slice(1) : q).trim().toLowerCase();
  const pool = isCmd ? commands : pages.concat(data || []);
  // Every word must appear; entries whose label starts with the text come first.
  const words = text.split(/\s+/).filter(Boolean);
  const hits = pool.filter((e) => { const h = (e.label + ' ' + e.detail + ' ' + e.group).toLowerCase(); return words.every((w) => h.indexOf(w) >= 0); })
    .sort((a, b) => (b.label.toLowerCase().indexOf(text) === 0 ? 1 : 0) - (a.label.toLowerCase().indexOf(text) === 0 ? 1 : 0)).slice(0, 80);
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => { const el = listRef.current && listRef.current.children[sel] as HTMLElement; if (el) el.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const pick = (e?: PaletteEntry) => { if (!e) return; onClose(); e.run(); };
  return (
    <div className="cmdpal-backdrop" onMouseDown={onClose}>
      <div className="cmdpal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmdpal-input"><Icon name={isCmd ? 'terminal' : 'search'} size={16} />
          <input autoFocus value={q} placeholder={isCmd ? 'Type a command' : 'Go to a project, design, studio or page — type > for commands'} onChange={(e) => setQ(e.target.value as any)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); pick(hits[sel]); }
            }} />
        </div>
        <div className="cmdpal-list" ref={listRef}>
          {hits.map((e, i) => (
            <div key={e.id} className={'cmdpal-item' + (i === sel ? ' on' : '')} onMouseEnter={() => setSel(i)} onClick={() => pick(e)}>
              <Icon name={e.icon} size={15} /><span className="pl-label">{e.label}</span><span className="pl-detail">{e.detail}</span><small>{e.group}</small>
            </div>
          ))}
          {!hits.length ? <div className="cmdpal-empty">{!isCmd && !data ? 'Loading…' : 'Nothing matches “' + text + '”'}</div> : null}
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Ctrl+P', 'Go to anything: projects, designs, studios, administration pages'], ['Ctrl+Shift+P', 'Command palette'], ['F1', 'Documentation'],
  ['Ctrl+N', 'New item'], ['Ctrl+S', 'Save'], ['Ctrl+Shift+S', 'Save all'], ['Ctrl+W', 'Close tab'], ['Ctrl+Tab · Ctrl+Shift+Tab', 'Next / previous tab'],
  ['Ctrl+\\', 'Split the editor / close the split'], ['Ctrl+Shift+O', 'Move the editor to a new window (closing that window brings it back)'], ['Ctrl+B', 'Show or hide the Solution Explorer'], ['Ctrl+`', 'Show or hide the Output panel'], ['F11', 'Full screen'],
  ['Ctrl+Shift+T', 'Reopen the tab closed last'], ['Ctrl+Shift+N', 'Notifications: messages and open tasks'], ['Ctrl+Shift+A', 'Show or hide the AI assistant'],
  ['F5', 'Run'], ['Shift+F5', 'Debug'], ['Ctrl+Shift+B', 'Build & publish (Windows exe, web)'], ['Ctrl+Z · Ctrl+Y', 'Undo · Redo']
];
// The open editors: one, or two side by side (split), with a bar between them to change their widths.
// Every tab keeps its editor mounted, so moving a tab between the sides loses nothing.
function EditorHost() {
  const ws = useWs();
  const host = useRef<HTMLDivElement>(null);
  const drag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = host.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const move = (m: MouseEvent) => ws.setSplitRatio((m.clientX - r.left) / Math.max(1, r.width));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.classList.remove('col-resizing'); };
    document.body.classList.add('col-resizing');
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  const pct = Math.round(ws.splitRatio * 1000) / 10;
  return (
    <div ref={host} className={'editor-host' + (ws.split ? ' split' : '')}>
      {ws.tabs.map((t) => {
        const side = ws.split ? (t.id === ws.split ? 'right' : t.id === ws.primary ? 'left' : '') : t.id === ws.active ? 'left' : '';
        const style: React.CSSProperties = { display: side ? 'flex' : 'none' };
        if (ws.split && side === 'left') style.right = (100 - pct) + '%';
        if (ws.split && side === 'right') style.left = pct + '%';
        return (
          <div key={t.id} className={'editor-pane' + (ws.split && side ? ' group-' + side + (t.id === ws.active ? ' focused' : '') : '')} style={style} data-tab={t.id}
            onMouseDownCapture={() => { if (ws.split && side && t.id !== ws.active) ws.activate(t.id); }}>
            {ws.split && side ? <div className="group-title"><Icon name={t.icon} size={13} /><span>{t.title}</span>{t.dirty ? <i className="dirty" /> : null}<span className="grow" />
              {side === 'right' ? <button className="x" title="Close split editor" onClick={(e) => { e.stopPropagation(); ws.unsplit(); }}><Icon name="x" size={12} /></button> : null}</div> : null}
            <TabScope id={t.id}><Editor tab={t} active={t.id === ws.active} /></TabScope>
          </div>
        );
      })}
      {ws.split ? <div className="split-bar" style={{ left: 'calc(' + pct + '% - 3px)' }} onMouseDown={drag} title="Drag to change the widths" /> : null}
    </div>
  );
}

// Named workspaces: the open tabs (and the split) saved under a name; opening one replaces the open tabs.
function WorkspacesDialog({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const [name, setName] = useState(ws.workspace || '');
  const saved = (n: string) => { try { const v = JSON.parse(localStorage.getItem('ide.workspaces:' + ws.user.username) || '{}')[n]; return v && Array.isArray(v.tabs) ? v.tabs.length : 0; } catch (e) { return 0; } };
  return (
    <Modal title="Workspaces" icon="layers" onClose={onClose}>
      <p className="dim small">A workspace keeps a set of open tabs and the split editor. Switching to another workspace keeps the tabs of the one you leave.</p>
      <div className="row gap ws-save">
        <Field label="Name"><Input value={name} onValue={setName} placeholder="e.g. Orders work" /></Field>
        <Btn icon="save" kind="primary" disabled={!name.trim()} onClick={() => { ws.saveWorkspace(name); ws.toast('Workspace ' + name.trim() + ' saved'); }}>Save the open tabs</Btn>
      </div>
      <table className="grid ws-list"><tbody>
        {ws.workspaces.map((n) => (
          <tr key={n} className={n === ws.workspace ? 'current' : ''} data-workspace={n}>
            <td><Icon name="layers" size={14} /> <b>{n}</b>{n === ws.workspace ? <span className="dim small"> (open)</span> : null}</td>
            <td className="dim small">{saved(n)} tabs</td>
            <td className="right"><Btn small icon="folder" disabled={n === ws.workspace} onClick={() => { if (ws.openWorkspace(n)) onClose(); }}>Open</Btn> <Btn small icon="trash" kind="danger" onClick={() => ws.deleteWorkspace(n)}>Delete</Btn></td>
          </tr>
        ))}
        {!ws.workspaces.length ? <tr><td className="dim">No workspaces yet.</td></tr> : null}
      </tbody></table>
    </Modal>
  );
}

function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Keyboard shortcuts" icon="help" onClose={onClose}>
      <table className="grid shortcuts"><tbody>{SHORTCUTS.map(([k, d]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>)}</tbody></table>
    </Modal>
  );
}

// Title-bar subtitle: which designer is open and on what.
function subtitle(t?: Tab): string {
  if (!t) return '';
  if (t.kind === 'dashboard') return DESIGNER_TITLES.dashboard;
  if (t.kind === 'studio') { const s = STUDIOS.find((x) => x.id === t.ref); return s ? s.label + ' Studio – ' + s.desc : t.title; }
  if (t.kind === 'server' || t.kind === 'admin' || t.kind === 'hub') return pageTitle(t.kind, t.ref);
  let key = t.kind;
  if (t.kind === 'resource') { const k = Object.keys(RES_KINDS).find((x) => RES_KINDS[x].icon === t.icon) || ''; key = k === 'dashboard' ? 'dashboard_res' : k; }
  const base = DESIGNER_TITLES[key] || t.title;
  return ['packages', 'debug'].indexOf(t.kind) >= 0 ? base : base + ' › ' + t.title;
}

// Tool palette of the active studio, under the Project Explorer.
function ToolboxPanel() {
  const ws = useWs();
  const tb = ws.toolbox;
  const [hidden, setHidden] = useState(false);
  if (!tb || hidden) return hidden ? <button className="toolbox-show" onClick={() => setHidden(false)}><Icon name="grid" size={14} />Show tools</button> : null;
  return (
    <aside className="toolbox">
      <header><b>{tb.title}</b><span className="grow" /><button className="x" title="Hide" onClick={() => setHidden(true)}><Icon name="x" size={14} /></button></header>
      <div className="toolbox-body">
        {tb.groups.map((g, gi) => (
          <div key={gi} className="tool-group">
            {g.label ? <div className="tool-group-label">{g.label}</div> : null}
            <div className="tool-grid">{g.items.map((it) => <button key={it.label} className="tool" disabled={it.disabled} title={it.title || it.label} onClick={it.run}><Icon name={it.icon} size={20} /><span>{it.label}</span></button>)}</div>
          </div>
        ))}
      </div>
    </aside>
  );
}

export function openStudio(ws: ReturnType<typeof useWs>, id: string) {
  const s = STUDIOS.find((x) => x.id === id);
  if (!s) return;
  if (id === 'packages') openPackages(ws);
  else if (id === 'debug') ws.open('debug', 'all', s.label, s.icon);
  else ws.open('studio', id, s.label, s.icon);
}

async function deployProject(ws: ReturnType<typeof useWs>) {
  if (!ws.projectId) { ws.toast('Choose the current project in the toolbar first', 'error'); return; }
  try {
    const p = await post<Project>('/projects/' + ws.projectId + '/deploy');
    ws.log('success', 'Deploy', 'Project ' + p.code + ' deployed to Eagle Engine');
    ws.toast('Project ' + p.code + ' deployed', 'success');
    ws.refresh();
  } catch (e: any) { ws.log('error', 'Deploy', errorText(e)); ws.toast(errorText(e), 'error'); }
}

function ProjectPicker() {
  const ws = useWs();
  const { data } = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const items = data ? data.items : [];
  return (
    <label className="project-picker" title="Current project: new items are created in it, Deploy deploys it">
      <Icon name="folder" size={15} />
      <select value={ws.projectId || ''} onChange={(e) => ws.setProjectId(Number(e.target.value) || null)}>
        <option value="">(no project)</option>
        {items.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------- explorer
interface Tree { projects: Project[]; activities: Activity[]; scripts: Script[]; workflows: Workflow[]; resources: Resource[] }

function Explorer({ onNew, onNewProject, onClose }: { onNew(kind: string): void; onNewProject(): void; onClose(): void }) {
  const ws = useWs();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem('ide.tree') || '{}'); } catch (e) { return {}; } });
  const toggle = (k: string) => { const n = Object.assign({}, open, { [k]: !open[k] }); setOpen(n); localStorage.setItem('ide.tree', JSON.stringify(n)); };
  const { data, error, reload } = useLoad<Tree>(async () => {
    const safe = <T,>(p: Promise<{ items: T[] }>) => p.then((r) => r.items).catch(() => [] as T[]);
    const [projects, activities, scripts, workflows, resources] = await Promise.all([
      safe(get<{ items: Project[] }>('/projects')), safe(get<{ items: Activity[] }>('/activities')), safe(get<{ items: Script[] }>('/scripts')),
      safe(get<{ items: Workflow[] }>('/workflows')), safe(get<{ items: Resource[] }>('/resources'))]);
    return { projects, activities, scripts, workflows, resources };
  }, []);
  const f = filter.toLowerCase();
  const match = (x: { code: string; name: string }) => !f || x.code.toLowerCase().indexOf(f) >= 0 || x.name.toLowerCase().indexOf(f) >= 0;

  const groups = (pid: number | null) => {
    if (!data) return [];
    const inP = (x: { projectId: number | null }) => x.projectId === pid;
    const g: { key: string; kind: string; items: { id: number; code: string; name: string; open(): void; sub?: string }[] }[] = [
      { key: 'activity', kind: 'activity', items: data.activities.filter(inP).filter(match).map((a) => ({ id: a.id, code: a.code, name: a.name, sub: a.type, open: () => ws.open('activity', a.id, a.code, 'zap') })) },
      { key: 'script', kind: 'script', items: data.scripts.filter(inP).filter(match).map((s) => ({ id: s.id, code: s.code, name: s.name, open: () => ws.open('script', s.id, s.code, 'code') })) },
      { key: 'workflow', kind: 'workflow', items: data.workflows.filter(inP).filter(match).map((w) => ({ id: w.id, code: w.code, name: w.name, open: () => ws.open('workflow', w.id, w.code, 'workflow') })) }
    ];
    Object.keys(RES_KINDS).forEach((k) => g.push({ key: k, kind: k, items: data.resources.filter((r) => r.kind === k && r.projectId === pid).filter(match).map((r) => ({ id: r.id, code: r.code, name: r.name, open: () => ws.open('resource', r.id, r.code, RES_KINDS[k].icon) })) }));
    return g;
  };

  const renderProject = (key: string, label: string, pid: number | null, p?: Project) => {
    const isOpen = open[key] !== false && (open[key] || !!f || pid === ws.projectId);
    const gs = groups(pid);
    const total = gs.reduce((n, g) => n + g.items.length, 0);
    if (!p && !total) return null;
    return (
      <div key={key} className="tree-node">
        <div className={'tree-row project' + (p && p.id === ws.projectId ? ' current' : '')} onClick={() => toggle(key)} onDoubleClick={() => p && ws.open('project', p.id, p.code, 'folder')}>
          <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} /><Icon name="folder" size={15} className="c-yellow" />
          <span className="grow" data-no-translate>{label}</span>
          {p ? <span className={'dot ' + (p.status === 'deployed' ? 'green' : 'gray')} title={p.status} /> : null}
          {p ? <button className="row-btn" title="Open project" onClick={(e) => { e.stopPropagation(); ws.setProjectId(p.id); ws.open('project', p.id, p.code, 'folder'); }}><Icon name="edit" size={12} /></button> : null}
        </div>
        {isOpen ? gs.map((g) => {
          const info = kindInfo(g.kind);
          const gk = key + '/' + g.key;
          const gOpen = open[gk] || !!f;
          if (!g.items.length && !p) return null;
          return (
            <div key={gk} className="tree-node">
              <div className="tree-row group" onClick={() => toggle(gk)}>
                <Icon name={gOpen ? 'chevronDown' : 'chevronRight'} size={12} /><Icon name={info.icon} size={14} className={'c-' + info.color} />
                <span className="grow">{info.plural}</span><small>{g.items.length || ''}</small>
                {p ? <button className="row-btn" title={'New ' + info.label} onClick={(e) => { e.stopPropagation(); ws.setProjectId(p.id); onNew(g.kind); }}><Icon name="plus" size={12} /></button> : null}
              </div>
              {gOpen ? g.items.map((it) => (
                <div key={it.id} className={'tree-row leaf' + (ws.active === tabId(g.kind in RES_KINDS ? 'resource' : g.kind, it.id) ? ' on' : '')} onClick={it.open} title={it.name}>
                  <Icon name={info.icon} size={13} className={'c-' + info.color} /><span className="grow" data-no-translate>{it.code}</span>{it.sub ? <small>{it.sub}</small> : null}
                </div>
              )) : null}
            </div>
          );
        }) : null}
      </div>
    );
  };

  return (
    <aside className="explorer">
      <header><b>Solution Explorer</b><span className="grow" />
        <button className="x" title="New project" onClick={onNewProject}><Icon name="plus" size={14} /></button>
        <button className="x" title="Refresh" onClick={reload}><Icon name="refresh" size={14} /></button>
        <button className="x" title="Hide" onClick={onClose}><Icon name="x" size={14} /></button>
      </header>
      <div className="explorer-search"><Icon name="search" size={14} /><input placeholder="Filter by code or name" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
      <div className="tree">
        {error ? <ErrorBox error={error} /> : null}
        {!data ? <div className="dim pad">Loading…</div> : (
          <>
            <div className="tree-root"><Icon name="server" size={14} />EagleIIMS · {data.projects.length} project(s)</div>
            {data.projects.map((p) => renderProject('p' + p.id, p.code, p.id, p))}
            {renderProject('none', 'Not in a project', null)}
            {!data.projects.length ? <div className="pad"><Btn small icon="plus" onClick={onNewProject}>Create your first project</Btn></div> : null}
          </>
        )}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- dialogs
export function NewDialog({ initialKind, onClose, onCreated }: { initialKind?: string; onClose(): void; onCreated?(kind: string, id: number): void }) {
  const ws = useWs();
  const kinds = Object.keys(CATALOG_KINDS).concat(Object.keys(RES_KINDS));
  const [kind, setKind] = useState(initialKind && kinds.indexOf(initialKind) >= 0 ? initialKind : 'activity');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('common');
  const [projectId, setProjectId] = useState<number | null>(ws.projectId);
  const [handler, setHandler] = useState('common.echo');
  const { data: projects } = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const { data: handlers } = useLoad(() => get<{ items: { name: string; description: string }[] }>('/handlers').catch(() => ({ items: [] })), []);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const prefix: Record<string, string> = { activity: 'BA_', script: 'BS_', workflow: 'WF_', form: 'FRM_', page: 'PG_', dashboard: 'DSH_', report: 'RPT_', datamodel: 'DM_', api: 'API_', map: 'MAP_', spreadsheet: 'SH_', ioconfig: 'IO_', cpsconfig: 'CPS_', testsuite: 'TS_', app: 'APP_', decision: 'DT_', plugin: 'PLG_' };
  useEffect(() => { if (!code || /^[A-Z]+_$/.test(code)) setCode(prefix[kind] || ''); /* eslint-disable-next-line */ }, [kind]);
  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const base = { code: code.trim(), name: name.trim() || code.trim(), domain, projectId };
      let id: number; let tabKind = kind; let icon = kindInfo(kind).icon;
      if (kind === 'activity') {
        id = (await post<Activity>('/activities', Object.assign(base, { type: 'simple', handler, inputArgs: [], outputArgs: [] }))).id;
      } else if (kind === 'script') {
        id = (await post<Script>('/scripts', Object.assign(base, { source: compile(emptyLogic(name.trim() || code.trim())).code }))).id;
      } else if (kind === 'workflow') {
        id = (await post<Workflow>('/workflows', Object.assign(base, { definition: { nodes: [{ id: 'start', type: 'start', name: 'Start', x: 80, y: 200 }, { id: 'end', type: 'end', name: 'Finish', x: 520, y: 200 }], flows: [{ id: 'f1', from: 'start', to: 'end' }] } }))).id;
      } else {
        id = (await post<Resource>('/resources', Object.assign(base, { kind, content: defaultContent(kind, base.name) }))).id;
        tabKind = 'resource';
      }
      ws.log('success', 'Explorer', kindInfo(kind).label + ' ' + base.code + ' created');
      ws.refresh();
      ws.open(tabKind, id, base.code, icon);
      if (onCreated) onCreated(kind, id);
      onClose();
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="New" icon="plus" onClose={onClose} wide footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!code.trim()} onClick={create}>Create</Btn></>}>
      <div className="kind-grid">
        {kinds.map((k) => { const i = kindInfo(k); return <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}><Icon name={i.icon} size={22} className={'c-' + i.color} /><span>{i.label}</span></button>; })}
      </div>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); create(); }}>
        <Field label="Code" hint="Letters, digits, _ . - ; unique for its kind"><Input autoFocus value={code} onValue={setCode} /></Field>
        <Field label="Name"><Input value={name} onValue={setName} /></Field>
        <Field label="Domain"><Select value={domain} onValue={setDomain} options={[{ value: 'common', label: 'Common' }, { value: 'erp', label: 'ERP' }, { value: 'mes', label: 'MES' }, { value: 'cps', label: 'CPS' }]} /></Field>
        <Field label="Project"><Select value={projectId || ''} onValue={(v) => setProjectId(Number(v) || null)} placeholder="(none)" options={(projects ? projects.items : []).map((p) => ({ value: String(p.id), label: p.code + ' · ' + p.name }))} /></Field>
        {kind === 'activity' ? <Field label="Handler (Simple activity; change the type later in the designer)" wide><Select value={handler} onValue={setHandler} options={(handlers ? handlers.items : []).map((h) => ({ value: h.name, label: h.name + ' · ' + h.description }))} /></Field> : null}
        <button type="submit" hidden />
      </form>
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

function NewProjectDialog({ onClose }: { onClose(): void }) {
  const ws = useWs();
  return (
    <PromptDialog title="New Business Project" submitLabel="Create" onClose={onClose}
      fields={[{ name: 'code', label: 'Code', value: 'ERP_Project' }, { name: 'name', label: 'Name' }, { name: 'domain', label: 'Domain', options: [{ value: 'erp', label: 'ERP' }, { value: 'mes', label: 'MES' }, { value: 'cps', label: 'CPS' }, { value: 'common', label: 'Common' }] }, { name: 'description', label: 'Description' }]}
      onSubmit={async (v) => {
        const p = await post<Project>('/projects', { code: v.code, name: v.name || v.code, domain: v.domain, description: v.description, version: '1.0.0' });
        ws.setProjectId(p.id); ws.refresh(); ws.open('project', p.id, p.code, 'folder');
        ws.log('success', 'Projects', 'Project ' + p.code + ' created');
      }} />
  );
}

// File › Settings › Appearance: colour theme and layout of the IDE on this computer (lib/appearance.ts). Applies at once.
function Choice<T extends string | number>({ value, options, onPick, label }: { value: T; options: { id: T; label: string }[]; onPick(v: T): void; label: string }) {
  return <div className="seg" role="radiogroup" aria-label={label}>{options.map((o) => <button type="button" key={String(o.id)} role="radio" aria-checked={o.id === value} className={o.id === value ? 'on' : ''} onClick={() => onPick(o.id)}>{o.label}</button>)}</div>;
}
function AppearanceSettings() {
  const a = useAppearance();
  const set = (p: Partial<Appearance>) => setAppearance(p);
  return (
    <>
      <h4>Appearance</h4>
      <Field label="Color theme" hint="The colors of the IDE. Your page designs, charts and data keep their own colors." wide>
        <div className="theme-picks">{THEMES.map((t) => (
          <button type="button" key={t.id} className={'theme-pick' + (a.theme === t.id ? ' on' : '')} title={t.label} onClick={() => set({ theme: t.id })}>
            <span className="tp-preview" style={{ background: themeColor('#07101f', t.id, 'bg'), borderColor: themeColor('#24406b', t.id, 'line') }}>
              <i style={{ background: themeColor('#060e1c', t.id, 'bg') }} />
              <b style={{ background: themeColor('#10223d', t.id, 'bg') }}><em style={{ background: themeColor('#2f8cff', t.id, 'any') }} /><u style={{ background: themeColor('#dbe6f7', t.id, 'fg') }} /><u style={{ background: themeColor('#7d93b8', t.id, 'fg'), width: '45%' }} /></b>
            </span>
            <span className="tp-name">{t.label}</span>
          </button>
        ))}</div>
      </Field>
      <div className="form-grid">
        <Field label="Density" hint="Space around buttons, fields, lists and panels"><Choice label="Density" value={a.density} options={DENSITIES} onPick={(v) => set({ density: v })} /></Field>
        <Field label="Text size" hint="Of the whole IDE (code editors: Editor › Font size)"><Choice label="Text size" value={a.size} options={TEXT_SIZES.map((n) => ({ id: n, label: n + ' px' }))} onPick={(v) => set({ size: v })} /></Field>
        <Field label="Side panels" hint="Left rail and Solution Explorer on the left or the right; item lists and properties change sides with them"><Choice label="Side panels" value={a.side} options={SIDES} onPick={(v) => set({ side: v })} /></Field>
        <Field label="Left rail" hint="Automatic: labels on the Start Page, icons elsewhere. Hidden: open studios and pages from the menus or Ctrl+P"><Choice label="Left rail" value={a.rail} options={RAILS} onPick={(v) => set({ rail: v })} /></Field>
        <Field label="Corners" hint="Of buttons, fields, panels and dialogs"><Choice label="Corners" value={a.corners} options={CORNERS} onPick={(v) => set({ corners: v })} /></Field>
        <Field label="Tabs" hint="Of the editor tabs and the tabs inside pages"><Choice label="Tabs" value={a.tabs} options={TAB_STYLES} onPick={(v) => set({ tabs: v })} /></Field>
      </div>
      <div className="appearance-reset"><Btn small icon="restart" onClick={resetAppearance}>Default look</Btn><span className="dim small">Kept on this computer and applied at once; Save is not needed.</span></div>
    </>
  );
}

function SettingsDialog({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const s = ws.settings;
  const [host, setHost] = useState(s.server.host);
  const [port, setPort] = useState(String(s.server.apiPort));
  const [tile, setTile] = useState(s.map.tileUrl);
  const [font, setFont] = useState(String(s.editor.fontSize));
  const expertOn = useExpert();
  const { run, busy } = useRun('Settings');
  const save = () => run('Save settings', async () => {
    const serverChanged = host !== s.server.host || Number(port) !== s.server.apiPort;
    await ws.setSettings({ server: { host, apiPort: Number(port) || 46101 }, map: Object.assign({}, s.map, { tileUrl: tile }), editor: Object.assign({}, s.editor, { fontSize: Math.max(10, Math.min(24, Number(font) || 13)) }) });
    onClose();
    if (serverChanged) ws.logout();
  }, 'Settings saved');
  return (
    <Modal title="Settings" icon="gear" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={!!busy} onClick={save}>Save</Btn></>}>
      <AppearanceSettings />
      <h4>Language</h4>
      <Field label="Interface language" hint="English or Chinese. Applies at once to the whole IDE; your designs, data and code are not changed."><LanguageSwitch /></Field>
      <h4>Eagle Engine</h4>
      <div className="form-grid">
        <Field label="Address"><Input value={host} onValue={setHost} /></Field>
        <Field label="API port" hint="Changing the server signs you out"><Input value={port} onValue={setPort} /></Field>
      </div>
      <h4>Geospatial</h4>
      <Field label="Tile server URL (optional, LAN only)" hint="Example: http://tiles.plant.local/{z}/{x}/{y}.png. Empty uses the built-in offline world map." wide><Input value={tile} onValue={setTile} /></Field>
      <h4>Editor</h4>
      <div className="form-grid">
        <Field label="Font size"><Input type="number" value={font} onValue={setFont} /></Field>
        <Field label="Expert mode" hint="Shows the JavaScript behind the blocks, hand-written scripts and JavaScript blocks. Off: everything is built without code."><label className="check"><input type="checkbox" checked={expertOn} onChange={(e) => setExpert(e.target.checked)} /> Show JavaScript (expert)</label></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- output panel + status bar
function OutputPanel({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const [tab, setTab] = useState('output');
  const [execs, setExecs] = useState<any[]>([]);
  useEffect(() => ws.on('execution', (e: any) => setExecs((l) => [e].concat(l.filter((x) => x.id !== e.id)).slice(0, 100))), [ws]);
  const problems = useMemo(() => ws.logs.filter((l) => l.level === 'error' || l.level === 'warn'), [ws.logs]);
  const boxRef = React.useRef<HTMLDivElement>(null);
  useEffect(() => { if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight; }, [ws.logs.length, tab]);
  return (
    <section className="output">
      <div className="tabs">
        <button className={tab === 'output' ? 'on' : ''} onClick={() => setTab('output')}>Output</button>
        <button className={tab === 'problems' ? 'on' : ''} onClick={() => setTab('problems')}>Problems {problems.length ? <span className="count">{problems.length}</span> : null}</button>
        <button className={tab === 'exec' ? 'on' : ''} onClick={() => setTab('exec')}>Live Executions</button>
        <span className="grow" />
        <button className="x" title="Clear" onClick={() => { ws.clearLogs(); setExecs([]); }}><Icon name="broom" size={14} /></button>
        <button className="x" title="Hide" onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      <div className="output-body" ref={boxRef}>
        {tab === 'exec' ? (
          execs.length ? execs.map((e) => (
            <div key={e.id} className="log-line clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}>
              <span className="ts">{fmtTime(e.finishedAt || e.startedAt || e.queuedAt)}</span><span className={'lv ' + (e.status === 'failed' ? 'error' : e.status === 'completed' ? 'success' : 'info')}>{e.status}</span>
              <span>#{e.id} {e.type} {e.targetCode} · {e.username}{e.error ? ' · ' + e.error : ''}</span>
            </div>
          )) : <div className="dim">Executions started on Eagle Engine appear here as they run.</div>
        ) : (tab === 'problems' ? problems : ws.logs).map((l) => (
          <div key={l.id} className="log-line"><span className="ts">[{new Date(l.ts).toLocaleTimeString()}]</span><span className={'lv ' + l.level}>{l.source}</span><span className="msg">{l.text}</span></div>
        ))}
        {tab !== 'exec' && !(tab === 'problems' ? problems : ws.logs).length ? <div className="dim">{tab === 'problems' ? 'No problems.' : 'Build, validation, run and deployment messages appear here.'}</div> : null}
      </div>
    </section>
  );
}

function StatusBar({ active }: { active?: Tab }) {
  const ws = useWs();
  const { data: health } = useLoad(() => bridge.api('GET', '/api/health').then((r) => r.body), []);
  const { data: projects } = useLoad(() => get<{ items: Project[] }>('/projects').catch(() => ({ items: [] as Project[] })), []);
  const proj = projects && projects.items.find((p) => p.id === ws.projectId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  void now;
  // Build state: the latest progress line of a running exe / web / server build.
  const [build, setBuild] = useState<{ code: string; text: string; at: number } | null>(null);
  useEffect(() => bridge.onAppProgress((p) => setBuild({ code: p.code, text: p.text, at: Date.now() })), []);
  const building = build && Date.now() - build.at < 120000;
  return (
    <footer className="statusbar">
      {building ? <span className="building" title={build!.text}><Icon name="rocket" size={14} />Build {build!.code}: {build!.text}</span> : <span className="ok"><Icon name="check" size={14} />Ready</span>}
      <span>Project: {proj ? proj.code : '(none)'}</span>
      {ws.workspace ? <span className="ws-name" title="Workspace"><Icon name="layers" size={13} />{ws.workspace}</span> : null}
      {active && active.kind !== 'dashboard' ? <span>{active.title}</span> : null}
      {Object.keys(ws.status).filter((k) => ws.status[k]).map((k) => <span key={k}>{k}: {ws.status[k]}</span>)}
      <span className="grow" />
      <span className="dim">Node.js 12 · MySQL 5.6 · Python 3.7</span>
      <span className={health && health.database && health.database.ok ? 'ok' : 'bad'}><Icon name="db" size={14} />DB: BizDB</span>
      <span className={health ? 'ok' : 'bad'} title={ws.settings.server.host + ':' + ws.settings.server.apiPort}><Icon name="api" size={14} />API: {health ? 'Connected' : 'Unavailable'}</span>
      <span className={ws.ws === 'open' ? 'ok' : 'bad'}><Icon name="server" size={14} />Eagle Engine: {ws.ws === 'open' ? 'Online' : ws.ws === 'connecting' ? 'Connecting' : 'Offline'}</span>
      <span><Icon name="user" size={14} />{ws.user.username}</span>
    </footer>
  );
}

