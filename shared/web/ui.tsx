// Building blocks shared by the Eagle IIMS pages (Eagle IIMS IDE, App Runtime, QRGenerator) (layout of the mockups: page header, KPI tiles,
// panels, lists, dialogs, charts). Each application provides its session (@app/store) and its file bridge (@app/api).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icons';
import { errorText, saveTextFile } from '@app/api';
import { useSession } from '@app/store';

// ---------------------------------------------------------------- data loading and actions
export function useLoad<T>(fn: () => Promise<T>, deps: any[]): { data: T | null; error: string | null; loading: boolean; reload(): Promise<void>; setData(v: T): void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    try { const v = await fn(); if (my === seq.current) { setData(v); setError(null); } }
    catch (e: any) { if (my === seq.current) setError(errorText(e)); }
    finally { if (my === seq.current) setLoading(false); }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

// Runs an administrative action: busy state, success toast, error toast with the server's details.
export function useAction() {
  const { toast } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(label: string, fn: () => Promise<T>, okText?: string): Promise<T | undefined> => {
    setBusy(label);
    try { const r = await fn(); if (okText) toast(okText, 'success'); return r; }
    catch (e: any) { toast(label + ': ' + errorText(e), 'error'); return undefined; }
    finally { setBusy(null); }
  }, [toast]);
  return { run, busy };
}

// ---------------------------------------------------------------- basic controls
export function Btn(p: { icon?: string; children?: React.ReactNode; onClick?: (e: React.MouseEvent) => void; kind?: 'primary' | 'plain' | 'danger' | 'success' | 'ghost'; disabled?: boolean; title?: string; busy?: boolean; small?: boolean; active?: boolean; type?: 'button' | 'submit'; className?: string }) {
  return (
    <button type={p.type || 'button'} className={'btn ' + (p.kind || 'plain') + (p.small ? ' small' : '') + (p.active ? ' active' : '') + (p.children ? '' : ' icon-only') + (p.className ? ' ' + p.className : '')}
      onClick={p.onClick} disabled={p.disabled || p.busy} title={p.title}>
      {p.busy ? <span className="spin" /> : p.icon ? <Icon name={p.icon} size={p.small ? 14 : 18} /> : null}
      {p.children}
    </button>
  );
}

export function Toggle({ value, onValue, disabled, title }: { value: boolean; onValue(v: boolean): void; disabled?: boolean; title?: string }) {
  return <button type="button" title={title} className={'toggle' + (value ? ' on' : '')} onClick={() => !disabled && onValue(!value)} disabled={disabled}><i /></button>;
}

export function Badge({ status, children }: { status: string; children?: React.ReactNode }) {
  return <span className={'badge ' + statusClass(status)}>{children || label(status)}</span>;
}

export function statusClass(s: string): string {
  const v = String(s || '').toLowerCase();
  if (['active', 'online', 'running', 'installed', 'deployed', 'ok', 'normal', 'success', 'completed', 'enabled', 'connected', 'good', 'new', 'protected', 'verified'].indexOf(v) >= 0) return 'green';
  if (['failed', 'failure', 'offline', 'error', 'disabled', 'invalid', 'denied', 'violation', 'critical'].indexOf(v) >= 0) return 'red';
  if (['suspended', 'warning', 'warn', 'stopped', 'paused', 'queued', 'pending', 'update', 'manual', 'leave', 'locked', 'running-backup', 'connecting'].indexOf(v) >= 0) return 'yellow';
  if (['inactive', 'uninstalled', 'superseded', 'left', 'older', 'unsupported', 'closed', 'unknown'].indexOf(v) >= 0) return 'gray';
  return 'blue';
}

export function label(s: string): string { const t = String(s || ''); return t ? t.charAt(0).toUpperCase() + t.slice(1).replace(/[-_]/g, ' ') : '-'; }

export function Search({ value, onValue, placeholder, onFilter, filterOn }: { value: string; onValue(v: string): void; placeholder?: string; onFilter?(): void; filterOn?: boolean }) {
  return (
    <div className="search-row">
      <label className="search"><Icon name="search" size={16} /><input value={value} placeholder={placeholder || 'Search...'} onChange={(e) => onValue(e.target.value)} /></label>
      {onFilter ? <button className={'filter-btn' + (filterOn ? ' on' : '')} onClick={onFilter} title="Filter"><Icon name="filter" size={18} /></button> : null}
    </div>
  );
}

export function Select({ value, onValue, options, disabled, placeholder, className }: { value: any; onValue(v: string): void; options: (string | { value: string | number; label: string })[]; disabled?: boolean; placeholder?: string; className?: string }) {
  return (
    <select className={className} value={value === null || value === undefined ? '' : value} onChange={(e) => onValue(e.target.value)} disabled={disabled}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((o) => typeof o === 'string' ? <option key={o} value={o}>{label(o)}</option> : <option key={String(o.value)} value={o.value}>{o.label}</option>)}
    </select>
  );
}

// ---------------------------------------------------------------- page layout
export function PageHead({ icon, title, subtitle, children }: { icon: string; title: string; subtitle: string; children?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div className="ph-icon"><Icon name={icon} size={34} /></div>
      <div className="ph-text"><h1>{title}</h1><p>{subtitle}</p></div>
      <span className="grow" />
      <div className="ph-actions">{children}</div>
    </div>
  );
}

export interface KpiItem { icon: string; label: string; value: React.ReactNode; color: 'blue' | 'green' | 'purple' | 'yellow' | 'cyan' | 'red' | 'slate'; sub?: React.ReactNode; spark?: number[]; onClick?(): void }
export function Kpis({ items }: { items: KpiItem[] }) {
  return (
    <div className="kpis" style={{ gridTemplateColumns: 'repeat(' + items.length + ', minmax(0, 1fr))' }}>
      {items.map((k) => (
        <div key={k.label} className={'kpi k-' + k.color + (k.onClick ? ' clickable' : '')} onClick={k.onClick}>
          <Icon name={k.icon} size={38} />
          <div className="kpi-text"><span>{k.label}</span><b>{k.value}</b>{k.sub ? <small>{k.sub}</small> : null}</div>
          {k.spark && k.spark.length > 1 ? <Sparkline values={k.spark} /> : null}
        </div>
      ))}
    </div>
  );
}

export function Panel({ title, icon, actions, children, className, style }: { title?: React.ReactNode; icon?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  return (
    <section className={'panel ' + (className || '')} style={style}>
      {title !== undefined ? <header>{icon ? <Icon name={icon} size={20} /> : null}<h2>{title}</h2><span className="grow" />{actions}</header> : null}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string; icon?: string; hidden?: boolean }[]; value: string; onChange(v: string): void }) {
  return (
    <div className="tabs">
      {tabs.filter((t) => !t.hidden).map((t) => <button key={t.id} className={value === t.id ? 'on' : ''} onClick={() => onChange(t.id)}>{t.icon ? <Icon name={t.icon} size={18} /> : null}{t.label}</button>)}
    </div>
  );
}

export function SideMenu({ title, icon, items, value, onChange }: { title: string; icon?: string; items: { id: string; label: string; icon: string }[]; value: string; onChange(v: string): void }) {
  return (
    <Panel title={title} icon={icon} className="side-menu-panel">
      <div className="side-menu">
        {items.map((i) => <button key={i.id} className={value === i.id ? 'on' : ''} onClick={() => onChange(i.id)}><Icon name={i.icon} size={18} />{i.label}</button>)}
      </div>
    </Panel>
  );
}

// "Label : value" rows of the information panels.
export function InfoRows({ rows, wide }: { rows: React.ReactNode[][]; wide?: boolean }) {
  return (
    <div className={'info-rows' + (wide ? ' wide' : '')}>
      {rows.map(([k, v], i) => <React.Fragment key={i}><span>{k}</span><b>{v === null || v === undefined || v === '' ? '-' : v}</b></React.Fragment>)}
    </div>
  );
}

export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage(p: number): void }) {
  if (pages <= 1) return <div className="pager"><button disabled><Icon name="chevronLeft" size={14} /></button><button className="on">1</button><button disabled><Icon name="chevronRight" size={14} /></button></div>;
  const list: (number | string)[] = [];
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 1) list.push(i);
    else if (list[list.length - 1] !== '...') list.push('...');
  }
  return (
    <div className="pager">
      <button disabled={page <= 1} onClick={() => onPage(page - 1)}><Icon name="chevronLeft" size={14} /></button>
      {list.map((x, i) => typeof x === 'number' ? <button key={i} className={x === page ? 'on' : ''} onClick={() => onPage(x)}>{x}</button> : <span key={i}>...</span>)}
      <button disabled={page >= pages} onClick={() => onPage(page + 1)}><Icon name="chevronRight" size={14} /></button>
    </div>
  );
}

// Searchable, paged list of the left-hand "... List" panels.
export function ListPanel<T>({ title, icon, items, match, render, selectedId, idOf, onSelect, pageSize, actions, placeholder, filters, header }: {
  title?: string; icon?: string; items: T[]; match(item: T, q: string): boolean; render(item: T): React.ReactNode; selectedId: any; idOf(item: T): any; onSelect(item: T): void;
  pageSize?: number; actions?: React.ReactNode; placeholder?: string; filters?: React.ReactNode; header?: React.ReactNode;
}) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [showFilters, setShowFilters] = useState(false);
  const size = pageSize || 6;
  const list = useMemo(() => (q ? items.filter((i) => match(i, q.toLowerCase())) : items), [items, q, match]);
  const pages = Math.max(1, Math.ceil(list.length / size));
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
  // Show the page holding the selected item when it changes from outside.
  useEffect(() => {
    const i = list.findIndex((x) => idOf(x) === selectedId);
    if (i >= 0) setPage(Math.floor(i / size) + 1);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Panel title={title} icon={icon} actions={actions} className="list-panel">
      {header}
      <Search value={q} onValue={(v) => { setQ(v); setPage(1); }} placeholder={placeholder} onFilter={filters ? () => setShowFilters(!showFilters) : undefined} filterOn={showFilters} />
      {filters && showFilters ? <div className="list-filters">{filters}</div> : null}
      <div className="list">
        {list.slice((page - 1) * size, page * size).map((i) => (
          <div key={String(idOf(i))} className={'list-item' + (idOf(i) === selectedId ? ' on' : '')} onClick={() => onSelect(i)}>{render(i)}</div>
        ))}
        {!list.length ? <Empty>{q ? 'Nothing matches "' + q + '"' : 'Nothing registered yet'}</Empty> : null}
      </div>
      <span className="grow" />
      <Pager page={page} pages={pages} onPage={setPage} />
    </Panel>
  );
}

export function Empty({ icon, children }: { icon?: string; children: React.ReactNode }) {
  return <div className="empty"><Icon name={icon || 'info'} size={26} /><div>{children}</div></div>;
}
export function Loading() { return <div className="empty"><span className="spin big" /></div>; }
export function ErrorBox({ error }: { error: string }) { return <div className="error-box"><Icon name="alert" size={16} />{error}</div>; }
export function NoAccess({ perm }: { perm: string }) { return <Empty icon="lock">Your roles do not include the <b>{perm}</b> permission needed here.</Empty>; }

// ---------------------------------------------------------------- dialogs
export function Modal({ title, icon, onClose, children, footer, wide }: { title: string; icon?: string; onClose(): void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')}>
        <div className="modal-head">{icon ? <Icon name={icon} /> : null}<b>{title}</b><span className="grow" /><button className="x" onClick={onClose}><Icon name="x" size={16} /></button></div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export interface FieldDef {
  key: string; label: string; type?: 'text' | 'number' | 'select' | 'date' | 'textarea' | 'checkbox' | 'password' | 'multi' | 'time';
  options?: (string | { value: string | number; label: string })[]; required?: boolean; hint?: string; wide?: boolean; placeholder?: string; disabled?: boolean; min?: number; max?: number;
  render?: (value: any, onValue: (v: any) => void) => React.ReactNode; // a field of its own kind (e.g. a schedule builder)
}

// Form dialog: the values go to onSubmit; a thrown error (e.g. the server's validation) is shown in the dialog.
export function FormDialog({ title, icon, fields, initial, onSubmit, onClose, submitLabel, wide, intro }: { title: string; icon?: string; fields: FieldDef[]; initial?: Record<string, any>; onSubmit(v: Record<string, any>): Promise<any>; onClose(): void; submitLabel?: string; wide?: boolean; intro?: React.ReactNode }) {
  const [v, setV] = useState<Record<string, any>>(() => Object.assign({}, initial || {}));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, x: any) => setV((o) => Object.assign({}, o, { [k]: x }));
  const submit = async () => {
    const missing = fields.filter((f) => f.required && (v[f.key] === undefined || v[f.key] === null || String(v[f.key]).trim() === ''));
    if (missing.length) { setErr('Fill in: ' + missing.map((f) => f.label).join(', ')); return; }
    setBusy(true); setErr(null);
    try { await onSubmit(v); onClose(); } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} icon={icon} onClose={onClose} wide={wide} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={submit}>{submitLabel || 'Save'}</Btn></>}>
      {intro}
      <form className={'form-grid' + (wide ? '' : ' one')} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {fields.map((f, i) => (
          <label key={f.key} className={'field' + (f.wide || f.type === 'textarea' || f.type === 'multi' ? ' wide' : '')}>
            <span>{f.label}{f.required ? ' *' : ''}</span>
            <FieldInput f={f} value={v[f.key]} onValue={(x) => set(f.key, x)} autoFocus={i === 0} />
            {f.hint ? <small>{f.hint}</small> : null}
          </label>
        ))}
        <button type="submit" hidden />
      </form>
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

function FieldInput({ f, value, onValue, autoFocus }: { f: FieldDef; value: any; onValue(v: any): void; autoFocus?: boolean }) {
  const t = f.type || 'text';
  if (f.render) return <>{f.render(value, onValue)}</>;
  if (t === 'select') return <Select value={value} onValue={onValue} options={f.options || []} disabled={f.disabled} placeholder={f.placeholder} />;
  if (t === 'textarea') return <textarea rows={3} value={value || ''} disabled={f.disabled} placeholder={f.placeholder} onChange={(e) => onValue(e.target.value)} />;
  if (t === 'checkbox') return <Toggle value={!!value} onValue={onValue} disabled={f.disabled} />;
  if (t === 'multi') {
    const list: string[] = Array.isArray(value) ? value : [];
    return (
      <div className="multi">
        {(f.options || []).map((o) => {
          const ov = typeof o === 'string' ? o : String(o.value); const ol = typeof o === 'string' ? o : o.label;
          const on = list.indexOf(ov) >= 0;
          return <button type="button" key={ov} className={'chip' + (on ? ' on' : '')} disabled={f.disabled} onClick={() => onValue(on ? list.filter((x) => x !== ov) : list.concat([ov]))}>{on ? <Icon name="check" size={12} /> : null}{ol}</button>;
        })}
      </div>
    );
  }
  return <input type={t === 'password' ? 'password' : t === 'number' ? 'number' : t === 'date' ? 'date' : t === 'time' ? 'time' : 'text'} autoFocus={autoFocus} min={f.min} max={f.max}
    value={value === null || value === undefined ? '' : value} disabled={f.disabled} placeholder={f.placeholder} onChange={(e) => onValue(e.target.value)} />;
}

// Confirmation; with typeToConfirm the user must type that text first (restores, deletions of whole structures).
export function ConfirmDialog({ title, message, confirmLabel, danger, typeToConfirm, onConfirm, onClose }: { title: string; message: React.ReactNode; confirmLabel?: string; danger?: boolean; typeToConfirm?: string; onConfirm(): Promise<any>; onClose(): void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ok = !typeToConfirm || typed === typeToConfirm;
  const go = async () => { setBusy(true); setErr(null); try { await onConfirm(); onClose(); } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); } };
  return (
    <Modal title={title} icon={danger ? 'alert' : 'info'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind={danger ? 'danger' : 'primary'} busy={busy} disabled={!ok} onClick={go}>{confirmLabel || 'Confirm'}</Btn></>}>
      <div className="confirm-text">{message}</div>
      {typeToConfirm ? <label className="field mt"><span>Type <b className="mono">{typeToConfirm}</b> to confirm</span><input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} /></label> : null}
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

// ---------------------------------------------------------------- charts (SVG, no external libraries)
export function Sparkline({ values, color }: { values: number[]; color?: string }) {
  const w = 90; const h = 36;
  const min = Math.min.apply(null, values); const max = Math.max.apply(null, values); const span = max - min || 1;
  const pts = values.map((v, i) => (i * (w / (values.length - 1))).toFixed(1) + ',' + (h - 3 - ((v - min) / span) * (h - 6)).toFixed(1));
  return (
    <svg className="spark" width={w} height={h} viewBox={'0 0 ' + w + ' ' + h} preserveAspectRatio="none">
      <polygon points={'0,' + h + ' ' + pts.join(' ') + ' ' + w + ',' + h} fill={color || 'currentColor'} opacity={0.18} />
      <polyline points={pts.join(' ')} fill="none" stroke={color || 'currentColor'} strokeWidth={1.8} />
    </svg>
  );
}

// Ring gauge (percentage) used by Resource Usage panels.
export function Gauge({ value, label: name, color, size }: { value: number | null; label: string; color: string; size?: number }) {
  const s = size || 120; const r = s / 2 - 10; const c = 2 * Math.PI * r;
  const v = value === null || value === undefined || isNaN(value) ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="gauge" style={{ width: s, height: s }}>
      <svg width={s} height={s}>
        <circle cx={s / 2} cy={s / 2} r={r} stroke="#1a2d4d" strokeWidth={10} fill="none" />
        <circle cx={s / 2} cy={s / 2} r={r} stroke={color} strokeWidth={10} fill="none" strokeDasharray={(c * v) / 100 + ' ' + c} strokeLinecap="round" transform={'rotate(-90 ' + s / 2 + ' ' + s / 2 + ')'} style={{ filter: 'drop-shadow(0 0 6px ' + color + ')' }} />
      </svg>
      <div className="gauge-text"><span>{name}</span><b>{value === null || value === undefined ? '-' : Math.round(v) + '%'}</b></div>
    </div>
  );
}

// Ring split into segments (device states, backup results).
export function Donut({ segments, center, sub, size }: { segments: { value: number; color: string }[]; center: React.ReactNode; sub?: string; size?: number }) {
  const s = size || 130; const r = s / 2 - 12; const c = 2 * Math.PI * r;
  const total = segments.reduce((a, x) => a + x.value, 0);
  let acc = 0;
  return (
    <div className="gauge" style={{ width: s, height: s }}>
      <svg width={s} height={s}>
        <circle cx={s / 2} cy={s / 2} r={r} stroke="#1a2d4d" strokeWidth={12} fill="none" />
        {total ? segments.filter((x) => x.value > 0).map((x, i) => {
          const len = (c * x.value) / total; const el = <circle key={i} cx={s / 2} cy={s / 2} r={r} stroke={x.color} strokeWidth={12} fill="none" strokeDasharray={len + ' ' + (c - len)} strokeDashoffset={-acc} transform={'rotate(-90 ' + s / 2 + ' ' + s / 2 + ')'} />;
          acc += len; return el;
        }) : null}
      </svg>
      <div className="gauge-text"><b>{center}</b>{sub ? <span>{sub}</span> : null}</div>
    </div>
  );
}

// Area / line chart with time labels; the SVG scales to the panel width.
export function AreaChart({ series, labels, max, unit, height }: { series: { name: string; color: string; values: (number | null)[] }[]; labels: string[]; max?: number; unit?: string; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver((e) => setW(Math.max(200, Math.floor(e[0].contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const h = height || 180; const left = 48; const bottom = 22; const top = 8; const right = 8;
  const n = Math.max(...series.map((s) => s.values.length), 1);
  const all = series.reduce((a: number[], s) => a.concat(s.values.filter((x): x is number => x !== null && x !== undefined)), []);
  const top0 = max !== undefined ? max : Math.max(1, ...all) * 1.15;
  const x = (i: number) => left + (n <= 1 ? 0 : (i * (w - left - right)) / (n - 1));
  const y = (v: number) => top + (h - top - bottom) * (1 - v / top0);
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => f * top0);
  const step = Math.max(1, Math.ceil(labels.length / 8));
  const fmt = (v: number) => (unit === '%' ? Math.round(v) + '%' : v >= 1e9 ? (v / 1e9).toFixed(1) + ' GB' : v >= 1e6 ? (v / 1e6).toFixed(1) + ' MB' : v >= 1e3 ? (v / 1e3).toFixed(1) + ' K' : String(Math.round(v * 10) / 10));
  return (
    <div className="area-chart" ref={ref}>
      <svg width={w} height={h}>
        {ticks.map((t, i) => <g key={i}><line x1={left} x2={w - right} y1={y(t)} y2={y(t)} stroke="#183056" strokeDasharray="3 4" /><text x={left - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
        {labels.map((l, i) => (i % step === 0 ? <text key={i} x={x(i)} y={h - 5} textAnchor="middle">{l}</text> : null))}
        {series.map((s) => {
          const pts = s.values.map((v, i) => (v === null || v === undefined ? null : x(i).toFixed(1) + ',' + y(v).toFixed(1))).filter((p): p is string => !!p);
          if (pts.length < 1) return null;
          const first = pts[0].split(',')[0]; const last = pts[pts.length - 1].split(',')[0];
          return (
            <g key={s.name}>
              <polygon points={first + ',' + y(0) + ' ' + pts.join(' ') + ' ' + last + ',' + y(0)} fill={s.color} opacity={0.14} />
              <polyline points={pts.join(' ')} fill="none" stroke={s.color} strokeWidth={2} style={{ filter: 'drop-shadow(0 0 3px ' + s.color + ')' }} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// Stacked bar chart (audit events per day and category).
export function StackedBars({ labels, series, height }: { labels: string[]; series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(500);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver((e) => setW(Math.max(200, Math.floor(e[0].contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const h = height || 170; const left = 44; const bottom = 22; const top = 6;
  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const top0 = Math.max(4, ...totals) * 1.1;
  const bw = Math.min(34, ((w - left) / Math.max(1, labels.length)) * 0.55);
  const cx = (i: number) => left + ((i + 0.5) * (w - left)) / Math.max(1, labels.length);
  const y = (v: number) => top + (h - top - bottom) * (1 - v / top0);
  return (
    <div className="area-chart" ref={ref}>
      <svg width={w} height={h}>
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => <g key={i}><line x1={left} x2={w} y1={y(f * top0)} y2={y(f * top0)} stroke="#183056" strokeDasharray="3 4" /><text x={left - 6} y={y(f * top0) + 4} textAnchor="end">{Math.round(f * top0)}</text></g>)}
        {labels.map((l, i) => {
          let acc = 0;
          return (
            <g key={l}>
              {series.map((s) => { const v = s.values[i] || 0; const r = <rect key={s.name} x={cx(i) - bw / 2} y={y(acc + v)} width={bw} height={Math.max(0, y(acc) - y(acc + v))} fill={s.color} rx={2}><title>{s.name + ': ' + v}</title></rect>; acc += v; return r; })}
              <text x={cx(i)} y={h - 5} textAnchor="middle">{l}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string; value?: React.ReactNode }[] }) {
  return <div className="legend">{items.map((i) => <div key={i.name}><i style={{ background: i.color }} /><span>{i.name}</span>{i.value !== undefined ? <b>{i.value}</b> : null}</div>)}</div>;
}

// ---------------------------------------------------------------- formatting and files
export function fmtTime(v: string | number | Date | null | undefined): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
export function fmtDate(v: string | null | undefined): string { return v ? fmtTime(v).slice(0, 10) : '-'; }
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
export function fmtUptime(sec: number | null | undefined): string {
  if (!sec && sec !== 0) return '-';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? d + ' d ' + h + ' h' : h ? h + ' h ' + m + ' min' : m + ' min';
}
export function today(): string { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

export async function saveText(fileName: string, content: string, ext?: string) {
  const e = ext || fileName.split('.').pop() || 'txt';
  return saveTextFile(fileName, content, [{ name: e.toUpperCase(), extensions: [e] }]);
}

// CSV parsing for imports (quoted fields, commas and line breaks inside quotes, UTF-8 BOM).
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => { const o: Record<string, string> = {}; head.forEach((h, i) => { o[h] = (r[i] || '').trim(); }); return o; });
}

export function toCsv(rows: Record<string, any>[], cols: string[]): string {
  const cell = (v: any) => { const t = v === null || v === undefined ? '' : String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  return '﻿' + cols.join(',') + '\r\n' + rows.map((r) => cols.map((c) => cell(r[c])).join(',')).join('\r\n');
}
