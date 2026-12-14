// Issued Licenses: every license issued with this QR Generator (per Windows user), with the QR code picture to save
// again, the code to copy, and export to CSV.
import { useEffect, useMemo, useState } from 'react';
import { bmpUrl, bridge, errorText, Issued, Picture } from '../api';
import { useSession } from '../store';
import { Btn, ConfirmDialog, Empty, ErrorBox, InfoRows, Loading, PageHead, Panel, Search } from '@shared/ui';
import { RoleSteps } from '@shared/license';

export default function HistoryPage() {
  const s = useSession();
  const [items, setItems] = useState<Issued[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [pic, setPic] = useState<Picture | null>(null);
  const [del, setDel] = useState<Issued | null>(null);
  const [rev, setRev] = useState(0);

  useEffect(() => { bridge.history().then((r) => { setItems(r.items); setSel((cur) => cur && r.items.some((i) => i.id === cur) ? cur : r.items.length ? r.items[0].id : null); }).catch((e) => setErr(errorText(e))); }, [rev, s.revision]);
  useEffect(() => { setPic(null); if (sel) bridge.picture(sel).then(setPic).catch((e) => setErr(errorText(e))); }, [sel]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (items || []).filter((i) => !t || [i.id, i.license.name, i.license.mid, i.license.role].some((v) => String(v || '').toLowerCase().indexOf(t) >= 0));
  }, [items, q]);
  const cur = (items || []).find((i) => i.id === sel) || null;

  const save = async () => {
    if (!cur) return;
    try { const r = await bridge.save(cur.id); if (r.saved) { s.toast('QR code saved: ' + r.path, 'success'); setRev(rev + 1); } } catch (e) { s.toast(errorText(e), 'error'); }
  };
  const exportCsv = async () => {
    try { const r = await bridge.exportHistory(); if (r.saved) s.toast('Exported to ' + r.path, 'success'); } catch (e) { s.toast(errorText(e), 'error'); }
  };

  if (err) return <div className="page"><ErrorBox error={err} /></div>;
  if (!items) return <div className="page"><Loading /></div>;
  return (
    <div className="page">
      <PageHead icon="history" title="Issued Licenses" subtitle={items.length + ' license' + (items.length === 1 ? '' : 's') + ' issued with this QR Generator'}>
        <Btn icon="download" onClick={exportCsv} disabled={!items.length}>Export CSV…</Btn>
      </PageHead>
      <div className="history-grid">
        <Panel title="Licenses" icon="list" className="history-list">
          <Search value={q} onValue={setQ} placeholder="Search licensee, machine ID, role…" />
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Issued</th><th>Licensee</th><th>Machine ID</th><th>Role</th><th>Expires</th></tr></thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.id} data-id={i.id} className={i.id === sel ? 'on' : ''} onClick={() => setSel(i.id)}>
                    <td>{i.issuedAt.slice(0, 16).replace('T', ' ')}</td><td>{i.license.name || '-'}</td><td className="mono">{i.license.mid}</td>
                    <td>{i.describe.roleLabel}</td><td>{i.license.exp || 'never'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!list.length ? <Empty icon="qr">{q ? 'Nothing matches "' + q + '"' : 'No license issued yet'}</Empty> : null}
          </div>
        </Panel>
        <Panel title={cur ? 'License ' + cur.id : 'License'} icon="qr" actions={cur ? <>
          <Btn small icon="download" kind="primary" onClick={save}>Save as BMP…</Btn>
          <Btn small icon="trash" kind="danger" onClick={() => setDel(cur)} title="Remove from this list (the license itself stays valid)" />
        </> : null}>
          {cur ? (
            <div className="history-detail">
              {pic ? <img className="qr-img" src={bmpUrl(pic.bmp)} alt="License QR code" width={240} height={240} /> : <div className="qr-img"><span className="spin" /></div>}
              <RoleSteps role={cur.license.role} />
              <InfoRows rows={[
                ['Licensee', cur.license.name || '-'],
                ['Machine ID', <span className="mono">{cur.license.mid}</span>],
                ['Role', cur.describe.roleLabel],
                ['Issued', cur.issuedAt.replace('T', ' ').slice(0, 19)],
                ['Expires', cur.license.exp || 'never'],
                ['Saved', cur.savedTo || 'not saved yet']
              ]} />
              <div className="code-box mono">{cur.code}</div>
              <div className="row gap"><Btn small icon="copy" onClick={() => bridge.copy(cur.code).then(() => s.toast('License code copied'))}>Copy code</Btn></div>
            </div>
          ) : <Empty icon="qr">Select a license</Empty>}
        </Panel>
      </div>
      {del ? <ConfirmDialog title="Remove from Issued Licenses" danger confirmLabel="Remove" message={'Remove license ' + del.id + ' (' + (del.license.name || del.license.mid) + ') from this list? The license itself stays valid on the computer that uses it.'}
        onClose={() => setDel(null)} onConfirm={async () => { await bridge.removeHistory(del.id); setRev(rev + 1); s.toast('Removed from the list'); }} /> : null}
    </div>
  );
}
