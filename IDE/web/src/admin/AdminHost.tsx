// Administration inside the IDE: one administration page in an IDE tab (the catalogue and the rail entries are in pages.ts).
// The pages keep the console look: their stylesheet (shared/web/base.css) applies inside .adm only (see vite.config.ts).
import { Suspense, lazy } from 'react';
import { PageId, PageScope, useSession } from './store';
import { Loading, NoAccess } from '@shared/ui';
import { adminPage } from '../pages';
// Each page is loaded the first time it opens.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const EnterprisePage = lazy(() => import('./pages/Enterprise'));
const Organization = lazy(() => import('./pages/Organization'));
const UsersPage = lazy(() => import('./pages/Users'));
const Roles = lazy(() => import('./pages/Roles'));
const Business = lazy(() => import('./pages/Business'));
const AppConfig = lazy(() => import('./pages/AppConfig'));
const Monitoring = lazy(() => import('./pages/Monitoring'));
const Applications = lazy(() => import('./pages/Applications'));
const Backup = lazy(() => import('./pages/Backup'));
const Updates = lazy(() => import('./pages/Updates'));
const Audit = lazy(() => import('./pages/Audit'));
const SystemAdmin = lazy(() => import('./pages/SystemAdmin'));
const LicensePage = lazy(() => import('./pages/License'));
const BuildCenter = lazy(() => import('./pages/BuildCenter'));
const IsoConformance = lazy(() => import('./pages/IsoConformance'));
// Loads every page in the background (studios/index.tsx preloadEditors), so a page opens at once.
export function preloadPages() { return Promise.all([
  () => import('./pages/Dashboard'),
  () => import('./pages/Enterprise'),
  () => import('./pages/Organization'),
  () => import('./pages/Users'),
  () => import('./pages/Roles'),
  () => import('./pages/Business'),
  () => import('./pages/AppConfig'),
  () => import('./pages/Monitoring'),
  () => import('./pages/Applications'),
  () => import('./pages/Backup'),
  () => import('./pages/Updates'),
  () => import('./pages/Audit'),
  () => import('./pages/SystemAdmin'),
  () => import('./pages/License'),
  () => import('./pages/BuildCenter'),
  () => import('./pages/AndroidBuild'),
  () => import('./pages/NodeBuild'),
  () => import('./pages/IsoConformance')
].map((f) => f().catch(() => null))); }

function Page({ page, local }: { page: PageId; local?: boolean }) {
  const s = useSession();
  const def = adminPage(page);
  if (!s.can(def.perm)) return <div className="page"><NoAccess perm={def.perm} /></div>;
  switch (page) {
    case 'enterprise': return <EnterprisePage />;
    case 'organization': return <Organization />;
    case 'users': return <UsersPage />;
    case 'roles': return <Roles />;
    case 'business': return <Business />;
    case 'erp': return <AppConfig key="erp" domain="erp" />;
    case 'mes': return <AppConfig key="mes" domain="mes" />;
    case 'apps': return <Applications />;
    case 'monitoring': return <Monitoring />;
    case 'backup': return <Backup />;
    case 'updates': return <Updates />;
    case 'audit': return <Audit />;
    case 'system': return <SystemAdmin local={!!local} />;
    case 'license': return <LicensePage />;
    case 'iso': return <IsoConformance />;
    case 'build': return <BuildArg />;
    default: return <Dashboard />;
  }
}
function BuildArg() { const s = useSession(); return <BuildCenter initialApp={s.arg && s.arg.app ? String(s.arg.app) : undefined} initialTab={s.arg && s.arg.tab ? String(s.arg.tab) : undefined} />; }

// local: the Eagle Engine page is shown under the controls of the Eagle Engine on this computer (studios/index.tsx).
export default function AdminHost({ page, local }: { page: string; local?: boolean }) {
  return <div className="adm"><div className="adm-content"><PageScope page={adminPage(page).id}><Suspense fallback={<Loading />}><Page page={adminPage(page).id} local={local} /></Suspense></PageScope></div></div>;
}
