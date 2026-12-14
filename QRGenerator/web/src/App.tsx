// QR Generator shell: title bar, navigation (issue a license, issued licenses), status bar (signing key, this computer's
// machine ID, signing key).
import { useEffect, useState } from 'react';
import { AppInfo, bridge, errorText } from './api';
import { Icon, EagleLogo } from '@shared/icons';
import { ErrorBox } from '@shared/ui';
import { PageId, SessionProvider, useSession } from './store';
import IssuePage from './pages/Issue';
import HistoryPage from './pages/History';

const NAV: { id: PageId; label: string; icon: string; title: string }[] = [
  { id: 'issue', label: 'Issue License', icon: 'qr', title: 'Issue a license QR code' },
  { id: 'history', label: 'Issued Licenses', icon: 'history', title: 'Issued licenses' }
];

export default function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    bridge.info().then(setInfo).catch((e) => setErr(errorText(e)));
  }, []);
  if (!bridge) return <div className="login"><ErrorBox error="QR Generator must run inside its desktop application." /></div>;
  if (err) return <div className="login"><ErrorBox error={err} /></div>;
  if (!info) return <div className="login"><span className="spin big" /></div>;
  return <SessionProvider info={info}><Shell /></SessionProvider>;
}

function Shell() {
  const s = useSession();
  const current = NAV.find((n) => n.id === s.page) || NAV[0];
  return (
    <div className="app">
      <header className="title-bar">
        <EagleLogo size={40} />
        <span className="tb-product">Eagle IIMS 2.0</span><span className="tb-sep" /><span className="tb-app">QR Generator</span><span className="tb-sep" /><span className="tb-page">{current.title}</span>
        <span className="grow" />
        <div className="win-buttons">
          <button onClick={() => bridge.window('minimize')} title="Minimize"><Icon name="minimize" size={16} /></button>
          <button onClick={() => bridge.window('maximize')} title="Maximize"><Icon name="maximize" size={16} /></button>
          <button className="close" onClick={() => bridge.window('close')} title="Close"><Icon name="x" size={16} /></button>
        </div>
      </header>
      <div className="body">
        <nav className="side-nav">
          {NAV.map((n) => (
            <button key={n.id} data-page={n.id} className={s.page === n.id ? 'on' : ''} onClick={() => s.go(n.id)}><Icon name={n.icon} size={22} /><span>{n.label}</span></button>
          ))}
          <span className="grow" />
          <div className="side-art"><EagleLogo size={70} /></div>
        </nav>
        <main className="content">
          {s.page === 'history' ? <HistoryPage /> : <IssuePage />}
        </main>
      </div>
      <footer className="status-bar">
        <span><Icon name="cpu" size={20} />This computer: <b className="mono">{s.info.machineId || 'unknown'}</b></span>
        <i />
        <span><Icon name="shield" size={20} />Signing key {s.info.fingerprint.slice(0, 19)}</span>
      </footer>
      <div className="toasts">{s.toasts.map((t) => <div key={t.id} className={'toast ' + t.kind}><Icon name={t.kind === 'success' ? 'checkCircle' : t.kind === 'error' ? 'alert' : 'info'} size={16} />{t.text}</div>)}</div>
    </div>
  );
}
