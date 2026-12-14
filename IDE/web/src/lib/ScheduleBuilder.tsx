// Schedules without cron: "every 5 minutes", "every day at 08:00", "Monday and Friday at 06:30", "on day 1 of the
// month". Reads and writes the engine's schedule text (5-field cron or "@every 30s", server/src/ecu/cron.js); a
// schedule it cannot show (or expert mode) is typed as text.
import { useState } from 'react';
import { useExpert } from './expert';

export type Sched =
  | { m: 'every'; n: number; unit: 's' | 'm' | 'h' }
  | { m: 'minutes'; n: number }
  | { m: 'hours'; n: number; minute: number }
  | { m: 'daily'; h: number; minute: number }
  | { m: 'weekdays'; h: number; minute: number }
  | { m: 'weekly'; days: number[]; h: number; minute: number }
  | { m: 'monthly'; day: number; h: number; minute: number };

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n: number) => (n < 10 ? '0' : '') + n;
const int = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);

export function parseSchedule(src: string): Sched | null {
  const s = String(src || '').trim();
  let x = /^@every\s+(\d+)\s*([smh])$/.exec(s);
  if (x) return { m: 'every', n: Number(x[1]), unit: x[2] as 's' | 'm' | 'h' };
  const f = s.split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dom, mon, dow] = f;
  if (mon !== '*') return null;
  x = /^\*\/(\d+)$/.exec(mi);
  if (x && ho === '*' && dom === '*' && dow === '*') return { m: 'minutes', n: Number(x[1]) };
  if (mi === '*' && ho === '*' && dom === '*' && dow === '*') return { m: 'minutes', n: 1 };
  const minute = int(mi);
  if (isNaN(minute) || minute > 59) return null;
  x = /^\*\/(\d+)$/.exec(ho);
  if ((x || ho === '*') && dom === '*' && dow === '*') return { m: 'hours', n: x ? Number(x[1]) : 1, minute };
  const h = int(ho);
  if (isNaN(h) || h > 23) return null;
  if (dom === '*' && dow === '*') return { m: 'daily', h, minute };
  if (dom === '*' && dow === '1-5') return { m: 'weekdays', h, minute };
  if (dom === '*' && /^[0-6](,[0-6])*$/.test(dow)) return { m: 'weekly', days: dow.split(',').map(Number), h, minute };
  if (dow === '*' && !isNaN(int(dom)) && int(dom) >= 1 && int(dom) <= 31) return { m: 'monthly', day: int(dom), h, minute };
  return null;
}

export function printSchedule(s: Sched): string {
  switch (s.m) {
    case 'every': return '@every ' + Math.max(1, s.n) + s.unit;
    case 'minutes': return s.n <= 1 ? '* * * * *' : '*/' + s.n + ' * * * *';
    case 'hours': return s.minute + ' ' + (s.n <= 1 ? '*' : '*/' + s.n) + ' * * *';
    case 'daily': return s.minute + ' ' + s.h + ' * * *';
    case 'weekdays': return s.minute + ' ' + s.h + ' * * 1-5';
    case 'weekly': return s.minute + ' ' + s.h + ' * * ' + (s.days.length ? s.days.slice().sort().join(',') : '1');
    case 'monthly': return s.minute + ' ' + s.h + ' ' + s.day + ' * *';
    default: return '';
  }
}

export function describeSchedule(src: string): string {
  const s = parseSchedule(src);
  if (!s) return src ? 'Custom schedule: ' + src : '';
  const at = (x: { h: number; minute: number }) => ' at ' + two(x.h) + ':' + two(x.minute);
  switch (s.m) {
    case 'every': return 'Every ' + s.n + ' ' + (s.unit === 's' ? 'second' : s.unit === 'm' ? 'minute' : 'hour') + (s.n === 1 ? '' : 's');
    case 'minutes': return s.n <= 1 ? 'Every minute' : 'Every ' + s.n + ' minutes';
    case 'hours': return (s.n <= 1 ? 'Every hour' : 'Every ' + s.n + ' hours') + ' at minute ' + s.minute;
    case 'daily': return 'Every day' + at(s);
    case 'weekdays': return 'Monday to Friday' + at(s);
    case 'weekly': return s.days.map((d) => DAYS[d]).join(', ') + at(s);
    case 'monthly': return 'Day ' + s.day + ' of every month' + at(s);
    default: return src;
  }
}

const MODES: { m: Sched['m']; label: string }[] = [
  { m: 'every', label: 'Every … seconds / minutes / hours' }, { m: 'minutes', label: 'Every … minutes (on the clock)' },
  { m: 'hours', label: 'Every … hours' }, { m: 'daily', label: 'Every day' }, { m: 'weekdays', label: 'Monday to Friday' },
  { m: 'weekly', label: 'On chosen days of the week' }, { m: 'monthly', label: 'Once a month' }
];
function start(m: Sched['m'], from: Sched | null): Sched {
  const t = from && 'h' in from ? { h: from.h, minute: from.minute } : { h: 8, minute: 0 };
  switch (m) {
    case 'every': return { m, n: 30, unit: 's' };
    case 'minutes': return { m, n: 5 };
    case 'hours': return { m, n: 1, minute: 0 };
    case 'weekly': return Object.assign({ m, days: [1] }, t) as Sched;
    case 'monthly': return Object.assign({ m, day: 1 }, t) as Sched;
    default: return Object.assign({ m }, t) as Sched;
  }
}

function Time({ s, set, disabled }: { s: { h: number; minute: number }; set(h: number, minute: number): void; disabled?: boolean }) {
  return <input className="vf-in" type="time" disabled={disabled} value={two(s.h) + ':' + two(s.minute)} onChange={(e) => { const p = e.target.value.split(':').map(Number); if (p.length >= 2 && !isNaN(p[0]) && !isNaN(p[1])) set(p[0], p[1]); }} />;
}
const Num = ({ v, min, max, set, disabled }: { v: number; min: number; max: number; set(n: number): void; disabled?: boolean }) =>
  <input className="vf-in vf-num" type="number" min={min} max={max} disabled={disabled} value={v} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (isFinite(n) && n >= min && n <= max) set(n); }} />;

// allowSeconds: "@every" intervals are accepted where the schedule is used (ECU triggers); backups take cron only.
export default function ScheduleBuilder({ value, onValue, disabled, allowSeconds = true }: { value: string; onValue(v: string): void; disabled?: boolean; allowSeconds?: boolean }) {
  const expert = useExpert();
  const [text, setText] = useState(false);
  const s = parseSchedule(value);
  const put = (x: Sched) => onValue(printSchedule(x));
  const modes = MODES.filter((x) => allowSeconds || x.m !== 'every');
  if (text || (!s && value)) {
    return <span className="sched">
      <input className="mono" value={value} disabled={disabled} onChange={(e) => onValue(e.target.value)} />
      {!disabled ? <select className="vf-in" value="" onChange={(e) => { if (e.target.value) { setText(false); put(start(e.target.value as Sched['m'], s)); } }}><option value="">Choose a schedule instead…</option>{modes.map((x) => <option key={x.m} value={x.m}>{x.label}</option>)}</select> : null}
    </span>;
  }
  const cur = s || start(allowSeconds ? 'every' : 'daily', null);
  return (
    <span className="sched">
      <select className="vf-in" disabled={disabled} value={cur.m} onChange={(e) => put(start(e.target.value as Sched['m'], cur))}>{modes.map((x) => <option key={x.m} value={x.m}>{x.label}</option>)}</select>
      {cur.m === 'every' ? <><Num v={cur.n} min={1} max={10000} disabled={disabled} set={(n) => put(Object.assign({}, cur, { n }))} />
        <select className="vf-in" disabled={disabled} value={cur.unit} onChange={(e) => put(Object.assign({}, cur, { unit: e.target.value as 's' | 'm' | 'h' }))}><option value="s">seconds</option><option value="m">minutes</option><option value="h">hours</option></select></> : null}
      {cur.m === 'minutes' ? <><Num v={cur.n} min={1} max={59} disabled={disabled} set={(n) => put(Object.assign({}, cur, { n }))} /><span>minutes</span></> : null}
      {cur.m === 'hours' ? <><Num v={cur.n} min={1} max={23} disabled={disabled} set={(n) => put(Object.assign({}, cur, { n }))} /><span>hours, at minute</span><Num v={cur.minute} min={0} max={59} disabled={disabled} set={(minute) => put(Object.assign({}, cur, { minute }))} /></> : null}
      {cur.m === 'weekly' ? <span className="chips">{DAYS.map((d, i) => <label key={d} className={'chip-check' + (cur.days.indexOf(i) >= 0 ? ' on' : '')}><input type="checkbox" disabled={disabled} checked={cur.days.indexOf(i) >= 0} onChange={(e) => { const days = e.target.checked ? cur.days.concat([i]) : cur.days.filter((x) => x !== i); if (days.length) put(Object.assign({}, cur, { days })); }} />{d.slice(0, 3)}</label>)}</span> : null}
      {cur.m === 'monthly' ? <><span>on day</span><Num v={cur.day} min={1} max={31} disabled={disabled} set={(day) => put(Object.assign({}, cur, { day }))} /></> : null}
      {'h' in cur ? <><span>at</span><Time s={cur} disabled={disabled} set={(h, minute) => put(Object.assign({}, cur, { h, minute }) as Sched)} /></> : null}
      {expert && !disabled ? <button className="xb-mode" title="Type the schedule (cron, expert)" onClick={() => setText(true)}>cron</button> : null}
      {!s && !value ? null : <small className="dim xb-say">{describeSchedule(value || printSchedule(cur))}</small>}
    </span>
  );
}
