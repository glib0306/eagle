// Build › Node app: a Node.js project (Express, Next.js 13, Vite, webpack, three.js, ...) imported from its source
// (folder or .zip, e.g. GitHub's Download ZIP) and built on this computer, offline, with nothing installed: the website
// folder, a desktop exe (Electron 22, Windows 7 and later) and a server exe. Packages come from the offline stores: the
// store the IDE carries, offline packs made by "Prepare offline" on a computer with internet (shared/node/build/node-build.js).
import { useEffect, useRef, useState } from 'react';
import { bridge, errorText } from '../api';
import type { NodeOutput, NodeProject, NodeToolchain } from '../../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtBytes, fmtTime, InfoRows, Loading, Panel } from '@shared/ui';

const LEVEL: Record<string, { icon: string; cls: string; label: string }> = {
  block: { icon: 'alert', cls: 'c-red', label: 'Blocked' },
  warn: { icon: 'alert', cls: 'c-orange', label: 'Warning' },
  fix: { icon: 'wrench', cls: 'c-cyan', label: 'Version chosen' },
  ok: { icon: 'check', cls: 'c-green', label: 'OK' }
};
const OUT: Record<NodeOutput, { icon: string; label: string; hint: string }> = {
  web: { icon: 'globe', label: 'Website folder', hint: 'The built website: copy it to any web server' },
  desktop: { icon: 'desktop', label: 'Desktop exe', hint: 'A Windows program (Electron 22, Windows 7 and later) showing the project in its window, with its server inside' },
  server: { icon: 'server', label: 'Server exe', hint: 'A Windows program that keeps the project\'s server running (notification-area icon), reachable from the network' }
};

export default function NodeBuild() {
  const s = useSession();
  const [tc, setTc] = useState<NodeToolchain | null>(null);
  const [list, setList] = useState<NodeProject[] | null>(null);
  const [sel, setSel] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [prep, setPrep] = useState('');
  const reload = () => bridge.nodeList().then((l) => { setList(l); setSel((x) => (l.some((p) => p.id === x) ? x : (l[0] ? l[0].id : ''))); }).catch((e) => setErr(errorText(e)));
  const reloadTc = () => bridge.nodeToolchain().then(setTc).catch((e) => setErr(errorText(e)));
  useEffect(() => { reloadTc(); reload(); }, []);
  useEffect(() => bridge.onNodeProgress((m) => { if (m.id === 'prepare') setPrep(m.text); }), []);

  const run = async (what: string, fn: () => Promise<void>) => { setErr(''); setBusy(what); try { await fn(); } catch (e) { setErr(errorText(e)); } finally { setBusy(''); setPrep(''); } };
  const doImport = (kind: 'folder' | 'zip') => run('import', async () => {
    const p = await bridge.nodeImport(kind);
    if (p) { await reload(); setSel(p.id); s.toast(p.name + ' imported', 'success'); }
  });
  const doPrepare = () => run('prepare', async () => {
    const r = await bridge.nodePrepare();
    if (!r) return;
    s.toast(r.packages + ' packages in ' + r.pack + (r.failed.length ? ' (' + r.failed.length + ' failed)' : ''), r.failed.length ? 'error' : 'success');
    if (r.failed.length) setErr('Not downloaded:\n' + r.failed.join('\n'));
  });
  const doPack = (kind: 'folder' | 'zip') => run('pack', async () => {
    const r = await bridge.nodeImportPack(kind);
    if (r) { s.toast(r.added + ' packages added (' + r.total + ' imported in all)', 'success'); await reloadTc(); }
  });

  if (!tc || !list) return <Panel title="Node app" icon="code">{err ? <ErrorBox error={err} /> : <Loading />}</Panel>;
  const p = list.find((x) => x.id === sel) || null;
  return (
    <>
      <Panel title="Node app" icon="code" actions={tc.ok ? <>
        <Btn kind="primary" icon="folder" busy={busy === 'import'} disabled={!!busy} onClick={() => doImport('folder')}>Import project folder…</Btn>
        <Btn icon="package" disabled={!!busy} onClick={() => doImport('zip')}>Import .zip…</Btn></> : null}>
        <p className="dim">Import the source of a Node.js project (Express, Next.js 13, Vite, webpack, React, three.js, ...) and build it on this computer, offline, without Node.js, npm or Python installed: the website folder, a desktop exe or a server exe. The IDE installs the project's packages from its offline stores and runs the project's build with the Node.js 16 inside Electron 22. The original project is never changed.</p>
        {tc.ok ? (
          <InfoRows rows={[
            ['Build engine', <span key="t"><Badge status="ok">Ready</Badge> Node.js {tc.node} · programs on Electron {tc.electron} (Windows 7 and later)</span>],
            ['Offline packages', tc.builtIn + ' carried by the IDE · ' + tc.imported + ' from imported packs'],
            ['Projects and programs', <span key="w" className="mono">{tc.workspace}</span>]
          ]} />
        ) : <ErrorBox error={tc.reason || 'The Node build engine is not available'} />}
        {err ? <pre className="apk-error">{err}</pre> : null}
      </Panel>
      <Panel title="Packages for another computer" icon="archive" actions={<>
        <Btn icon="download" busy={busy === 'prepare'} disabled={!!busy} onClick={doPrepare} title="On a computer with internet: downloads every package of the project's package-lock.json into its .eagle-offline folder">Prepare offline…</Btn>
        <Btn icon="upload" busy={busy === 'pack'} disabled={!!busy} onClick={() => doPack('folder')}>Import pack folder…</Btn>
        <Btn icon="package" disabled={!!busy} onClick={() => doPack('zip')}>Import pack .zip…</Btn></>}>
        <p className="dim">Packages the IDE does not carry: on a computer with internet, "Prepare offline" downloads every package of the project's package-lock.json into the project's <span className="mono">.eagle-offline</span> folder. Commit it with the project (or copy it on a USB stick); a project imported with its <span className="mono">.eagle-offline</span> folder uses it at once, and an imported pack serves every project.</p>
        {prep ? <div className="dim"><Icon name="refresh" size={12} /> {prep}</div> : null}
      </Panel>
      {list.length ? (
        <div className="apk-split">
          <Panel title="Projects" icon="folder">
            <div className="apk-list">
              {list.map((x) => {
                const last = x.builds && x.builds[0];
                const blocks = x.report.filter((r) => r.level === 'block').length;
                return (
                  <button key={x.id} className={'apk-item' + (x.id === sel ? ' on' : '')} onClick={() => setSel(x.id)}>
                    <Icon name="code" size={14} /><span className="nm">{x.name}</span>
                    {blocks ? <Icon name="alert" size={13} className="c-red" /> : null}
                    {last ? <Badge status={last.ok ? 'ok' : 'failed'}>{last.ok ? 'built' : 'failed'}</Badge> : null}
                  </button>
                );
              })}
            </div>
          </Panel>
          {p ? <ProjectView key={p.id} p={p} canBuild={tc.ok} onChanged={reload} /> : null}
        </div>
      ) : tc.ok ? <Panel><Empty icon="code">No Node projects yet. Import a project folder (the one with package.json) or a .zip of it.</Empty></Panel> : null}
    </>
  );
}

function ProjectView({ p, canBuild, onChanged }: { p: NodeProject; canBuild: boolean; onChanged(): void }) {
  const s = useSession();
  const a = p.analysis;
  const [outs, setOuts] = useState<NodeOutput[]>(a.outputs);
  const [title, setTitle] = useState(p.name);
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [err, setErr] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => bridge.onNodeLog((m) => { if (m.id === p.id) setLog((l) => l.concat(m.lines).slice(-3000)); }), [p.id]);
  useEffect(() => bridge.onNodeProgress((m) => { if (m.id === p.id) setProgress(m.text); }), [p.id]);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [log, showLog]);

  const build = async () => {
    setErr(''); setLog([]); setBusy('build'); setShowLog(true);
    try {
      const r = await bridge.nodeBuild(p.id, { outputs: outs, title: title.trim() || p.name, port: Number(port) || 0 });
      s.toast(p.name + ': built in ' + r.seconds + ' s', 'success');
      setShowLog(false);
    } catch (e) { setErr(errorText(e)); } finally { setBusy(''); setProgress(''); onChanged(); }
  };
  const refresh = async () => { setBusy('refresh'); try { await bridge.nodeRefresh(p.id); onChanged(); } catch (e) { setErr(errorText(e)); } finally { setBusy(''); } };
  const remove = async () => { try { if (await bridge.nodeRemove(p.id)) { s.toast(p.name + ' removed', 'success'); onChanged(); } } catch (e) { setErr(errorText(e)); } };
  const toggle = (o: NodeOutput) => setOuts((l) => (l.includes(o) ? l.filter((x) => x !== o) : l.concat(o)));

  const blocks = p.report.filter((r) => r.level === 'block');
  const order = ['block', 'warn', 'fix', 'ok'];
  const report = p.report.slice().sort((x, y) => order.indexOf(x.level) - order.indexOf(y.level));
  const last = p.builds && p.builds[0];
  return (
    <div className="apk-main">
      <Panel title={p.name} icon="code" actions={<>
        <Btn kind="primary" icon="rocket" busy={busy === 'build'} disabled={!canBuild || !!busy || !outs.length} onClick={build}>Build</Btn>
        <Btn icon="refresh" busy={busy === 'refresh'} disabled={!!busy} onClick={refresh} title="Check the project and the offline packages again">Check again</Btn>
        <Btn icon="trash" kind="danger" disabled={!!busy} onClick={remove}>Remove</Btn></>}>
        <InfoRows rows={[
          ['Project', a.name + ' ' + a.version + (a.description ? ' · ' + a.description : '')],
          ['Uses', a.frameworks.join(', ') || '—'],
          ['Build script', <span key="b" className="mono">{a.build || '— (nothing to build)'}</span>],
          ['Runs', a.kind === 'next' ? 'Next.js server' : a.kind === 'server' ? <span key="e">server file <span className="mono">{a.entry}</span></span> : a.kind === 'static' ? <span key="w">website <span className="mono">{a.web}</span></span> : '—'],
          ['Imported from', <span key="f" className="mono">{p.source}</span>],
          ['Imported', fmtTime(p.importedAt)]
        ]} />
        <div className="node-outs">
          {(['web', 'desktop', 'server'] as NodeOutput[]).map((o) => {
            const can = a.outputs.includes(o);
            return (
              <label key={o} className={'node-out' + (can ? '' : ' off')} title={can ? OUT[o].hint : o === 'web' ? 'This project builds no website' : o === 'server' ? 'This project has no server' : 'This project has no server or website'}>
                <input type="checkbox" disabled={!can || !!busy} checked={can && outs.includes(o)} onChange={() => toggle(o)} />
                <Icon name={OUT[o].icon} size={14} /> {OUT[o].label}
              </label>
            );
          })}
        </div>
        <div className="node-opts">
          <label>Program name <input className="input" value={title} disabled={!!busy} onChange={(e) => setTitle(e.target.value)} /></label>
          {outs.includes('server') ? <label>Server port <input className="input" style={{ width: 90 }} placeholder="3000" value={port} disabled={!!busy} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} /></label> : null}
        </div>
        {blocks.length ? <ErrorBox error={blocks.length + ' problem(s) stop this project from building offline (see the report below).'} /> : null}
        {progress ? <div className="dim"><Icon name="refresh" size={12} /> {progress}</div> : null}
        {err ? <pre className="apk-error">{err}</pre> : null}
      </Panel>
      {last && last.ok && last.outputs ? (
        <Panel title={'Built · ' + fmtTime(last.at) + ' · ' + last.seconds + ' s'} icon="package">
          <table className="grid-table"><thead><tr><th>Output</th><th>Where</th><th>Size</th><th /></tr></thead>
            <tbody>{last.outputs.map((o) => (
              <tr key={o.output}>
                <td><Icon name={OUT[o.output].icon} size={13} /> {OUT[o.output].label}</td>
                <td className="mono">{o.exe || o.path}</td>
                <td>{o.size ? fmtBytes(o.size) : o.files ? o.files + ' files' : ''}</td>
                <td className="row gap">
                  {o.exe ? <Btn small icon="play" onClick={() => bridge.nodeOpen(o.exe!).catch((e) => s.toast(errorText(e), 'error'))}>Run</Btn> : null}
                  <Btn small icon="folder" onClick={() => bridge.nodeShow(o.exe || o.path)}>Show</Btn></td>
              </tr>))}</tbody></table>
          {last.install ? <div className="dim">{last.install.packages} packages installed offline ({last.install.mode === 'lock' ? 'exactly as package-lock.json says' : 'versions chosen from package.json'})</div> : null}
          {last.install && last.install.scripts.length ? <details className="apk-versions"><summary>{last.install.scripts.length} install script(s) not run (offline)</summary><ul>{last.install.scripts.map((v) => <li key={v} className="mono">{v}</li>)}</ul></details> : null}
        </Panel>
      ) : null}
      {log.length || busy === 'build' ? (
        <Panel title="Build output" icon="logs" actions={<Btn small icon="eye" onClick={() => setShowLog(!showLog)}>{showLog ? 'Hide' : 'Show'}</Btn>}>
          {showLog ? <div ref={logRef} className="apk-log mono">{log.map((l, i) => <div key={i} className={/error|failed|ERR!/i.test(l) ? 'e' : /^warn/i.test(l) ? 'w' : ''}>{l}</div>)}</div> : <div className="dim">{log.length} lines</div>}
        </Panel>
      ) : null}
      <Panel title="Check report" icon="report">
        {report.length ? <table className="grid-table"><tbody>{report.map((r, i) => (
          <tr key={i}><td style={{ width: 130 }}><Icon name={LEVEL[r.level].icon} size={13} className={LEVEL[r.level].cls} /> {LEVEL[r.level].label}</td><td>{r.text}</td></tr>
        ))}</tbody></table> : <Empty icon="check">Nothing to report.</Empty>}
      </Panel>
      {p.builds && p.builds.length ? (
        <Panel title="Builds" icon="clock">
          <table className="grid-table"><thead><tr><th>When</th><th>Result</th><th>Time</th></tr></thead>
            <tbody>{p.builds.map((b, i) => <tr key={i}><td>{fmtTime(b.at)}</td><td>{b.ok ? <Badge status="ok">{(b.outputs || []).map((o) => OUT[o.output].label).join(', ')}</Badge> : <Badge status="failed">failed</Badge>}</td><td>{b.seconds} s</td></tr>)}</tbody></table>
        </Panel>
      ) : null}
    </div>
  );
}
