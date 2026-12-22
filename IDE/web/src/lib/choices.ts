// Lists the no-code pickers offer: business tables, decision tables, prediction models, business events, devices,
// activities, and the transitions each data model table declares (its States).
import { get } from '../api';
import { useLoad } from '../store';

export interface ChoiceLists { table: string[]; decision: string[]; model: string[]; eventCode: string[]; device: string[]; activityCode: string[]; transitions: Record<string, string[]> }

const items = <T>(p: Promise<{ items: T[] }>) => p.then((r) => r.items || []).catch(() => [] as T[]);

export function loadChoices(): Promise<ChoiceLists> {
  return Promise.all([
    items(get<{ items: { name: string }[] }>('/data/tables')),
    items(get<{ items: { code: string }[] }>('/resources?kind=decision')),
    items(get<{ items: { code: string }[] }>('/models')),
    items(get<{ items: { code: string }[] }>('/events')),
    items(get<{ items: { code: string }[] }>('/devices')),
    items(get<{ items: { code: string }[] }>('/activities')),
    items(get<{ items: { content: any }[] }>('/resources?kind=datamodel&content=1'))
  ]).then(([t, d, m, e, dv, a, dm]) => {
    const transitions: Record<string, string[]> = {};
    dm.forEach((x) => ((x.content && x.content.tables) || []).forEach((tb: any) => {
      if (tb && tb.name && tb.states && Array.isArray(tb.states.transitions)) transitions[tb.name] = tb.states.transitions.map((tr: any) => tr.name).filter(Boolean);
    }));
    const codes = (l: { code: string }[]) => l.map((x) => x.code).filter(Boolean);
    return { table: t.map((x) => x.name), decision: codes(d), model: codes(m), eventCode: codes(e), device: codes(dv), activityCode: codes(a), transitions };
  });
}

export function useChoices() { return useLoad(loadChoices, []); }

// Handler inputs with the choices that fit them: a declared text input named like a list gets that list; "transition"
// gets the transitions of the table chosen in the same configuration.
export function withChoices<T extends { name: string; type?: string }>(inputs: T[], lists: ChoiceLists | null, config: any): T[] {
  if (!lists) return inputs;
  return inputs.map((i) => {
    const l = i.name === 'transition' ? lists.transitions[String((config && config.table) || '')] : (lists as any)[i.name];
    return Array.isArray(l) && l.length ? Object.assign({}, i, { type: 'string', choices: l }) : i;
  });
}
