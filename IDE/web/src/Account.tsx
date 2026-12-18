// The signed-in user's own account: password and two-step sign-in (an authenticator app on the phone, works offline).
import { useEffect, useState } from 'react';
import QR from 'qrcode/lib/core/qrcode';
import { get, post } from './api';
import { Icon } from '@shared/icons';
import { copyText } from '@shared/clipboard';
import { useWs } from './store';
import { Btn, Field, Input, Modal, ErrorBox } from './ui';

interface MfaStatus { enabled: boolean; enabledAt: string | null; recoveryLeft: number }
interface MfaSetup { secret: string; uri: string; issuer: string; account: string }

// A QR code as SVG, drawn here from the text: nothing leaves the computer.
export function QrSvg({ text, size }: { text: string; size?: number }) {
  const qr = QR.create(text, { errorCorrectionLevel: 'M' });
  const n: number = qr.modules.size;
  const data: Uint8Array = qr.modules.data;
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (data[y * n + x]) d += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z';
  return (
    <svg className="qr-svg" width={size || 200} height={size || 200} viewBox={'0 0 ' + (n + 8) + ' ' + (n + 8)} shapeRendering="crispEdges" role="img" aria-label="QR code">
      <rect width={n + 8} height={n + 8} fill="#fff" /><path d={d} fill="#000" />
    </svg>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const ws = useWs();
  return (
    <div className="mfa-recovery">
      <p><b>Recovery codes.</b> Keep them on paper or in a safe place: each one signs you in once without the phone. They are shown only now.</p>
      <div className="mfa-codes mono" data-no-translate>{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <Btn small icon="copy" onClick={() => { copyText(codes.join('\n')).then((ok) => ws.toast(ok ? 'Copied' : 'Copy failed')); }}>Copy codes</Btn>
    </div>
  );
}

export function AccountDialog({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [st, setSt] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const load = () => get<MfaStatus>('/auth/mfa').then(setSt).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setErr(null);
    try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };
  const changePassword = async () => {
    setPwErr(null);
    if (pw.next !== pw.repeat) { setPwErr('New passwords do not match'); return; }
    setBusy('password');
    try {
      await post('/auth/password', { currentPassword: pw.current, newPassword: pw.next });
      setPw({ current: '', next: '', repeat: '' });
      ws.toast('Password changed', 'success');
    } catch (e: any) { setPwErr(e.message); } finally { setBusy(null); }
  };
  return (
    <Modal title={'My account · ' + (ws.user.displayName || ws.user.username)} icon="user" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <h4>Change password</h4>
      <div className="form-grid">
        <Field label="Current password"><Input name="acc-current" type="password" value={pw.current} onValue={(v) => setPw({ ...pw, current: v })} autoComplete="current-password" /></Field>
        <span />
        <Field label="New password"><Input name="acc-new" type="password" value={pw.next} onValue={(v) => setPw({ ...pw, next: v })} autoComplete="new-password" /></Field>
        <Field label="Repeat the password"><Input name="acc-repeat" type="password" value={pw.repeat} onValue={(v) => setPw({ ...pw, repeat: v })} autoComplete="new-password" /></Field>
      </div>
      {pwErr ? <ErrorBox error={pwErr} /> : null}
      <Btn icon="key" busy={busy === 'password'} disabled={!pw.current || !pw.next || !pw.repeat} onClick={changePassword}>Change password</Btn>

      <h4>Two-step sign-in</h4>
      <p className="dim">After the password, Eagle Engine asks for the 6-digit code of an authenticator app on your phone (Microsoft or Google Authenticator, FreeOTP, KeePassXC…). The app needs no network: the phone and Eagle Engine only share a key and the time.</p>
      {!st ? <p className="dim">Loading…</p> : st.enabled ? <div className="mfa-box">
        <div className="server-line ok"><Icon name="shield" size={16} /><span>On · {st.recoveryLeft} recovery codes left</span></div>
        {codes ? <RecoveryCodes codes={codes} /> : null}
        <Field label="Password (to change two-step sign-in)"><Input name="mfa-password" type="password" value={password} onValue={setPassword} autoComplete="current-password" /></Field>
        <div className="row gap">
          <Btn icon="refresh" busy={busy === 'recovery'} disabled={!password} onClick={() => act('recovery', async () => { const r = await post<{ recoveryCodes: string[] }>('/auth/mfa/recovery', { password }); setCodes(r.recoveryCodes); setPassword(''); await load(); })}>New recovery codes</Btn>
          <Btn kind="danger" icon="x" busy={busy === 'off'} disabled={!password} onClick={() => act('off', async () => { await post('/auth/mfa/disable', { password }); setPassword(''); setCodes(null); ws.toast('Two-step sign-in turned off', 'success'); await load(); })}>Turn off</Btn>
        </div>
      </div> : setup ? <div className="mfa-box">
        <div className="mfa-setup">
          <QrSvg text={setup.uri} size={180} />
          <div>
            <p>1. Scan this QR code with the authenticator app, or type the key:</p>
            <div className="mfa-secret mono" data-no-translate>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
            <p className="dim small">Account: {setup.account} · {setup.issuer}</p>
            <p>2. Enter the 6-digit code the app shows:</p>
            <Field label="Sign-in code"><Input name="mfa-enable-code" value={code} onValue={setCode} inputMode="numeric" autoComplete="one-time-code" /></Field>
          </div>
        </div>
        <div className="row gap">
          <Btn kind="primary" icon="check" busy={busy === 'enable'} disabled={!code.trim()} onClick={() => act('enable', async () => { const r = await post<{ recoveryCodes: string[] }>('/auth/mfa/enable', { code: code.trim() }); setCodes(r.recoveryCodes); setSetup(null); setCode(''); ws.toast('Two-step sign-in is on', 'success'); await load(); })}>Turn on</Btn>
          <Btn onClick={() => { setSetup(null); setCode(''); }}>Cancel</Btn>
        </div>
      </div> : <div className="mfa-box">
        <div className="server-line bad"><Icon name="shield" size={16} /><span>Off</span></div>
        <Field label="Password (to set up two-step sign-in)"><Input name="mfa-password" type="password" value={password} onValue={setPassword} autoComplete="current-password" /></Field>
        <Btn kind="primary" icon="shield" busy={busy === 'setup'} disabled={!password} onClick={() => act('setup', async () => { setSetup(await post<MfaSetup>('/auth/mfa/setup', { password })); setPassword(''); setCodes(null); })}>Set up two-step sign-in</Btn>
      </div>}
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}
