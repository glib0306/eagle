// Dependencies of a package without typed syntax: a package is picked from the packages Eagle Engine knows,
// and the versions it accepts from a list ("any version", "1.2.0 or a newer compatible version", ...).
// The value is the manifest form { name: range } the package manager understands (packages/semver.js).
import { get } from '../api';
import { useLoad } from '../store';
import { Select } from '../ui';
import { Icon } from '@shared/icons';

interface PkgRow { name: string; version: string }

// Compare two MAJOR.MINOR.PATCH versions (unparsable ones sort first).
function cmp(a: string, b: string): number {
  const p = (v: string) => (/^(\d+)\.(\d+)\.(\d+)/.exec(v) || [0, 0, 0, 0]).slice(1).map(Number);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// The ranges offered for a package whose newest version is v.
export function rangeOptions(v: string, current?: string): { value: string; label: string }[] {
  const o = [{ value: '*', label: 'any version' }];
  if (v) o.push({ value: '^' + v, label: v + ' or a newer compatible version' }, { value: '>=' + v, label: v + ' or any newer version' }, { value: v, label: 'exactly ' + v });
  if (current && !o.some((x) => x.value === current)) o.push({ value: current, label: current });
  return o;
}

export default function DependencyPicker({ value, onValue, exclude, disabled }: { value: Record<string, string>; onValue(v: Record<string, string>): void; exclude?: string; disabled?: boolean }) {
  const pkgs = useLoad(() => get<{ items: PkgRow[] }>('/packages'), []);
  const newest: Record<string, string> = {};
  (pkgs.data ? pkgs.data.items : []).forEach((p) => { if (!newest[p.name] || cmp(p.version, newest[p.name]) > 0) newest[p.name] = p.version; });
  const names = Object.keys(newest).filter((n) => n !== exclude && !(n in value)).sort();
  const set = (name: string, range: string) => onValue(Object.assign({}, value, { [name]: range }));
  const remove = (name: string) => { const v = Object.assign({}, value); delete v[name]; onValue(v); };
  return (
    <div className="dep-picker">
      {Object.keys(value).map((n) => (
        <div key={n} className="rel-add">
          <span className="mono">{n}</span>
          <Select value={value[n]} disabled={disabled} onValue={(r) => set(n, r)} options={rangeOptions(newest[n] || '', value[n])} />
          {!disabled ? <button className="x" title="Remove" onClick={() => remove(n)}><Icon name="trash" size={12} /></button> : null}
        </div>
      ))}
      {!Object.keys(value).length ? <div className="dim small">No dependencies.</div> : null}
      {!disabled && names.length ? <Select value="" placeholder="+ needs package" onValue={(n) => { if (n) set(n, newest[n] ? '^' + newest[n] : '*'); }} options={names.map((n) => ({ value: n, label: n + ' (' + newest[n] + ')' }))} /> : null}
    </div>
  );
}
