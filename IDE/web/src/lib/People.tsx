// People to choose from: the users and roles of Eagle Engine, loaded once for the whole IDE, and a picker for message
// recipients (saved as role:<code> / user:<name>, the form the engine reads), so nobody types those codes.
import { useEffect, useState } from 'react';
import { get } from '../api';
import { Icon } from '@shared/icons';

export interface Person { code: string; name: string }
export interface People { roles: Person[]; users: Person[] }

let cache: Promise<People> | null = null;
function load(): Promise<People> {
  if (!cache) {
    cache = Promise.all([
      get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items.map((x) => ({ code: x.code, name: x.name || x.code }))).catch(() => [] as Person[]),
      get<{ items: { username: string; displayName?: string }[] }>('/users').then((r) => r.items.map((x) => ({ code: x.username, name: x.displayName || x.username }))).catch(() => [] as Person[])
    ]).then(([roles, users]) => ({ roles, users }));
    // Read again after a while: users and roles change.
    setTimeout(() => { cache = null; }, 60000);
  }
  return cache;
}

export function usePeople(): People {
  const [p, setP] = useState<People>({ roles: [], users: [] });
  useEffect(() => { let on = true; load().then((x) => { if (on) setP(x); }); return () => { on = false; }; }, []);
  return p;
}

const said = (o: string, p: People) => {
  const m = /^(role|user):(.*)$/.exec(o);
  if (!m) return o;
  const list = m[1] === 'role' ? p.roles : p.users;
  const x = list.find((y) => y.code === m[2]);
  return (m[1] === 'role' ? 'role ' : 'user ') + (x && x.name !== x.code ? x.name + ' (' + x.code + ')' : m[2]);
};

// Recipients as chips; + recipient lists the roles and users not chosen yet.
export function RecipientPicker({ value, onValue, disabled, addLabel }: { value: string[]; onValue(v: string[]): void; disabled?: boolean; addLabel?: string }) {
  const p = usePeople();
  const left = (k: 'role' | 'user', list: Person[]) => list.filter((x) => value.indexOf(k + ':' + x.code) < 0);
  return (
    <span className="xb-tpl recipient-picker">
      {value.map((o) => <span key={o} className="xb-chip">{said(o, p)}{!disabled ? <button className="x" title="Remove" onClick={() => onValue(value.filter((x) => x !== o))}><Icon name="x" size={10} /></button> : null}</span>)}
      {!disabled ? <select className="xb-in xb-add" value="" onChange={(e) => { if (e.target.value) onValue(value.concat([e.target.value])); }}>
        <option value="">{'+ ' + (addLabel || 'recipient')}</option>
        {p.roles.length ? <optgroup label="Roles (everyone with the role)">{left('role', p.roles).map((x) => <option key={x.code} value={'role:' + x.code}>{x.name}</option>)}</optgroup> : null}
        {p.users.length ? <optgroup label="Users">{left('user', p.users).map((x) => <option key={x.code} value={'user:' + x.code}>{x.name}</option>)}</optgroup> : null}
      </select> : null}
      {!value.length && disabled ? <span className="dim small">nobody</span> : null}
    </span>
  );
}
