// Modules (Odoo-style), in the Package Manager: the local module store (a folder of package files on the server),
// installing a module together with the packages it needs, the extensions installed packages make to other packages'
// resources, and the extension editor of the build dialog (what a package adds to or changes in a resource of a
// package it depends on, chosen from that resource instead of typed).
import React, { useMemo, useState } from 'react';
import { get, post, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Select, Field, Modal, Empty, ErrorBox, Badge, Loading, Input, useRun } from '../ui';
import { Icon } from '@shared/icons';
import ValueForm from '../lib/ValueForm';
import { useExpert } from '../lib/expert';

export interface PlanStep { name: string; version: string; id: number | null; file: string | null; action: string; reason: string }
export interface Plan { steps: PlanStep[]; problems: string[] }

// ---------------------------------------------------------------- install with dependencies
// Shows what installing takes (the packages it needs first) and installs them all.
export function InstallPlanDialog({ pkgId, title, onClose, onDone }: { pkgId: number; title: string; onClose(): void; onDone(): void }) {
  const ws = useWs();
  const plan = useLoad(() => get<Plan>('/packages/' + pkgId + '/plan'), [pkgId]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = plan.data;
  const ok = p && !p.problems.length && p.steps.length;
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post<{ installed: { name: string; version: string; action: string; extensionResult?: any }[] }>('/packages/' + pkgId + '/install-all');
      r.installed.forEach((x) => ws.log('success', 'Packages', x.name + '@' + x.version + ' ' + (x.action === 'install' ? 'installed' : x.action + 'd') +
        (x.extensionResult ? ' · extends ' + x.extensionResult.rebuilt.map((e: any) => e.code).join(', ') : '')));
      ws.refresh(); onDone(); onClose();
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={'Install ' + title} icon="download" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!ok} onClick={go}>{p && p.steps.length > 1 ? 'Install ' + p.steps.length + ' packages' : 'Install'}</Btn></>}>
      {plan.error ? <ErrorBox error={plan.error} /> : null}
      {err ? <ErrorBox error={err} /> : null}
      {!p ? <Loading /> : (
        <>
          {p.problems.length ? <ErrorBox error={'It cannot be installed: ' + p.problems.join(' | ')} /> : null}
          {p.steps.length ? <>
            <p className="dim small">{p.steps.length > 1 ? 'These packages are installed in this order (each one after the packages it needs):' : 'Nothing else is needed.'}</p>
            <table className="grid-table"><thead><tr><th>#</th><th>Package</th><th>Version</th><th>Action</th><th>From</th><th>Why</th></tr></thead>
              <tbody>{p.steps.map((s, i) => <tr key={s.name}><td>{i + 1}</td><td><b>{s.name}</b></td><td className="mono">{s.version}</td><td><Badge status={s.action === 'install' ? 'completed' : 'pending'}>{s.action}</Badge></td>
                <td className="small">{s.file ? <><Icon name="folder" size={12} /> module store</> : 'registered'}</td><td className="dim small">{s.reason}</td></tr>)}</tbody></table>
          </> : null}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- module store
interface StoreItem { file: string; sizeBytes: number; modifiedAt: string | null; standard?: boolean; name: string | null; version: string | null; description: string; category: string; tagline: string; author: string; icon: string;
  dependencies: Record<string, string>; valid: boolean; errors?: string[]; contents?: { resources: number; activities: number; workflows: number; extensions: number; setup: boolean };
  registered: { id: number; status: string; same: boolean } | null; installedVersion: string | null }

export function ModuleStore({ onChanged, onOpen }: { onChanged(): void; onOpen(id: number): void }) {
  const ws = useWs();
  const store = useLoad(() => get<{ folder: string; items: StoreItem[] }>('/packages/store'), []);
  const { run, busy } = useRun('Packages');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [installing, setInstalling] = useState<{ id: number; title: string } | null>(null);
  const items = store.data ? store.data.items : [];
  const cats = useMemo(() => Array.from(new Set(items.map((x) => x.category || 'Other'))).sort(), [items]);
  const shown = items.filter((x) => (!cat || (x.category || 'Other') === cat) && (!q || ((x.name || x.file) + ' ' + x.description + ' ' + x.tagline + ' ' + x.author).toLowerCase().indexOf(q.toLowerCase()) >= 0));
  const canDeploy = ws.can('packages.deploy'); const canManage = ws.can('packages.manage') && ws.allows('packages');
  const register = (x: StoreItem) => run('Register ' + x.file, async () => {
    const p = await post<{ id: number; name: string; version: string }>('/packages/store/import', { file: x.file });
    ws.log('success', 'Packages', 'Registered ' + p.name + '@' + p.version + ' from the module store'); store.reload(); onChanged(); return p;
  });
  const install = async (x: StoreItem) => {
    let id = x.registered ? x.registered.id : null;
    if (!id) { const p = await register(x); if (!p) return; id = p.id; }
    setInstalling({ id, title: x.name + ' ' + x.version });
  };
  const state = (x: StoreItem) => !x.valid ? <Badge status="failed">not valid</Badge>
    : x.installedVersion === x.version ? <Badge status="completed">installed</Badge>
      : x.installedVersion ? <Badge status="pending">{x.installedVersion} installed</Badge>
        : x.registered ? <Badge status="info">registered</Badge> : <Badge status="disabled">new</Badge>;
  return (
    <div className="module-store scroll">
      <div className="store-head">
        <Input placeholder="Search modules" value={q} onValue={setQ} />
        <select value={cat} onChange={(e) => setCat(e.target.value)} title="Category"><option value="">All categories</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <span className="grow" />
        {store.data ? <span className="dim small" title="Put package files (.epkg) in this folder of the server to offer them here"><Icon name="folder" size={12} /> {store.data.folder}</span> : null}
        <Btn small icon="refresh" onClick={store.reload}>Refresh</Btn>
      </div>
      {store.error ? <ErrorBox error={store.error} /> : null}
      {store.loading && !store.data ? <Loading /> : null}
      {store.data && !items.length ? <Empty icon="package">The module store is empty. Copy package files (.epkg) into {store.data.folder} on the server; nothing is downloaded.</Empty> : null}
      <div className="store-grid">
        {shown.map((x) => (
          <div key={x.file} className={'store-card' + (x.valid ? '' : ' bad')}>
            <div className="store-top"><span className="store-icon"><Icon name={x.icon || 'package'} size={22} /></span>
              <div className="grow"><b>{x.name || x.file}</b> <span className="mono dim">{x.version || ''}</span><div className="dim small">{x.category || 'Other'}{x.author ? ' · ' + x.author : ''}{x.standard ? <span className="badge store-standard" title="Ships with Eagle Engine">Standard</span> : null}</div></div>{state(x)}</div>
            <div className="store-text">{x.tagline || x.description || <span className="dim">No description</span>}</div>
            {x.valid && x.contents ? <div className="store-meta dim small">
              {x.contents.resources} resources · {x.contents.activities} activities · {x.contents.workflows} workflows{x.contents.extensions ? ' · extends ' + x.contents.extensions : ''}{x.contents.setup ? ' · setup' : ''}
            </div> : null}
            {Object.keys(x.dependencies || {}).length ? <div className="store-deps small"><Icon name="link" size={12} /> needs {Object.keys(x.dependencies).map((k) => k + ' ' + x.dependencies[k]).join(', ')}</div> : null}
            {x.errors ? <div className="store-errors small">{x.errors.slice(0, 3).join(' · ')}</div> : null}
            <div className="store-actions">
              {x.registered ? <Btn small icon="eye" onClick={() => onOpen(x.registered!.id)}>Details</Btn>
                : <Btn small icon="plus" disabled={!x.valid || !canManage} busy={busy === 'Register ' + x.file} title={canManage ? 'Register it with this server without installing' : 'Needs packages.manage'} onClick={() => register(x)}>Register</Btn>}
              <Btn small kind="primary" icon="download" disabled={!x.valid || x.installedVersion === x.version || !canDeploy || (!x.registered && !canManage)}
                title={!canDeploy ? 'Needs packages.deploy' : ''} onClick={() => install(x)}>{x.installedVersion && x.installedVersion !== x.version ? 'Upgrade' : 'Install'}</Btn>
            </div>
          </div>
        ))}
      </div>
      {installing ? <InstallPlanDialog pkgId={installing.id} title={installing.title} onClose={() => setInstalling(null)} onDone={() => { store.reload(); onChanged(); }} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- installed extensions
interface ExtRow { kind: string; code: string; resourceName: string | null; owner: string | null; packageName: string; description: string; ops: ExtOp[] }
export interface ExtOp { op: string; at?: string; value?: any }
const OP_LABEL: Record<string, string> = { append: 'Add at the end of', prepend: 'Add at the start of', insertBefore: 'Add before', insertAfter: 'Add after', merge: 'Change fields of', replace: 'Replace', remove: 'Remove' };
const valueLabel = (v: any) => (v && typeof v === 'object' && !Array.isArray(v) ? (v.name || v.id || v.code || v.label || v.title || Object.keys(v).slice(0, 3).join(', ')) : Array.isArray(v) ? v.length + ' items' : String(v));
export const describeOp = (o: ExtOp) => (OP_LABEL[o.op] || o.op) + ' ' + (o.at || 'the resource') + (o.op === 'remove' ? '' : ': ' + valueLabel(o.value));

export function Extensions() {
  const list = useLoad(() => get<{ items: ExtRow[] }>('/packages/extensions'), []);
  const [open, setOpen] = useState<string | null>(null);
  if (list.error) return <div className="pad"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <Loading />;
  const items = list.data.items;
  return (
    <div className="pad scroll">
      <p className="dim small">An extension is a package changing a resource another package owns, without copying it. The resource keeps its own content; every application, data model and report sees it with the extensions applied, and they stay when the owner is upgraded.</p>
      {items.length ? <table className="grid-table hover"><thead><tr><th>Resource</th><th>Owner</th><th>Extended by</th><th>What it does</th><th>Steps</th></tr></thead>
        <tbody>{items.map((x) => { const k = x.kind + ':' + x.code + ':' + x.packageName; return (
          <React.Fragment key={k}>
            <tr className="clickable" onClick={() => setOpen(open === k ? null : k)}><td><Badge status="info">{x.kind}</Badge> <span className="mono">{x.code}</span> <span className="dim">{x.resourceName || ''}</span></td>
              <td>{x.owner || '-'}</td><td><b>{x.packageName}</b></td><td>{x.description || <span className="dim">-</span>}</td><td>{x.ops.length} <Icon name={open === k ? 'chevronDown' : 'chevronRight'} size={12} /></td></tr>
            {open === k ? <tr><td colSpan={5}><ol className="ext-steps">{x.ops.map((o, i) => <li key={i}>{describeOp(o)}</li>)}</ol></td></tr> : null}
          </React.Fragment>); })}</tbody></table>
        : <Empty icon="layers">No installed package extends another package's resources.</Empty>}
    </div>
  );
}

// ---------------------------------------------------------------- extension editor (build dialog)
// Where a step applies, from the target's own content: its lists, and the items of each list by their name / id / code.
const KEYS = ['name', 'id', 'code', 'label'];
interface Spot { path: string; label: string; list: boolean; sample?: any }
export function spotsOf(content: any): Spot[] {
  const out: Spot[] = [{ path: '', label: '(the resource itself)', list: false }];
  const walk = (v: any, path: string, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 4) return;
    Object.keys(v).forEach((f) => {
      const x = v[f]; const p = path ? path + '/' + f : f;
      if (Array.isArray(x)) {
        out.push({ path: p, label: p + ' (list)', list: true, sample: x.find((i) => i && typeof i === 'object') });
        x.forEach((it) => {
          if (!it || typeof it !== 'object') return;
          const key = KEYS.find((k) => it[k] !== undefined && typeof it[k] !== 'object');
          if (!key) return;
          const ip = p + '[' + key + '=' + it[key] + ']';
          out.push({ path: ip, label: ip, list: false });
          walk(it, ip, depth + 1);
        });
      } else if (x && typeof x === 'object') { out.push({ path: p, label: p, list: false }); walk(x, p, depth + 1); }
    });
  };
  walk(content, '', 0);
  return out;
}

interface ExtDraft { kind: string; code: string; description?: string; ops: ExtOp[] }
interface Target { id: number; kind: string; code: string; name: string; packageName: string }

export function ExtensionEditor({ value, onChange, dependencies }: { value: ExtDraft[]; onChange(v: ExtDraft[]): void; dependencies: string[] }) {
  const expert = useExpert();
  const pkgs = useLoad(() => get<{ items: { id: number; name: string; status: string }[] }>('/packages?status=installed'), []);
  const res = useLoad(() => get<{ items: { id: number; kind: string; code: string; name: string; packageId: number | null }[] }>('/resources'), []);
  const [pick, setPick] = useState('');
  const byId = new Map((pkgs.data ? pkgs.data.items : []).map((p) => [p.id, p.name]));
  // Resources of installed packages; the ones of the declared dependencies first.
  const targets: Target[] = (res.data ? res.data.items : []).filter((r) => r.packageId && byId.has(r.packageId))
    .map((r) => ({ id: r.id, kind: r.kind, code: r.code, name: r.name, packageName: byId.get(r.packageId!) as string }))
    .sort((a, b) => Number(dependencies.indexOf(b.packageName) >= 0) - Number(dependencies.indexOf(a.packageName) >= 0) || a.packageName.localeCompare(b.packageName) || a.code.localeCompare(b.code));
  const list = value || [];
  const set = (i: number, d: ExtDraft) => onChange(list.map((x, j) => (j === i ? d : x)));
  const add = () => {
    const t = targets.find((x) => String(x.id) === pick);
    if (!t || list.some((x) => x.kind === t.kind && x.code === t.code)) return;
    onChange(list.concat([{ kind: t.kind, code: t.code, description: '', ops: [] }])); setPick('');
  };
  return (
    <div className="pkg-setup">
      <h4>Extensions <small className="dim">(change resources of packages this one depends on, without copying them)</small></h4>
      {list.map((x, i) => {
        const t = targets.find((r) => r.kind === x.kind && r.code === x.code);
        const missing = t && dependencies.indexOf(t.packageName) < 0;
        return <ExtensionCard key={x.kind + ':' + x.code} draft={x} target={t} warn={missing ? 'Add ' + t!.packageName + ' to the dependencies' : ''} expert={expert}
          onChange={(d) => set(i, d)} onRemove={() => onChange(list.filter((_, j) => j !== i))} />;
      })}
      <div className="row gap">
        <Select value={pick} onValue={setPick} placeholder="(resource of an installed package)" options={targets.map((r) => ({ value: String(r.id), label: r.packageName + ' › ' + r.kind + ' ' + r.code + ' · ' + r.name }))} />
        <Btn small icon="plus" disabled={!pick} onClick={add}>Extend</Btn>
      </div>
    </div>
  );
}

function ExtensionCard({ draft, target, warn, expert, onChange, onRemove }: { draft: ExtDraft; target?: Target; warn: string; expert: boolean; onChange(d: ExtDraft): void; onRemove(): void }) {
  const content = useLoad(() => (target ? get<{ content: any; effectiveContent?: any }>('/resources/' + target.id).then((r) => r.content) : Promise.resolve(null)), [target && target.id]);
  const spots = useMemo(() => (content.data ? spotsOf(content.data) : []), [content.data]);
  const setOp = (i: number, p: Partial<ExtOp>) => onChange(Object.assign({}, draft, { ops: draft.ops.map((o, j) => (j === i ? Object.assign({}, o, p) : o)) }));
  const ops = [{ value: 'append', label: 'Add at the end of a list' }, { value: 'prepend', label: 'Add at the start of a list' }, { value: 'insertAfter', label: 'Add after an item' }, { value: 'insertBefore', label: 'Add before an item' },
    { value: 'merge', label: 'Change fields' }, { value: 'replace', label: 'Replace an item' }].concat(draft.kind === 'datamodel' ? [] : [{ value: 'remove', label: 'Remove an item' }]);
  const fits = (op: string, s: Spot) => (op === 'append' || op === 'prepend' ? s.list : op === 'merge' || op === 'replace' ? !s.list : !s.list && /\]$/.test(s.path));
  return (
    <div className="ext-card">
      <div className="row gap"><Icon name="layers" size={14} /><b>{draft.kind} {draft.code}</b><span className="dim small">{target ? 'of ' + target.packageName : 'not installed here'}</span><span className="grow" />
        <button className="x" title="Remove this extension" onClick={onRemove}><Icon name="trash" size={12} /></button></div>
      {warn ? <div className="lic-hint small"><Icon name="info" size={12} /> {warn}</div> : null}
      <Field label="What it does" wide><Input value={draft.description || ''} placeholder="e.g. Adds weight to items" onValue={(v) => onChange(Object.assign({}, draft, { description: v }))} /></Field>
      {content.error ? <ErrorBox error={content.error} /> : null}
      {draft.ops.map((o, i) => {
        const spot = spots.find((s) => s.path === (o.at || ''));
        const choices = spots.filter((s) => fits(o.op, s));
        return (
          <div key={i} className="ext-step">
            <span className="ext-num">{i + 1}</span>
            <div className="grow">
              <div className="row gap wrap">
                <Select value={o.op} onValue={(v) => setOp(i, { op: v, value: v === 'remove' ? undefined : o.value === undefined ? {} : o.value })} options={ops} />
                <Select value={o.at || ''} onValue={(v) => setOp(i, { at: v })} placeholder="(where)" options={(spot || !o.at ? choices : choices.concat([{ path: o.at, label: o.at + ' (not in the resource)', list: false }])).map((s) => ({ value: s.path, label: s.label }))} />
                {(o.op === 'append' || o.op === 'prepend') && spot && spot.sample ? <Btn small icon="copy" title="Start from a copy of an item of this list" onClick={() => setOp(i, { value: JSON.parse(JSON.stringify(spot.sample)) })}>Like an existing item</Btn> : null}
                {expert ? <Input value={o.at || ''} placeholder="path" onValue={(v) => setOp(i, { at: v })} /> : null}
                <span className="grow" />
                <button className="x" title="Remove this step" onClick={() => onChange(Object.assign({}, draft, { ops: draft.ops.filter((_, j) => j !== i) }))}><Icon name="trash" size={12} /></button>
              </div>
              {o.op !== 'remove' ? <ValueForm value={o.value === undefined ? {} : o.value} onValue={(v) => setOp(i, { value: v })} /> : null}
            </div>
          </div>
        );
      })}
      <Btn small icon="plus" disabled={!target} onClick={() => onChange(Object.assign({}, draft, { ops: draft.ops.concat([{ op: 'append', at: '', value: {} }]) }))}>Add step</Btn>
    </div>
  );
}
