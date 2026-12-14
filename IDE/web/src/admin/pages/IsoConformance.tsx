// ISO Conformance: live self-assessment of this installation against ISO/IEC 27001 (information security), ISO 9001
// (quality management), ISO 22400 (manufacturing KPIs) and the ISO data formats, with the evidence report, the
// audit-chain check, access reviews, design-change reviews, nonconformities with corrective action, and a KPI calculator.
import React, { useState } from 'react';
import { bridge, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtTime, FormDialog, InfoRows, Kpis, Loading, NoAccess, PageHead, Panel, Select, SideMenu, useAction, useLoad } from '@shared/ui';

export interface IsoCheck { id: string; standard: string; clause: string; title: string; status: 'pass' | 'warn' | 'fail' | 'info'; detail: string; evidence: any }
interface IsoGroup { id: string; standard: string; title: string; summary: Record<string, number>; score: number; checks: IsoCheck[] }
interface Assessment { generatedAt: string; installation: string | null; serverId: string; summary: Record<string, number>; score: number; groups: IsoGroup[]; ms: number; note: string }
interface DesignChange { source: string; id: number; item: string; kind: string; version: number; author: string | null; changedAt: string; status: string; reviewer: string | null; comment: string | null; decidedAt: string | null }
interface Nc { id: number; code: string; title: string; description: string | null; source: string; severity: string; status: string; owner: string | null; dueDate: string | null; containment: string | null; rootCause: string | null; correctiveAction: string | null; verification: string | null; reportedBy: string; actionBy: string | null; verifiedBy: string | null; createdAt: string; closedAt: string | null; overdue: boolean }
interface KpiDef { id: string; name: string; ref: string; unit: string; formula: string; inputs: string[]; good: string }

const STATUS: Record<string, string> = { pass: 'Conforms', warn: 'Attention', fail: 'Not conforming', info: 'Information' };
const BADGE: Record<string, string> = { pass: 'success', warn: 'warning', fail: 'failed', info: 'new' };
const MENU = [
  { id: 'overview', label: 'Overview', icon: 'chart' },
  { id: 'iso27001', label: 'ISO/IEC 27001 Security', icon: 'shield' },
  { id: 'iso9001', label: 'ISO 9001 Quality', icon: 'approve' },
  { id: 'design', label: 'Design Change Review', icon: 'history' },
  { id: 'ncr', label: 'Nonconformities & CAPA', icon: 'alert' },
  { id: 'iec62264', label: 'IEC 62264 / ISA-95', icon: 'sitemap' },
  { id: 'kpi', label: 'ISO 22400 KPIs', icon: 'gauge' }
];
const NC_FLOW = ['open', 'contained', 'analysed', 'actioned', 'closed'];
const NC_STEP: Record<string, { field: string; label: string }> = {
  contained: { field: 'containment', label: 'Containment (immediate action)' },
  analysed: { field: 'rootCause', label: 'Root cause' },
  actioned: { field: 'correctiveAction', label: 'Corrective action' },
  closed: { field: 'verification', label: 'Verification of effectiveness' }
};
const INPUT_LABEL: Record<string, string> = {
  PBT: 'Planned busy time', APT: 'Actual production time', PRT: 'Planned run time per unit', PQ: 'Produced quantity', GQ: 'Good quantity', SQ: 'Scrap quantity',
  RQ: 'Rework quantity', AUBT: 'Actual unit busy time', APWT: 'Actual personnel work time', APAT: 'Actual personnel attendance time', AUPT: 'Actual unit processing time',
  AOET: 'Actual order execution time', POQ: 'Planned order quantity', ADET: 'Actual unit delay time', AUST: 'Actual unit setup time', TBF: 'Times between failures', TTR: 'Times to restoration'
};

export function CheckList({ checks }: { checks: IsoCheck[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <table className="table compact iso-checks">
      <thead><tr><th style={{ width: 70 }}>Clause</th><th>Control</th><th>Finding</th><th style={{ width: 130 }}>Result</th></tr></thead>
      <tbody>{checks.map((c) => {
        const k = c.standard + c.id + c.clause;
        return (
          <React.Fragment key={k}>
            <tr className={c.evidence ? 'clickable' : ''} onClick={() => c.evidence && setOpen(open === k ? null : k)}>
              <td className="mono">{c.clause}</td><td><b>{c.title}</b></td><td>{c.detail}</td><td><Badge status={BADGE[c.status]}>{STATUS[c.status]}</Badge></td>
            </tr>
            {open === k ? <tr><td /><td colSpan={3}><pre className="iso-evidence">{JSON.stringify(c.evidence, null, 2)}</pre></td></tr> : null}
          </React.Fragment>
        );
      })}</tbody>
    </table>
  );
}

export default function IsoConformance() {
  const s = useSession();
  const { run, busy } = useAction();
  const [sec, setSec] = useState('overview');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const a = useLoad(() => get<Assessment>('/iso/conformance'), []);
  if (!s.can('iso.view')) return <div className="page"><NoAccess perm="iso.view" /></div>;
  const d = a.data;
  const group = (id: string) => (d ? d.groups.find((g) => g.id === id) || null : null);

  const exportEvidence = () => run('Evidence report', () => bridge.download({ path: '/api/iso/evidence', defaultName: 'eagle-iso-evidence-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'Evidence report', extensions: ['json'] }] })).then((r) => {
    if (r && r.saved) s.toast('Evidence report saved to ' + r.path, 'success');
  });
  const record = (kind: 'access-review' | 'internal-audit' | 'management-review') => {
    const titles = { 'access-review': 'Record Access Review', 'internal-audit': 'Record Internal Audit', 'management-review': 'Record Management Review' };
    const intro = {
      'access-review': 'Confirm that you reviewed every user account and its roles (ISO/IEC 27001 A.5.18). The current users and roles are stored with the record as evidence.',
      'internal-audit': 'Record an internal audit of the quality management system (ISO 9001 9.2): its scope and findings.',
      'management-review': 'Record a management review (ISO 9001 9.3): the inputs considered and the decisions taken.'
    };
    setDlg(<FormDialog title={titles[kind]} icon="approve" intro={intro[kind]} onClose={() => setDlg(null)} submitLabel="Record"
      fields={[{ key: 'note', label: kind === 'access-review' ? 'Findings and changes made' : 'Scope, findings and decisions', type: 'textarea', wide: true, required: kind !== 'access-review' }]}
      onSubmit={async (v) => { await post('/iso/reviews/' + kind, v); s.toast(titles[kind].replace('Record ', '') + ' recorded', 'success'); a.reload(); }} />);
  };
  const verifyChain = () => run('Audit chain', () => get<{ ok: boolean; checked: number; breaks: { id: number; reason: string }[] }>('/iso/audit-chain')).then((r) => {
    if (!r) return;
    if (r.ok) s.toast('Audit trail intact: ' + r.checked + ' records verified', 'success'); else s.toast('Audit trail broken at record ' + r.breaks[0].id + ': ' + r.breaks[0].reason, 'error');
  });

  let body: React.ReactNode;
  if (a.error) body = <ErrorBox error={a.error} />;
  else if (!d) body = <Loading />;
  else if (sec === 'overview') body = (
    <div className="col">
      <Panel title="Standards" icon="approve">
        <table className="table compact"><thead><tr><th>Standard</th><th>Scope</th><th className="num">Score</th><th className="num">Conforms</th><th className="num">Attention</th><th className="num">Not conforming</th></tr></thead>
          <tbody>{d.groups.map((g) => (
            <tr key={g.id} className="clickable" onClick={() => MENU.some((m) => m.id === g.id) && setSec(g.id)}>
              <td><b>{g.standard}</b></td><td>{g.title}</td><td className="num"><b>{g.score}%</b></td><td className="num">{g.summary.pass + g.summary.info}</td><td className="num">{g.summary.warn}</td><td className="num">{g.summary.fail}</td>
            </tr>
          ))}</tbody></table>
      </Panel>
      <Panel title="Needs attention" icon="alert">
        {(() => { const l = d.groups.reduce((x, g) => x.concat(g.checks), [] as IsoCheck[]).filter((c) => c.status === 'fail' || c.status === 'warn'); return l.length ? <CheckList checks={l} /> : <Empty icon="checkCircle">Every check conforms.</Empty>; })()}
      </Panel>
      <div className="note-box"><Icon name="info" size={16} /> {d.note} Assessed {fmtTime(d.generatedAt)} in {d.ms} ms.</div>
    </div>
  );
  else if (sec === 'iec62264') {
    const g = group(sec);
    body = !g ? <Empty icon="info">This standard is not assessed.</Empty> : (
      <Panel title={g.standard + ' · ' + g.title} icon="sitemap">
        <div className="note-box"><Icon name="info" size={16} /> Set the ISA-95 level of each device group (site, area, work centre, work unit) in Hardware Integration › Device groups.</div>
        <CheckList checks={g.checks} />
      </Panel>
    );
  } else if (sec === 'iso27001' || sec === 'iso9001') {
    const g = group(sec);
    body = !g ? <Empty icon="info">This standard is not assessed.</Empty> : (
      <Panel title={g.standard + ' · ' + g.title} icon={sec === 'iso27001' ? 'shield' : 'approve'} actions={sec === 'iso27001'
        ? <><Btn small icon="shield" disabled={!s.can('audit.view')} busy={busy === 'Audit chain'} onClick={verifyChain}>Verify Audit Trail</Btn><Btn small icon="users" disabled={!s.can('users.manage')} onClick={() => record('access-review')}>Record Access Review</Btn></>
        : <><Btn small icon="search" disabled={!s.can('quality.manage')} onClick={() => record('internal-audit')}>Record Internal Audit</Btn><Btn small icon="report" disabled={!s.can('quality.manage')} onClick={() => record('management-review')}>Record Management Review</Btn></>}>
        <CheckList checks={g.checks} />
      </Panel>
    );
  } else if (sec === 'design') body = <DesignReview onChange={a.reload} />;
  else if (sec === 'ncr') body = <Nonconformities onChange={a.reload} setDlg={setDlg} />;
  else if (sec === 'kpi') body = <KpiCalculator />;

  const sum = d ? d.summary : null;
  return (
    <div className="page">
      <PageHead icon="approve" title="ISO Conformance" subtitle="Live self-assessment against ISO/IEC 27001, ISO 9001, IEC 62264 and ISO 22400, with evidence for your auditor">
        <Btn icon="refresh" busy={a.loading} onClick={() => a.reload()}>Assess Again</Btn>
        <Btn kind="primary" icon="download" busy={busy === 'Evidence report'} disabled={!d} onClick={exportEvidence}>Export Evidence</Btn>
      </PageHead>
      <Kpis items={[
        { icon: 'approve', label: 'Conformance', value: d ? d.score + '%' : '-', color: !d ? 'slate' : d.score >= 90 ? 'green' : d.score >= 70 ? 'yellow' : 'red', sub: d ? d.groups.length + ' standards' : undefined },
        { icon: 'checkCircle', label: 'Conforms', value: sum ? sum.pass + sum.info : '-', color: 'green' },
        { icon: 'alert', label: 'Attention', value: sum ? sum.warn : '-', color: 'yellow' },
        { icon: 'x', label: 'Not conforming', value: sum ? sum.fail : '-', color: 'red' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr)' }}>
        <SideMenu title="ISO Standards" icon="approve" items={MENU} value={sec} onChange={setSec} />
        <div className="col scroll">{body}</div>
      </div>
      {dlg}
    </div>
  );
}

function DesignReview({ onChange }: { onChange(): void }) {
  const s = useSession();
  const { run, busy } = useAction();
  const [filter, setFilter] = useState('pending');
  const [days, setDays] = useState('90');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const l = useLoad(() => get<{ items: DesignChange[] }>('/iso/design-changes?days=' + days + (filter === 'pending' ? '&pending=1' : '')).then((r) => r.items), [filter, days]);
  const me = s.user ? s.user.username : '';
  const decide = (c: DesignChange, decision: 'approved' | 'rejected') => {
    const go = (comment: string) => run('Review', () => post('/iso/design-changes/' + c.source + '/' + c.id, { decision, comment }), decision === 'approved' ? 'Change approved' : 'Change rejected').then((r) => { if (r) { l.reload(); onChange(); } });
    if (decision === 'approved') go('');
    else setDlg(<FormDialog title="Reject Change" icon="reject" onClose={() => setDlg(null)} submitLabel="Reject" intro={c.item + ' v' + c.version + ' by ' + (c.author || '-')}
      fields={[{ key: 'comment', label: 'Reason', type: 'textarea', wide: true, required: true }]} onSubmit={async (v) => { await go(String(v.comment)); }} />);
  };
  return (
    <Panel title="Design Change Review · ISO 9001 8.3.4 / 8.3.6" icon="history" actions={<>
      <Select value={filter} onValue={setFilter} options={[{ value: 'pending', label: 'Waiting for review' }, { value: 'all', label: 'All changes' }]} />
      <Select value={days} onValue={setDays} options={[{ value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last year' }]} />
    </>}>
      <div className="note-box"><Icon name="info" size={16} /> Every saved version of a design is a change. A reviewer other than its author approves or rejects it.</div>
      {l.error ? <ErrorBox error={l.error} /> : !l.data ? <Loading /> : !l.data.length ? <Empty icon="checkCircle">{filter === 'pending' ? 'No change is waiting for review.' : 'No design changes in this period.'}</Empty> : (
        <table className="table compact"><thead><tr><th>Changed</th><th>Design</th><th className="num">Version</th><th>Author</th><th>Review</th><th /></tr></thead>
          <tbody>{l.data.map((c) => (
            <tr key={c.source + c.id}>
              <td>{fmtTime(c.changedAt)}</td><td>{c.item}</td><td className="num">v{c.version}</td><td>{c.author || '-'}</td>
              <td>{c.status === 'pending' ? <Badge status="pending">Waiting</Badge> : <><Badge status={c.status === 'approved' ? 'success' : 'failed'}>{c.status === 'approved' ? 'Approved' : 'Rejected'}</Badge> <span className="small">{c.reviewer}{c.comment ? ': ' + c.comment : ''}</span></>}</td>
              <td className="actions">{c.status === 'pending' ? (c.author === me ? <span className="small muted">Another reviewer needed</span> : <>
                <Btn small kind="success" icon="approve" disabled={!s.can('quality.manage') || !!busy} onClick={() => decide(c, 'approved')}>Approve</Btn>
                <Btn small kind="danger" icon="reject" disabled={!s.can('quality.manage') || !!busy} onClick={() => decide(c, 'rejected')}>Reject</Btn></>) : null}</td>
            </tr>
          ))}</tbody></table>
      )}
      {dlg}
    </Panel>
  );
}

function Nonconformities({ onChange, setDlg }: { onChange(): void; setDlg(n: React.ReactNode): void }) {
  const s = useSession();
  const [filter, setFilter] = useState('open');
  const [sel, setSel] = useState<number | null>(null);
  const l = useLoad(() => get<{ items: Nc[] }>('/iso/nonconformities?status=' + filter).then((r) => r.items), [filter]);
  const can = s.can('quality.manage');
  const users = useLoad(() => get<{ items: { username: string; active: boolean }[] }>('/users').then((r) => r.items.filter((u) => u.active).map((u) => u.username)).catch(() => [] as string[]), []);
  const done = () => { l.reload(); onChange(); };
  const report = () => setDlg(<FormDialog title="Report Nonconformity" icon="alert" onClose={() => setDlg(null)} submitLabel="Report" initial={{ severity: 'minor', source: 'process' }}
    fields={[
      { key: 'title', label: 'What does not meet the requirement', required: true, wide: true },
      { key: 'description', label: 'Description', type: 'textarea', wide: true },
      { key: 'source', label: 'Found in', type: 'select', options: [{ value: 'process', label: 'Process' }, { value: 'product', label: 'Product' }, { value: 'supplier', label: 'Supplier' }, { value: 'customer', label: 'Customer complaint' }, { value: 'audit', label: 'Audit' }, { value: 'equipment', label: 'Equipment' }, { value: 'other', label: 'Other' }] },
      { key: 'severity', label: 'Severity', type: 'select', options: [{ value: 'minor', label: 'Minor' }, { value: 'major', label: 'Major' }, { value: 'critical', label: 'Critical' }] },
      { key: 'owner', label: 'Owner', type: 'select', options: users.data || [] },
      { key: 'dueDate', label: 'Due date', type: 'date' }
    ]}
    onSubmit={async (v) => { const r = await post<Nc>('/iso/nonconformities', v); s.toast(r.code + ' reported', 'success'); done(); setSel(r.id); }} />);
  const nc = (l.data || []).find((x) => x.id === sel) || null;
  return (
    <div className="col">
      <Panel title="Nonconformities & Corrective Action · ISO 9001 10.2" icon="alert" actions={<>
        <Select value={filter} onValue={setFilter} options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, { value: 'all', label: 'All' }]} />
        <Btn small kind="primary" icon="plus" disabled={!can} onClick={report}>Report</Btn></>}>
        {l.error ? <ErrorBox error={l.error} /> : !l.data ? <Loading /> : !l.data.length ? <Empty icon="checkCircle">No {filter === 'all' ? '' : filter + ' '}nonconformities.</Empty> : (
          <table className="table compact"><thead><tr><th>Code</th><th>Title</th><th>Severity</th><th>Status</th><th>Owner</th><th>Due</th></tr></thead>
            <tbody>{l.data.map((x) => (
              <tr key={x.id} className={'clickable' + (x.id === sel ? ' selected' : '')} onClick={() => setSel(x.id)}>
                <td className="mono">{x.code}</td><td>{x.title}</td><td><Badge status={x.severity === 'minor' ? 'new' : x.severity === 'major' ? 'warning' : 'critical'}>{x.severity}</Badge></td>
                <td><Badge status={x.status === 'closed' ? 'closed' : 'pending'}>{x.status}</Badge></td><td>{x.owner || '-'}</td><td>{x.dueDate ? String(x.dueDate).slice(0, 10) : '-'}{x.overdue ? <> <Badge status="failed">Overdue</Badge></> : null}</td>
              </tr>
            ))}</tbody></table>
        )}
      </Panel>
      {nc ? <NcDetail nc={nc} can={can} onDone={done} /> : null}
    </div>
  );
}

function NcDetail({ nc, can, onDone }: { nc: Nc; can: boolean; onDone(): void }) {
  const s = useSession();
  const { run, busy } = useAction();
  const i = NC_FLOW.indexOf(nc.status);
  const next = NC_FLOW[i + 1];
  const step = next ? NC_STEP[next] : null;
  const [text, setText] = useState('');
  React.useEffect(() => { setText(''); }, [nc.id, nc.status]);
  const advance = () => step && run('Advance', () => put<Nc>('/iso/nonconformities/' + nc.id, { [step.field]: text, status: next }), nc.code + ' is ' + next).then((r) => { if (r) onDone(); });
  return (
    <Panel title={nc.code + ' · ' + nc.title} icon="alert">
      <div className="iso-flow">{NC_FLOW.map((f, k) => <span key={f} className={k < i ? 'done' : k === i ? 'now' : ''}>{k <= i ? <Icon name="check" size={12} /> : null}{f}</span>)}</div>
      <InfoRows rows={[
        ['Reported', nc.reportedBy + ', ' + fmtTime(nc.createdAt)], ['Found in', nc.source], ['Description', nc.description || '-'],
        ['Containment', nc.containment || '-'], ['Root cause', nc.rootCause || '-'], ['Corrective action', nc.correctiveAction ? nc.correctiveAction + (nc.actionBy ? ' (' + nc.actionBy + ')' : '') : '-'],
        ['Verification', nc.verification ? nc.verification + ' (' + nc.verifiedBy + ', ' + fmtTime(nc.closedAt) + ')' : '-']
      ]} />
      {step && can ? (
        <div className="iso-step">
          <label>{step.label}</label>
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          {next === 'closed' && (nc.actionBy === (s.user && s.user.username)) ? <div className="small muted">Someone other than {nc.actionBy} must verify the corrective action.</div> : null}
          <Btn kind="primary" icon="chevronRight" disabled={!text.trim()} busy={busy === 'Advance'} onClick={advance}>{next === 'closed' ? 'Verify and close' : 'Record and move to ' + next}</Btn>
        </div>
      ) : null}
    </Panel>
  );
}

function KpiCalculator() {
  const defs = useLoad(() => get<{ items: KpiDef[] }>('/iso/kpis').then((r) => r.items), []);
  const [id, setId] = useState('oee');
  const [vals, setVals] = useState<Record<string, string>>({ PBT: '480', APT: '420', PRT: '1', PQ: '380', GQ: '361' });
  const [res, setRes] = useState<any>(null);
  const { run, busy } = useAction();
  if (defs.error) return <ErrorBox error={defs.error} />;
  if (!defs.data) return <Loading />;
  const k = defs.data.find((x) => x.id === id) || defs.data[0];
  const list = (v: string) => v.split(/[\s,;]+/).filter(Boolean).map(Number);
  const calc = () => run('Calculate', () => post<any>('/iso/kpis/' + k.id, { values: k.inputs.reduce((o, n) => Object.assign(o, { [n]: n === 'TBF' || n === 'TTR' ? list(vals[n] || '') : vals[n] === undefined || vals[n] === '' ? null : Number(vals[n]) }), {} as Record<string, any>) })).then((r) => r && setRes(r));
  return (
    <Panel title="ISO 22400-2 KPI Calculator" icon="gauge">
      <div className="note-box"><Icon name="info" size={16} /> Key performance indicators for manufacturing operations management. The same definitions are available to dashboards and to expressions as kpi("oee", ...).</div>
      <div className="form-grid">
        <label className="field wide"><span>Indicator</span><Select value={k.id} onValue={(v) => { setId(v); setRes(null); }} options={defs.data.map((x) => ({ value: x.id, label: x.name }))} /></label>
        <div className="field wide small muted">{k.ref} · {k.formula} · higher is {k.good === 'higher' ? 'better' : 'worse'}</div>
        {k.inputs.map((n) => (
          <label key={n} className="field"><span>{INPUT_LABEL[n] || n} ({n})</span>
            <input className="input" value={vals[n] || ''} placeholder={n === 'TBF' || n === 'TTR' ? 'e.g. 120, 95, 140' : ''} inputMode="decimal" onChange={(e) => setVals(Object.assign({}, vals, { [n]: e.target.value }))} /></label>
        ))}
      </div>
      <div className="row gap mt"><Btn kind="primary" icon="sigma" busy={busy === 'Calculate'} onClick={calc}>Calculate</Btn>
        {res ? <span className="iso-kpi-result"><b>{res.value === null ? 'Not computable' : res.percent !== null ? res.percent + ' %' : res.value}</b>{res.missing.length ? <span className="small muted"> — missing: {res.missing.join(', ')}</span> : null}</span> : null}</div>
    </Panel>
  );
}
