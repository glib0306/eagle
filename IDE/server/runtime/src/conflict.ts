// Assisted resolution of a sync conflict. Eagle Engine refuses an offline change when a column it touches was changed on
// the server after the device read the row; it returns the server's row. With three versions of the row (base: what
// the device read, mine: what the device wants, server: what is there now) every column falls into one of four cases,
// and only columns changed differently on both sides need a decision. Numbers changed on both sides can also be
// combined (both changes added to the base), which is right for counts and quantities moved by two people.

export type Side = 'mine' | 'server' | 'both' | 'custom';
export interface ColumnView {
  column: string;
  base: any; mine: any; server: any;
  kind: 'mine' | 'server' | 'same' | 'clash'; // who changed it since the device read the row
  options: Side[];
  suggest: Side;
  combined?: number; // base + (mine - base) + (server - base), when every value is a number
  why: string;
}

const same = (a: any, b: any) => (a === null || a === undefined ? b === null || b === undefined : b !== null && b !== undefined && String(a) === String(b));
const isNum = (v: any) => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && isFinite(Number(v));
const show = (v: any) => (v === null || v === undefined || v === '' ? '(empty)' : String(v));

export function analyse(base: Record<string, any> | null, mine: Record<string, any>, server: Record<string, any> | null, skip?: string[]): ColumnView[] {
  if (!server) return [];
  const b = base || {};
  const cols = Object.keys(Object.assign({}, mine, b)).filter((c) => (skip || []).indexOf(c) < 0 && (c in mine || !same(b[c], server[c])));
  return cols.map((c) => {
    const mineChanged = c in mine && !same(mine[c], b[c]);
    const serverChanged = c in b ? !same(server[c], b[c]) : false;
    const mv = c in mine ? mine[c] : b[c];
    if (!mineChanged && !serverChanged) return { column: c, base: b[c], mine: mv, server: server[c], kind: 'same', options: ['server'], suggest: 'server', why: 'Nobody changed it' } as ColumnView;
    if (mineChanged && !serverChanged) return { column: c, base: b[c], mine: mv, server: server[c], kind: 'mine', options: ['mine'], suggest: 'mine', why: 'Only you changed it: ' + show(b[c]) + ' → ' + show(mv) } as ColumnView;
    if (!mineChanged) return { column: c, base: b[c], mine: mv, server: server[c], kind: 'server', options: ['server'], suggest: 'server', why: 'Changed on the server: ' + show(b[c]) + ' → ' + show(server[c]) } as ColumnView;
    if (same(mv, server[c])) return { column: c, base: b[c], mine: mv, server: server[c], kind: 'same', options: ['server'], suggest: 'server', why: 'Both made the same change' } as ColumnView;
    const v: ColumnView = { column: c, base: b[c], mine: mv, server: server[c], kind: 'clash', options: ['mine', 'server', 'custom'], suggest: 'mine',
      why: 'You changed it to ' + show(mv) + ', the server meanwhile to ' + show(server[c]) + ' (it was ' + show(b[c]) + ')' };
    if (isNum(b[c]) && isNum(mv) && isNum(server[c])) {
      v.combined = Math.round((Number(mv) + Number(server[c]) - Number(b[c])) * 1e9) / 1e9;
      v.options = ['mine', 'server', 'both', 'custom'];
      v.why += '; adding both changes gives ' + v.combined;
    }
    return v;
  });
}

// The values to send after the user's choices (choice per clash column, custom texts), and whether anything of mine is left.
export function merge(views: ColumnView[], choice: Record<string, Side>, custom: Record<string, string>): { values: Record<string, any>; differs: boolean } {
  const values: Record<string, any> = {};
  let differs = false;
  views.forEach((v) => {
    const s = v.kind === 'clash' ? (choice[v.column] || v.suggest) : v.kind === 'mine' ? 'mine' : 'server';
    if (s === 'server') return; // the server already has it
    const val = s === 'mine' ? v.mine : s === 'both' ? v.combined : (isNum(v.server) && isNum(custom[v.column]) ? Number(custom[v.column]) : custom[v.column]);
    values[v.column] = val;
    if (!same(val, v.server)) differs = true;
  });
  return { values, differs };
}
