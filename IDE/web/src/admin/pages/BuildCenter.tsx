// Build: everything the IDE turns into something to install, in one place.
//  Applications  an application as a Windows exe and/or a web folder, for a site's server (optionally published on
//                Eagle Engine for the local network)
//  Server        a branded Eagle Engine with the solution's packages (installed on its first start)
//  Node app      a Node.js project (Express, Next.js, Vite, three.js) built offline: website, desktop exe, server exe (NodeBuild.tsx)
//  Android APK   an Android Studio project imported and built into an APK, offline (AndroidBuild.tsx)
import { useEffect, useState } from 'react';
import { get, Pkg } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import AppBuild, { AppRes } from './AppBuild';
import ServerBuildDialog from './ServerBuild';
import AndroidBuild from './AndroidBuild';
import NodeBuild from './NodeBuild';
import { onBuildTab, takeBuildTab } from '../../pages';
import { Badge, Btn, Empty, Loading, NoAccess, PageHead, Panel, Tabs, useLoad } from '@shared/ui';

export default function BuildCenter({ initialApp, initialTab }: { initialApp?: string; initialTab?: string }) {
  const s = useSession();
  const [tab, setTab] = useState(() => takeBuildTab() || initialTab || 'apps');
  useEffect(() => onBuildTab((t) => { takeBuildTab(); setTab(t); }), []);
  useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab]);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const apps = useLoad(() => get<{ items: AppRes[] }>('/resources?kind=app').then((r) => r.items).catch(() => [] as AppRes[]), []);
  const pkgs = useLoad(() => get<{ items: Pkg[] }>('/packages').then((r) => r.items).catch(() => [] as Pkg[]), []);
  if (!s.can('packages.deploy')) return <div className="page"><NoAccess perm="packages.deploy" /></div>;
  const P = pkgs.data || [];
  const installed = P.filter((p) => p.status === 'installed');
  return (
    <div className="page">
      <PageHead icon="rocket" title="Build" subtitle="Turn the solution into installable programs: application editions (Windows exe, web), a branded Eagle Engine with its packages, Node.js apps and Android APKs">
        <Btn icon="refresh" onClick={() => { apps.reload(); pkgs.reload(); }}>Refresh</Btn>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'apps', label: 'Applications (exe, web)', icon: 'desktop' }, { id: 'server', label: 'Server with packages', icon: 'server' }, { id: 'node', label: 'Node app', icon: 'code' }, { id: 'android', label: 'Android APK', icon: 'phone' }]} />
      {tab === 'node' ? <NodeBuild /> : null}
      {tab === 'android' ? <AndroidBuild /> : null}
      {tab === 'apps' ? (apps.loading && !apps.data ? <Panel><Loading /></Panel> : <AppBuild apps={apps.data || []} initial={initialApp} />) : null}
      {tab === 'server' ? (
        <Panel title="Server with packages" icon="server" actions={<Btn kind="primary" icon="rocket" disabled={!P.length} onClick={() => setDlg(<ServerBuildDialog packages={P} onClose={() => setDlg(null)} />)}>Build server…</Btn>}>
          {pkgs.loading && !pkgs.data ? <Loading /> : P.length ? (
            <>
              <p className="dim">A copy of Eagle Engine for one customer's solution, with its own name, icon and ports. On its first start it creates its database and installs the chosen packages; a newer build copied over it upgrades them.</p>
              <table className="grid-table"><thead><tr><th>Package</th><th>Version</th><th>Status</th></tr></thead>
                <tbody>{(installed.length ? installed : P).map((p) => <tr key={p.id}><td><Icon name="package" size={13} /> {p.name}</td><td className="mono">{p.version}</td><td><Badge status={p.status} /></td></tr>)}</tbody></table>
            </>
          ) : <Empty icon="package">No packages yet. Build them in Administer › Packages & Updates.</Empty>}
        </Panel>
      ) : null}
      {dlg}
    </div>
  );
}
