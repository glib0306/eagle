// This device's copy of the application: what waits to be sent, conflicts to decide and changes the server refused.
import React, { useState } from 'react';
import { AppSource } from '../source';
import { isOnline } from '../conn';
import { Btn, ErrorBox, Empty, Note, OutputView, fmtTime } from '../ui';
import { OutItem } from '../local';
import { analyse, merge, Side } from '../conflict';

const opText: Record<string, string> = { insert: 'New row', update: 'Change', delete: 'Delete', run: 'Run' };

export function SyncScreen({ src, onSync, syncError, onForget }: { src: AppSource; onSync(): void; syncError: any; onForget(): void }) {
  const local = src.local;
  const [, setN] = useState(0);
  const [forget, setForget] = useState(false);
  if (!local) return <Empty icon="wifi">This application works online only.</Empty>;
  const items = local.items();
  const runs = local.recentRuns();
  const c = local.counts();
  const act = (fn: () => void) => { fn(); setN((x) => x + 1); src.kick(); };
  const tables = Object.keys(local.meta.tables);
  return (
    <div className="screen narrow">
      <div className="card">
        <h2>Data on this device</h2>
        <p className="dim">Last synchronized: {fmtTime(local.meta.lastSync)} · {tables.length} table(s): {tables.join(', ')}</p>
        <div className="stats">
          <div><b>{c.pending}</b><small>waiting to send</small></div>
          <div className={c.conflict ? 'warn' : ''}><b>{c.conflict}</b><small>conflicts</small></div>
          <div className={c.rejected ? 'bad' : ''}><b>{c.rejected}</b><small>refused</small></div>
        </div>
        {!isOnline() ? <Note kind="warn">Offline. Changes are kept on this device and sent when the server is reachable.</Note> : null}
        <ErrorBox error={syncError} />
        <div className="actions"><Btn kind="primary" icon="refresh" busy={local.busy} disabled={!isOnline()} onClick={onSync}>Synchronize now</Btn></div>
      </div>
      {items.length ? (
        <div className="card">
          <h3>Changes</h3>
          {items.map((it) => (
            <div key={it.seq} className={'out-item ' + it.status}>
              <div className="row"><b>{opText[it.op] || it.op}</b><span className="dim">{it.kind === 'run' ? it.values.activity : it.table + (it.key ? ' ' + Object.keys(it.key).map((k) => it.key[k]).join('/') : '')}</span>
                <span className="grow" /><span className={'pill ' + it.status}>{it.status}</span></div>
              <small className="dim">{fmtTime(it.created)}</small>
              {it.values && it.kind === 'data' ? <div className="small mono">{Object.keys(it.values).map((k) => k + ' = ' + JSON.stringify(it.values[k])).join(', ')}</div> : null}
              {it.info ? <div className="small">{it.info}</div> : null}
              {it.status === 'conflict' ? (
                <>
                  {it.op === 'update' && it.result ? <Assistant it={it} skip={(local.meta.tables[it.table] || { primaryKey: [] as string[] }).primaryKey} onResolve={(values, differs) => act(() => local.resolve(it.seq, values, differs))} />
                    : it.result ? <details><summary>Row on the server now</summary><OutputView value={it.result} /></details> : null}
                  <div className="actions">
                    <Btn onClick={() => act(() => local.useServer(it.seq))}>Use the server's</Btn>
                    <Btn kind="primary" onClick={() => act(() => local.keepMine(it.seq))}>Keep mine</Btn>
                  </div>
                </>
              ) : null}
              {it.status === 'rejected' ? <div className="actions"><Btn kind="ghost" icon="trash" onClick={() => act(() => local.discard(it.seq))}>Discard</Btn></div> : null}
            </div>
          ))}
        </div>
      ) : null}
      {runs.length ? (
        <div className="card">
          <h3>Actions sent from this device</h3>
          {runs.map((r) => <div key={r.seq} className="out-item"><div className="row"><b>{r.values.activity}</b><span className="grow" /><span className="dim small">execution #{r.result && r.result.executionId} · {r.result && r.result.status}</span></div></div>)}
        </div>
      ) : null}
      <div className="card">
        <h3>Remove the data from this device</h3>
        <p className="dim">The application's offline copy is deleted from this device. {c.pending ? <b>{c.pending} change(s) not sent yet would be lost.</b> : null}</p>
        {forget ? <div className="actions"><Btn onClick={() => setForget(false)}>Keep</Btn><Btn kind="danger" icon="trash" onClick={onForget}>Remove</Btn></div> : <Btn kind="ghost" icon="trash" onClick={() => setForget(true)}>Remove data…</Btn>}
      </div>
    </div>
  );
}

// Column-by-column view of one conflict: what the device read, what it wants and what the server has now. Columns
// changed on one side only are taken from that side; only columns changed differently on both sides need a choice.
const sideText: Record<Side, string> = { mine: 'Mine', server: "Server's", both: 'Add both changes', custom: 'Other value' };
function Assistant({ it, skip, onResolve }: { it: OutItem; skip: string[]; onResolve(values: Record<string, any>, differs: boolean): void }) {
  const views = analyse(it.base, it.values || {}, it.result, skip);
  const [choice, setChoice] = useState<Record<string, Side>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const clashes = views.filter((v) => v.kind === 'clash');
  const show = (v: any) => (v === null || v === undefined || v === '' ? '-' : String(v));
  const out = merge(views, choice, custom);
  return (
    <div className="assist">
      <div className="small">{clashes.length ? clashes.length + ' column(s) changed differently here and on the server: choose for each.' : 'No column was changed differently on both sides: the changes can be combined.'}</div>
      <table className="grid assist-grid">
        <thead><tr><th>Column</th><th>Before</th><th>Mine</th><th>Server</th><th>Result</th></tr></thead>
        <tbody>{views.filter((v) => v.kind !== 'same').map((v) => {
          const s = v.kind === 'clash' ? (choice[v.column] || v.suggest) : v.kind;
          return (
            <tr key={v.column} className={'assist-' + v.kind} title={v.why}>
              <td><b>{v.column}</b><div className="dim small">{v.kind === 'clash' ? 'changed on both sides' : v.kind === 'mine' ? 'only you changed it' : 'only the server changed it'}</div></td>
              <td>{show(v.base)}</td><td>{show(v.mine)}</td><td>{show(v.server)}</td>
              <td>{v.kind === 'clash' ? (
                <div className="assist-choices">
                  {v.options.map((o) => <label key={o} className="chk"><input type="radio" name={'c' + it.seq + v.column} checked={s === o} onChange={() => setChoice(Object.assign({}, choice, { [v.column]: o }))} /> {sideText[o]}{o === 'both' ? ' (' + v.combined + ')' : ''}</label>)}
                  {s === 'custom' ? <input value={custom[v.column] || ''} onChange={(e) => setCustom(Object.assign({}, custom, { [v.column]: e.target.value }))} /> : null}
                </div>) : <span>{v.kind === 'mine' ? show(v.mine) : show(v.server)}</span>}</td>
            </tr>);
        })}</tbody>
      </table>
      <div className="actions"><Btn kind="primary" icon="check" disabled={clashes.some((v) => (choice[v.column] || v.suggest) === 'custom' && !String(custom[v.column] || '').trim())} onClick={() => onResolve(out.values, out.differs)}>{out.differs ? 'Send the combined row' : 'Accept (the server already has it)'}</Btn></div>
    </div>
  );
}
export default React.memo(SyncScreen);
