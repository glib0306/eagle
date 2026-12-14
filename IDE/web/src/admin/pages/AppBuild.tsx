// Build › Applications: the released editions of an application (Windows exe, web folder, Android APK) for the server address of
// a site, with the version of the package it came from, optionally published on Eagle Engine for installing on the
// local network (http://<server>/get/).
import { useEffect, useState } from 'react';
import { bridge, BuildInfo, BuildResult, del, Download, errorText, get } from '../api';
import { Icon } from '@shared/icons';
import { iconsFrom } from '@shared/app-icons';
import { useSession } from '../store';
import { onBuildEditions, takeBuildEditions } from '../../pages';
import { Badge, Btn, Empty, ErrorBox, fmtBytes, fmtTime, Loading, Panel, Select, Toggle, useLoad } from '@shared/ui';

export interface AppRes { id: number; code: string; name: string; projectCode: string | null; domain: string; version: number; updatedAt: string; packageId: number | null }

const EDITIONS: { id: string; icon: string; label: string }[] = [
  { id: 'windows', icon: 'desktop', label: 'Windows exe (Windows 7 SP1 x64 or later)' },
  { id: 'web', icon: 'globe', label: 'Web folder (for any web server or shared folder)' },
  { id: 'android', icon: 'phone', label: 'Android APK (Android 5.0 or later, built offline)' }
];
const editionIcon = (e: string) => (e === 'windows' ? 'desktop' : e === 'android' ? 'phone' : 'globe');

export default function AppBuild({ apps, initial }: { apps: AppRes[]; initial?: string }) {
  const s = useSession();
  const [code, setCode] = useState(initial || '');
  useEffect(() => { if (initial) setCode(initial); }, [initial]);
  const a = apps.find((x) => x.code === code) || null;
  useEffect(() => { if (!code && apps.length) setCode((apps.find((x) => x.packageId) || apps[0]).code); }, [apps, code]);
  const canPublish = s.can('packages.deploy');
  const downloads = useLoad(() => get<{ items: Download[] }>('/app-downloads').then((r) => r.items).catch(() => [] as Download[]), []);
  if (!apps.length) return <Panel title="Applications" icon="rocket"><Empty icon="desktop">No applications yet. Design one in Develop › Applications, then build it here.</Empty></Panel>;
  return (
    <>
      <Panel title="Build an application" icon="rocket" actions={<Select value={code} onValue={setCode} options={apps.map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} />}>
        {a ? <BuildForm key={a.code} a={a} canPublish={canPublish} onPublished={downloads.reload} /> : null}
      </Panel>
      <Downloads items={downloads.data} canManage={canPublish} onChanged={downloads.reload} />
    </>
  );
}

function BuildForm({ a, canPublish, onPublished }: { a: AppRes; canPublish: boolean; onPublished(): void }) {
  const s = useSession();
  const [info, setInfo] = useState<BuildInfo | null>(null);
  const [server, setServer] = useState('');
  const [targets, setTargets] = useState<string[]>(() => takeBuildEditions() || ['windows', 'web']);
  useEffect(() => onBuildEditions((e) => { takeBuildEditions(); setTargets(e); }), []);
  const [locked, setLocked] = useState(true);
  const [publish, setPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<BuildResult[]>([]);
  // The definition users get (title, branding) and the version of the package it came from.
  const def = useLoad(() => get<{ content: any }>('/resources/' + a.id).then((r) => r.content || {}), [a.id]);
  const pkg = useLoad(() => (a.packageId ? get<{ name: string; version: string; status: string }>('/packages/' + a.packageId) : Promise.resolve(null)), [a.packageId]);
  const [manualVersion, setManualVersion] = useState('1.0.' + a.version);
  const version = pkg.data ? pkg.data.version : manualVersion;
  const loadInfo = () => bridge.appBuildInfo(a.code).then((i) => { setInfo(i); setServer((x) => x || i.server); }).catch((e) => setErr(errorText(e)));
  useEffect(() => { loadInfo(); }, [a.code]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => bridge.onAppProgress((p) => { if (p.code === a.code) setProgress(p.text); }), [a.code]);
  const c = def.data || {};
  const loopback = /\/\/(127\.|localhost)/.test(server);
  const problems: string[] = [];
  if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(server)) problems.push('The server address must look like http://192.168.0.10:46101');
  if (!/^\d+(\.\d+){0,3}$/.test(version)) problems.push('The version must look like 1.0.0');
  if (!targets.length) problems.push('Choose at least one edition');
  if (publish && targets.indexOf('windows') < 0) problems.push('Publishing offers the Windows edition: include it');
  if (targets.indexOf('android') >= 0 && info && info.editions.indexOf('android') < 0) problems.push('The Android toolchain is not installed with this IDE');
  if (targets.indexOf('android') >= 0 && loopback) problems.push('Phones and tablets cannot reach 127.0.0.1: the Android edition needs the server\'s network address');
  if (publish && loopback) problems.push('Published editions must connect to the server\'s network address, not 127.0.0.1');
  const toggle = (t: string, on: boolean) => setTargets(on ? targets.concat([t]).filter((x, i, l) => l.indexOf(x) === i) : targets.filter((x) => x !== t));
  const build = async () => {
    setBusy(true); setErr(null); setResults([]);
    try {
      const icons = await iconsFrom(c.branding && c.branding.logo);
      const r = await bridge.appBuild({ code: a.code, title: c.title || a.name || a.code, version, server: server.replace(/\/+$/, ''), color: c.branding && c.branding.color, company: c.branding && c.branding.company, locked, targets, icons, publish: publish && canPublish });
      setResults(r.results);
      s.toast(a.code + ' ' + version + ' built: ' + r.results.map((x) => x.edition + (x.published ? ' (published)' : '')).join(', '), 'success');
      if (r.results.some((x) => x.published)) onPublished();
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); setProgress(''); }
  };
  if (def.error) return <ErrorBox error={def.error} />;
  if (!def.data || pkg.loading) return <Loading />;
  return (
    <div className="col">
      {err ? <ErrorBox error={err} /> : null}
      <div className="form-grid">
        <label className="field"><span>Application</span><input readOnly value={(c.title || a.name) + ' (' + a.domain.toUpperCase() + ')'} /></label>
        <label className="field"><span>Version</span>
          {pkg.data ? <input readOnly value={version} /> : <input value={manualVersion} onChange={(e) => setManualVersion(e.target.value)} />}
          <small>{pkg.data ? 'From package ' + pkg.data.name + ' (' + pkg.data.status + ')' : 'Not from a package: give the version users see'}</small></label>
        <label className="field wide"><span>Eagle Engine address</span>
          <input value={server} onChange={(e) => setServer(e.target.value)} list="ide-app-servers" /><datalist id="ide-app-servers">{(info ? info.servers : []).map((x) => <option key={x} value={x} />)}</datalist>
          <small>{loopback ? 'Only this computer reaches 127.0.0.1: other PCs need the server\'s network address' : 'The address the installed application connects to'}</small></label>
        <div className="field wide"><span>Editions</span><div className="row gap-l wrap">
          {EDITIONS.filter((e) => !info || info.editions.indexOf(e.id) >= 0).map((e) => <label key={e.id} className="row gap"><input type="checkbox" checked={targets.indexOf(e.id) >= 0} onChange={(x) => toggle(e.id, x.target.checked)} /><Icon name={e.icon} size={14} /> {e.label}</label>)}
        </div></div>
        <div className="field"><span>Server address fixed</span><div className="row gap"><Toggle value={locked} onValue={setLocked} /><small className="dim">users cannot change it</small></div></div>
        <div className="field"><span>Publish on Eagle Engine</span><div className="row gap"><Toggle value={publish} disabled={!canPublish} onValue={setPublish} /><small className="dim">{canPublish ? 'The Windows edition, for download on the local network' : 'Needs packages.deploy'}</small></div></div>
        <label className="field wide"><span>Output folder</span><div className="row gap"><input className="grow" readOnly value={info ? info.outDir : ''} /><Btn icon="folderOpen" onClick={() => bridge.appChooseDir().then((r) => { if (r.chosen && info) setInfo(Object.assign({}, info, { outDir: r.path as string })); })}>Choose…</Btn></div></label>
      </div>
      {problems.map((p) => <div key={p} className="c-yellow">{p}</div>)}
      <div className="row gap mt">
        <Btn kind="primary" icon="rocket" busy={busy} disabled={busy || problems.length > 0} onClick={build}>Build{publish ? ' and publish' : ''}</Btn>
        {busy && progress ? <span className="dim">{progress}…</span> : null}
      </div>
      {results.length ? (
        <table className="grid-table mt"><tbody>{results.map((r) => (
          <tr key={r.edition}><td><Icon name={editionIcon(r.edition)} size={14} /> {r.edition}</td><td className="mono">{r.exe || r.apk || r.path}</td>
            <td className="dim">{r.bytes ? fmtBytes(r.bytes) : ''}{r.branded ? ' · branded' : ''}</td>
            <td>{r.published ? <Badge status="ok">published</Badge> : null}</td>
            <td><Btn small icon="folderOpen" onClick={() => bridge.appShowBuild(r.exe || r.apk || r.path)}>Show</Btn></td></tr>))}</tbody></table>
      ) : null}
    </div>
  );
}

function Downloads({ items, canManage, onChanged }: { items: Download[] | null; canManage: boolean; onChanged(): void }) {
  const s = useSession();
  const [lan, setLan] = useState('');
  useEffect(() => { bridge.getSettings().then((x) => setLan('http://' + (/^(127\.|localhost$)/.test(x.server.host) ? x.lan || x.server.host : x.server.host) + ':' + ((Number(x.server.apiPort) || 46101) - 1) + '/get/')).catch(() => undefined); }, []);
  const remove = (d: Download) => del('/app-downloads/' + encodeURIComponent(d.code) + '/' + d.edition).then(() => { s.toast(d.title + ' (' + d.edition + ') removed', 'success'); onChanged(); }).catch((e) => s.toast(errorText(e), 'error'));
  return (
    <Panel title="Downloads on the local network" icon="download" actions={lan ? <span className="mono small">{lan}</span> : null}>
      {items && items.length ? (
        <table className="grid-table"><thead><tr><th>Application</th><th>Edition</th><th>Version</th><th>Size</th><th>Published</th><th>By</th><th>SHA-256</th><th /></tr></thead>
          <tbody>{items.map((d) => (
            <tr key={d.code + d.edition}><td><b>{d.title}</b> <span className="mono dim">{d.code}</span></td>
              <td><Icon name="desktop" size={13} /> {d.edition}{d.unsupported ? <> <Badge status="warning">not offered</Badge></> : null}</td><td>{d.version}</td><td>{fmtBytes(d.bytes)}</td>
              <td>{fmtTime(d.publishedAt)}</td><td>{d.publishedBy}</td><td className="mono small" title={d.sha256}>{d.sha256.slice(0, 12)}…</td>
              <td><Btn small icon="trash" disabled={!canManage} onClick={() => remove(d)}>Remove</Btn></td></tr>))}</tbody></table>
      ) : <Empty icon="download">Nothing is published. Build an application with "Publish on Eagle Engine" and users on this network install it from the address above.</Empty>}
    </Panel>
  );
}
