// Shared building blocks of the IDE studios.
import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import { bridge, errorText } from './api';
import { useWs } from './store';
// The dialog, loading and error blocks of the Eagle IIMS applications (shared/web/ui.tsx), the same in the IDE.
import { Modal, Loading, ErrorBox } from '@shared/ui';
import ValueForm, { FormArg } from './lib/ValueForm';
import { isoDateTime, isoTime } from '@isoformats';
export { Modal, Loading, ErrorBox };

export function Btn(p: { icon?: string; children?: React.ReactNode; onClick?: (e: React.MouseEvent) => void; kind?: 'primary' | 'ghost' | 'danger' | 'success' | 'plain'; disabled?: boolean; title?: string; busy?: boolean; small?: boolean; active?: boolean; type?: 'button' | 'submit' }) {
  return (
    <button type={p.type || 'button'} className={'btn ' + (p.kind || 'plain') + (p.small ? ' small' : '') + (p.active ? ' active' : '') + (p.children ? '' : ' icon-only')}
      onClick={p.onClick} disabled={p.disabled || p.busy} title={p.title}>
      {p.busy ? <span className="spin" /> : p.icon ? <Icon name={p.icon} size={p.small ? 14 : 16} /> : null}
      {p.children}
    </button>
  );
}

// Runs an async action, reports failures in a toast and the Output panel, and tracks "busy".
export function useRun(source: string) {
  const { toast, log } = useWs();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(label: string, fn: () => Promise<T>, okText?: string): Promise<T | undefined> => {
    setBusy(label);
    try {
      const r = await fn();
      if (okText) { toast(okText, 'success'); log('success', source, okText); }
      return r;
    } catch (e: any) {
      const t = errorText(e);
      toast(t, 'error'); log('error', source, label + ': ' + t);
      return undefined;
    } finally { setBusy(null); }
  }, [toast, log, source]);
  return { run, busy };
}

export function Field({ label, children, hint, wide }: { label: string; children: React.ReactNode; hint?: string; wide?: boolean }) {
  return <label className={'field' + (wide ? ' wide' : '')}><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}

export function Input(p: React.InputHTMLAttributes<HTMLInputElement> & { onValue?: (v: string) => void }) {
  const { onValue, ...rest } = p;
  return <input {...rest} value={p.value === null || p.value === undefined ? '' : p.value} onChange={(e) => { if (onValue) onValue(e.target.value); if (p.onChange) p.onChange(e); }} />;
}

export function Select({ value, onValue, options, disabled, placeholder }: { value: any; onValue(v: string): void; options: (string | { value: string; label: string })[]; disabled?: boolean; placeholder?: string }) {
  return (
    <select value={value === null || value === undefined ? '' : value} onChange={(e) => onValue(e.target.value)} disabled={disabled}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((o) => typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ value, onValue, disabled }: { value: boolean; onValue(v: boolean): void; disabled?: boolean }) {
  return <button type="button" className={'toggle' + (value ? ' on' : '')} onClick={() => !disabled && onValue(!value)} disabled={disabled}><i /></button>;
}

export function Panel({ title, icon, actions, children, className, onClose }: { title?: React.ReactNode; icon?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string; onClose?(): void }) {
  return (
    <section className={'panel ' + (className || '')}>
      {title !== undefined ? <header>{icon ? <Icon name={icon} size={16} /> : null}<b>{title}</b><span className="grow" />{actions}{onClose ? <button className="x" onClick={onClose}><Icon name="x" size={14} /></button> : null}</header> : null}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Tabs({ tabs, value, onChange, right }: { tabs: (string | { id: string; label: string; icon?: string })[]; value: string; onChange(v: string): void; right?: React.ReactNode }) {
  return (
    <div className="tabs">
      {tabs.map((t) => {
        const o = typeof t === 'string' ? { id: t, label: t, icon: undefined } : t;
        return <button key={o.id} className={value === o.id ? 'on' : ''} onClick={() => onChange(o.id)}>{o.icon ? <Icon name={o.icon} size={14} /> : null}{o.label}</button>;
      })}
      <span className="grow" />{right}
    </div>
  );
}

export function Badge({ status, children }: { status: string; children?: React.ReactNode }) {
  return <span className={'badge ' + statusClass(status)}>{children || status}</span>;
}

export function statusClass(s: string): string {
  if (['completed', 'online', 'deployed', 'installed', 'ok', 'running', 'open', 'pass', 'connected', 'normal', 'verified', 'success'].indexOf(s) >= 0) return 'green';
  if (['failed', 'offline', 'error', 'fail', 'alarm', 'high', 'low', 'closed', 'rejected', 'timeout'].indexOf(s) >= 0) return 'red';
  if (['queued', 'paused', 'warning', 'stopped', 'superseded', 'pending', 'connecting', 'available'].indexOf(s) >= 0) return 'yellow';
  if (['cancelled', 'disabled', 'uninstalled', 'unsupported'].indexOf(s) >= 0) return 'gray';
  return 'blue';
}

export function Empty({ icon, children }: { icon?: string; children: React.ReactNode }) {
  return <div className="empty"><Icon name={icon || 'info'} size={28} /><div>{children}</div></div>;
}

// JSON text area: keeps the text the user types and reports parse errors.
// A data value (inputs, payloads, configurations): a form of fields to fill in (lib/ValueForm.tsx); read-only values
// are shown as formatted text. args: declared arguments, shown as named, typed fields.
export function JsonBox({ value, onValue, rows, readOnly, args }: { value: any; onValue?: (v: any) => void; rows?: number; readOnly?: boolean; args?: FormArg[] }) {
  if (readOnly || !onValue) return <div className="jsonbox"><textarea spellCheck={false} rows={rows || 6} readOnly value={JSON.stringify(value === undefined ? {} : value, null, 2)} /></div>;
  return <ValueForm value={value} onValue={onValue} rows={rows} args={args} />;
}

// Text input dialog (Electron has no window.prompt).
export function PromptDialog({ title, fields, onSubmit, onClose, submitLabel }: { title: string; fields: { name: string; label: string; value?: string; options?: (string | { value: string; label: string })[]; hint?: string }[]; onSubmit(v: Record<string, string>): Promise<any> | void; onClose(): void; submitLabel?: string }) {
  const [v, setV] = useState<Record<string, string>>(() => { const o: Record<string, string> = {}; fields.forEach((f) => { o[f.name] = f.value || (f.options && f.options.length ? (typeof f.options[0] === 'string' ? f.options[0] as string : (f.options[0] as any).value) : ''); }); return o; });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await onSubmit(v); onClose(); } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={submit}>{submitLabel || 'OK'}</Btn></>}>
      <form className="form-grid one" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {fields.map((f, i) => (
          <Field key={f.name} label={f.label} hint={f.hint}>
            {f.options ? <Select value={v[f.name]} onValue={(x) => setV(Object.assign({}, v, { [f.name]: x }))} options={f.options} />
              : <Input autoFocus={i === 0} value={v[f.name]} onValue={(x) => setV(Object.assign({}, v, { [f.name]: x }))} />}
          </Field>
        ))}
        <button type="submit" hidden />
      </form>
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

// ISO 8601: hh:mm:ss today, YYYY-MM-DD hh:mm:ss before (the same format as the administration pages and exports).
export function fmtTime(v: string | number | null | undefined): string {
  if (!v) return '-';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return new Date().toDateString() === d.toDateString() ? isoTime(d) : isoDateTime(d);
}

export function fmtDur(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '-';
  if (ms < 1000) return ms + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  return Math.floor(ms / 60000) + ' min ' + Math.round((ms % 60000) / 1000) + ' s';
}

export function fmtValue(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function download(fileName: string, content: string, filters?: { name: string; extensions: string[] }[]) {
  return bridge.saveFile({ defaultName: fileName, content, filters });
}

export function uid(prefix: string) { return prefix + '_' + Math.random().toString(36).slice(2, 8); }


// Ctrl+S inside an editor tab.
export function useSaveKey(active: boolean, fn: () => void) {
  useEffect(() => {
    if (!active) return undefined;
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); fn(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [active, fn]);
}

export const DOMAINS = ['common', 'erp', 'mes', 'cps'];
export const ARG_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'object', 'array', 'any'];

// Editor for Business Activity argument definitions.
export function ArgsEditor({ value, onValue, readOnly, direction }: { value: { name: string; type: string; required?: boolean; default?: any; description?: string }[]; onValue(v: any[]): void; readOnly?: boolean; direction: 'IN' | 'OUT' }) {
  const set = (i: number, k: string, x: any) => onValue(value.map((a, j) => (j === i ? Object.assign({}, a, { [k]: x }) : a)));
  return (
    <table className="grid-table args">
      <thead><tr><th>#</th><th>Name</th><th>Type</th><th>Req.</th><th>Default</th><th>Description</th><th>I/O</th><th /></tr></thead>
      <tbody>
        {value.map((a, i) => (
          <tr key={i}>
            <td className="dim">{i + 1}</td>
            <td><Input value={a.name} disabled={readOnly} onValue={(x) => set(i, 'name', x)} /></td>
            <td><Select value={a.type} disabled={readOnly} onValue={(x) => set(i, 'type', x)} options={ARG_TYPES} /></td>
            <td><input type="checkbox" checked={!!a.required} disabled={readOnly} onChange={(e) => set(i, 'required', e.target.checked)} /></td>
            <td><Input value={a.default === undefined ? '' : typeof a.default === 'object' ? JSON.stringify(a.default) : String(a.default)} disabled={readOnly}
              onValue={(x) => { let d: any = x; if (x === '') d = undefined; else { try { d = JSON.parse(x); } catch (e) { d = x; } } set(i, 'default', d); }} /></td>
            <td><Input value={a.description || ''} disabled={readOnly} onValue={(x) => set(i, 'description', x)} /></td>
            <td className={direction === 'IN' ? 'io-in' : 'io-out'}>{direction}</td>
            <td>{readOnly ? null : <button className="x" onClick={() => onValue(value.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></button>}</td>
          </tr>
        ))}
        {readOnly ? null : <tr><td colSpan={8}><Btn small icon="plus" onClick={() => onValue(value.concat([{ name: 'arg' + (value.length + 1), type: 'string' }]))}>Add {direction === 'IN' ? 'input' : 'output'}</Btn></td></tr>}
      </tbody>
    </table>
  );
}

// Key/value mapping editor (workflow inputs, assignments, headers).
export function KvEditor({ value, onValue, keyLabel, valueLabel, readOnly }: { value: Record<string, string>; onValue(v: Record<string, string>): void; keyLabel?: string; valueLabel?: string; readOnly?: boolean }) {
  const entries = Object.keys(value || {}).map((k) => [k, value[k]]);
  const save = (list: string[][]) => { const o: Record<string, string> = {}; list.forEach(([k, v]) => { if (k !== '') o[k] = v; }); onValue(o); };
  const [nk, setNk] = useState('');
  return (
    <table className="grid-table kv">
      <thead><tr><th>{keyLabel || 'Key'}</th><th>{valueLabel || 'Value'}</th><th /></tr></thead>
      <tbody>
        {entries.map(([k, v], i) => (
          <tr key={k}>
            <td><Input value={k} disabled={readOnly} onValue={(x) => save(entries.map((e, j) => (j === i ? [x, e[1]] : e)))} /></td>
            <td><Input value={v} disabled={readOnly} className="mono" onValue={(x) => save(entries.map((e, j) => (j === i ? [e[0], x] : e)))} /></td>
            <td>{readOnly ? null : <button className="x" onClick={() => save(entries.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></button>}</td>
          </tr>
        ))}
        {readOnly ? null : (
          <tr><td><Input placeholder="new key" value={nk} onValue={setNk} onKeyDown={(e) => { if (e.key === 'Enter' && nk) { save(entries.concat([[nk, '']])); setNk(''); } }} /></td>
            <td colSpan={2}><Btn small icon="plus" disabled={!nk} onClick={() => { save(entries.concat([[nk, '']])); setNk(''); }}>Add</Btn></td></tr>
        )}
      </tbody>
    </table>
  );
}

// ---- building blocks of the IDE designer layout (mockups) ----
// Collapsible section of a right-hand properties panel ("Input Parameters (2)", "Execution Settings", ...).
export function PropSection({ title, count, open: initial, actions, children }: { title: string; count?: number; open?: boolean; actions?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(initial !== false);
  return (
    <div className={'prop-section' + (open ? ' open' : '')}>
      <div className="prop-section-head" onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /><b>{title}{count !== undefined ? ' (' + count + ')' : ''}</b><span className="grow" />
        <span onClick={(e) => e.stopPropagation()}>{actions}</span>
      </div>
      {open ? <div className="prop-section-body">{children}</div> : null}
    </div>
  );
}

// One "label: value" row of a properties panel.
export function PropRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="prop-row"><span>{label}</span><div>{children}</div></div>;
}

// Header card of a designer: icon, title, description and the ERP / MES / CPS domain chips.
export function HeroCard({ icon, color, title, subtitle, domain, children }: { icon: string; color?: string; title: React.ReactNode; subtitle?: React.ReactNode; domain?: string; children?: React.ReactNode }) {
  return (
    <div className="hero-card">
      <div className={'hero-icon c-' + (color || 'blue')}><Icon name={icon} size={26} /></div>
      <div className="hero-text"><b>{title}</b>{subtitle ? <small>{subtitle}</small> : null}</div>
      <span className="grow" />
      {children}
      {domain !== undefined ? <div className="domain-chips">{['erp', 'mes', 'cps'].map((d) => <span key={d} className={'chip ' + d + (domain === d || domain === 'common' ? ' on' : '')}>{d.toUpperCase()}</span>)}</div> : null}
    </div>
  );
}

// Registers the tool palette shown under the Project Explorer while this editor tab is open.
export function useToolbox(build: () => { title: string; groups: { label?: string; items: { icon: string; label: string; run(): void; disabled?: boolean; title?: string }[] }[] } | null, deps: any[]) {
  const ws = useWs();
  const set = ws.setToolbox;
  useEffect(() => { set(build()); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => set(null), []); // eslint-disable-line react-hooks/exhaustive-deps
}

// Small inline sparkline (SVG) for live values.
export function Sparkline({ values, color, width, height, fill }: { values: number[]; color?: string; width?: number; height?: number; fill?: boolean }) {
  const w = width || 160; const h = height || 40;
  if (values.length < 2) return <svg width={w} height={h} className="sparkline" />;
  const min = Math.min.apply(null, values); const max = Math.max.apply(null, values); const span = max - min || 1;
  const pts = values.map((v, i) => (i * (w / (values.length - 1))).toFixed(1) + ',' + (h - 3 - ((v - min) / span) * (h - 6)).toFixed(1));
  const c = color || '#3fa9ff';
  return (
    <svg width={w} height={h} className="sparkline" viewBox={'0 0 ' + w + ' ' + h} preserveAspectRatio="none">
      {fill !== false ? <polygon points={'0,' + h + ' ' + pts.join(' ') + ' ' + w + ',' + h} fill={c} opacity={0.15} /> : null}
      <polyline points={pts.join(' ')} fill="none" stroke={c} strokeWidth={2} />
    </svg>
  );
}
