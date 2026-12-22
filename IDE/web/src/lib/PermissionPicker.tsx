// Permissions chosen from lists instead of typed codes: one permission (who may run something), and the grants an
// activity lends to its own work ("permission" or "permission:table,prefix_*", the form Eagle Engine reads).
import { useEffect, useState } from 'react';
import { get } from '../api';
import { Icon } from '@shared/icons';

interface Perm { code: string; module: string; description: string }
let permCache: Promise<Perm[]> | null = null;
let tableCache: Promise<string[]> | null = null;
const perms = () => (permCache = permCache || get<{ items: Perm[] }>('/permissions').then((r) => r.items).catch(() => { permCache = null; return [] as Perm[]; }));
const tables = () => (tableCache = tableCache || get<{ items: { name: string }[] }>('/data/tables').then((r) => r.items.map((t) => t.name)).catch(() => { tableCache = null; return [] as string[]; }));
function useList<T>(f: () => Promise<T[]>): T[] {
  const [v, setV] = useState<T[]>([]);
  useEffect(() => { let on = true; f().then((x) => { if (on) setV(x); }); return () => { on = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
}

// One permission, or none.
export function PermissionSelect({ value, onValue, disabled, none }: { value: string; onValue(v: string): void; disabled?: boolean; none?: string }) {
  const list = useList(perms);
  const modules: string[] = [];
  list.forEach((p) => { if (modules.indexOf(p.module) < 0) modules.push(p.module); });
  const known = !value || list.some((p) => p.code === value);
  return (
    <select className="input perm-select" value={value || ''} disabled={disabled} onChange={(e) => onValue(e.target.value)}>
      <option value="">{none || '(none)'}</option>
      {!known ? <option value={value}>{value}</option> : null}
      {modules.map((m) => <optgroup key={m} label={m}>{list.filter((p) => p.module === m).map((p) => <option key={p.code} value={p.code}>{p.description ? p.description + ' (' + p.code + ')' : p.code}</option>)}</optgroup>)}
    </select>
  );
}

// What an activity may lend; equipment commands and administration are never grantable (the engine refuses them).
export const GRANTABLE: { code: string; label: string; tables?: boolean }[] = [
  { code: 'database.view', label: 'Read business data', tables: true },
  { code: 'database.manage', label: 'Change business data', tables: true },
  { code: 'tasks.assign', label: 'Give tasks to people' },
  { code: 'events.publish', label: 'Publish business events' },
  { code: 'devices.view', label: 'Read device values' },
  { code: 'messages.broadcast', label: 'Send messages to everyone' }
];

interface Grant { perm: string; tables: string[] | null }
export const parseGrants = (s: string): Grant[] => s.split(/\s*;\s*|\n/).map((g) => g.trim()).filter(Boolean).map((g) => {
  const i = g.indexOf(':');
  return { perm: i < 0 ? g : g.slice(0, i), tables: i < 0 ? null : g.slice(i + 1).split(',').map((x) => x.trim()).filter(Boolean) };
});
export const grantsText = (list: Grant[]) => list.map((g) => g.perm + (g.tables && g.tables.length ? ':' + g.tables.join(',') : '')).join('; ');

// Grants as rows: what is lent and, for business data, on which tables (all, chosen ones, or every table whose name
// starts with a prefix, such as all tables of a data model).
export function GrantsBuilder({ value, onValue, disabled, prefix }: { value: string; onValue(v: string): void; disabled?: boolean; prefix?: string }) {
  const all = useList(tables);
  // Name prefixes in use (erp_, mes_ …), and the one of this activity's domain first.
  const prefixes: string[] = prefix ? [prefix] : [];
  all.forEach((t) => { const i = t.indexOf('_'); if (i > 0 && prefixes.indexOf(t.slice(0, i + 1)) < 0) prefixes.push(t.slice(0, i + 1)); });
  const list = parseGrants(value);
  const put = (l: Grant[]) => onValue(grantsText(l));
  const set = (i: number, g: Partial<Grant>) => put(list.map((x, j) => (j === i ? Object.assign({}, x, g) : x)));
  const free = GRANTABLE.filter((g) => !list.some((x) => x.perm === g.code));
  const said = (t: string) => (t.slice(-1) === '*' ? 'tables starting with ' + t.slice(0, -1) : t);
  return (
    <span className="grants-builder">
      {list.map((g, i) => {
        const info = GRANTABLE.find((x) => x.code === g.perm);
        const scoped = !!(info && info.tables);
        return <span key={i} className="grant-row">
          <b>{info ? info.label : g.perm}</b>
          {scoped ? <>
            <span className="dim small">on</span>
            {!g.tables || !g.tables.length ? <span className="xb-chip">all tables</span> : g.tables.map((t) => <span key={t} className="xb-chip">{said(t)}{!disabled ? <button className="x" title="Remove" onClick={() => set(i, { tables: (g.tables || []).filter((x) => x !== t) })}><Icon name="x" size={10} /></button> : null}</span>)}
            {!disabled ? <select className="xb-in xb-add" value="" onChange={(e) => { const v = e.target.value; if (v) set(i, { tables: (g.tables || []).concat([v]) }); }}>
              <option value="">+ table</option>
              {prefixes.filter((x) => !(g.tables || []).some((y) => y === x + '*')).map((x) => <option key={x} value={x + '*'}>{'every table starting with ' + x}</option>)}
              {all.filter((t) => !(g.tables || []).some((x) => x === t)).map((t) => <option key={t} value={t}>{t}</option>)}
            </select> : null}
          </> : null}
          {!info ? <span className="c-red small">cannot be lent</span> : null}
          {!disabled ? <button className="x" title="Remove" onClick={() => put(list.filter((_, j) => j !== i))}><Icon name="trash" size={11} /></button> : null}
        </span>;
      })}
      {!disabled && free.length ? <select className="xb-in xb-add" value="" onChange={(e) => { if (e.target.value) put(list.concat([{ perm: e.target.value, tables: null }])); }}>
        <option value="">+ lend a permission</option>
        {free.map((g) => <option key={g.code} value={g.code}>{g.label}</option>)}
      </select> : null}
      {!list.length && disabled ? <span className="dim small">none</span> : null}
    </span>
  );
}
