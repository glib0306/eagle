// Issue License: machine ID of the licensed computer, developer role, licensee and expiry; the signed
// license is drawn as a QR code and saved as a .bmp picture for the user.
import { useState } from 'react';
import { bridge, bmpUrl, errorText, Issued, Picture } from '../api';
import { useSession } from '../store';
import { Icon } from '@shared/icons';
import { Btn, ErrorBox, InfoRows, PageHead, Panel } from '@shared/ui';
import { RoleSteps } from '@shared/license';

const MID_RE = /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/;
function normalizeMid(s: string) {
  const c = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return c.length === 20 ? c.match(/.{5}/g)!.join('-') : s.toUpperCase();
}

export default function IssuePage() {
  const s = useSession();
  const [mid, setMid] = useState('');
  const [licensee, setLicensee] = useState('');
  const [role, setRole] = useState<'beginner' | 'medium' | 'advanced'>('medium');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<(Issued & Picture) | null>(null);
  const midOk = MID_RE.test(normalizeMid(mid));
  const roleInfo = s.info.roles.find((r) => r.id === role)!;

  const generate = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await bridge.issue({ machineId: normalizeMid(mid), role, licensee: licensee.trim(), expires: expires || null });
      setResult(r); s.bump();
      s.toast('License ' + r.id + ' issued', 'success');
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!result) return;
    try { const r = await bridge.save(result.id); if (r.saved) { s.toast('QR code saved: ' + r.path, 'success'); setResult(Object.assign({}, result, { savedTo: r.path || null })); } }
    catch (e) { s.toast(errorText(e), 'error'); }
  };

  return (
    <div className="page">
      <PageHead icon="qr" title="Issue License" subtitle="Machine ID and developer role, signed and drawn as a QR code picture (.bmp)" />
      <div className="issue-grid">
        <Panel title="License" icon="key">
          <div className="form-col">
            <label className="field"><span>Machine ID of the licensed computer</span>
              <div className="row gap">
                <input id="f-mid" className={'mono grow' + (mid && !midOk ? ' invalid' : '')} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value={mid} onChange={(e) => setMid(e.target.value)} onBlur={() => setMid(normalizeMid(mid))} />
                <Btn small icon="cpu" onClick={() => setMid(s.info.machineId || '')} disabled={!s.info.machineId} title="Use the machine ID of this computer">This computer</Btn>
              </div>
              <small className="dim">Shown by the Eagle IIMS IDE (Administer › License) on the computer to license.</small>
            </label>
            <label className="field"><span>Licensee (company, plant or person)</span><input id="f-licensee" value={licensee} maxLength={80} onChange={(e) => setLicensee(e.target.value)} placeholder="e.g. Hanbit Metals, Ulsan plant" /></label>
            <label className="field"><span>Expires (optional)</span><input id="f-expires" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></label>
            <div className="users-note"><Icon name="users" size={18} /><span>Any number of users may work with the licensed computer's Eagle Engine at the same time, from the Eagle IIMS IDE or the applications (web, Windows) on the network.</span></div>
            <div className="field"><span>Developer role (IDE functions)</span>
              <div className="role-cards">
                {s.info.roles.map((r) => (
                  <button key={r.id} type="button" data-role={r.id} className={'role-card' + (role === r.id ? ' on' : '')} onClick={() => setRole(r.id)}>
                    <b>{r.label}</b><small>{r.text}</small>
                  </button>
                ))}
              </div>
            </div>
            {err ? <ErrorBox error={err} /> : null}
            <div className="row gap">
              <Btn kind="primary" icon="qr" busy={busy} disabled={!midOk} onClick={generate} className="generate-btn">Generate QR code</Btn>
              {!midOk && mid ? <span className="bad-text">Machine ID must be 20 characters (XXXXX-XXXXX-XXXXX-XXXXX)</span> : null}
            </div>
          </div>
        </Panel>
        <Panel title="QR code" icon="qr" actions={result ? <Btn kind="primary" icon="download" onClick={save} className="save-btn">Save as BMP…</Btn> : null}>
          {result ? (
            <div className="qr-result">
              <img className="qr-img" src={bmpUrl(result.bmp)} alt="License QR code" width={300} height={300} />
              <div className="qr-meta">
                <RoleSteps role={result.license.role} />
                <InfoRows rows={[
                  ['License', <span className="mono">{result.id}</span>],
                  ['Licensee', result.license.name || '-'],
                  ['Machine ID', <span className="mono">{result.license.mid}</span>],
                  ['Role', result.describe.roleLabel],
                  ['Issued', result.license.iat],
                  ['Expires', result.license.exp || 'never'],
                  ['QR code', 'version ' + result.qr.version + ', ' + result.qr.modules + ' x ' + result.qr.modules + ' modules, ' + result.qr.pixels + ' px'],
                  ['Saved', result.savedTo || 'not yet']
                ]} />
                <div className="code-box mono" title="License code (the QR code's text)">{result.code}</div>
                <div className="row gap"><Btn small icon="copy" onClick={() => bridge.copy(result.code).then(() => s.toast('License code copied'))}>Copy code</Btn></div>
              </div>
            </div>
          ) : (
            <div className="qr-empty"><Icon name="qr" size={90} /><div>Fill in the license and choose <b>Generate QR code</b>.</div>
              <small className="dim">{roleInfo.label}: {roleInfo.features.join(', ')}</small></div>
          )}
        </Panel>
      </div>
    </div>
  );
}
