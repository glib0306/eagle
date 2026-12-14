// License status and activation, shared by the Eagle IIMS IDE and QR Generator.
// A license arrives as a QR code picture (.bmp from QR Generator; .png and .jpg work as well) or as the text code;
// the picture is decoded here and only the code is sent on, to be checked by the program's own process.
import React, { useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Icon } from './icons';
import './license.css';

export interface LicenseDetails {
  id: string; machineId: string; role: 'beginner' | 'medium' | 'advanced'; roleLabel: string; roleText?: string;
  licensee: string; issued: string; expires: string | null;
}
export interface LicenseInfo {
  licensed: boolean; problem: string | null; message: string | null; machineId: string | null; license: LicenseDetails | null;
  usersOnline?: number; features?: string[]; [k: string]: any;
}

// Reads the QR code in a picture file and returns its text.
export async function readQrImage(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('The file is not a picture that can be opened (use .bmp, .png or .jpg)'));
      i.src = url;
    });
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale)); const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    const r = jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
    if (!r || !r.data) throw new Error('No QR code was found in the picture');
    return r.data;
  } finally { URL.revokeObjectURL(url); }
}

function copy(text: string) {
  try { navigator.clipboard.writeText(text); } catch (e) {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
}

export function MachineId({ id, label }: { id: string | null; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="lic-mid">
      <span>{label || 'Machine ID of this computer'}</span>
      <b className="mono">{id || 'unknown'}</b>
      {id ? <button type="button" className="lic-copy" title="Copy the machine ID" onClick={() => { copy(id); setDone(true); setTimeout(() => setDone(false), 1500); }}>
        <Icon name={done ? 'check' : 'copy'} size={14} />{done ? 'Copied' : 'Copy'}</button> : null}
    </div>
  );
}

const ROLE_ORDER = ['beginner', 'medium', 'advanced'];

export function RoleSteps({ role }: { role: string }) {
  const at = ROLE_ORDER.indexOf(role);
  return (
    <div className="lic-roles">
      {ROLE_ORDER.map((r, i) => <span key={r} className={(i <= at ? 'on' : '') + (i === at ? ' cur' : '')}>{r.charAt(0).toUpperCase() + r.slice(1)}</span>)}
    </div>
  );
}

// Status and contents of the installed license.
export function LicenseCard({ info, title, children }: { info: LicenseInfo; title?: string; children?: React.ReactNode }) {
  const l = info.license;
  const state = info.licensed ? 'ok' : l ? 'bad' : 'none';
  return (
    <div className={'lic-card ' + state}>
      <div className="lic-head">
        <Icon name={info.licensed ? 'shield' : 'lock'} size={26} />
        <div>
          <b>{title || 'License'}: {info.licensed ? 'valid' : l ? 'not valid' : 'not installed'}</b>
          <small>{info.licensed ? (l!.licensee ? 'Licensed to ' + l!.licensee : 'Licensed') + ' · license ' + l!.id : info.message || 'Install the QR code license issued for this computer'}</small>
        </div>
      </div>
      <MachineId id={info.machineId} />
      {l ? (
        <div className="lic-grid">
          <span>Role</span><b><RoleSteps role={l.role} /></b>
          <span>Functions</span><b className="lic-wrap">{l.roleText || l.roleLabel}</b>
          {info.usersOnline !== undefined ? <><span>Signed in now</span><b>{info.usersOnline}</b></> : null}
          <span>Licensed computer</span><b className="mono">{l.machineId}</b>
          <span>Issued</span><b>{l.issued}</b>
          <span>Expires</span><b>{l.expires || 'never'}</b>
        </div>
      ) : null}
      {children}
    </div>
  );
}

// Choose a QR code picture or paste the code; onInstall gets the code and reports errors by throwing.
export function LicenseInstall({ onInstall, disabled, compact }: { onInstall(code: string): Promise<any>; disabled?: boolean; compact?: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const install = async (c: string, from: string) => {
    setBusy(true); setError(null); setOk(null);
    try { await onInstall(c.trim()); setOk('License installed from ' + from); setCode(''); }
    catch (e: any) { setError(e && e.message ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null); setOk(null);
    try { const c = await readQrImage(f); await install(c, f.name); }
    catch (e: any) { setError(e.message); }
    finally { if (file.current) file.current.value = ''; }
  };
  return (
    <div className={'lic-install' + (compact ? ' compact' : '')}>
      <input ref={file} type="file" accept=".bmp,image/bmp,image/png,image/jpeg" style={{ display: 'none' }} onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} />
      <button type="button" className="lic-btn primary" disabled={disabled || busy} onClick={() => file.current && file.current.click()}>
        {busy ? <span className="spin" /> : <Icon name="qr" size={18} />}Open QR code picture (.bmp)…
      </button>
      <div className="lic-or">or paste the license code</div>
      <div className="lic-paste">
        <textarea rows={compact ? 2 : 3} placeholder="EGL1-…" value={code} disabled={disabled || busy} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
        <button type="button" className="lic-btn" disabled={disabled || busy || !code.trim()} onClick={() => install(code, 'the pasted code')}><Icon name="key" size={16} />Install code</button>
      </div>
      {error ? <div className="lic-msg bad"><Icon name="alert" size={16} />{error}</div> : null}
      {ok ? <div className="lic-msg ok"><Icon name="check" size={16} />{ok}</div> : null}
    </div>
  );
}

// Full-window activation screen shown while a program has no valid license.
export function LicenseGate({ product, info, onInstall, children, logo }: { product: string; info: LicenseInfo; onInstall(code: string): Promise<any>; children?: React.ReactNode; logo?: React.ReactNode }) {
  return (
    <div className="lic-gate">
      <div className="lic-gate-box">
        <div className="lic-gate-title">{logo}<div><h1>{product}</h1><p>License activation</p></div></div>
        <p className="lic-gate-text">
          {product} works with a license issued for this computer. Send the machine ID below to your Eagle IIMS administrator, who
          creates the license QR code with QR Generator, then open the QR code picture here.
        </p>
        <LicenseCard info={info} />
        <LicenseInstall onInstall={onInstall} />
        {children}
      </div>
    </div>
  );
}
