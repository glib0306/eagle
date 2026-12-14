// Build › Android APK: an Android Studio project imported (folder or .zip) and built into an APK on this computer,
// offline, with the Android toolchain the IDE carries (Java projects; JDK 8, Gradle 5.4.1, Android Gradle Plugin 3.4.0, Android SDK 30;
// shared/node/build/android-build.js). The IDE works on its own converted copy; the original project is never changed.
import { useEffect, useRef, useState } from 'react';
import { bridge, errorText } from '../api';
import type { AndroidBuild as Build, AndroidProject, AndroidToolchain } from '../../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtBytes, fmtTime, InfoRows, Loading, Panel } from '@shared/ui';

const LEVEL: Record<string, { icon: string; cls: string; label: string }> = {
  block: { icon: 'alert', cls: 'c-red', label: 'Not supported' },
  warn: { icon: 'alert', cls: 'c-orange', label: 'Warning' },
  fix: { icon: 'wrench', cls: 'c-cyan', label: 'Converted' },
  ok: { icon: 'check', cls: 'c-green', label: 'OK' }
};

export default function AndroidBuild() {
  const s = useSession();
  const [tc, setTc] = useState<AndroidToolchain | null>(null);
  const [list, setList] = useState<AndroidProject[] | null>(null);
  const [sel, setSel] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const reload = () => bridge.androidList().then((l) => { setList(l); setSel((x) => (l.some((p) => p.id === x) ? x : (l[0] ? l[0].id : ''))); }).catch((e) => setErr(errorText(e)));
  useEffect(() => { bridge.androidToolchain().then(setTc).catch((e) => setErr(errorText(e))); reload(); }, []);

  const doImport = async (kind: 'folder' | 'zip') => {
    setErr(''); setBusy('import');
    try {
      const p = await bridge.androidImport(kind);
      if (p) { await reload(); setSel(p.id); s.toast(p.name + ' imported', 'success'); }
    } catch (e) { setErr(errorText(e)); } finally { setBusy(''); }
  };

  if (!tc || !list) return <Panel title="Android APK" icon="phone">{err ? <ErrorBox error={err} /> : <Loading />}</Panel>;
  const p = list.find((x) => x.id === sel) || null;
  return (
    <>
      <Panel title="Android APK" icon="phone" actions={tc.ok ? <>
        <Btn kind="primary" icon="folder" busy={busy === 'import'} disabled={!!busy} onClick={() => doImport('folder')}>Import project folder…</Btn>
        <Btn icon="package" disabled={!!busy} onClick={() => doImport('zip')}>Import .zip…</Btn></> : null}>
        <p className="dim">Import an Android Studio project written in Java and build its APK on this computer, offline, without Android Studio. The IDE builds with JDK 8, Gradle 5.4.1, Android Gradle Plugin 3.4.0 and the Android 11 SDK (API 30); APKs run on Android 6.0 (API 23) and later when the project allows it. The IDE converts its own copy of the project and lists every change; the original is never changed.</p>
        {tc.ok ? (
          <InfoRows rows={[
            ['Toolchain', <span key="t"><Badge status="ok">Ready</Badge> JDK {tc.versions!.jdk} · Gradle {tc.versions!.gradle} · Android Gradle Plugin {tc.versions!.androidGradlePlugin} · build-tools {tc.versions!.buildTools}</span>],
            ['Offline libraries', String(tc.libraries)],
            ['Projects and APKs', <span key="w" className="mono">{tc.workspace}</span>]
          ]} />
        ) : <ErrorBox error={tc.reason || 'The Android toolchain is not installed'} />}
        {err ? <ErrorBox error={err} /> : null}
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
                    <Icon name="phone" size={14} /><span className="nm">{x.name}</span>
                    {blocks ? <Icon name="alert" size={13} className="c-red" /> : null}
                    {last ? <Badge status={last.ok ? 'ok' : 'failed'}>{last.ok ? 'built' : 'failed'}</Badge> : null}
                  </button>
                );
              })}
            </div>
          </Panel>
          {p ? <ProjectView key={p.id} p={p} canBuild={tc.ok} onChanged={reload} /> : null}
        </div>
      ) : tc.ok ? <Panel><Empty icon="phone">No Android projects yet. Import an Android Studio project folder (the one with settings.gradle) or a .zip of it.</Empty></Panel> : null}
    </>
  );
}

function ProjectView({ p, canBuild, onChanged }: { p: AndroidProject; canBuild: boolean; onChanged(): void }) {
  const s = useSession();
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [err, setErr] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => bridge.onAndroidLog((m) => { if (m.id === p.id) setLog((l) => l.concat(m.lines).slice(-3000)); }), [p.id]);
  useEffect(() => bridge.onAndroidProgress((m) => { if (m.id === p.id) setProgress(m.text); }), [p.id]);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [log, showLog]);

  const build = async (variant: 'debug' | 'release') => {
    setErr(''); setLog([]); setBusy(variant); setShowLog(true);
    try {
      const r = await bridge.androidBuild(p.id, variant);
      s.toast(p.name + ': ' + (r.apks || []).length + ' APK built (' + variant + ', ' + r.seconds + ' s)', 'success');
      setShowLog(false);
    } catch (e) { setErr(errorText(e)); } finally { setBusy(''); setProgress(''); onChanged(); }
  };
  const remove = async () => { try { if (await bridge.androidRemove(p.id)) { s.toast(p.name + ' removed', 'success'); onChanged(); } } catch (e) { setErr(errorText(e)); } };
  const saveApk = (f: string) => bridge.androidSaveApk(f).then((to) => { if (to) s.toast('Saved: ' + to, 'success'); }).catch((e) => s.toast(errorText(e), 'error'));

  const app = p.modules.find((m) => m.app);
  const blocks = p.report.filter((r) => r.level === 'block');
  const order = ['block', 'warn', 'fix', 'ok'];
  const report = p.report.slice().sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  const last = p.builds && p.builds[0];
  return (
    <div className="apk-main">
      <Panel title={p.name} icon="phone" actions={<>
        <Btn kind="primary" icon="rocket" busy={busy === 'debug'} disabled={!canBuild || !!busy} onClick={() => build('debug')} title="Signed with the debug key: for testing on a device">Build debug APK</Btn>
        <Btn kind="success" icon="rocket" busy={busy === 'release'} disabled={!canBuild || !!busy} onClick={() => build('release')} title="Signed with the project's release signing, else with this IDE's release key">Build release APK</Btn>
        <Btn icon="trash" kind="danger" disabled={!!busy} onClick={remove}>Remove</Btn></>}>
        <InfoRows rows={[
          ['Application', <span key="a" className="mono">{(app && app.applicationId) || '—'}</span>],
          ['Modules', p.modules.map((m) => m.name + (m.app ? ' (app)' : m.lib ? ' (library)' : '')).join(', ')],
          ['Minimum Android', app && app.minSdk ? 'API ' + app.minSdk + (app.minSdk <= 23 ? ' (Android 6.0 supported)' : ' (Android 6.0 not supported)') : '—'],
          ['Imported from', <span key="f" className="mono">{p.source}</span>],
          ['Imported', fmtTime(p.importedAt)]
        ]} />
        {blocks.length ? <ErrorBox error={blocks.length + ' part(s) of this project cannot be built offline by the IDE (see below); the build may fail until they are removed from the project.'} /> : null}
        {progress ? <div className="dim"><Icon name="refresh" size={12} /> {progress}</div> : null}
        {err ? <pre className="apk-error">{err}</pre> : null}
      </Panel>
      {last && last.ok && last.apks ? (
        <Panel title={'APK · ' + last.variant + ' · ' + fmtTime(last.at)} icon="package">
          <table className="grid-table"><thead><tr><th>APK</th><th>Package</th><th>Version</th><th>Android</th><th>Signature</th><th>Size</th><th /></tr></thead>
            <tbody>{last.apks.map((a) => (
              <tr key={a.file}>
                <td className="mono">{a.file.split(/[\\/]/).pop()}</td>
                <td className="mono">{a.package}</td>
                <td>{a.versionName} ({a.versionCode})</td>
                <td>min API {a.minSdk}, target {a.targetSdk} {a.android6 ? <Badge status="ok">Android 6.0+</Badge> : <Badge status="warning">needs API {a.minSdk}</Badge>}</td>
                <td>{a.verified ? <Badge status="ok">verified</Badge> : <Badge status="failed">{a.verifyMessage || 'not verified'}</Badge>}</td>
                <td>{fmtBytes(a.size)}</td>
                <td className="row gap"><Btn small icon="download" onClick={() => saveApk(a.file)}>Save as…</Btn><Btn small icon="folder" onClick={() => bridge.androidShow(a.file)}>Show</Btn></td>
              </tr>))}</tbody></table>
          {last.versions && last.versions.length ? <details className="apk-versions"><summary>{last.versions.length} library version(s) replaced by the ones the IDE carries</summary><ul>{last.versions.map((v) => <li key={v} className="mono">{v}</li>)}</ul></details> : null}
        </Panel>
      ) : null}
      {log.length || busy ? (
        <Panel title="Gradle output" icon="logs" actions={<Btn small icon="eye" onClick={() => setShowLog(!showLog)}>{showLog ? 'Hide' : 'Show'}</Btn>}>
          {showLog ? <div ref={logRef} className="apk-log mono">{log.map((l, i) => <div key={i} className={/error|FAILED|What went wrong/i.test(l) ? 'e' : /^warning|^w: /i.test(l) ? 'w' : ''}>{l}</div>)}</div> : <div className="dim">{log.length} lines</div>}
        </Panel>
      ) : null}
      <Panel title="Conversion report" icon="report">
        {report.length ? <table className="grid-table"><tbody>{report.map((r, i) => (
          <tr key={i}><td style={{ width: 130 }}><Icon name={LEVEL[r.level].icon} size={13} className={LEVEL[r.level].cls} /> {LEVEL[r.level].label}</td><td>{r.text}</td></tr>
        ))}</tbody></table> : <Empty icon="check">The project builds with the IDE's toolchain as it is; nothing was converted.</Empty>}
      </Panel>
      {p.builds && p.builds.length ? (
        <Panel title="Builds" icon="clock">
          <table className="grid-table"><thead><tr><th>When</th><th>Variant</th><th>Result</th><th>Time</th></tr></thead>
            <tbody>{p.builds.map((b: Build, i) => <tr key={i}><td>{fmtTime(b.at)}</td><td>{b.variant}</td><td>{b.ok ? <Badge status="ok">{(b.apks || []).length} APK</Badge> : <Badge status="failed">failed</Badge>}</td><td>{b.seconds} s</td></tr>)}</tbody></table>
        </Panel>
      ) : null}
    </div>
  );
}
