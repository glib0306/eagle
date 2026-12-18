// The one catalogue of the operation and administration pages, and the rail entries that hold them.
// Operate: each rail entry is one job (Executions, Health, ...) in one IDE tab, its pages as tabs inside it.
// Administer: one rail entry and one IDE tab; its pages are the sections of a menu on the left, grouped (Organization,
// Applications, Eagle Engine, Compliance). A page opened from anywhere (a link, a menu, the command palette, another
// page) opens inside its tab, so each page lives in exactly one place.
import type { PageId } from './admin/store';
import { setNextTab } from './server/session';

// Administration pages (IDE/web/src/admin/pages) and Eagle Engine console pages (IDE/server/web/src/pages).
export interface AdminPage { id: PageId; label: string; icon: string; perm: string; title: string; group: 'admin' | 'build' }
export const ADMIN_PAGES: AdminPage[] = [
  { id: 'dashboard', label: 'Needs attention', icon: 'alert', perm: 'server.view', title: 'Needs attention', group: 'admin' },
  { id: 'enterprise', label: 'Enterprise', icon: 'building', perm: 'enterprise.view', title: 'Enterprise', group: 'admin' },
  { id: 'organization', label: 'Organization & Departments', icon: 'sitemap', perm: 'enterprise.view', title: 'Organization & Departments', group: 'admin' },
  { id: 'users', label: 'Users & Personnel', icon: 'user', perm: 'users.view', title: 'Users & Personnel', group: 'admin' },
  { id: 'roles', label: 'Roles & Permissions', icon: 'users', perm: 'users.view', title: 'Roles & Permissions', group: 'admin' },
  { id: 'groups', label: 'User Groups', icon: 'users', perm: 'users.view', title: 'User Groups', group: 'admin' },
  { id: 'business', label: 'Business Registration', icon: 'report', perm: 'business.view', title: 'Business Registration', group: 'admin' },
  { id: 'erp', label: 'ERP Settings', icon: 'gear', perm: 'appconfig.view', title: 'ERP Settings', group: 'admin' },
  { id: 'mes', label: 'MES Settings', icon: 'sliders', perm: 'appconfig.view', title: 'MES Settings', group: 'admin' },
  { id: 'apps', label: 'Devices & Sync', icon: 'desktop', perm: 'monitoring.view', title: 'Devices & Sync', group: 'admin' },
  { id: 'monitoring', label: 'Health', icon: 'chart', perm: 'monitoring.view', title: 'Health & Monitoring', group: 'admin' },
  { id: 'backup', label: 'Backup & Recovery', icon: 'db', perm: 'settings.view', title: 'Backup & Recovery', group: 'admin' },
  { id: 'updates', label: 'Updates', icon: 'refresh', perm: 'packages.view', title: 'Updates', group: 'admin' },
  { id: 'audit', label: 'Audit History', icon: 'logs', perm: 'audit.view', title: 'Audit History', group: 'admin' },
  { id: 'system', label: 'Eagle Engine', icon: 'server', perm: 'settings.view', title: 'Eagle Engine', group: 'admin' },
  { id: 'license', label: 'License', icon: 'key', perm: 'settings.view', title: 'License', group: 'admin' },
  { id: 'iso', label: 'ISO Conformance', icon: 'approve', perm: 'iso.view', title: 'ISO Conformance', group: 'admin' },
  { id: 'documents', label: 'Documents', icon: 'folder', perm: 'documents.view', title: 'Documents', group: 'admin' },
  { id: 'reportSchedules', label: 'Report Schedules', icon: 'calendar', perm: 'reports.manage', title: 'Report Schedules', group: 'admin' },
  { id: 'accessPolicies', label: 'Access Policies', icon: 'lock', perm: 'users.view', title: 'Access Policies', group: 'admin' },
  { id: 'traceability', label: 'SRS Traceability', icon: 'approve', perm: 'settings.view', title: 'SRS Traceability', group: 'admin' },
  { id: 'docs', label: 'Documentation', icon: 'help', perm: 'projects.view', title: 'Documentation', group: 'admin' },
  { id: 'performance', label: 'Performance', icon: 'gauge', perm: 'monitoring.view', title: 'Performance', group: 'admin' },
  { id: 'aiModels', label: 'AI Models', icon: 'ai', perm: 'ai.manage', title: 'AI Models', group: 'admin' },
  { id: 'build', label: 'Build', icon: 'rocket', perm: 'packages.deploy', title: 'Build · Windows exe, web, server and Android APK', group: 'build' }
];
export const adminPage = (id: string) => ADMIN_PAGES.find((p) => p.id === id) || ADMIN_PAGES[0];

export interface ServerPage { id: string; label: string; icon: string; perm: string | null; title: string }
export const SERVER_PAGES: ServerPage[] = [
  { id: 'local', label: 'This Computer', icon: 'power', perm: null, title: 'Eagle Engine on this computer' },
  { id: 'execution', label: 'Execution Control', icon: 'ecu', perm: 'executions.view', title: 'Execution Control' },
  { id: 'services', label: 'Business Services', icon: 'services', perm: 'services.view', title: 'Business Services' },
  { id: 'logs', label: 'Logs', icon: 'logs', perm: 'logs.view', title: 'Logs' },
  { id: 'security', label: 'Sessions & Security', icon: 'shield', perm: 'users.view', title: 'Sessions & Security' }
];
export const serverPage = (id: string) => SERVER_PAGES.find((p) => p.id === id) || SERVER_PAGES[0];

// ---------------------------------------------------------------- rail entries (jobs)
// group: the heading of the view in a hub with a section menu (sections: true).
export interface HubView { key: string; kind: 'admin' | 'server' | 'packages'; ref: string; label: string; icon: string; perm: string | null; group?: string }
export interface Hub { id: string; section: 'Operate' | 'Administer'; label: string; icon: string; title: string; views: HubView[]; sections?: boolean }
const A = (ref: string, label?: string): HubView => { const p = adminPage(ref); return { key: 'admin/' + p.id, kind: 'admin', ref: p.id, label: label || p.label, icon: p.icon, perm: p.perm }; };
const S = (ref: string, label?: string): HubView => { const p = serverPage(ref); return { key: 'server/' + p.id, kind: 'server', ref: p.id, label: label || p.label, icon: p.icon, perm: p.perm }; };
// The Package Manager: building and importing packages (licensed), installing, versions and rollback (administration).
const PKG: HubView = { key: 'packages/all', kind: 'packages', ref: 'all', label: 'Packages', icon: 'package', perm: 'packages.view' };
const G = (group: string, views: HubView[]): HubView[] => views.map((v) => Object.assign({}, v, { group }));
export const HUBS: Hub[] = [
  { id: 'executions', section: 'Operate', label: 'Executions', icon: 'ecu', title: 'Executions, queue, schedules, triggers and events', views: [S('execution')] },
  { id: 'services', section: 'Operate', label: 'Business Services', icon: 'services', title: 'Business services: start, stop, endpoints', views: [S('services')] },
  { id: 'health', section: 'Operate', label: 'Health', icon: 'chart', title: 'Server, execution engine, applications, services and devices: live health', views: [A('monitoring')] },
  { id: 'documents', section: 'Operate', label: 'Documents', icon: 'folder', title: 'Documents: folders, versions, search and the trash', views: [A('documents')] },
  { id: 'reportSchedules', section: 'Operate', label: 'Report Schedules', icon: 'calendar', title: 'Reports that run by themselves and save Excel or CSV files in Documents', views: [A('reportSchedules')] },
  { id: 'logs', section: 'Operate', label: 'Logs', icon: 'logs', title: 'System, execution and error logs', views: [S('logs')] },
  { id: 'admin', section: 'Administer', label: 'Administer', icon: 'gear', sections: true,
    title: 'Organization, users and access; applications, devices and packages; Eagle Engine, backup and license; ISO conformance and audit',
    views: [A('dashboard')].concat(
      G('Organization', [A('enterprise'), A('organization'), A('business'), A('users'), A('groups'), A('roles'), A('accessPolicies'), S('security')]),
      G('Applications', [A('erp'), A('mes'), A('apps'), PKG, A('updates')]),
      G('Eagle Engine', [A('system'), A('backup'), A('performance'), A('aiModels'), A('license')]),
      G('Compliance', [A('iso'), A('traceability'), A('audit')])) }
];
interface Opener { open(kind: string, ref: string | number, title: string, icon?: string): void }
export const hubById = (id: string) => HUBS.find((h) => h.id === id) || null;
export const hubOf = (kind: string, ref: string) => HUBS.find((h) => h.views.some((v) => v.kind === kind && v.ref === ref)) || null;
export const hubViews = (h: Hub, can: (perm: string) => boolean) => h.views.filter((v) => !v.perm || can(v.perm));
// Opens one page of a hub (menus, command palette).
export function openView(ws: Opener, v: HubView) { if (v.kind === 'admin') openAdmin(ws, v.ref); else if (v.kind === 'packages') openPackages(ws); else openServer(ws, v.ref); }

// The page each job's tab shows; the tab follows it when it changes.
const shown: Record<string, string> = {};
const listeners = new Set<() => void>();
export const hubShown = (id: string) => shown[id] || '';
export function showInHub(id: string, key: string) { shown[id] = key; listeners.forEach((f) => f()); }
export function onHubShown(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }

// ---------------------------------------------------------------- opening pages
function openPage(ws: Opener, kind: HubView['kind'], ref: string, label: string, icon: string) {
  const h = hubOf(kind, ref);
  if (!h) { ws.open(kind, ref, label, icon); return; }
  showInHub(h.id, kind + '/' + ref);
  ws.open('hub', h.id, h.label, h.icon);
}
export function openHub(ws: Opener, id: string) { const h = hubById(id); if (h) ws.open('hub', h.id, h.label, h.icon); }
export function openAdmin(ws: Opener, id: string) {
  // The plant device registry (groups, gateways) is a tab of the Hardware Integration studio.
  if (id === 'devices') { showInHub('studio:hardware', 'devices'); ws.open('studio', 'hardware', 'Hardware Integration', 'chip'); return; }
  if (id === 'packages') { openPackages(ws); return; }
  const p = adminPage(id); openPage(ws, 'admin', p.id, p.label, p.icon);
}
// Build & Publish opened at one of its tabs (apps, server, android).
let buildTab = ''; const buildTabListeners = new Set<(t: string) => void>();
export function openBuild(ws: Opener, tab: string) { buildTab = tab; buildTabListeners.forEach((f) => f(tab)); openAdmin(ws, 'build'); }
export function takeBuildTab() { const t = buildTab; buildTab = ''; return t; }
export function onBuildTab(fn: (t: string) => void) { buildTabListeners.add(fn); return () => { buildTabListeners.delete(fn); }; }
// Build › Applications with chosen editions ticked (the toolbar's "Build APK" ticks only the Android edition).
let buildEditions: string[] | null = null; const buildEditionListeners = new Set<(e: string[]) => void>();
export function openBuildEditions(ws: Opener, editions: string[]) { buildEditions = editions; buildEditionListeners.forEach((f) => f(editions)); openBuild(ws, 'apps'); }
export function takeBuildEditions() { const e = buildEditions; buildEditions = null; return e; }
export function onBuildEditions(fn: (e: string[]) => void) { buildEditionListeners.add(fn); return () => { buildEditionListeners.delete(fn); }; }
// The Package Manager, shown in Administer › Applications › Packages (the Develop rail's Package Manager opens it there too).
export function openPackages(ws: Opener) { openPage(ws, 'packages', PKG.ref, PKG.label, PKG.icon); }
// link: a console page id, optionally with its tab ("security/sessions").
export function openServer(ws: Opener, link: string) {
  const [id, tab] = String(link || '').split('/');
  // Console links to pages the IDE shows elsewhere.
  if (id === 'monitoring' || id === 'license' || id === 'devices' || id === 'packages') { openAdmin(ws, id); return; }
  if (id === 'settings' || id === 'local') { openAdmin(ws, 'system'); return; } // Eagle Engine on this computer is part of the Eagle Engine section
  if (id === 'dashboard') { openAdmin(ws, 'monitoring'); return; }
  if (id === 'projects') { ws.open('studio', 'project', 'Business Project', 'folder'); return; }
  const p = serverPage(id);
  setNextTab(tab || null);
  openPage(ws, 'server', p.id, p.label, p.icon);
}
// Title of a page tab, for the window title and the status bar.
export function pageTitle(kind: string, ref: string): string {
  if (kind === 'hub') { const h = hubById(ref); return h ? h.section + ' › ' + h.label : ref; }
  if (kind === 'server') return 'Server › ' + serverPage(ref).title;
  const p = adminPage(ref);
  return (p.group === 'build' ? 'Build › ' : 'Administration › ') + p.title;
}
