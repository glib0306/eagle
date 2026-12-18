// Row access of a user (Users › Row Access): limits the user to the business rows whose column has one of the allowed
// values, e.g. company = ACME. Eagle Engine applies it to everything the user reads and changes.
import { useEffect, useState } from 'react';
import { get, put, UserRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Btn, Empty, Panel, useAction, useLoad } from '@shared/ui';

interface Item { column: string; value: string; tables: string[] }
interface Col { column: string; tables: string[] }

export default function RowAccess({ user, canEdit }: { user: UserRow | null; canEdit: boolean }) {
  const s = useSession();
  const { run, busy } = useAction();
  const saved = useLoad(() => (user ? get<{ items: Item[] }>('/users/' + user.id + '/row-access').then((r) => r.items) : Promise.resolve([] as Item[])), [user ? user.id : 0]);
  const cols = useLoad(() => get<{ items: Col[] }>('/row-access/columns').then((r) => r.items), []);
  const [items, setItems] = useState<Item[]>([]);
  const [col, setCol] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [value, setValue] = useState('');
  const [only, setOnly] = useState<string[]>([]);
  useEffect(() => { setItems(saved.data || []); }, [saved.data]);
  useEffect(() => {
    setValues([]); setValue(''); setOnly([]);
    if (col) get<{ values: string[] }>('/row-access/values?column=' + encodeURIComponent(col)).then((r) => setValues(r.values)).catch(() => setValues([]));
  }, [col]);
  if (!user) return <Panel style={{ flex: 1 }}><Empty icon="shield">No user account to limit.</Empty></Panel>;
  const self = user.id === s.user.id;
  const edit = canEdit && !self;
  const changed = JSON.stringify(items) !== JSON.stringify(saved.data || []);
  const colInfo = (cols.data || []).find((c) => c.column === col);
  const add = () => {
    const v = value.trim();
    if (!col || !v || items.some((x) => x.column === col && x.value === v)) return;
    setItems(items.concat([{ column: col, value: v, tables: only }]));
    setValue('');
  };
  const groups = Array.from(new Set(items.map((x) => x.column)));
  return (
    <div className="grid2" style={{ flex: 1 }}>
      <Panel title={'Row Access (' + items.length + ')'} icon="filter" actions={canEdit ? <Btn kind="primary" icon="save" disabled={!changed || self} busy={busy !== null}
        onClick={() => run('Save row access', async () => { const r = await put<{ items: Item[] }>('/users/' + user.id + '/row-access', { items }); saved.setData(r.items); }, 'Row access of ' + user.username + ' saved')}>Save Row Access</Btn> : null}>
        {self ? <div className="note-box" style={{ marginBottom: 8 }}>You cannot change your own row access.</div> : null}
        {!items.length ? <Empty icon="filter">{user.username} sees every row the roles allow.</Empty> : (
          <div className="ra-groups">
            {groups.map((g) => (
              <div key={g} className="ra-group">
                <div className="ra-col"><span className="mono">{g}</span><span className="dim small">must be one of</span></div>
                <div className="ra-values">{items.filter((x) => x.column === g).map((x) => (
                  <span key={x.value} className="ra-value"><b>{x.value}</b>{x.tables.length ? <small className="dim"> {'only in ' + x.tables.join(', ')}</small> : null}
                    {edit ? <button className="ra-x" title="Remove" onClick={() => setItems(items.filter((y) => y !== x))}><Icon name="x" size={11} /></button> : null}</span>))}</div>
              </div>
            ))}
            <div className="dim small">Rows where the column is empty are hidden too. Different columns must all match.</div>
          </div>
        )}
      </Panel>
      <Panel title="Add a Restriction" icon="plus">
        {!edit ? <span className="dim">{self ? 'Another administrator can limit your rows.' : 'You may only view the row access.'}</span> : (
          <div className="info-rows" style={{ gridTemplateColumns: '120px 1fr', alignItems: 'center', rowGap: 12 }}>
            <span>Column</span>
            <select value={col} onChange={(e) => setCol(e.target.value)}>
              <option value="">Choose a column...</option>
              {(cols.data || []).map((c) => <option key={c.column} value={c.column}>{c.column + ' (' + c.tables.length + ' tables)'}</option>)}
            </select>
            {cols.error || (cols.data && !cols.data.length) ? <><span /><span className={cols.error ? 'c-red small' : 'dim small'}>{cols.error || 'No business table has a column to limit by yet: a column shared by tables, or a link such as customer_id.'}</span></> : null}
            <span>Value</span>
            <div className="row gap">
              <input list="ra-values" value={value} disabled={!col} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} placeholder={values.length ? values.length + ' values' : ''} />
              <datalist id="ra-values">{values.map((v) => <option key={v} value={v} />)}</datalist>
              <Btn icon="plus" disabled={!col || !value.trim()} onClick={add}>Add</Btn>
            </div>
            <span>Applies to</span>
            <div className="ra-tables">
              {colInfo ? colInfo.tables.map((t) => <label key={t} className={'ds-chip' + (only.indexOf(t) >= 0 ? ' on' : '')}><input type="checkbox" checked={only.indexOf(t) >= 0} onChange={() => setOnly(only.indexOf(t) >= 0 ? only.filter((x) => x !== t) : only.concat([t]))} />{t}</label>) : null}
              <div className="dim small">{only.length ? 'Only the chosen tables' : 'Every table with this column'}</div>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
