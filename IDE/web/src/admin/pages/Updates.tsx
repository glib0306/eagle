// Updates: the local (offline) update repository of Eagle Engine. Package updates are verified and installed
// one by one so progress is real; Eagle Engine runtime updates are verified here and installed with its installer.
import React, { useState } from 'react';
import { bridge, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession, useTopic } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtBytes, fmtTime, FormDialog, InfoRows, Kpis, label, Loading, Modal, NoAccess, PageHead, Panel, SideMenu, useAction, useLoad } from '@shared/ui';

interface UpdateItem { type: 'package' | 'system'; file: string; sizeBytes: number; modifiedAt: string; name?: string; version?: string | null; description?: string; domain?: string | null; currentVersion?: string | null; status: string; checksumOk?: boolean | null; errors?: string[]; registered?: boolean }
interface UpdateList { serverVersion: string; installedPackages: number; lastCheck: string | null; items: UpdateItem[]; available: number; info: { mode: string; repository: string; autoUpdate: boolean; verification: string } }
interface HistRow { id: number; ts: string; action: string; fromVersion: string | null; toVersion: string | null; username: string | null; name: string; details: any }
interface Step { file: string; name: string; state: 'wait' | 'run' | 'ok' | 'fail' | 'skip'; text?: string }

const MENU = [
  { id: 'overview', label: 'Update Overview', icon: 'grid' },
  { id: 'system', label: 'System Updates', icon: 'desktop' },
  { id: 'packages', label: 'Package Updates', icon: 'cube' },
  { id: 'apps', label: 'Business App Updates', icon: 'layers' },
  { id: 'history', label: 'Update History', icon: 'history' },
  { id: 'settings', label: 'Update Settings', icon: 'gear' },
  { id: 'offline', label: 'Offline Update', icon: 'usb' },
  { id: 'repository', label: 'Update Repository', icon: 'db' }
];
const installable = (x: UpdateItem) => x.type === 'package' && (x.status === 'update' || x.status === 'new');

export default function Updates() {
  const s = useSession();
  const { run, busy } = useAction();
  const [sec, setSec] = useState('overview');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [phase, setPhase] = useState<'idle' | 'verify' | 'install' | 'done'>('idle');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const list = useLoad(() => get<UpdateList>('/updates').then((r) => { setSel(new Set(r.items.filter(installable).map((x) => x.file))); return r; }), []);
  const hist = useLoad(() => get<{ items: HistRow[] }>('/updates/history').then((r) => r.items), []);
  useTopic('audit', (a) => { if (a && /^(update|package)\./.test(String(a.action || '')) && phase !== 'install') hist.reload(); }, [phase]);
  if (!s.can('packages.view')) return <div className="page"><NoAccess perm="packages.view" /></div>;

  const d = list.data;
  const items = d ? d.items : [];
  const canInstall = s.can('updates.manage') && s.can('packages.deploy');
  const canUpload = s.can('updates.manage');
  const chosen = items.filter((x) => installable(x) && sel.has(x.file));
  const done = steps ? steps.filter((x) => x.state === 'ok' || x.state === 'fail' || x.state === 'skip').length : 0;
  const pct = steps && steps.length ? Math.round((done / steps.length) * 100) : 0;
  const invalid = items.filter((x) => x.status === 'invalid').length;
  const status = !d ? '-' : invalid ? 'Check Files' : d.available ? 'Available' : 'Up to Date';

  const check = () => { setSteps(null); setPhase('idle'); return run('Check for updates', () => list.reload().then(() => hist.reload()), 'Repository checked'); };
  const install = async () => {
    if (!chosen.length) { s.toast('Choose the updates to install', 'info'); return; }
    const st: Step[] = chosen.map((x) => ({ file: x.file, name: (x.name || x.file) + ' ' + (x.version || ''), state: 'wait' }));
    setSteps(st.slice()); setPhase('verify');
    await list.reload(); // re-read and re-verify checksums before installing
    setPhase('install');
    for (let i = 0; i < st.length; i++) {
      st[i] = Object.assign({}, st[i], { state: 'run' }); setSteps(st.slice());
      try {
        const r = await post<{ results: { ok: boolean; error?: string; skipped?: string; details?: any }[] }>('/updates/install', { files: [st[i].file] });
        const x = r.results[0];
        st[i] = Object.assign({}, st[i], x.ok ? { state: x.skipped ? 'skip' : 'ok', text: x.skipped || 'installed' } : { state: 'fail', text: x.error + (Array.isArray(x.details) ? ': ' + x.details.slice(0, 3).join('; ') : '') });
      } catch (e: any) { st[i] = Object.assign({}, st[i], { state: 'fail', text: e.message }); }
      setSteps(st.slice());
    }
    setPhase('done');
    const failed = st.filter((x) => x.state === 'fail').length;
    s.toast(failed ? failed + ' update(s) failed; see Update Progress' : 'Updates installed', failed ? 'error' : 'success');
    list.reload(); hist.reload();
  };
  const upload = () => run('Import update', async () => {
    const f = await bridge.openFile({ filters: [{ name: 'Eagle package', extensions: ['epkg', 'json'] }] });
    if (!f.opened) return null;
    return post('/updates/upload', { fileName: f.name, content: f.content });
  }, undefined).then((r) => { if (r) { s.toast('Update added to the repository', 'success'); list.reload(); } });
  const notes = (x: UpdateItem) => setDlg(
    <Modal title={(x.name || x.file) + (x.version ? ' ' + x.version : '')} icon="file" onClose={() => setDlg(null)} footer={<Btn onClick={() => setDlg(null)}>Close</Btn>}>
      <InfoRows rows={[
        ['File', <span className="mono">{x.file}</span>], ['Type', label(x.type)], ['Domain', x.domain ? x.domain.toUpperCase() : '-'],
        ['Installed version', x.currentVersion || 'Not installed'], ['New version', x.version || '-'], ['Size', fmtBytes(x.sizeBytes)],
        ['Checksum', x.checksumOk === true ? 'Verified' : x.checksumOk === false ? 'Does not match' : 'No checksum file'], ['Status', <Badge status={x.status} />]
      ]} />
      {x.description ? <div className="confirm-text mt">{x.description}</div> : null}
      {x.errors && x.errors.length ? <ErrorBox error={x.errors.join(' · ')} /> : null}
      {x.type === 'system' ? <div className="note-box mt"><Icon name="info" size={16} /> Eagle Engine runtime updates are installed by running the Eagle Engine installer on the server; the update stops and restarts the server safely.</div> : null}
    </Modal>);

  const table = (rows: UpdateItem[], selectable: boolean) => rows.length === 0 ? <Empty icon="checkCircle">No files of this kind in the update repository.</Empty> : (
    <table className="table compact">
      <thead><tr>{selectable ? <th style={{ width: 34 }}><input type="checkbox" checked={rows.filter(installable).length > 0 && rows.filter(installable).every((x) => sel.has(x.file))} onChange={(e) => setSel(new Set(e.target.checked ? rows.filter(installable).map((x) => x.file) : []))} /></th> : null}
        <th>Type</th><th>Item</th><th>Current Version</th><th /><th>New Version</th><th className="num">Size</th><th>Status</th><th>Release Notes</th></tr></thead>
      <tbody>{rows.map((x) => (
        <tr key={x.file}>
          {selectable ? <td><input type="checkbox" disabled={!installable(x)} checked={installable(x) && sel.has(x.file)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(x.file); else n.delete(x.file); setSel(n); }} /></td> : null}
          <td><Badge status={x.type === 'system' ? 'info' : 'ok'}>{x.type === 'system' ? 'System' : 'Package'}</Badge></td>
          <td>{x.name || x.file}</td><td>{x.currentVersion ? 'v' + x.currentVersion : '-'}</td><td className="dim">→</td><td>{x.version ? 'v' + x.version : '-'}</td>
          <td className="num">{fmtBytes(x.sizeBytes)}</td><td><Badge status={x.status} /></td>
          <td><Btn small icon="file" title="Release notes and verification" onClick={() => notes(x)} /></td>
        </tr>
      ))}</tbody>
    </table>
  );

  const progress = (
    <Panel title="Update Progress" icon="gear">
      <div className="row gap-l">
        <div style={{ position: 'relative', width: 130, height: 130, flex: 'none' }}>
          <svg width={130} height={130} viewBox="0 0 130 130"><circle cx={65} cy={65} r={54} fill="none" stroke="#22324d" strokeWidth={11} /><circle cx={65} cy={65} r={54} fill="none" stroke="#1e8bff" strokeWidth={11} strokeLinecap="round" strokeDasharray={2 * Math.PI * 54} strokeDashoffset={2 * Math.PI * 54 * (1 - pct / 100)} transform="rotate(-90 65 65)" /></svg>
          <b style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26 }}>{pct}%</b>
        </div>
        <div className="grow">
          <div className="progress-ring-steps">
            {[['Read Repository', phase !== 'idle' || !!d], ['Verify Packages', phase === 'install' || phase === 'done'], ['Install Updates', phase === 'done'], ['Reload Business Applications', phase === 'done' && !!steps && steps.some((x) => x.state === 'ok')]].map(([t, ok], i) => (
              <div key={i}><span className={'s' + (ok ? ' done' : (i === 1 && phase === 'verify') || (i === 2 && phase === 'install') ? ' run' : '')} />{t}</div>
            ))}
          </div>
          <div className="row gap mt"><span className="dim grow">{phase === 'idle' ? (chosen.length ? chosen.length + ' update(s) selected' : 'No updates selected') : phase === 'done' ? 'Finished' : 'Working…'}</span>
            <Btn kind="primary" icon="download" disabled={!canInstall || !chosen.length || phase === 'verify' || phase === 'install'} busy={phase === 'verify' || phase === 'install'} onClick={install}>Install Updates</Btn></div>
        </div>
      </div>
      {steps ? <div className="stat-list mt">{steps.map((x) => <div key={x.file}><Icon name={x.state === 'ok' ? 'checkCircle' : x.state === 'fail' ? 'alert' : x.state === 'run' ? 'refresh' : 'clock'} size={16} className={x.state === 'ok' ? 'c-green' : x.state === 'fail' ? 'c-red' : 'dim'} /><span className="grow">{x.name}</span><span className={x.state === 'fail' ? 'c-red small' : 'dim small'}>{x.text || (x.state === 'run' ? 'installing…' : 'waiting')}</span></div>)}</div> : null}
      {!canInstall ? <div className="dim small mt">Installing needs the updates.manage and packages.deploy permissions.</div> : null}
    </Panel>
  );
  const info = d ? (
    <Panel title="Update Information" icon="info">
      <InfoRows rows={[['Update Mode', d.info.mode], ['Repository', <span className="mono small">{d.info.repository}</span>], ['Auto Update', d.info.autoUpdate ? 'Enabled' : 'Disabled (updates are installed by an administrator)'], ['Update Window', 'Not configured (install when production allows)'], ['Verification', d.info.verification]]} />
    </Panel>
  ) : null;
  const histTable = (rows: HistRow[]) => rows.length === 0 ? <Empty icon="history">No package installs recorded yet.</Empty> : (
    <table className="table compact"><thead><tr><th>Time</th><th>Type</th><th>Item</th><th>Action</th><th>Version</th><th>By</th></tr></thead>
      <tbody>{rows.map((x) => <tr key={x.id}><td>{fmtTime(x.ts)}</td><td><Badge status="ok">Package</Badge></td><td>{x.name}</td><td>{label(x.action)}</td><td>{x.fromVersion ? 'v' + x.fromVersion + ' → ' : ''}{x.toVersion ? 'v' + x.toVersion : '-'}</td><td>{x.username || 'system'}</td></tr>)}</tbody></table>
  );
  const source = (
    <Panel title="Update Source" icon="db">
      <div className="tiles" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <button className="tile t-green" onClick={check}><Icon name="server" size={30} />Local Repository<span className="dim small">(Recommended)</span></button>
        <button className="tile" disabled={!canUpload} onClick={upload}><Icon name="folder" size={30} />Import from File<span className="dim small">(.epkg, .json)</span></button>
      </div>
    </Panel>
  );

  let body: React.ReactNode;
  if (!d) body = list.error ? <ErrorBox error={list.error} /> : <Loading />;
  else if (sec === 'overview') body = (
    <div className="col">
      <Panel title={'Available Updates (' + d.available + ')'} icon="download">{table(items.filter((x) => x.status !== 'installed' && x.status !== 'older'), true)}</Panel>
      <div className="grid2">{progress}{info}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: 14 }}>
        <Panel title="Recent Update History" icon="history" actions={<button className="link" onClick={() => setSec('history')}>View All ›</button>}>{!hist.data ? <Loading /> : histTable(hist.data.slice(0, 4))}</Panel>
        {source}
      </div>
    </div>
  );
  else if (sec === 'system') body = <Panel title="System Updates" icon="desktop">{table(items.filter((x) => x.type === 'system'), false)}<div className="note-box mt"><Icon name="info" size={16} /> Put Eagle Engine runtime files (EagleEngine-x.y.z.zip/.exe with a .sha256 file) into the repository; they are verified here and installed with the Eagle Engine installer.</div></Panel>;
  else if (sec === 'packages') body = <div className="col"><Panel title="Package Updates" icon="cube">{table(items.filter((x) => x.type === 'package'), true)}</Panel>{progress}</div>;
  else if (sec === 'apps') body = <div className="col"><Panel title="Business App Updates" icon="layers">{table(items.filter((x) => x.type === 'package' && !!x.domain), true)}</Panel>{progress}</div>;
  else if (sec === 'history') body = <Panel title="Update History" icon="history" actions={<Btn small icon="refresh" onClick={hist.reload}>Refresh</Btn>}>{hist.error ? <ErrorBox error={hist.error} /> : !hist.data ? <Loading /> : histTable(hist.data)}</Panel>;
  else if (sec === 'settings') body = (
    <div className="col">{info}
      <Panel title="Repository Folder" icon="folder" actions={<Btn small kind="primary" icon="edit" disabled={!s.can('settings.manage')} onClick={() => setDlg(<FormDialog title="Update Repository" icon="folder" onClose={() => setDlg(null)} initial={{ dir: '' }}
        fields={[{ key: 'dir', label: 'Repository folder', required: true, hint: 'Absolute path, or relative to the Eagle Engine folder. Takes effect after Eagle Engine restarts.' }]}
        onSubmit={async (v) => { const c = await get<any>('/settings'); const r = await put<any>('/settings', { paths: Object.assign({}, c.config.paths, { updates: String(v.dir).trim() }) }); s.toast(r.restartRequired ? 'Saved; restart Eagle Engine to use the new folder' : 'Saved', 'success'); }} />)}>Change Folder</Btn>}>
        <InfoRows rows={[['Current folder', <span className="mono small">{d.info.repository}</span>], ['Accepted files', 'Business packages (.epkg, .json) and Eagle Engine runtime files with .sha256']]} />
      </Panel>
    </div>
  );
  else if (sec === 'offline') body = (
    <div className="col">{source}
      <Panel title="Offline Update Steps" icon="usb"><div className="stat-list">
        <div><b className="count">1</b>Copy the update files from removable media, or use Import from File</div>
        <div><b className="count">2</b>Check for Updates: every package is validated and its checksum verified</div>
        <div><b className="count">3</b>Select the updates and Install; each install is recorded in the audit history</div>
        <div><b className="count">4</b>If an update misbehaves, roll back on the Packages page</div>
      </div></Panel>
    </div>
  );
  else body = <Panel title={'Update Repository (' + items.length + ' files)'} icon="db" actions={<Btn small icon="refresh" onClick={check}>Rescan</Btn>}>{table(items, false)}</Panel>;

  return (
    <div className="page">
      <PageHead icon="refresh" title="Updates" subtitle="System, Packages and Business Application Update Management">
        <Btn kind="primary" icon="search" busy={busy === 'Check for updates'} onClick={check}>Check for Updates</Btn>
        <Btn icon="download" disabled={!canInstall || !chosen.length} onClick={() => { setSec('packages'); install(); }}>Install</Btn>
        <Btn icon="history" onClick={() => setSec('history')}>History</Btn>
        <Btn icon="gear" onClick={() => setSec('settings')}>Settings</Btn>
      </PageHead>
      <Kpis items={[
        { icon: 'desktop', label: 'System Version', value: d ? 'v' + d.serverVersion : '-', color: 'green' },
        { icon: 'cube', label: 'Installed Packages', value: d ? d.installedPackages : '-', color: 'blue', onClick: () => s.go('packages') },
        { icon: 'download', label: 'Available Updates', value: d ? d.available : '-', color: 'purple' },
        { icon: 'calendar', label: 'Last Check', value: d && d.lastCheck ? <span style={{ fontSize: 21 }}>{fmtTime(d.lastCheck).slice(0, 16)}</span> : '-', color: 'yellow' },
        { icon: 'checkCircle', label: 'Update Status', value: status, color: status === 'Up to Date' ? 'cyan' : status === 'Check Files' ? 'red' : 'yellow' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr)' }}>
        <SideMenu title="Update Management" icon="gear" items={MENU} value={sec} onChange={setSec} />
        <div className="col scroll">{body}</div>
      </div>
      {dlg}
    </div>
  );
}
