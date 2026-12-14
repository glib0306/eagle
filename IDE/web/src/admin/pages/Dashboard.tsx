// Administer › Needs attention, and helpers the administration pages share (opening a page with an action, labels).
import { useEffect, useState } from 'react';
import { bridge, get } from '../api';
import { Icon } from '@shared/icons';
import { PageId, useSession, useTopic } from '../store';
import { Btn, ErrorBox, fmtTime, label, Loading, PageHead, Panel, useLoad } from '@shared/ui';

export function useClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return now;
}

export function Clock() {
  const now = useClock();
  return <div className="clock"><Icon name="calendar" size={26} /><div><span>System Date & Time</span><b>{fmtTime(now)}</b></div></div>;
}

// Opens another page with an action for it (the page starts that dialog when it opens).
export function consumeArg(arg: any, action: string, fn: () => void) {
  if (arg && arg.action === action && !arg.done) { arg.done = true; fn(); }
}

// Needs attention: only what an administrator should look at now, each with a link to the section that fixes it.
// The counts, monitoring and recent changes live in their own sections (and Operate › Health / Logs).
interface Attn { tone: 'crit' | 'warn' | 'info'; title: string; detail: string; page: PageId; action: string; arg?: any }
export default function Dashboard() {
  const s = useSession();
  const o = useLoad(() => get<any>('/admin/overview'), []);
  const lic = useLoad(() => bridge.license(), []);
  const bk = useLoad(() => (s.can('settings.view') ? get<any>('/backups') : Promise.resolve(null)), []);
  const iso = useLoad(() => (s.can('iso.view') ? get<any>('/iso/conformance') : Promise.resolve(null)), []);
  useTopic(['audit'], () => { o.reload(); bk.reload(); }, [o.reload, bk.reload]);
  const reload = () => { o.reload(); lic.reload(); bk.reload(); iso.reload(); };
  const items: Attn[] = [];
  if (lic.data && !lic.data.licensed) items.push({ tone: 'crit', title: 'Eagle Engine is not licensed', detail: lic.data.message || '', page: 'license', action: 'Open License' });
  const p = o.data ? o.data.platform : null; const c = o.data ? o.data.counts : null;
  if (p && p.database.status !== 'normal') items.push({ tone: 'crit', title: 'The database does not answer', detail: p.database.error || 'BizDB on MySQL 5.6', page: 'monitoring', action: 'Open Health' });
  const failed = p ? (p.execution.failed24h || 0) : 0;
  if (failed) items.push({ tone: 'warn', title: failed + ' execution' + (failed === 1 ? '' : 's') + ' failed in the last 24 hours', detail: 'Activities, scripts or workflows ended with an error', page: 'monitoring', action: 'Open Health' });
  if (c && c.devices > c.onlineDevices) items.push({ tone: 'warn', title: (c.devices - c.onlineDevices) + ' of ' + c.devices + ' devices are not online', detail: 'PLCs, sensors and gateways that do not answer', page: 'monitoring', action: 'Open Health' });
  if (bk.data) {
    const done = (bk.data.items || []).filter((x: any) => x.status === 'completed');
    const ageH = done[0] && done[0].finishedAt ? (Date.now() - new Date(done[0].finishedAt).getTime()) / 3600e3 : null;
    if (!bk.data.running && (ageH === null || ageH > 48 || !bk.data.schedule.enabled)) items.push({ tone: 'warn', title: ageH === null ? 'No backup of BizDB yet' : !bk.data.schedule.enabled ? 'Scheduled backups are turned off' : 'The last backup is ' + Math.round(ageH / 24) + ' days old', detail: 'Data is at risk until a recent backup exists', page: 'backup', action: 'Open Backup & Recovery' });
  }
  if (iso.data && iso.data.summary) {
    const sum = iso.data.summary;
    if (sum.fail) items.push({ tone: 'crit', title: sum.fail + ' ISO control' + (sum.fail === 1 ? '' : 's') + ' not conforming', detail: 'ISO/IEC 27001, ISO 9001, IEC 62264, ISO 22400', page: 'iso', action: 'Open ISO Conformance' });
    if (sum.warn) items.push({ tone: 'warn', title: sum.warn + ' ISO finding' + (sum.warn === 1 ? '' : 's') + ' need attention', detail: 'Reviews, audits or records still to do', page: 'iso', action: 'Open ISO Conformance' });
  }
  if (c && !c.enterprises) items.push({ tone: 'info', title: 'No enterprise is registered yet', detail: 'Personnel, organizations and business registrations belong to an enterprise', page: 'enterprise', action: 'Register Enterprise', arg: { action: 'new' } });
  const loading = !o.data && !o.error;
  return (
    <div className="page">
      <PageHead icon="alert" title="Needs attention" subtitle="What to look at now. Everything else is in the sections on the left."><Btn icon="refresh" onClick={reload}>Refresh</Btn></PageHead>
      {o.error ? <ErrorBox error={o.error} /> : null}
      <Panel title={items.length ? items.length + ' item' + (items.length === 1 ? '' : 's') : 'All clear'} icon={items.length ? 'alert' : 'checkCircle'}>
        {loading ? <Loading /> : items.length ? (
          <div className="attn-list">{items.map((i) => (
            <div key={i.title} className={'attn attn-' + i.tone}>
              <Icon name={i.tone === 'info' ? 'info' : 'alert'} size={18} />
              <div className="grow"><b>{i.title}</b>{i.detail ? <span className="dim">{i.detail}</span> : null}</div>
              {s.can(pagePerm(i.page)) ? <Btn small onClick={() => s.go(i.page, i.arg)}>{i.action}</Btn> : null}
            </div>
          ))}</div>
        ) : <div className="empty"><Icon name="checkCircle" size={28} />Nothing needs attention.</div>}
      </Panel>
    </div>
  );
}

export function pagePerm(p: PageId): string {
  return ({ dashboard: 'server.view', enterprise: 'enterprise.view', organization: 'enterprise.view', users: 'users.view', roles: 'users.view', business: 'business.view', packages: 'packages.view', erp: 'appconfig.view', mes: 'appconfig.view', devices: 'devices.view', monitoring: 'monitoring.view', backup: 'settings.view', updates: 'packages.view', audit: 'audit.view', system: 'server.view' } as Record<string, string>)[p];
}

// "business.register" -> "Register Business", "user.create" -> "Create User".
export function actionLabel(a: string): string {
  const parts = String(a || '').split('.');
  if (parts.length < 2) return label(a);
  const verb = parts[parts.length - 1]; const obj = parts.slice(0, -1).join(' ');
  return label(verb) + ' ' + obj.replace(/(^|\s)\S/g, (x) => x.toUpperCase());
}
