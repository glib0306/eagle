// Small building blocks of the Eagle App Runtime's screens (touch friendly: phones, tablets and desktops).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@shared/icons';
import { errorText } from './conn';

export function Btn(p: { icon?: string; children?: React.ReactNode; onClick?: () => void; kind?: 'primary' | 'danger' | 'ghost' | 'plain'; disabled?: boolean; busy?: boolean; title?: string; type?: 'button' | 'submit' }) {
  return (
    <button type={p.type || 'button'} className={'btn ' + (p.kind || 'plain') + (p.children ? '' : ' icon-only')} onClick={p.onClick} disabled={p.disabled || p.busy} title={p.title}>
      {p.busy ? <span className="spin" /> : p.icon ? <Icon name={p.icon} size={18} /> : null}{p.children}
    </button>
  );
}

export function ErrorBox({ error }: { error: any }) {
  if (!error) return null;
  return <div className="error-box"><Icon name="alert" size={18} /><span>{typeof error === 'string' ? error : errorText(error)}</span></div>;
}
export function Note({ children, kind }: { children: React.ReactNode; kind?: 'info' | 'ok' | 'warn' }) { return <div className={'note ' + (kind || 'info')}>{children}</div>; }
export function Empty({ icon, children }: { icon?: string; children: React.ReactNode }) { return <div className="empty"><Icon name={icon || 'info'} size={34} /><div>{children}</div></div>; }
export function Loading({ text }: { text?: string }) { return <div className="empty"><span className="spin big" />{text ? <div>{text}</div> : null}</div>; }

export function Field({ label, children, hint, required, wide }: { label: string; children: React.ReactNode; hint?: string; required?: boolean; wide?: boolean }) {
  return <label className={'field' + (wide ? ' wide' : '')}><span>{label}{required ? <b className="req">*</b> : null}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose(): void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <header><b>{title}</b><button className="x" onClick={onClose} aria-label="Close"><Icon name="x" size={20} /></button></header>
        <div className="modal-body">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

// Loads data for a screen; reload() runs it again.
export function useLoad<T>(fn: () => Promise<T>, deps: any[]) {
  const [state, setState] = useState<{ data: T | null; error: any; loading: boolean }>({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setState((s) => Object.assign({}, s, { loading: true }));
    fn().then((data) => { if (n === seq.current) setState({ data, error: null, loading: false }); })
      .catch((error) => { if (n === seq.current) setState((s) => ({ data: s.data, error, loading: false })); });
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  return Object.assign({}, state, { reload: load, setData: (d: T) => setState({ data: d, error: null, loading: false }) });
}

// Toast messages at the bottom of the screen.
type ToastFn = (text: string, kind?: 'ok' | 'error' | 'info') => void;
let toastFn: ToastFn = () => undefined;
export const toast: ToastFn = (t, k) => toastFn(t, k);
export function Toasts() {
  const [items, setItems] = useState<{ id: number; text: string; kind: string }[]>([]);
  useEffect(() => {
    let n = 0;
    toastFn = (text, kind) => { const id = ++n; setItems((x) => x.some((i) => i.text === text) ? x : x.concat([{ id, text, kind: kind || 'ok' }]).slice(-4)); setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'error' ? 6000 : 3000); };
    return () => { toastFn = () => undefined; };
  }, []);
  return <div className="toasts">{items.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}</div>;
}

export function fmtCell(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(s)) { const d = new Date(s); return d.getHours() || d.getMinutes() || d.getSeconds() ? d.toLocaleString() : d.toLocaleDateString(); }
  return s;
}
// ISO 8601 date and time (YYYY-MM-DD hh:mm:ss), as in the IDE and Eagle Engine's exports.
export const fmtTime = (v: any) => {
  const d = v ? new Date(v) : null;
  if (!d || isNaN(d.getTime())) return v ? String(v) : '-';
  const p = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};

// An activity's output: lists as tables, objects as name / value rows.
export function OutputView({ value }: { value: any }) {
  if (value === null || value === undefined) return <span className="dim">(no output)</span>;
  const list = Array.isArray(value) ? value : value && Array.isArray(value.items) ? value.items : null;
  if (list && list.length && typeof list[0] === 'object') {
    const cols = Object.keys(list[0]).slice(0, 12);
    return <div className="tbl-wrap"><table className="grid"><thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>{list.slice(0, 500).map((r: any, i: number) => <tr key={i}>{cols.map((c) => <td key={c}>{fmtCell(r[c])}</td>)}</tr>)}</tbody></table></div>;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return <dl className="kv">{Object.keys(value).map((k) => <React.Fragment key={k}><dt>{k}</dt><dd>{typeof value[k] === 'object' && value[k] !== null ? <pre>{JSON.stringify(value[k], null, 2)}</pre> : fmtCell(value[k])}</dd></React.Fragment>)}</dl>;
  }
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}

// Saves a binary file given as base64 (e.g. an Excel workbook): through the exe shell, else as a browser download.
export async function saveBase64(name: string, base64: string, mime: string) {
  if (window.eagleShell && window.eagleShell.saveFile) { await window.eagleShell.saveFile(name, base64, true); return; }
  const bin = atob(base64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Saves text as a file: through the exe shell when there is one, else as a browser download.
export async function saveText(name: string, content: string, mime: string) {
  if (window.eagleShell && window.eagleShell.saveFile) { await window.eagleShell.saveFile(name, content); return; }
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
