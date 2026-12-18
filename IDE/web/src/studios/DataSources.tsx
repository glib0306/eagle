// External local databases (Database studio): MySQL / MariaDB servers and SQLite files of the site that Eagle reads.
// Their tables are ext:<source>.<table> in reports, dashboards, data.query activities and scripts. Read-only; the
// password is kept encrypted by Eagle Engine and never shown again.
import { useState } from 'react';
import { get, post, put, del, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Modal, ErrorBox, Badge, Toggle, Empty, fmtValue } from '../ui';
import { Icon } from '@shared/icons';

interface Source { id: number; code: string; name: string; kind: 'mysql' | 'sqlite'; host: string; port: number; database: string; username: string; hasPassword: boolean; tables: string[]; enabled: boolean }
interface ExtTable { name: string; table: string; view: boolean; primaryKey: string[]; columns: { name: string; type: string }[] }
interface Form { code: string; name: string; kind: 'mysql' | 'sqlite'; host: string; port: string; database: string; username: string; password: string; tables: string[]; enabled: boolean }

function SourceDialog({ source, onClose, onSaved }: { source: Source | null; onClose(): void; onSaved(): void }) {
  const ws = useWs();
  const [f, setF] = useState<Form>(source ? { code: source.code, name: source.name, kind: source.kind || 'mysql', host: source.host, port: String(source.port), database: source.database, username: source.username, password: '', tables: source.tables, enabled: source.enabled }
    : { code: '', name: '', kind: 'mysql', host: '127.0.0.1', port: '3306', database: '', username: '', password: '', tables: [], enabled: true });
  const [found, setFound] = useState<{ name: string; view: boolean; rows: number | null }[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const up = (p: Partial<Form>) => setF(Object.assign({}, f, p));
  const lite = f.kind === 'sqlite';
  const tryIt = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = lite ? await post<any>('/datasources/test', { kind: 'sqlite', database: f.database })
        : source && !f.password ? await post<any>('/datasources/' + source.code + '/test', {}) : await post<any>('/datasources/test', { host: f.host, port: Number(f.port), database: f.database, username: f.username, password: f.password });
      if (r.ok) { setFound(r.tables); setMsg({ ok: true, text: 'Connected to ' + r.version + ': ' + r.tables.length + ' table(s)' }); }
      else setMsg({ ok: false, text: r.error });
    } catch (e: any) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const body: any = lite ? { name: f.name, database: f.database, tables: f.tables, enabled: f.enabled }
        : { name: f.name, host: f.host, port: Number(f.port), database: f.database, username: f.username, tables: f.tables, enabled: f.enabled };
      if (!lite && (!source || f.password)) body.password = f.password;
      if (source) await put('/datasources/' + source.code, body); else await post('/datasources', Object.assign({ code: f.code, kind: f.kind }, body));
      ws.log('success', 'External databases', (source ? 'Saved ' : 'Connected ') + (source ? source.code : f.code));
      onSaved(); onClose();
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const toggle = (t: string) => up({ tables: f.tables.indexOf(t) >= 0 ? f.tables.filter((x) => x !== t) : f.tables.concat([t]) });
  return (
    <Modal title={source ? 'External database ' + source.code : 'Connect an external database'} icon="db" wide onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn icon="plug" busy={busy} onClick={tryIt}>Try the connection</Btn><Btn kind="primary" busy={busy} onClick={save}>Save</Btn></>}>
      <div className="form-grid">
        <Field label="Code" hint="Tables are named ext:<code>.<table>"><Input value={f.code} disabled={!!source} onValue={(v) => up({ code: v.replace(/[^A-Za-z0-9_]/g, '') })} /></Field>
        <Field label="Name"><Input value={f.name} onValue={(v) => up({ name: v })} /></Field>
        <Field label="Kind">
          <select value={f.kind} disabled={!!source} onChange={(e) => { const k = e.target.value as Form['kind']; setF(Object.assign({}, f, { kind: k, database: '', tables: [] })); setFound(null); setMsg(null); }}>
            <option value="mysql">MySQL / MariaDB server</option><option value="sqlite">SQLite file of this computer</option>
          </select>
        </Field>
        {lite ? (
          <Field label="File" wide hint="Full path of the .db / .sqlite file on the Eagle Engine computer; Eagle reads a copy and never writes to it">
            <Input value={f.database} placeholder="D:\data\machine.db" onValue={(v) => up({ database: v.trim() })} />
          </Field>
        ) : <>
          <Field label="Host"><Input value={f.host} onValue={(v) => up({ host: v.trim() })} /></Field>
          <Field label="Port"><Input value={f.port} onValue={(v) => up({ port: v.replace(/[^0-9]/g, '') })} /></Field>
          <Field label="Database"><Input value={f.database} onValue={(v) => up({ database: v.trim() })} /></Field>
          <Field label="User" hint="Give Eagle a user that may only read (SELECT)"><Input value={f.username} onValue={(v) => up({ username: v.trim() })} /></Field>
          <Field label="Password"><Input type="password" value={f.password} placeholder={source && source.hasPassword ? '(unchanged)' : ''} onValue={(v) => up({ password: v })} /></Field>
        </>}
        <Field label="Enabled"><Toggle value={f.enabled} onValue={(v) => up({ enabled: v })} /></Field>
      </div>
      {msg ? <div className={'ds-msg ' + (msg.ok ? 'c-green' : 'c-red')}><Icon name={msg.ok ? 'checkCircle' : 'alert'} size={14} /> {msg.text}</div> : null}
      <div className="ds-tables">
        <b>Tables Eagle may read</b> <span className="dim small">{f.tables.length ? f.tables.length + ' chosen' : 'none chosen: every table of the database'}</span>
        {found ? <div className="ds-chips">{found.map((t) => <label key={t.name} className={'ds-chip' + (f.tables.indexOf(t.name) >= 0 ? ' on' : '')}><input type="checkbox" checked={f.tables.indexOf(t.name) >= 0} onChange={() => toggle(t.name)} />{t.name}{t.view ? <small className="dim"> view</small> : null}</label>)}</div>
          : <div className="dim small">Try the connection to choose tables.{f.tables.length ? ' Chosen: ' + f.tables.join(', ') : ''}</div>}
      </div>
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

export default function DataSources() {
  const ws = useWs();
  const can = ws.can('datasources.manage');
  const list = useLoad(() => get<{ items: Source[] }>('/datasources').then((r) => r.items), []);
  const [edit, setEdit] = useState<Source | null | 'new'>(null);
  const [open, setOpen] = useState<string | null>(null);
  const tables = useLoad(() => (open ? get<{ items: ExtTable[] }>('/datasources/' + open + '/tables').then((r) => r.items) : Promise.resolve([] as ExtTable[])), [open]);
  const [preview, setPreview] = useState<{ table: string; rows: any[]; columns: string[] } | null>(null);
  const [perr, setPerr] = useState<string | null>(null);
  const show = async (t: ExtTable) => {
    setPerr(null);
    try { const r = await post<any>('/data/query', { table: t.name, limit: 50 }); setPreview({ table: t.name, rows: r.items, columns: r.columns }); }
    catch (e: any) { setPerr(errorText(e)); setPreview(null); }
  };
  const remove = async (s: Source) => {
    if (!window.confirm('Remove the external database ' + s.code + '? Reports and activities that read its tables stop working.')) return;
    try { await del('/datasources/' + s.code); if (open === s.code) setOpen(null); list.reload(); } catch (e: any) { ws.toast(errorText(e), 'error'); }
  };
  const items = list.data || [];
  return (
    <div className="panel ds-panel">
      <header><Icon name="db" size={16} className="c-cyan" /><b>External databases</b><span className="dim small">MySQL / MariaDB and SQLite files of this site, read-only: tables are ext:&lt;code&gt;.&lt;table&gt;</span><span className="grow" />
        {can ? <Btn small kind="primary" icon="plus" onClick={() => setEdit('new')}>Connect a database</Btn> : null}</header>
      {list.error ? <ErrorBox error={list.error} /> : null}
      {items.length ? (
        <table className="grid-table hover">
          <thead><tr><th>Code</th><th>Name</th><th>Server</th><th>Tables</th><th>Status</th><th /></tr></thead>
          <tbody>{items.map((s) => (
            <tr key={s.code} className={'clickable' + (open === s.code ? ' on' : '')} onClick={() => { setOpen(open === s.code ? null : s.code); setPreview(null); }}>
              <td className="mono c-blue">{s.code}</td><td>{s.name}</td><td className="mono dim">{s.kind === 'sqlite' ? s.database : s.username + '@' + s.host + ':' + s.port + '/' + s.database}</td>
              <td>{s.tables.length ? s.tables.length : 'all'}</td><td><Badge status={s.enabled ? 'active' : 'disabled'}>{s.enabled ? 'Enabled' : 'Disabled'}</Badge></td>
              <td className="ds-actions" onClick={(e) => e.stopPropagation()}>{can ? <><Btn small icon="edit" onClick={() => setEdit(s)}>Edit</Btn><Btn small kind="danger" icon="trash" onClick={() => remove(s)} title="Remove" /></> : null}</td>
            </tr>))}</tbody>
        </table>
      ) : <Empty icon="db">No external databases. {can ? 'Connect one to read its tables in reports, dashboards and activities.' : ''}</Empty>}
      {open ? (
        <div className="ds-detail">
          {tables.error ? <ErrorBox error={tables.error} /> : null}
          <div className="ds-chips">{(tables.data || []).map((t) => <button key={t.name} className={'ds-chip' + (preview && preview.table === t.name ? ' on' : '')} onClick={() => show(t)} title={t.columns.map((c) => c.name + ' ' + c.type).join(', ')}><Icon name="table" size={12} />{t.table}{t.view ? <small className="dim"> view</small> : null}</button>)}</div>
          {perr ? <ErrorBox error={perr} /> : null}
          {preview ? (
            <div className="ds-preview">
              <div className="dim small mono">{preview.table + ' · ' + preview.rows.length + ' row(s)'}</div>
              <table className="grid-table"><thead><tr>{preview.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{preview.rows.map((r, i) => <tr key={i}>{preview.columns.map((c) => <td key={c}>{fmtValue(r[c])}</td>)}</tr>)}</tbody></table>
            </div>
          ) : null}
        </div>
      ) : null}
      {edit ? <SourceDialog source={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { list.reload(); tables.reload(); }} /> : null}
    </div>
  );
}
