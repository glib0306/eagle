// Input forms for Business Activities, generated from their input arguments (used by the App Runtime and the shared interface renderer).
// Values are checked here for a quick answer and checked again by the runtime that executes the activity.
import { useEffect, useState } from 'react';

export interface ArgDef { name: string; type: string; required?: boolean; default?: any; description?: string; enum?: any[]; min?: number; max?: number }

export function getPath(o: any, p: string): any { return String(p || '').split('.').reduce((a, k) => (a === null || a === undefined ? undefined : a[k]), o); }
export function setPath(o: any, p: string, v: any): any {
  const keys = String(p).split('.'); const out = Object.assign({}, o); let cur = out;
  keys.forEach((k, i) => { if (i === keys.length - 1) cur[k] = v; else { cur[k] = Object.assign({}, cur[k] && typeof cur[k] === 'object' ? cur[k] : {}); cur = cur[k]; } });
  return out;
}
export function fmtValue(v: any): string { return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }

// Converts form text to the argument type; returns [value, error].
export function coerceArg(d: ArgDef, raw: any): [any, string | null] {
  if (raw === undefined || raw === null || raw === '') {
    if (d.required && (d.default === undefined || d.default === null || d.default === '')) return [undefined, d.name + ' is required'];
    return [undefined, null];
  }
  switch (d.type) {
    case 'number': { const n = Number(raw); return Number.isFinite(n) ? [n, null] : [undefined, d.name + ' must be a number']; }
    case 'integer': { const n = Number(raw); return Number.isInteger(n) ? [n, null] : [undefined, d.name + ' must be a whole number']; }
    case 'boolean': return [raw === true || raw === 'true', null];
    case 'date': { const x = new Date(raw); return isNaN(x.getTime()) ? [undefined, d.name + ' must be a date'] : [raw, null]; }
    case 'object': case 'array': case 'any': {
      if (typeof raw !== 'string') return [raw, null];
      try { const v = JSON.parse(raw); if (d.type === 'object' && (typeof v !== 'object' || Array.isArray(v) || v === null)) return [undefined, d.name + ' must be a JSON object']; if (d.type === 'array' && !Array.isArray(v)) return [undefined, d.name + ' must be a JSON list']; return [v, null]; }
      catch (e) { return d.type === 'any' ? [raw, null] : [undefined, d.name + ' is not valid JSON']; }
    }
    default: return [String(raw), null];
  }
}

export function buildInput(args: ArgDef[], raw: Record<string, any>): { input: Record<string, any>; errors: string[] } {
  const input: Record<string, any> = {}; const errors: string[] = [];
  args.forEach((d) => { const [v, e] = coerceArg(d, raw[d.name]); if (e) errors.push(e); else if (v !== undefined) input[d.name] = v; });
  return { input, errors };
}

function initialRaw(args: ArgDef[], preset: any): Record<string, any> {
  const o: Record<string, any> = {};
  args.forEach((d) => {
    const v = preset && preset[d.name] !== undefined ? preset[d.name] : d.default;
    if (v === undefined || v === null) return;
    o[d.name] = typeof v === 'object' ? JSON.stringify(v, null, 1) : d.type === 'date' ? String(v).slice(0, 10) : v;
  });
  return o;
}

// Generated form: one field per input argument, typed controls, the argument description as help text.
export function ArgsForm({ args, preset, onChange, disabled }: { args: ArgDef[]; preset?: any; onChange(raw: Record<string, any>): void; disabled?: boolean }) {
  const [raw, setRaw] = useState<Record<string, any>>(() => initialRaw(args, preset));
  useEffect(() => { onChange(raw); }, [raw]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!args.length) return <div className="note-box">This activity takes no input. Execute it as it is.</div>;
  const set = (k: string, v: any) => setRaw((o) => Object.assign({}, o, { [k]: v }));
  return (
    <div className="form-grid args-form">
      {args.map((d) => {
        const v = raw[d.name];
        const big = d.type === 'object' || d.type === 'array' || d.type === 'any';
        return (
          <label key={d.name} className={'field' + (big ? ' wide' : '')} data-arg={d.name}>
            <span>{d.name}{d.required ? ' *' : ''} <i className="dim">({d.type})</i></span>
            {d.type === 'boolean' ? (
              <select value={v === true || v === 'true' ? 'true' : v === false || v === 'false' ? 'false' : ''} disabled={disabled} onChange={(e) => set(d.name, e.target.value === '' ? '' : e.target.value === 'true')}>
                <option value="">(not set)</option><option value="true">Yes</option><option value="false">No</option>
              </select>
            ) : big ? (
              <textarea rows={4} className="mono" disabled={disabled} value={v === undefined ? '' : v} placeholder={d.type === 'array' ? '[ ... ]' : '{ "key": "value" }'} onChange={(e) => set(d.name, e.target.value)} />
            ) : (
              <input type={d.type === 'number' || d.type === 'integer' ? 'number' : d.type === 'date' ? 'date' : 'text'} step={d.type === 'integer' ? 1 : 'any'} disabled={disabled}
                value={v === undefined ? '' : v} onChange={(e) => set(d.name, e.target.value)} />
            )}
            {d.description ? <small>{d.description}</small> : null}
          </label>
        );
      })}
    </div>
  );
}

