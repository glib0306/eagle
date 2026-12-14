// Shared UI building blocks for the Eagle Engine console.
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import ValueForm, { FormArg } from '../lib/ValueForm';

export type Tone = 'blue' | 'green' | 'purple' | 'yellow' | 'red' | 'cyan' | 'gray' | 'orange';

// ---- page frame ----
export function PageHeader(props: { icon: string; title: string; subtitle: string; status?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="page-header panel">
      <div className="page-header-icon"><Icon name={props.icon} size={44} /></div>
      <div className="page-header-text">
        <h1>{props.title}</h1>
        <p>{props.subtitle}</p>
      </div>
      <div className="page-header-right">{props.actions}{props.status}</div>
    </div>
  );
}

export function StatusPill({ tone, children, dot }: { tone: Tone; children: React.ReactNode; dot?: boolean }) {
  return <span className={'status-pill tone-' + tone}>{dot ? <span className="dot" /> : <Icon name={tone === 'red' ? 'alert' : tone === 'yellow' ? 'pause' : 'checkCircle'} size={22} />}{children}</span>;
}

export function Tabs(props: { tabs: Array<{ id: string; label: string; icon: string }>; active: string; onChange: (id: string) => void }) {
  return (
    <div className="tabs">
      {props.tabs.map((t) => (
        <button key={t.id} className={'tab' + (props.active === t.id ? ' active' : '')} onClick={() => props.onChange(t.id)}>
          <Icon name={t.icon} size={19} />{t.label}
        </button>
      ))}
    </div>
  );
}

export function Panel(props: { title?: React.ReactNode; icon?: string; actions?: React.ReactNode; className?: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <section className={'panel ' + (props.className || '')} style={props.style}>
      {props.title !== undefined && (
        <div className="panel-title">
          {props.icon && <Icon name={props.icon} size={22} />}
          <h2>{props.title}</h2>
          <div className="panel-actions">{props.actions}</div>
        </div>
      )}
      <div className="panel-body">{props.children}</div>
    </section>
  );
}

export function StatCard(props: { icon: string; label: string; value: React.ReactNode; tone: Tone; sub?: React.ReactNode; onClick?: () => void }) {
  return (
    <div className={'stat-card tone-' + props.tone + (props.onClick ? ' clickable' : '')} onClick={props.onClick}>
      <div className="stat-icon"><Icon name={props.icon} size={40} /></div>
      <div>
        <div className="stat-label">{props.label}</div>
        <div className="stat-value">{props.value}</div>
        {props.sub && <div className="stat-sub">{props.sub}</div>}
      </div>
    </div>
  );
}

export function MiniStat(props: { icon: string; value: React.ReactNode; label: string; tone?: Tone }) {
  return (
    <div className={'mini-stat tone-' + (props.tone || 'blue')}>
      <Icon name={props.icon} size={30} />
      <div className="mini-value">{props.value}</div>
      <div className="mini-label">{props.label}</div>
    </div>
  );
}

export function QuickAction(props: { icon: string; label: string; onClick: () => void; tone?: Tone; disabled?: boolean; title?: string }) {
  return (
    <button className={'quick-action tone-' + (props.tone || 'blue')} onClick={props.onClick} disabled={props.disabled} title={props.title}>
      <Icon name={props.icon} size={32} />
      <span>{props.label}</span>
    </button>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={'badge tone-' + tone}>{children}</span>;
}

const STATUS_TONE: Record<string, Tone> = {
  running: 'green', completed: 'blue', online: 'green', installed: 'green', deployed: 'green', verified: 'green', success: 'green', active: 'green', ok: 'green',
  queued: 'cyan', paused: 'yellow', warning: 'yellow', warn: 'yellow', available: 'cyan', built: 'cyan', superseded: 'gray', sent: 'cyan', pending: 'cyan',
  stopped: 'gray', disabled: 'gray', uninstalled: 'gray', cancelled: 'gray', pruned: 'gray', unknown: 'gray', info: 'green', debug: 'gray', trace: 'gray',
  failed: 'red', error: 'red', fatal: 'red', offline: 'red', timeout: 'red', rejected: 'red', denied: 'red', failure: 'red', unsupported: 'orange', locked: 'red'
};
export function StatusBadge({ status }: { status: string }) {
  const s = String(status || 'unknown');
  return <Badge tone={STATUS_TONE[s.toLowerCase()] || 'gray'}>{s.charAt(0).toUpperCase() + s.slice(1)}</Badge>;
}

export function Progress({ value, tone }: { value: number; tone?: Tone }) {
  const v = Math.max(0, Math.min(100, value || 0));
  return (
    <div className="progress-wrap">
      <div className={'progress tone-' + (tone || 'blue')}><div style={{ width: v + '%' }} /></div>
      <span>{v}%</span>
    </div>
  );
}

export function Button(props: { children?: React.ReactNode; icon?: string; onClick?: () => void; kind?: 'primary' | 'danger' | 'ghost' | 'default' | 'success'; disabled?: boolean; small?: boolean; type?: 'button' | 'submit'; title?: string }) {
  return (
    <button type={props.type || 'button'} title={props.title} className={'btn btn-' + (props.kind || 'default') + (props.small ? ' btn-sm' : '')} onClick={props.onClick} disabled={props.disabled}>
      {props.icon && <Icon name={props.icon} size={props.small ? 15 : 18} />}{props.children}
    </button>
  );
}

export function Empty({ children }: { children: React.ReactNode }) { return <div className="empty">{children}</div>; }
export function ErrorText({ children }: { children: React.ReactNode }) { return children ? <div className="error-text"><Icon name="alert" size={16} />{children}</div> : null; }

// ---- table ----
export interface Column<T> { key: string; label: string; render?: (row: T) => React.ReactNode; width?: number | string; align?: 'left' | 'right' | 'center' }
export function Table<T>(props: { columns: Array<Column<T>>; rows: T[] | null | undefined; rowKey?: (r: T) => string | number; onRowClick?: (r: T) => void; empty?: string; compact?: boolean; maxHeight?: number }) {
  const rows = props.rows || [];
  return (
    <div className="table-wrap" style={props.maxHeight ? { maxHeight: props.maxHeight } : undefined}>
      <table className={'table' + (props.compact ? ' compact' : '')}>
        <thead><tr>{props.columns.map((c) => <th key={c.key} style={{ width: c.width, textAlign: c.align }}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r: any, i) => (
            <tr key={props.rowKey ? props.rowKey(r) : (r.id !== undefined ? r.id : i)} onClick={props.onRowClick ? () => props.onRowClick!(r) : undefined} className={props.onRowClick ? 'clickable' : ''}>
              {props.columns.map((c) => <td key={c.key} style={{ textAlign: c.align }}>{c.render ? c.render(r) : (r[c.key] === null || r[c.key] === undefined ? '—' : String(r[c.key]))}</td>)}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={props.columns.length}><Empty>{props.rows ? (props.empty || 'Nothing to show') : 'Loading…'}</Empty></td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function Pager(props: { total: number; limit: number; offset: number; onChange: (offset: number) => void }) {
  const page = Math.floor(props.offset / props.limit) + 1;
  const pages = Math.max(1, Math.ceil(props.total / props.limit));
  return (
    <div className="pager">
      <span>{props.total.toLocaleString()} records</span>
      <Button small icon="x" kind="ghost" disabled={page <= 1} onClick={() => props.onChange(0)}>First</Button>
      <Button small kind="ghost" disabled={page <= 1} onClick={() => props.onChange(props.offset - props.limit)}>Previous</Button>
      <span>Page {page} / {pages}</span>
      <Button small kind="ghost" disabled={page >= pages} onClick={() => props.onChange(props.offset + props.limit)}>Next</Button>
    </div>
  );
}

// ---- forms ----
export function Field(props: { label: string; children: React.ReactNode; hint?: React.ReactNode; wide?: boolean }) {
  return (
    <label className={'field' + (props.wide ? ' wide' : '')}>
      <span className="field-label">{props.label}</span>
      <span className="field-control">{props.children}{props.hint && <small className="hint">{props.hint}</small>}</span>
    </label>
  );
}

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} className={'toggle' + (checked ? ' on' : '')} onClick={() => onChange(!checked)}><span /></button>
  );
}

export function Select(props: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string } | string>; disabled?: boolean }) {
  return (
    <select value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value)}>
      {props.options.map((o) => typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

// ---- modal ----
export function Modal(props: { title: string; icon?: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') props.onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="modal panel" style={{ width: props.width || 640 }}>
        <div className="panel-title">
          {props.icon && <Icon name={props.icon} size={22} />}
          <h2>{props.title}</h2>
          <div className="panel-actions"><button className="icon-btn" onClick={props.onClose} aria-label="Close"><Icon name="x" /></button></div>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-footer">{props.footer}</div>}
      </div>
    </div>
  );
}

// ---- toasts & confirmation ----
interface Toast { id: number; tone: Tone; title: string; message?: string }
interface Confirm { title: string; message: React.ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string; resolve: (ok: boolean) => void }
const UiCtx = createContext<{ toast: (tone: Tone, title: string, message?: string) => void; confirm: (o: Omit<Confirm, 'resolve'>) => Promise<boolean>; run: (fn: () => Promise<any>, ok?: string) => Promise<any> }>(null as any);
export const useUi = () => useContext(UiCtx);

export function UiProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [typed, setTyped] = useState('');
  const toast = useCallback((tone: Tone, title: string, message?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => t.concat([{ id, tone, title, message }]).slice(-5));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'red' ? 9000 : 5000);
  }, []);
  const ask = useCallback((o: Omit<Confirm, 'resolve'>) => new Promise<boolean>((resolve) => { setTyped(''); setConfirm(Object.assign({}, o, { resolve })); }), []);
  // Runs an action, shows success or the server's error (with validation details).
  const run = useCallback(async (fn: () => Promise<any>, ok?: string) => {
    try { const r = await fn(); if (ok) toast('green', ok); return r; }
    catch (e: any) { toast('red', e.message || 'Request failed', e.details ? [].concat(e.details).join('\n') : undefined); if (e && typeof e === 'object') e.shown = true; throw e; }
  }, [toast]);
  const close = (v: boolean) => { if (confirm) confirm.resolve(v); setConfirm(null); };
  return (
    <UiCtx.Provider value={{ toast, confirm: ask, run }}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={'toast tone-' + t.tone}>
            <Icon name={t.tone === 'red' ? 'alert' : t.tone === 'yellow' ? 'info' : 'checkCircle'} size={20} />
            <div><strong>{t.title}</strong>{t.message && <pre>{t.message}</pre>}</div>
          </div>
        ))}
      </div>
      {confirm && (
        <Modal title={confirm.title} icon={confirm.danger ? 'alert' : 'info'} onClose={() => close(false)} width={480}
          footer={<><Button kind="ghost" onClick={() => close(false)}>Cancel</Button>
            <Button kind={confirm.danger ? 'danger' : 'primary'} disabled={!!confirm.requireText && typed !== confirm.requireText} onClick={() => close(true)}>{confirm.confirmLabel || 'Confirm'}</Button></>}>
          <div className="confirm-text">{confirm.message}</div>
          {confirm.requireText && <Field label={'Type ' + confirm.requireText + ' to confirm'}><input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>}
        </Modal>
      )}
    </UiCtx.Provider>
  );
}

// A data value kept as JSON text: read-only it is shown as text; to change it, a form of fields (lib/ValueForm.tsx).
export function JsonBox({ value, onChange, rows, readOnly, args }: { value: string; onChange?: (v: string) => void; rows?: number; readOnly?: boolean; args?: FormArg[] }) {
  let parsed: any; let valid = true;
  try { parsed = value.trim() ? JSON.parse(value) : {}; } catch (e) { valid = false; }
  if (readOnly || !onChange || !valid) return <textarea className={'code' + (valid ? '' : ' invalid')} rows={rows || 6} value={value} readOnly={readOnly} spellCheck={false} onChange={(e) => onChange && onChange(e.target.value)} />;
  return <ValueForm value={parsed} rows={rows} args={args} onValue={(v) => onChange(JSON.stringify(v, null, 2))} />;
}
