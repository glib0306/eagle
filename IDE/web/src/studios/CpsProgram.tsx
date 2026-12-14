// CPS Program editor (resource kind "cpsconfig"): sensor history rules, alarm rules (levels, dead band, delay,
// acknowledgement, notification and escalation) and on/off control loops (dead band, minimum switch time, schedule,
// interlocks, safe value). Activation runs the program in Eagle Engine's CPS service; the Live tab shows its alarms
// and loops, and lets permitted users acknowledge, override by hand (with a reason) and use the emergency stop.
//
// Safety: a control loop only writes output channels through Eagle Engine's verified commands, inside the channel's
// command limits, and in the name of the user who activated it (who needs devices.command). PLC safety stays in charge.
import { useEffect, useState } from 'react';
import { get, post, errorText } from '../api';
import { useWs, useLoad, useTopic } from '../store';
import { Btn, Select, Field, Input, Tabs, Empty, ErrorBox, Badge, Toggle, Panel, fmtTime, fmtValue } from '../ui';
import { Icon } from '@shared/icons';
import { DesignerProps } from './index';

interface Chan { id: number; deviceCode: string; code: string; name: string; direction: string; unit: string | null; minValue: number | null; maxValue: number | null; value: number | null }
const LEVELS = ['HH', 'H', 'L', 'LL'];
const SEVERITIES = ['critical', 'major', 'minor', 'warning'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const OPS = ['>', '>=', '<', '<=', '==', '!='];
const num = (v: string) => (v === '' ? undefined : Number(v));
const str = (v: any) => (v === undefined || v === null ? '' : String(v));
const list = (v: string) => v.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
const stateStatus = (s: string) => (s === 'auto' ? 'completed' : s === 'manual' ? 'pending' : s === 'fault' || s === 'stopped' ? 'failed' : s === 'interlocked' || s === 'no-input' ? 'warning' : 'disabled');

const TABS = [{ id: 'alarms', label: 'Alarms', icon: 'bell' }, { id: 'controls', label: 'Control loops', icon: 'gauge' }, { id: 'history', label: 'History', icon: 'db' }, { id: 'live', label: 'Live', icon: 'signal' }];

export function CpsProgramEditor({ res, content, setContent, readOnly, register, active, save }: DesignerProps) {
  const ws = useWs();
  const [tab, setTab] = useState('alarms');
  const [problems, setProblems] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const chans = useLoad(() => (ws.can('devices.view') ? get<{ items: Chan[] }>('/channels') : Promise.resolve({ items: [] as Chan[] })), []);
  const tables = useLoad(() => (ws.can('database.view') ? get<{ items: { name: string; view?: boolean }[] }>('/data/tables') : Promise.resolve({ items: [] })), []);
  const programs = useLoad(() => (ws.can('devices.view') ? get<any>('/cps/programs') : Promise.resolve(null)), []);
  const c = { history: content.history || [], alarms: content.alarms || [], controls: content.controls || [] };
  const all = chans.data ? chans.data.items : [];
  const ref = (x: Chan) => x.deviceCode + '/' + x.code;
  const inputs = all.map((x) => ({ value: ref(x), label: ref(x) + ' · ' + x.name + (x.unit ? ' (' + x.unit + ')' : '') }));
  const outputs = all.filter((x) => x.direction !== 'in').map((x) => ({ value: ref(x), label: ref(x) + ' · ' + x.name + ' [' + x.minValue + '…' + x.maxValue + ']' }));
  const set = (k: 'history' | 'alarms' | 'controls', v: any[]) => setContent(Object.assign({}, content, { [k]: v }));
  const patch = (k: 'history' | 'alarms' | 'controls', i: number, p: any) => set(k, c[k].map((x: any, j: number) => (j === i ? Object.assign({}, x, p) : x)));
  const remove = (k: 'history' | 'alarms' | 'controls', i: number) => set(k, c[k].filter((_: any, j: number) => j !== i));
  const live = programs.data ? programs.data.items.find((x: any) => x.code === res.code) : null;

  const check = async () => {
    try {
      const r = await post<{ errors: string[] }>('/cps/programs/check', { content });
      setProblems(r.errors);
      if (r.errors.length) r.errors.forEach((e) => ws.log('error', res.code, e)); else ws.log('success', res.code, 'CPS program is valid and matches the devices and tables');
      return r.errors;
    } catch (e: any) { ws.log('error', res.code, errorText(e)); return [errorText(e)]; }
  };
  const activate = async () => {
    const errs = await check();
    if (errs.length) { ws.toast('Fix the problems first (see Output)', 'error'); setTab(tab === 'live' ? 'alarms' : tab); return; }
    const loops = c.controls.filter((k: any) => k.enabled !== false).length;
    if (!window.confirm('Activate ' + res.code + ' on Eagle Engine?' + (loops ? '\n\n' + loops + ' control loop(s) will command equipment in your name, through verified commands within each output\'s limits.' : ''))) return;
    setBusy('activate');
    try {
      if (JSON.stringify(content) !== JSON.stringify(res.content)) await save();
      const r = await post<any>('/cps/programs/activate', { code: res.code });
      ws.log('success', res.code, 'Activated version ' + r.version + (r.running ? '' : ' (runs when the CPS service starts)'));
      ws.toast(res.code + ' v' + r.version + ' is active', 'success');
      programs.reload();
    } catch (e: any) {
      ws.log('error', res.code, errorText(e));
      if (Array.isArray(e.details)) e.details.forEach((d: string) => ws.log('error', res.code, d));
      ws.toast('Activation failed: ' + errorText(e), 'error');
    } finally { setBusy(null); }
  };
  const deactivate = async () => {
    if (!window.confirm('Stop ' + res.code + '? Its outputs are driven to their safe values first.')) return;
    setBusy('deactivate');
    try { await post('/cps/programs/' + encodeURIComponent(res.code) + '/deactivate', {}); ws.toast(res.code + ' stopped', 'success'); programs.reload(); }
    catch (e: any) { ws.toast(errorText(e), 'error'); } finally { setBusy(null); }
  };
  useEffect(() => { register({ validate: () => { check(); }, deploy: activate }); });
  useEffect(() => { if (active) ws.setStatus({ Alarms: String(c.alarms.length), Loops: String(c.controls.length), History: String(c.history.length), State: live ? (live.active ? 'active v' + live.version : 'stopped') : 'not activated' }); }, [active, c.alarms.length, c.controls.length, c.history.length, live && live.active, live && live.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const nextId = (k: 'history' | 'alarms' | 'controls', p: string) => { let n = c[k].length + 1; while (c[k].some((x: any) => x.id === p + n)) n++; return p + n; };
  return (
    <div className="cps-program">
      <div className="row gap wrap pad-s cps-head">
        <Icon name="cpu" size={18} className="c-orange" />
        {live ? <Badge status={live.active ? 'completed' : 'disabled'}>{live.active ? 'Active v' + live.version + (live.version !== res.version ? ' (saved v' + res.version + ')' : '') : 'Stopped'}</Badge> : <Badge status="disabled">Not activated</Badge>}
        {live && live.activatedBy ? <span className="dim small">by {live.activatedBy} {fmtTime(live.activatedAt)}</span> : null}
        <span className="grow" />
        <Btn small icon="check" onClick={check}>Check</Btn>
        <Btn small kind="primary" icon="play" busy={busy === 'activate'} disabled={readOnly || !ws.can('devices.manage')} title={ws.can('devices.manage') ? 'Save and run this program in Eagle Engine' : 'Needs devices.manage'} onClick={activate}>Activate</Btn>
        <Btn small icon="pause" busy={busy === 'deactivate'} disabled={!live || !live.active || !ws.can('devices.manage')} onClick={deactivate}>Stop</Btn>
      </div>
      {problems && problems.length ? <div className="pad-s"><ErrorBox error={problems.slice(0, 6).join('\n')} /></div> : null}
      <Tabs value={tab} onChange={setTab} tabs={TABS.map((t) => (t.id === 'live' ? t : { ...t, label: t.label + ' (' + (c as any)[t.id].length + ')' }))} />
      <div className="tab-body pad scroll">
        {chans.error ? <ErrorBox error={chans.error} /> : null}
        {tab === 'alarms' ? <>
          <div className="row gap"><span className="dim small grow">An alarm is raised when a level is crossed for longer than its delay, clears once the value is back past the dead band, and stays open until acknowledged.</span>
            <Btn small icon="plus" disabled={readOnly} onClick={() => set('alarms', c.alarms.concat([{ id: nextId('alarms', 'alarm'), name: 'New alarm', channel: inputs[0] ? inputs[0].value : '', levels: [{ level: 'H', value: 80 }], deadband: 1, delaySec: 5, requireAck: true, notify: [], escalation: [] }]))}>Alarm</Btn></div>
          {c.alarms.map((a: any, i: number) => <AlarmCard key={a.id + i} a={a} inputs={inputs} readOnly={readOnly} onChange={(p) => patch('alarms', i, p)} onRemove={() => remove('alarms', i)} />)}
          {!c.alarms.length ? <Empty icon="bell">No alarm rules</Empty> : null}
        </> : null}
        {tab === 'controls' ? <>
          <div className="row gap"><span className="dim small grow">An on/off loop switches its output around a setpoint with a dead band. It goes to its safe value on an emergency stop, an interlock, outside its schedule or without a fresh input reading.</span>
            <Btn small icon="plus" disabled={readOnly} onClick={() => set('controls', c.controls.concat([{ id: nextId('controls', 'loop'), name: 'New loop', input: inputs[0] ? inputs[0].value : '', output: outputs[0] ? outputs[0].value : '', mode: 'below', setpoint: 20, deadband: 2, onValue: 1, offValue: 0, safeValue: 0, minSwitchSec: 10, enabled: true, schedule: [], interlocks: [] }]))}>Loop</Btn></div>
          {!outputs.length && chans.data ? <div className="warn-box"><Icon name="alert" size={16} /> No output channels with command limits are registered yet (Hardware Integration → Devices &amp; Channels).</div> : null}
          {c.controls.map((k: any, i: number) => <ControlCard key={k.id + i} k={k} inputs={inputs} outputs={outputs} readOnly={readOnly} onChange={(p) => patch('controls', i, p)} onRemove={() => remove('controls', i)} />)}
          {!c.controls.length ? <Empty icon="gauge">No control loops</Empty> : null}
        </> : null}
        {tab === 'history' ? <>
          <div className="row gap"><span className="dim small grow">Stores readings into a business table: at most one row per interval, and only when the value moved by at least the minimum change.</span>
            <Btn small icon="plus" disabled={readOnly} onClick={() => set('history', c.history.concat([{ id: nextId('history', 'hist'), channel: inputs[0] ? inputs[0].value : '', table: '', valueColumn: 'value', everySec: 60, minChange: 0 }]))}>History rule</Btn></div>
          {c.history.map((h: any, i: number) => <HistoryCard key={h.id + i} h={h} inputs={inputs} tables={(tables.data ? tables.data.items : []).filter((t) => !t.view).map((t) => t.name)} readOnly={readOnly} onChange={(p) => patch('history', i, p)} onRemove={() => remove('history', i)} />)}
          {!c.history.length ? <Empty icon="db">No history rules</Empty> : null}
        </> : null}
        {tab === 'live' ? <LiveView code={res.code} status={programs.data} reload={programs.reload} /> : null}
      </div>
    </div>
  );
}

function Card({ title, icon, onRemove, readOnly, children, right }: { title: string; icon: string; onRemove(): void; readOnly: boolean; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="cps-card">
      <div className="row gap"><Icon name={icon} size={15} className="c-orange" /><b className="grow">{title}</b>{right}<button className="icon-btn" title="Remove" disabled={readOnly} onClick={onRemove}><Icon name="trash" size={13} /></button></div>
      {children}
    </div>
  );
}

function AlarmCard({ a, inputs, readOnly, onChange, onRemove }: { a: any; inputs: { value: string; label: string }[]; readOnly: boolean; onChange(p: any): void; onRemove(): void }) {
  const levels: any[] = a.levels || [];
  const esc: any[] = a.escalation || [];
  return (
    <Card title={a.name || a.id} icon="bell" readOnly={readOnly} onRemove={onRemove}>
      <div className="form-grid three">
        <Field label="Id"><Input className="mono" value={a.id} disabled={readOnly} onValue={(v) => onChange({ id: v })} /></Field>
        <Field label="Name"><Input value={a.name} disabled={readOnly} onValue={(v) => onChange({ name: v })} /></Field>
        <Field label="Channel"><Select value={a.channel} disabled={readOnly} placeholder="(choose)" options={inputs} onValue={(v) => onChange({ channel: v })} /></Field>
        <Field label="Dead band" hint="Clears only this far back inside the limit"><Input type="number" value={str(a.deadband)} disabled={readOnly} onValue={(v) => onChange({ deadband: num(v) })} /></Field>
        <Field label="Delay (s)" hint="Must stay past the limit this long"><Input type="number" value={str(a.delaySec)} disabled={readOnly} onValue={(v) => onChange({ delaySec: num(v) })} /></Field>
        <Field label="Acknowledgement"><span className="row gap"><Toggle value={a.requireAck !== false} disabled={readOnly} onValue={(v) => onChange({ requireAck: v })} /><span className="small dim">{a.requireAck !== false ? 'required' : 'not needed'}</span></span></Field>
      </div>
      <div className="cps-sub"><b className="small">Levels</b>
        {levels.map((l, j) => (
          <div key={j} className="row gap">
            <Select value={l.level} disabled={readOnly} options={LEVELS} onValue={(v) => onChange({ levels: levels.map((x, n) => (n === j ? { ...x, level: v } : x)) })} />
            <Input type="number" value={str(l.value)} disabled={readOnly} onValue={(v) => onChange({ levels: levels.map((x, n) => (n === j ? { ...x, value: num(v) } : x)) })} />
            <Select value={l.severity || ''} disabled={readOnly} placeholder="(default severity)" options={SEVERITIES} onValue={(v) => onChange({ levels: levels.map((x, n) => (n === j ? { ...x, severity: v || undefined } : x)) })} />
            <button className="icon-btn" disabled={readOnly} onClick={() => onChange({ levels: levels.filter((_, n) => n !== j) })}><Icon name="x" size={12} /></button>
          </div>))}
        <Btn small icon="plus" disabled={readOnly || levels.length >= 4} onClick={() => onChange({ levels: levels.concat([{ level: LEVELS.find((x) => !levels.some((l) => l.level === x)) || 'H', value: 0 }]) })}>Level</Btn>
      </div>
      <div className="form-grid">
        <Field label="Notify" hint="user:name or role:code, separated by commas" wide><Input value={(a.notify || []).join(', ')} disabled={readOnly} onValue={(v) => onChange({ notify: list(v) })} /></Field>
      </div>
      <div className="cps-sub"><b className="small">Escalation while unacknowledged</b>
        {esc.map((e, j) => (
          <div key={j} className="row gap"><span className="small dim">after</span>
            <Input type="number" value={str(e.afterMin)} disabled={readOnly} onValue={(v) => onChange({ escalation: esc.map((x, n) => (n === j ? { ...x, afterMin: num(v) } : x)) })} /><span className="small dim">min notify</span>
            <Input value={(e.to || []).join(', ')} disabled={readOnly} placeholder="role:maintenance_engineer" onValue={(v) => onChange({ escalation: esc.map((x, n) => (n === j ? { ...x, to: list(v) } : x)) })} />
            <button className="icon-btn" disabled={readOnly} onClick={() => onChange({ escalation: esc.filter((_, n) => n !== j) })}><Icon name="x" size={12} /></button>
          </div>))}
        <Btn small icon="plus" disabled={readOnly} onClick={() => onChange({ escalation: esc.concat([{ afterMin: esc.length ? Number(esc[esc.length - 1].afterMin || 0) + 15 : 15, to: [] }]) })}>Step</Btn>
      </div>
    </Card>
  );
}

function ControlCard({ k, inputs, outputs, readOnly, onChange, onRemove }: { k: any; inputs: { value: string; label: string }[]; outputs: { value: string; label: string }[]; readOnly: boolean; onChange(p: any): void; onRemove(): void }) {
  const sched: any[] = k.schedule || [];
  const locks: any[] = k.interlocks || [];
  const half = Number(k.deadband || 0) / 2;
  return (
    <Card title={k.name || k.id} icon="gauge" readOnly={readOnly} onRemove={onRemove} right={<span className="row gap small"><Toggle value={k.enabled !== false} disabled={readOnly} onValue={(v) => onChange({ enabled: v })} />{k.enabled !== false ? 'enabled' : 'disabled'}</span>}>
      <div className="form-grid three">
        <Field label="Id"><Input className="mono" value={k.id} disabled={readOnly} onValue={(v) => onChange({ id: v })} /></Field>
        <Field label="Name"><Input value={k.name} disabled={readOnly} onValue={(v) => onChange({ name: v })} /></Field>
        <Field label="Switch on when the input is"><Select value={k.mode} disabled={readOnly} options={[{ value: 'below', label: 'below the band (heating, filling)' }, { value: 'above', label: 'above the band (cooling, draining)' }]} onValue={(v) => onChange({ mode: v })} /></Field>
        <Field label="Input"><Select value={k.input} disabled={readOnly} placeholder="(choose)" options={inputs} onValue={(v) => onChange({ input: v })} /></Field>
        <Field label="Output"><Select value={k.output} disabled={readOnly} placeholder="(choose)" options={outputs} onValue={(v) => onChange({ output: v })} /></Field>
        <Field label="Minimum switch time (s)"><Input type="number" value={str(k.minSwitchSec)} disabled={readOnly} onValue={(v) => onChange({ minSwitchSec: num(v) })} /></Field>
        <Field label="Setpoint"><Input type="number" value={str(k.setpoint)} disabled={readOnly} onValue={(v) => onChange({ setpoint: num(v) })} /></Field>
        <Field label="Dead band" hint={isFinite(half) && k.setpoint !== undefined ? 'Band ' + fmtValue(Number(k.setpoint) - half) + ' … ' + fmtValue(Number(k.setpoint) + half) : ''}><Input type="number" value={str(k.deadband)} disabled={readOnly} onValue={(v) => onChange({ deadband: num(v) })} /></Field>
        <Field label="On / off / safe value"><span className="row gap">
          <Input type="number" value={str(k.onValue)} disabled={readOnly} onValue={(v) => onChange({ onValue: num(v) })} />
          <Input type="number" value={str(k.offValue)} disabled={readOnly} onValue={(v) => onChange({ offValue: num(v) })} />
          <Input type="number" value={str(k.safeValue)} disabled={readOnly} onValue={(v) => onChange({ safeValue: num(v) })} /></span></Field>
      </div>
      <div className="cps-sub"><b className="small">Schedule</b> <span className="dim small">{sched.length ? '' : 'always'}</span>
        {sched.map((s, j) => (
          <div key={j} className="row gap wrap">
            {DAYS.map((d, n) => <label key={d} className="row small"><input type="checkbox" disabled={readOnly} checked={(s.days || []).indexOf(n) >= 0} onChange={(e) => onChange({ schedule: sched.map((x, m) => (m === j ? { ...x, days: e.target.checked ? (x.days || []).concat([n]).sort() : (x.days || []).filter((y: number) => y !== n) } : x)) })} />{d}</label>)}
            <Input type="time" value={s.from || ''} disabled={readOnly} onValue={(v) => onChange({ schedule: sched.map((x, m) => (m === j ? { ...x, from: v } : x)) })} />
            <Input type="time" value={s.to || ''} disabled={readOnly} onValue={(v) => onChange({ schedule: sched.map((x, m) => (m === j ? { ...x, to: v } : x)) })} />
            <button className="icon-btn" disabled={readOnly} onClick={() => onChange({ schedule: sched.filter((_, m) => m !== j) })}><Icon name="x" size={12} /></button>
          </div>))}
        <Btn small icon="plus" disabled={readOnly} onClick={() => onChange({ schedule: sched.concat([{ days: [1, 2, 3, 4, 5], from: '06:00', to: '22:00' }]) })}>Period</Btn>
      </div>
      <div className="cps-sub"><b className="small">Interlocks</b> <span className="dim small">the output goes to its safe value while any holds</span>
        {locks.map((x, j) => (
          <div key={j} className="row gap">
            <Select value={x.channel} disabled={readOnly} placeholder="(channel)" options={inputs} onValue={(v) => onChange({ interlocks: locks.map((y, m) => (m === j ? { ...y, channel: v } : y)) })} />
            <Select value={x.op} disabled={readOnly} options={OPS} onValue={(v) => onChange({ interlocks: locks.map((y, m) => (m === j ? { ...y, op: v } : y)) })} />
            <Input type="number" value={str(x.value)} disabled={readOnly} onValue={(v) => onChange({ interlocks: locks.map((y, m) => (m === j ? { ...y, value: num(v) } : y)) })} />
            <Input value={x.message || ''} disabled={readOnly} placeholder="Message" onValue={(v) => onChange({ interlocks: locks.map((y, m) => (m === j ? { ...y, message: v } : y)) })} />
            <button className="icon-btn" disabled={readOnly} onClick={() => onChange({ interlocks: locks.filter((_, m) => m !== j) })}><Icon name="x" size={12} /></button>
          </div>))}
        <Btn small icon="plus" disabled={readOnly} onClick={() => onChange({ interlocks: locks.concat([{ channel: inputs[0] ? inputs[0].value : '', op: '>', value: 0, message: '' }]) })}>Interlock</Btn>
      </div>
    </Card>
  );
}

function HistoryCard({ h, inputs, tables, readOnly, onChange, onRemove }: { h: any; inputs: { value: string; label: string }[]; tables: string[]; readOnly: boolean; onChange(p: any): void; onRemove(): void }) {
  const [cols, setCols] = useState<string[]>([]);
  useEffect(() => { if (h.table) get<any>('/data/tables/' + encodeURIComponent(h.table)).then((d) => setCols(d.columns.map((x: any) => x.name))).catch(() => setCols([])); else setCols([]); }, [h.table]);
  const colSel = (k: string, optional: boolean) => <Select value={h[k] || ''} disabled={readOnly} placeholder={optional ? '(none)' : '(choose)'} options={cols} onValue={(v) => onChange({ [k]: v || undefined })} />;
  return (
    <Card title={h.channel + ' → ' + (h.table || '?')} icon="db" readOnly={readOnly} onRemove={onRemove}>
      <div className="form-grid three">
        <Field label="Id"><Input className="mono" value={h.id} disabled={readOnly} onValue={(v) => onChange({ id: v })} /></Field>
        <Field label="Channel"><Select value={h.channel} disabled={readOnly} placeholder="(choose)" options={inputs} onValue={(v) => onChange({ channel: v })} /></Field>
        <Field label="Table"><Select value={h.table} disabled={readOnly} placeholder="(choose)" options={tables} onValue={(v) => onChange({ table: v })} /></Field>
        <Field label="Value column">{colSel('valueColumn', false)}</Field>
        <Field label="Time column">{colSel('timeColumn', true)}</Field>
        <Field label="Device column">{colSel('deviceColumn', true)}</Field>
        <Field label="Channel column">{colSel('channelColumn', true)}</Field>
        <Field label="At most every (s)"><Input type="number" value={str(h.everySec)} disabled={readOnly} onValue={(v) => onChange({ everySec: num(v) })} /></Field>
        <Field label="Minimum change"><Input type="number" value={str(h.minChange)} disabled={readOnly} onValue={(v) => onChange({ minChange: num(v) })} /></Field>
      </div>
    </Card>
  );
}

// Running state of this program: its open alarms (acknowledge) and its loops (override / release), and the e-stop.
function LiveView({ code, status, reload }: { code: string; status: any; reload(): void }) {
  const ws = useWs();
  const alarms = useLoad(() => get<{ items: any[] }>('/cps/alarms?state=all&limit=50&program=' + encodeURIComponent(code)), [code]);
  const log = useLoad(() => get<{ items: any[] }>('/cps/control-log?limit=40&program=' + encodeURIComponent(code)), [code]);
  const [ovr, setOvr] = useState<{ id: string; value: string; minutes: string; reason: string } | null>(null);
  useTopic('cpsAlarm', () => { alarms.reload(); reload(); });
  useTopic('cpsControl', () => { reload(); log.reload(); });
  useEffect(() => { const t = setInterval(reload, 3000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const p = status && status.programs ? status.programs.find((x: any) => x.code === code) : null;
  const act = async (label: string, fn: () => Promise<any>) => { try { await fn(); ws.toast(label, 'success'); reload(); alarms.reload(); log.reload(); } catch (e: any) { ws.toast(errorText(e), 'error'); } };
  const canCmd = ws.can('devices.command');
  const estop = status && status.estop;
  return (
    <div className="cps-live">
      <div className={'row gap estop-bar' + (estop ? ' on' : '')}>
        <Icon name="alert" size={18} />
        <span className="grow">{estop ? 'EMERGENCY STOP by ' + estop.by + (estop.reason ? ': ' + estop.reason : '') + ' — every control loop holds its safe value' : status && !status.running ? 'The CPS service is not running' : 'Control loops running'}</span>
        {estop ? <Btn small disabled={!canCmd} onClick={() => { if (window.confirm('Reset the emergency stop? Control loops resume automatic control.')) act('Emergency stop reset', () => post('/cps/estop/reset', {})); }}>Reset</Btn>
          : <Btn small kind="danger" icon="power" disabled={!canCmd} title={canCmd ? 'Drive every control loop to its safe value' : 'Needs devices.command'} onClick={() => { const r = window.prompt('Emergency stop: reason'); if (r !== null) act('Emergency stop', () => post('/cps/estop', { reason: r })); }}>Emergency stop</Btn>}
      </div>
      {!p ? <Empty icon="cpu">This program is not running. Activate it to see its alarms and control loops live.</Empty> : <>
        {p.problems.length ? <ErrorBox error={p.problems.join('\n')} /> : null}
        <Panel title="Control loops" icon="gauge">
          <table className="grid-table compact"><thead><tr><th>Loop</th><th>State</th><th className="num">Input</th><th className="num">Output</th><th>Why</th><th /></tr></thead>
            <tbody>{p.controls.map((k: any) => (
              <tr key={k.id}><td><b>{k.name}</b><div className="dim small mono">{k.input} → {k.output}</div></td>
                <td><Badge status={stateStatus(k.state)}>{k.state}</Badge></td><td className="num">{k.inputValue === null ? '-' : fmtValue(k.inputValue)}</td><td className="num"><b>{k.outputValue === null ? '-' : fmtValue(k.outputValue)}</b></td>
                <td className="small">{k.message}{k.override ? <div className="dim">until {fmtTime(k.override.until)}</div> : null}</td>
                <td className="nowrap">{k.override ? <Btn small disabled={!canCmd} onClick={() => act('Back to automatic', () => post('/cps/controls/' + encodeURIComponent(code) + '/' + k.id + '/release', {}))}>Release</Btn>
                  : <Btn small icon="edit" disabled={!canCmd || k.state === 'disabled'} title={canCmd ? 'Manual override' : 'Needs devices.command'} onClick={() => setOvr({ id: k.id, value: String(k.offValue), minutes: '60', reason: '' })}>Override</Btn>}</td></tr>))}</tbody></table>
          {!p.controls.length ? <div className="dim small pad-s">No control loops.</div> : null}
          {ovr ? <div className="row gap wrap pad-s cps-override">
            <b className="small">Override {ovr.id}</b>
            <Field label="Value"><Input type="number" value={ovr.value} onValue={(v) => setOvr({ ...ovr, value: v })} /></Field>
            <Field label="Minutes"><Input type="number" value={ovr.minutes} onValue={(v) => setOvr({ ...ovr, minutes: v })} /></Field>
            <Field label="Reason (kept in the control log)"><Input value={ovr.reason} onValue={(v) => setOvr({ ...ovr, reason: v })} /></Field>
            <Btn small kind="primary" disabled={!ovr.reason.trim()} onClick={() => act('Manual override set', () => post('/cps/controls/' + encodeURIComponent(code) + '/' + ovr.id + '/override', { value: Number(ovr.value), minutes: Number(ovr.minutes), reason: ovr.reason })).then(() => setOvr(null))}>Apply</Btn>
            <Btn small onClick={() => setOvr(null)}>Cancel</Btn>
          </div> : null}
        </Panel>
        <Panel title="History rules" icon="db">
          {p.history.map((h: any) => <div key={h.id} className="row gap small"><span className="mono">{h.channel}</span><span>→ {h.table}</span><span className="dim">{h.stored} row(s) stored{h.last !== null ? ', last ' + fmtValue(h.last) : ''}</span>{h.error ? <span className="error-text">{h.error}</span> : null}</div>)}
          {!p.history.length ? <div className="dim small">No history rules.</div> : null}
        </Panel>
      </>}
      <Panel title="Alarms" icon="bell">
        <table className="grid-table compact"><thead><tr><th>Raised</th><th>Alarm</th><th>Level</th><th className="num">Value</th><th className="num">Peak</th><th>State</th><th>Acknowledged</th><th /></tr></thead>
          <tbody>{(alarms.data ? alarms.data.items : []).map((a: any) => (
            <tr key={a.id} className={a.open ? 'alarm' : ''}><td className="small">{fmtTime(a.raisedAt)}</td><td>{a.name}<div className="dim small mono">{a.device}/{a.channel}</div></td>
              <td><Badge status={a.severity === 'critical' ? 'failed' : 'warning'}>{a.level}</Badge></td><td className="num">{fmtValue(a.value)}</td><td className="num">{fmtValue(a.peak)}</td>
              <td><Badge status={a.state === 'active' ? 'failed' : 'completed'}>{a.state}</Badge>{a.escalationStep ? <span className="dim small"> esc. {a.escalationStep}</span> : null}</td>
              <td className="small">{a.ackedBy ? a.ackedBy + ' ' + fmtTime(a.ackedAt) + (a.ackNote ? ': ' + a.ackNote : '') : a.requireAck ? '-' : 'not needed'}</td>
              <td>{a.requireAck && !a.ackedAt ? <Btn small disabled={!ws.can('alarms.acknowledge')} title={ws.can('alarms.acknowledge') ? '' : 'Needs alarms.acknowledge'} onClick={() => { const n = window.prompt('Acknowledge ' + a.name + ' ' + a.level + ': note (optional)'); if (n !== null) act('Alarm acknowledged', () => post('/cps/alarms/' + a.id + '/ack', { note: n })); }}>Acknowledge</Btn> : null}</td></tr>))}</tbody></table>
        {alarms.data && !alarms.data.items.length ? <div className="dim small pad-s">No alarms raised by this program.</div> : null}
        {alarms.error ? <ErrorBox error={alarms.error} /> : null}
      </Panel>
      <Panel title="Control log" icon="list">
        <div className="log-list">{(log.data ? log.data.items : []).map((x: any) => <div key={x.id} className="log-line"><span className="dim">{fmtTime(x.at)}</span> <b>{x.control}</b> <Badge status={x.action === 'write' ? 'completed' : x.action === 'estop' ? 'failed' : 'pending'}>{x.action}</Badge> {x.value !== null ? '= ' + fmtValue(x.value) + ' ' : ''}{x.message}{x.username ? <span className="dim"> · {x.username}</span> : null}</div>)}</div>
      </Panel>
    </div>
  );
}
