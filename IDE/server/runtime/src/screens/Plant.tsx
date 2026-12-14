// Plant screens for CPS programs: the alarm list (acknowledge with a note) and the control loops (state, input,
// output, manual override with a reason, emergency stop). The server decides what each user may do: viewing needs
// devices.view, acknowledging alarms.acknowledge, overrides and the emergency stop devices.command.
import { useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import { Screen } from '../source';
import { get, post, can, isOnline, errorText } from '../conn';
import { Btn, ErrorBox, Empty, Field, Modal, Note, useLoad, fmtTime, toast } from '../ui';

const fmt = (v: any) => (v === null || v === undefined ? '-' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v));
const q = (program?: string) => (program ? '&program=' + encodeURIComponent(program) : '');

// Reloads every few seconds while the screen is open and the server is reachable.
function usePoll(reload: () => void, ms: number) {
  useEffect(() => { const t = setInterval(() => { if (isOnline() && !document.hidden) reload(); }, ms); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

export function AlarmsScreen({ screen }: { screen: Screen }) {
  const [scope, setScope] = useState<'open' | 'all'>('open');
  const list = useLoad(() => get<{ items: any[] }>('/cps/alarms?limit=200&state=' + scope + q(screen.program)), [scope]);
  const [ack, setAck] = useState<any>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  usePoll(list.reload, 4000);
  if (!can('devices.view')) return <Empty icon="lock">Alarms need the devices.view permission</Empty>;
  const items = list.data ? list.data.items : [];
  const doAck = async () => {
    setBusy(true);
    try { await post('/cps/alarms/' + ack.id + '/ack', { note }); toast('Alarm acknowledged', 'ok'); setAck(null); setNote(''); list.reload(); }
    catch (e) { toast(errorText(e), 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="screen">
      <div className="toolbar">
        <div className="seg"><button className={scope === 'open' ? 'on' : ''} onClick={() => setScope('open')}>Open</button><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>All</button></div>
        <span className="grow" /><span className="dim small">{items.filter((a) => a.state === 'active').length} active · {items.filter((a) => a.requireAck && !a.ackedAt).length} to acknowledge</span>
        <Btn icon="refresh" onClick={list.reload}>Refresh</Btn>
      </div>
      {!isOnline() ? <Note kind="warn">Offline: alarms are shown as last loaded.</Note> : null}
      <ErrorBox error={list.error} />
      <div className="alarm-list">
        {items.map((a) => (
          <div key={a.id} className={'alarm-card sev-' + a.severity + (a.state === 'active' ? ' active' : '') + (a.requireAck && !a.ackedAt ? ' unacked' : '')}>
            <div className="alarm-level">{a.level}</div>
            <div className="grow">
              <b>{a.name}</b> <span className="dim small">{a.device}/{a.channel}</span>
              <div className="small">Value {fmt(a.value)} (limit {fmt(a.limit)}, peak {fmt(a.peak)}) · raised {fmtTime(a.raisedAt)}{a.clearedAt ? ' · cleared ' + fmtTime(a.clearedAt) : ''}</div>
              <div className="small dim">{a.ackedBy ? 'Acknowledged by ' + a.ackedBy + ' ' + fmtTime(a.ackedAt) + (a.ackNote ? ': ' + a.ackNote : '') : a.requireAck ? 'Not acknowledged' + (a.escalationStep ? ' · escalated ' + a.escalationStep + '×' : '') : ''}</div>
            </div>
            <span className={'pill ' + (a.state === 'active' ? 'bad' : 'ok')}>{a.state}</span>
            {a.requireAck && !a.ackedAt ? <Btn kind="primary" icon="check" disabled={!can('alarms.acknowledge') || !isOnline()} title={can('alarms.acknowledge') ? '' : 'Needs alarms.acknowledge'} onClick={() => { setAck(a); setNote(''); }}>Acknowledge</Btn> : null}
          </div>
        ))}
        {list.data && !items.length ? <Empty icon="checkCircle">{scope === 'open' ? 'No open alarms' : 'No alarms'}</Empty> : null}
      </div>
      {ack ? (
        <Modal title={'Acknowledge ' + ack.name + ' ' + ack.level} onClose={() => setAck(null)} footer={<><Btn onClick={() => setAck(null)}>Cancel</Btn><Btn kind="primary" icon="check" busy={busy} onClick={doAck}>Acknowledge</Btn></>}>
          <Field label="Note (optional)" wide><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was found or done" /></Field>
        </Modal>
      ) : null}
    </div>
  );
}

const STATE_CLASS: Record<string, string> = { auto: 'ok', manual: 'warn', interlocked: 'warn', 'no-input': 'warn', 'off-schedule': 'dim', stopped: 'bad', fault: 'bad', disabled: 'dim', starting: 'dim' };

export function ControlsScreen({ screen }: { screen: Screen }) {
  const st = useLoad(() => get<any>('/cps/programs'), []);
  const [ovr, setOvr] = useState<any>(null);
  const [f, setF] = useState({ value: '', minutes: '60', reason: '' });
  const [busy, setBusy] = useState(false);
  usePoll(st.reload, 3000);
  if (!can('devices.view')) return <Empty icon="lock">Equipment control needs the devices.view permission</Empty>;
  const data = st.data;
  const progs = data ? data.programs.filter((p: any) => !screen.program || p.code === screen.program) : [];
  const loops = progs.reduce((a: any[], p: any) => a.concat(p.controls), []);
  const cmd = can('devices.command') && isOnline();
  const act = async (label: string, fn: () => Promise<any>) => {
    setBusy(true);
    try { await fn(); toast(label, 'ok'); st.reload(); return true; } catch (e) { toast(errorText(e), 'error'); return false; } finally { setBusy(false); }
  };
  return (
    <div className="screen">
      <div className={'estop-banner' + (data && data.estop ? ' on' : '')}>
        <Icon name="alert" size={22} />
        <span className="grow">{data && data.estop ? 'Emergency stop by ' + data.estop.by + (data.estop.reason ? ': ' + data.estop.reason : '') : data && !data.running ? 'The CPS service is not running' : 'Equipment under automatic control'}</span>
        {data && data.estop ? <Btn disabled={!cmd} busy={busy} onClick={() => { if (window.confirm('Reset the emergency stop? Control loops resume.')) act('Emergency stop reset', () => post('/cps/estop/reset', {})); }}>Reset</Btn>
          : <Btn kind="danger" icon="power" disabled={!cmd} busy={busy} title={cmd ? 'Every control loop goes to its safe value' : 'Needs devices.command'} onClick={() => { const r = window.prompt('Emergency stop: reason'); if (r !== null) act('Emergency stop', () => post('/cps/estop', { reason: r })); }}>Emergency stop</Btn>}
      </div>
      {!isOnline() ? <Note kind="warn">Offline: values are shown as last loaded; control needs the connection.</Note> : null}
      <ErrorBox error={st.error} />
      <div className="loop-grid">
        {loops.map((k: any) => (
          <div key={k.program + '/' + k.id} className="card loop-card">
            <div className="row"><b className="grow">{k.name}</b><span className={'pill ' + (STATE_CLASS[k.state] || 'dim')}>{k.state}</span></div>
            <div className="loop-values"><div><small>Input</small><b>{fmt(k.inputValue)}</b><span className="dim small">{k.input}</span></div>
              <div><small>Output</small><b>{fmt(k.outputValue)}</b><span className="dim small">{k.output}</span></div>
              <div><small>Setpoint</small><b>{fmt(k.setpoint)}</b><span className="dim small">± {fmt(k.deadband / 2)} · {k.mode}</span></div></div>
            <div className="small">{k.message}{k.override ? ' (until ' + fmtTime(k.override.until) + ')' : ''}</div>
            <div className="actions">
              {k.override ? <Btn disabled={!cmd} busy={busy} onClick={() => act('Back to automatic', () => post('/cps/controls/' + encodeURIComponent(k.program) + '/' + k.id + '/release', {}))}>Back to automatic</Btn>
                : <Btn icon="edit" disabled={!cmd || k.state === 'disabled'} title={cmd ? '' : 'Needs devices.command'} onClick={() => { setOvr(k); setF({ value: String(k.offValue), minutes: '60', reason: '' }); }}>Manual</Btn>}
            </div>
          </div>
        ))}
      </div>
      {data && !loops.length ? <Empty icon="gauge">No control loops are running</Empty> : null}
      {ovr ? (
        <Modal title={'Manual control: ' + ovr.name} onClose={() => setOvr(null)} footer={<><Btn onClick={() => setOvr(null)}>Cancel</Btn>
          <Btn kind="primary" busy={busy} disabled={!f.reason.trim() || f.value === ''} onClick={async () => { if (await act('Manual control set', () => post('/cps/controls/' + encodeURIComponent(ovr.program) + '/' + ovr.id + '/override', { value: Number(f.value), minutes: Number(f.minutes), reason: f.reason }))) setOvr(null); }}>Apply</Btn></>}>
          <Note kind="warn">The value is written to the equipment through a verified command and kept until you release it or the time runs out. Interlocks and the emergency stop still win.</Note>
          <Field label={'Output value (on ' + ovr.onValue + ', off ' + ovr.offValue + ')'}><input type="number" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>
          <Field label="For (minutes)"><input type="number" min={1} max={1440} value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field>
          <Field label="Reason (kept in the control log)" required wide><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        </Modal>
      ) : null}
    </div>
  );
}
