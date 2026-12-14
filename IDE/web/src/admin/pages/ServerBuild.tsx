// Build › Server: a branded Eagle Engine for a customer's solution. The IDE's own Eagle Engine without any data,
// named after the solution, that installs the chosen packages on its first start (and upgrades them when a newer build
// is copied over it). The first administrator is created on that computer as usual.
import { useEffect, useMemo, useState } from 'react';
import { bridge, errorText, Pkg } from '../api';
import { Icon } from '@shared/icons';
import { iconsFrom } from '@shared/app-icons';
import { useSession } from '../store';
import { Badge, Btn, ErrorBox, Modal } from '@shared/ui';

export default function ServerBuildDialog({ packages, onClose }: { packages: Pkg[]; onClose(): void }) {
  const s = useSession();
  // The installed version of each package, otherwise its newest one.
  const latest = useMemo(() => {
    const m = new Map<string, Pkg>();
    packages.forEach((p) => { const cur = m.get(p.name); if (!cur || p.status === 'installed' || (cur.status !== 'installed' && p.id > cur.id)) m.set(p.name, p); });
    return Array.from(m.values());
  }, [packages]);
  const [code, setCode] = useState('MySolution');
  const [name, setName] = useState('My Solution');
  const [company, setCompany] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [color, setColor] = useState('#1f6fb2');
  const [logo, setLogo] = useState('');
  const [ports, setPorts] = useState({ console: '46100', api: '46101', ws: '46102', db: '46103' });
  const [chosen, setChosen] = useState<number[]>(latest.filter((p) => p.status === 'installed').map((p) => p.id));
  const [info, setInfo] = useState<{ dist: string | null; chosenProblem: string | null; runtime: boolean; outDir: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  useEffect(() => { bridge.serverBuildInfo().then(setInfo).catch((e) => setErr(errorText(e))); }, []);
  useEffect(() => bridge.onAppProgress((p) => { if (p.code === code) setProgress(p.text); }), [code]);
  const portVals = [ports.console, ports.api, ports.ws, ports.db];
  const problems: string[] = [];
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(code)) problems.push('The code starts with a letter (letters, digits, _ . -)');
  if (!name.trim()) problems.push('Give the server a name');
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push('The version looks like 1.0.0');
  if (portVals.some((p) => !(Number(p) >= 1024 && Number(p) <= 65535))) problems.push('Ports are 1024-65535');
  else if (new Set(portVals).size !== 4) problems.push('Every port must be different');
  if (!chosen.length) problems.push('Choose at least one package');
  if (info && !info.dist) problems.push(info.chosenProblem || "The IDE's Eagle Engine was not found: choose an Eagle Engine folder");
  const pickLogo = (f?: File) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(f.type) || f.size > 220 * 1024) { s.toast('The logo must be a PNG, JPEG or SVG under 220 KB', 'error'); return; }
    const r = new FileReader(); r.onload = () => setLogo(String(r.result)); r.readAsDataURL(f);
  };
  const build = async () => {
    setBusy(true); setErr(null); setResult(null);
    try {
      const icons = await iconsFrom(logo || undefined);
      const r = await bridge.serverBuild({ code, name: name.trim(), company: company.trim() || undefined, version, color, ports: { console: Number(ports.console), api: Number(ports.api), ws: Number(ports.ws) }, dbPort: Number(ports.db), packageIds: chosen, icons });
      setResult(r);
      s.toast('Server ' + name + ' ' + version + ' built', 'success');
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); setProgress(''); }
  };
  const setPort = (k: string, v: string) => setPorts(Object.assign({}, ports, { [k]: v.replace(/\D/g, '') }));
  return (
    <Modal title="Build server" icon="server" wide onClose={onClose} footer={<>
      {busy && progress ? <span className="dim">{progress}…</span> : null}<span className="grow" />
      <Btn onClick={onClose}>Close</Btn>
      <Btn kind="primary" icon="rocket" busy={busy} disabled={busy || problems.length > 0} onClick={build}>Build server</Btn></>}>
      <p className="dim">A copy of Eagle Engine for one customer's solution: its own name, icon and ports, no data. On its first start it creates its database and installs the packages chosen here; a newer build copied over it upgrades them. The first administrator is created on that computer as usual.</p>
      <div className="form-grid">
        <label className="field"><span>Code</span><input value={code} onChange={(e) => setCode(e.target.value)} /><small>Folder and identity, e.g. ACME_FARM</small></label>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /><small>The program becomes "{name.trim() || '…'} Server.exe"</small></label>
        <label className="field"><span>Company</span><input value={company} onChange={(e) => setCompany(e.target.value)} /></label>
        <label className="field"><span>Version</span><input value={version} onChange={(e) => setVersion(e.target.value)} /></label>
        <div className="field"><span>Icon</span><div className="row gap">
          {logo ? <img src={logo} alt="" style={{ width: 32, height: 32, objectFit: 'contain' }} /> : <span style={{ width: 28, height: 28, borderRadius: 14, background: color, display: 'inline-block' }} />}
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          <label className="btn plain small"><Icon name="upload" size={13} /> Logo…<input type="file" hidden accept="image/png,image/jpeg,image/svg+xml" onChange={(e) => pickLogo(e.target.files ? e.target.files[0] : undefined)} /></label>
          {logo ? <Btn small icon="trash" onClick={() => setLogo('')}>Remove</Btn> : null}</div></div>
        <div className="field"><span>Ports</span><div className="row gap">
          {(['console', 'api', 'ws', 'db'] as const).map((k) => <input key={k} style={{ width: 80 }} value={ports[k]} onChange={(e) => setPort(k, e.target.value)} title={k} />)}</div>
          <small>Console, API, WebSocket, MySQL: different from other servers on the same computer</small></div>
        <div className="field wide"><span>Packages</span><div className="row gap-l wrap">{latest.map((p) => (
          <label key={p.id} className="row gap"><input type="checkbox" checked={chosen.indexOf(p.id) >= 0} onChange={(e) => setChosen(e.target.checked ? chosen.concat([p.id]) : chosen.filter((x) => x !== p.id))} /> {p.name} <span className="mono">{p.version}</span> <Badge status={p.status} /></label>))}</div>
          <small>{chosen.length} chosen; installed in dependency order</small></div>
        <div className="field wide"><span>Eagle Engine to copy</span>
          <div className="row gap"><input className="grow" readOnly value={info ? info.dist || '(not found)' : ''} /><Btn icon="folderOpen" onClick={() => bridge.serverChooseDist().then(() => bridge.serverBuildInfo().then(setInfo)).catch((e) => setErr(errorText(e)))}>Choose…</Btn></div>
          <small>{info && info.dist && !info.runtime ? 'This Eagle Engine has no App Runtime: web and exe applications need a newer Eagle Engine' : 'The Eagle Engine of this IDE, with its own window and tray; its configuration and data are never copied'}</small></div>
        <label className="field wide"><span>Output folder</span><input readOnly value={info ? info.outDir + '\\' + code + '-server' : ''} /></label>
      </div>
      {problems.map((p) => <div key={p} className="c-yellow">{p}</div>)}
      {err ? <ErrorBox error={err} /> : null}
      {result ? (
        <div className="mt">
          <b><Icon name="checkCircle" size={16} className="c-green" /> Built {result.exe}</b>
          <div className="dim small">Packages: {result.packages.map((p: any) => p.name + ' ' + p.version).join(', ')}{result.branded ? '' : ' · icon and version not set (rcedit missing)'}</div>
          <Btn small icon="folderOpen" onClick={() => bridge.appShowBuild(result.exe)}>Show in folder</Btn>
        </div>
      ) : null}
    </Modal>
  );
}
