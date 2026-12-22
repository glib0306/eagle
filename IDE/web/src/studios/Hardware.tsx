// Hardware Integration studio: devices and channels registered in Eagle Engine (live values over WebSocket),
// equipment commands (devices.command only, with reason, range-checked and verified by the server), a read-only
// Modbus probe, a serial monitor, a camera viewer with motion and plant (green region) detection, and I/O configurations.
//
// Safety: the IDE never writes to equipment directly. Writes go through POST /channels/:id/command, which checks
// the permission, the channel's min/max limits and verifies the result by read-back. The Modbus probe only reads.
// Serial sends and serial auto polling need devices.command as well.
import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge, get, post, put, del, errorText, SerialPortInfo } from '../api';
import { useWs, useLoad, useTopic } from '../store';
import { Btn, JsonBox, Select, Field, Input, Modal, Tabs, Empty, ErrorBox, Badge, Loading, fmtTime, fmtValue, uid, useRun, statusClass, PropSection, PropRow, Toggle, Panel, PromptDialog, useToolbox } from '../ui';
import { toCsv } from '@shared/ui';
import { Icon } from '@shared/icons';
import { Sparkline } from '../lib/charts';
import { DesignerProps } from './index';
import { hubShown, showInHub, onHubShown } from '../pages';
import { UNITS as ISO_UNITS, unitOf } from '@isoformats';
import { AddressBuilder } from '../lib/AddressBuilder';
import { useExpert } from '../lib/expert';

interface Device { id: number; code: string; name: string; type: string; protocol: string; host: string | null; port: number | null; unitId: number | null; gatewayId: number | null; gatewayCode: string | null; groupId: number | null; location: string | null; enabled: boolean; status: string; statusMessage: string | null; lastSeenAt: string | null; channelCount: number; alarmCount: number; config: any; description?: string | null }
interface Group { id: number; parentId: number | null; code: string; name: string; description: string | null; isa95Level?: string | null; devices: number }
interface Gateway { id: number; code: string; name: string; host: string | null; location: string | null; description: string | null; enabled: boolean; devices: number }
interface Channel { id: number; deviceId: number; deviceCode: string; code: string; name: string; direction: string; dataType: string; address: string | null; scale: number; offset: number; unit: string | null; lowLimit: number | null; highLimit: number | null; minValue: number | null; maxValue: number | null; value: number | null; quality: string | null; ts: string | null; alarm: string }
const ADDR_RE = /^(HR|IR|CO|DI):\d{1,5}$/i;

const HW_TABS = [
  { id: 'overview', label: 'I/O Overview', icon: 'network' }, { id: 'devices', label: 'Devices & Channels', icon: 'chip' }, { id: 'probe', label: 'Modbus Probe', icon: 'target' },
  { id: 'serial', label: 'Serial Monitor', icon: 'terminal' }, { id: 'camera', label: 'Camera', icon: 'video' }, { id: 'protocols', label: 'Protocols', icon: 'link' }
];

export function HardwareStudio() {
  const ws = useWs();
  // The tab a link asked for (pages.ts: openAdmin('devices') opens Devices & Channels).
  const [tab, setTabState] = useState(() => hubShown('studio:hardware') || 'overview');
  const setTab = (t: string) => { showInHub('studio:hardware', t); setTabState(t); };
  useEffect(() => onHubShown(() => { const t = hubShown('studio:hardware'); if (t) setTabState(t); }), []);
  const [focusDevice, setFocusDevice] = useState<number | null>(null);
  const allowed = ws.can('devices.view');
  useToolbox(() => (allowed ? {
    title: 'Hardware Components',
    groups: [
      { label: 'Views', items: HW_TABS.map((t) => ({ icon: t.icon, label: t.label.replace(' & Channels', '').replace('I/O ', ''), run: () => setTab(t.id) })) },
      { label: 'Tools', items: [{ icon: 'refresh', label: 'Refresh', run: () => ws.refresh() }] }
    ]
  } : null), [allowed]);
  useEffect(() => { const t = HW_TABS.find((x) => x.id === tab); ws.setStatus({ Hardware: t ? t.label : tab, Engine: 'Eagle Engine CPS' }); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!allowed) return <div className="pad"><ErrorBox error="You need the devices.view permission for the Hardware Integration studio." /></div>;
  const openDevice = (id: number) => { setFocusDevice(id); setTab('devices'); };
  return (
    <div className="hardware">
      <Tabs value={tab} onChange={setTab} tabs={HW_TABS} />
      <div className="tab-body">
        {tab === 'overview' ? <IoOverview onDevice={openDevice} go={setTab} /> : tab === 'devices' ? <Devices focus={focusDevice} /> : tab === 'probe' ? <ModbusProbe /> : tab === 'serial' ? <SerialMonitor /> : tab === 'camera' ? <Camera /> : <Protocols />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shared: live channels, charts, flow diagram
type Pt = { t: number; v: number };
const SERIES = ['#3fa9ff', '#b36bff', '#34d399', '#fbbf24'];
// DI / DO / AI / AO class of a channel: bool channels are digital, the rest analog; outputs are out or inout.
function ioClass(c: { direction: string; dataType: string }): 'DI' | 'DO' | 'AI' | 'AO' {
  const digital = c.dataType === 'bool'; const out = c.direction !== 'in';
  return digital ? (out ? 'DO' : 'DI') : (out ? 'AO' : 'AI');
}
const PROTO_ICON: Record<string, string> = { 'modbus-tcp': 'modbus', sim: 'cpu', opcua: 'opc', mqtt: 'wifi', serial: 'serial', gpio: 'gpio', http: 'globe' };

// All channels (or one device's) with values merged from the live "channels" topic and a short trend per channel.
function useLiveChannels(deviceId?: number) {
  const list = useLoad(() => get<{ items: Channel[] }>('/channels' + (deviceId ? '?deviceId=' + deviceId : '')), [deviceId]);
  const [chans, setChans] = useState<Channel[]>([]);
  const [trend, setTrend] = useState<Record<number, Pt[]>>({});
  useEffect(() => { if (list.data) setChans(list.data.items); }, [list.data]);
  useTopic('channels', (upd: any[]) => {
    if (!Array.isArray(upd)) return;
    const mine = deviceId ? upd.filter((x) => x.deviceId === deviceId) : upd;
    if (!mine.length) return;
    const byId = new Map(mine.map((x) => [x.id, x] as [number, any]));
    setChans((cs) => cs.map((c) => { const u = byId.get(c.id); return u ? { ...c, value: u.value, quality: u.quality, ts: u.ts, alarm: u.alarm } : c; }));
    const now = Date.now();
    setTrend((t) => {
      const n = { ...t };
      mine.forEach((x) => { if (typeof x.value === 'number') n[x.id] = (n[x.id] || []).concat([{ t: (x.ts && Date.parse(x.ts)) || now, v: x.value }]).slice(-120); });
      return n;
    });
  });
  return { channels: chans, trend, reload: list.reload, error: list.error, loaded: !!list.data };
}

// Time-series line chart (SVG) with a shared value axis and a legend.
function TrendChart(p: { series: { label: string; points: Pt[]; color?: string }[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el); setW(Math.round(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className="trend-wrap">{w > 0 ? <TrendSvg {...p} width={w} /> : null}</div>;
}
function TrendSvg({ series, height, width }: { series: { label: string; points: Pt[]; color?: string }[]; height?: number; width: number }) {
  const W = Math.max(240, width); const H = height || 190; const L = 40; const R = 10; const T = 26; const B = 22;
  const all = series.reduce((a, s) => a.concat(s.points), [] as Pt[]);
  const legend = <g>{series.map((s, i) => <g key={i} transform={'translate(' + (L + i * Math.min(150, (W - L) / Math.max(1, series.length))) + ',10)'}><circle r={4} cx={4} cy={0} fill={s.color || SERIES[i % 4]} /><text x={13} y={4} className="tc-legend">{s.label}</text></g>)}</g>;
  if (all.length < 2) return <svg className="trend-chart" viewBox={'0 0 ' + W + ' ' + H}>{legend}<text x={W / 2} y={H / 2} textAnchor="middle" className="tc-axis">{series.length ? 'Waiting for live values…' : 'No channel selected'}</text></svg>;
  let t0 = Infinity; let t1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
  all.forEach((p) => { t0 = Math.min(t0, p.t); t1 = Math.max(t1, p.t); v0 = Math.min(v0, p.v); v1 = Math.max(v1, p.v); });
  const pad = (v1 - v0) * 0.1 || Math.abs(v1) * 0.1 || 1; v0 -= pad; v1 += pad;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - v0) / (v1 - v0)) * (H - T - B);
  const ticks = [0, 1, 2, 3, 4];
  return (
    <svg className="trend-chart" viewBox={'0 0 ' + W + ' ' + H}>
      {legend}
      {ticks.map((i) => { const v = v0 + ((v1 - v0) * i) / 4; return <g key={'v' + i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="tc-grid" /><text x={L - 5} y={y(v) + 4} textAnchor="end" className="tc-axis">{fmtValue(Math.round(v * 10) / 10)}</text></g>; })}
      {ticks.map((i) => { const t = t0 + ((t1 - t0) * i) / 4; return <text key={'t' + i} x={x(t)} y={H - 5} textAnchor="middle" className="tc-axis">{new Date(t).toLocaleTimeString().slice(0, 8)}</text>; })}
      {series.map((s, i) => {
        if (s.points.length < 2) return null;
        const c = s.color || SERIES[i % 4];
        const pts = s.points.map((p) => x(p.t).toFixed(1) + ',' + y(p.v).toFixed(1)).join(' ');
        return <g key={i}><polygon points={x(s.points[0].t).toFixed(1) + ',' + (H - B) + ' ' + pts + ' ' + x(s.points[s.points.length - 1].t).toFixed(1) + ',' + (H - B)} fill={c} opacity={0.12} /><polyline points={pts} fill="none" stroke={c} strokeWidth={2} /></g>;
      })}
    </svg>
  );
}

interface FlowNode { icon: string; label: string; sub?: string; color?: string; status?: string; onClick?(): void }
// Sources -> engine -> targets diagram (mockups 23 and 26), drawn with fixed row heights so the wires meet the boxes.
function FlowDiagram({ left, center, right, leftTitle, rightTitle }: { left: FlowNode[]; center: { title: string; sub: string; chips?: string[] }; right: FlowNode[]; leftTitle?: string; rightTitle?: string }) {
  const ROW = 58; const H = Math.max(left.length, right.length, 3) * ROW;
  const ys = (k: number) => Array.from({ length: k }, (_, i) => (H - (k * ROW - 8)) / 2 + i * ROW + 25);
  const wires = (pts: number[], inward: boolean) => (
    <svg className="flow-wires" width={64} height={H} viewBox={'0 0 64 ' + H} preserveAspectRatio="none">
      <defs><marker id="flow-arrow" viewBox="0 0 8 8" refX={7} refY={4} markerWidth={7} markerHeight={7} orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#22d36b" /></marker></defs>
      {pts.map((yy, i) => { const a = inward ? [2, yy, 62, H / 2] : [2, H / 2, 62, yy]; return <path key={i} d={'M' + a[0] + ',' + a[1] + ' C32,' + a[1] + ' 32,' + a[3] + ' ' + a[2] + ',' + a[3]} markerEnd="url(#flow-arrow)" />; })}
    </svg>
  );
  const node = (x: FlowNode, i: number) => (
    <div key={i} className={'flow-node b-' + (x.color || 'blue') + (x.onClick ? ' clickable' : '')} onClick={x.onClick} title={x.sub}>
      <Icon name={x.icon} size={20} className={'c-' + (x.color || 'blue')} /><div className="grow"><b>{x.label}</b>{x.sub ? <small>{x.sub}</small> : null}</div>{x.status ? <span className={'dot ' + statusClass(x.status)} /> : null}
    </div>
  );
  return (
    <div className="flow-diagram">
      <div className="flow-title">{leftTitle}</div><div /><div /><div /><div className="flow-title">{rightTitle}</div>
      <div className="flow-col" style={{ height: H }}>{left.length ? left.map(node) : <div className="dim small">No sources</div>}</div>
      {wires(ys(left.length), true)}
      <div className="flow-engine"><img src="./logo.png" alt="" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} /><b>{center.title}</b><small>{center.sub}</small>{center.chips ? <div className="row gap-s">{center.chips.map((c) => <span key={c} className="chip on">{c}</span>)}</div> : null}</div>
      {wires(ys(right.length), false)}
      <div className="flow-col" style={{ height: H }}>{right.map(node)}</div>
    </div>
  );
}

// ON/OFF switch for a digital output: opens the command dialog (permission, reason, confirmation) with the new state.
function IoSwitch({ channel, onCommand }: { channel: Channel; onCommand(c: Channel, preset: number): void }) {
  const ws = useWs();
  const on = !!channel.value;
  const can = ws.can('devices.command');
  return <button className={'io-switch' + (on ? ' on' : '')} disabled={!can} title={can ? 'Switch ' + (on ? 'off' : 'on') + ' (asks for a reason)' : 'Needs the devices.command permission'} onClick={() => onCommand(channel, on ? 0 : 1)}><span className="knob" />{on ? 'ON' : 'OFF'}</button>;
}

const sevStatus = (s: string) => (s === 'error' || s === 'alarm' ? 'failed' : s === 'warning' ? 'warning' : 'completed');

// ---------------------------------------------------------------- I/O overview (mockup 26)
function IoOverview({ onDevice, go }: { onDevice(id: number): void; go(tab: string): void }) {
  const devs = useLoad(() => get<{ items: Device[] }>('/devices'), []);
  const live = useLiveChannels();
  const [events, setEvents] = useState<{ key: string; ts: number; text: string; sev: string }[]>([]);
  const [chartIds, setChartIds] = useState<number[]>([]);
  const [cmd, setCmd] = useState<{ channel: Channel; preset?: number } | null>(null);
  const devices = devs.data ? devs.data.items : [];
  useTopic('device', (d) => { if (d && d.id && devs.data) devs.setData({ items: devs.data.items.map((x) => (x.id === d.id ? { ...x, status: d.status, statusMessage: d.message } : x)) }); else devs.reload(); });
  useTopic('deviceEvent', (e) => { if (e) setEvents((l) => [{ key: 'e' + e.id, ts: Date.parse(e.createdAt) || Date.now(), text: e.deviceCode + (e.channelCode ? '/' + e.channelCode : '') + ': ' + e.message, sev: e.severity }].concat(l).slice(0, 60)); });
  useTopic('command', (c) => { if (c) setEvents((l) => [{ key: 'c' + c.id + c.status, ts: Date.now(), text: 'Command ' + c.deviceCode + '/' + c.channel + ' = ' + c.value + ': ' + c.status, sev: c.status === 'verified' || c.status === 'sent' ? 'info' : 'error' }].concat(l).slice(0, 60)); });
  const analog = live.channels.filter((c) => c.dataType !== 'bool');
  useEffect(() => { if (!chartIds.length && analog.length) setChartIds(analog.filter((c) => c.direction === 'in').slice(0, 2).map((c) => c.id)); }, [analog.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const digital = live.channels.filter((c) => c.dataType === 'bool');
  const online = devices.filter((d) => d.status === 'online').length;
  const alarms = live.channels.filter((c) => c.alarm !== 'normal').length;
  const left: FlowNode[] = devices.slice(0, 6).map((d) => ({ icon: PROTO_ICON[d.protocol] || 'chip', label: d.code + ' (' + d.protocol + ')', sub: (d.host ? d.host + ':' + (d.port || 502) + ' · ' : '') + d.channelCount + ' channel(s)', color: d.status === 'online' ? 'green' : d.status === 'warning' ? 'orange' : d.enabled ? 'red' : 'purple', status: d.status, onClick: () => onDevice(d.id) }));
  if (devices.length > 6) left.push({ icon: 'list', label: '+' + (devices.length - 6) + ' more devices', onClick: () => go('devices') });
  return (
    <div className="pad scroll io-overview">
      <div className="kpi-row">
        <div className="kpi"><Icon name="chip" size={18} className="c-blue" /><b>{devices.length}</b><small>Devices</small></div>
        <div className="kpi"><Icon name="checkCircle" size={18} className="c-green" /><b>{online}</b><small>Online</small></div>
        <div className="kpi"><Icon name="signal" size={18} className="c-cyan" /><b>{live.channels.length}</b><small>Channels</small></div>
        <div className="kpi"><Icon name="alert" size={18} className={alarms ? 'c-red' : 'c-green'} /><b>{alarms}</b><small>Channels in alarm</small></div>
        <span className="grow" />
        <Btn small icon="serial" onClick={() => go('serial')}>Serial monitor</Btn><Btn small icon="camera" onClick={() => go('camera')}>Camera</Btn><Btn small icon="refresh" onClick={() => { devs.reload(); live.reload(); }}>Refresh</Btn>
      </div>
      {devs.error ? <ErrorBox error={devs.error} /> : null}
      <FlowDiagram leftTitle="Physical devices" rightTitle="Eagle IIMS core" left={left}
        center={{ title: 'Eagle I/O Engine', sub: 'Eagle Engine CPS manager (hardware gateway)', chips: ['IO', 'Protocol', 'Driver', 'Data'] }}
        right={[{ icon: 'gear', label: 'Business Activity', sub: 'Device events and commands', color: 'purple' }, { icon: 'db', label: 'BizDB (MySQL 5.6)', sub: 'Measurements and history', color: 'blue' }, { icon: 'cpu', label: 'CPS / Device Control', sub: 'Verified, audited commands', color: 'cyan' }]} />
      {!devices.length && devs.data ? <Empty icon="chip">No devices registered yet. Register one in Devices &amp; Channels (a simulator device needs no hardware).</Empty> : null}
      <div className="io-bottom">
        <Panel title="I/O Control: digital" icon="gpio">
          {digital.length ? <div className="io-grid">{digital.map((c) => (
            <div key={c.id} className="io-cell"><span className="mono small">{c.deviceCode}/{c.code}</span><span className="dim small grow">{c.name}</span>
              {ioClass(c) === 'DO' ? <IoSwitch channel={c} onCommand={(ch, p) => setCmd({ channel: ch, preset: p })} /> : <><span className={'dot ' + (c.value ? 'green' : 'gray')} /><b>{c.value === null ? '-' : c.value ? 1 : 0}</b></>}
            </div>))}</div> : <div className="dim small pad-s">No digital (bool) channels. Add channels with data type bool for DI / DO points.</div>}
        </Panel>
        <Panel title="Real-time data" icon="table">
          <table className="grid-table compact"><thead><tr><th /><th>Tag</th><th className="num">Value</th><th>Unit</th><th>Status</th></tr></thead>
            <tbody>{analog.slice(0, 40).map((c, i) => (
              <tr key={c.id} className={c.alarm !== 'normal' ? 'alarm' : ''}>
                <td><input type="checkbox" title="Show in the trend chart" checked={chartIds.indexOf(c.id) >= 0} onChange={(e) => setChartIds(e.target.checked ? chartIds.concat([c.id]).slice(-4) : chartIds.filter((x) => x !== c.id))} /></td>
                <td title={c.name} className="nowrap"><span className="mono small">{c.deviceCode}/{c.code}</span></td><td className="num"><b>{c.value === null ? '-' : fmtValue(c.value)}</b></td><td className="dim">{c.unit || ''}</td>
                <td><Badge status={c.alarm !== 'normal' ? 'failed' : c.quality === 'good' ? 'completed' : 'pending'}>{c.alarm !== 'normal' ? c.alarm : c.quality === 'good' ? 'Normal' : c.quality || '-'}</Badge></td>
              </tr>))}</tbody></table>
          {live.loaded && !analog.length ? <div className="dim small pad-s">No analog channels.</div> : null}
          {live.error ? <ErrorBox error={live.error} /> : null}
        </Panel>
        <Panel title="Trend" icon="chart">
          <TrendChart series={chartIds.map((id, i) => { const c = live.channels.find((x) => x.id === id); return { label: c ? c.code + (c.unit ? ' (' + c.unit + ')' : '') : '#' + id, points: live.trend[id] || [], color: SERIES[i % 4] }; })} />
        </Panel>
        <Panel title="Device events (live)" icon="bell">
          <div className="log-list">{events.map((e) => <div key={e.key} className="log-line"><span className="dim">{new Date(e.ts).toLocaleTimeString()}</span> <Badge status={sevStatus(e.sev)}>{e.sev}</Badge> {e.text}</div>)}
            {!events.length ? <div className="dim small">Status changes, alarms and commands appear here as they happen.</div> : null}</div>
        </Panel>
      </div>
      {cmd ? <CommandDialog channel={cmd.channel} preset={cmd.preset} onClose={() => setCmd(null)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- devices and channels (device adapter view, mockup 23)
// Device groups in tree order with their depth, and a group with all groups below it.
function groupTree(groups: Group[]): { g: Group; depth: number }[] {
  const out: { g: Group; depth: number }[] = [];
  const walk = (parent: number | null, depth: number) => groups.filter((g) => g.parentId === parent).forEach((g) => { out.push({ g, depth }); walk(g.id, depth + 1); });
  walk(null, 0);
  return out;
}
function subtreeIds(groups: Group[], id: number): number[] { return [id].concat(...groups.filter((g) => g.parentId === id).map((k) => subtreeIds(groups, k.id))); }

// The one device registry: devices by group, search, bulk move and export on the left; the selected device's adapter,
// live channels, commands, events and history on the right. Groups and gateways are managed here too.
type DevDialog = null | { kind: 'device'; device?: Device } | { kind: 'channel'; channel?: Channel } | { kind: 'group'; group?: Group } | { kind: 'move' } | { kind: 'gateways' } | { kind: 'config'; device: Device };
function Devices({ focus }: { focus?: number | null }) {
  const ws = useWs();
  const list = useLoad(() => get<{ items: Device[] }>('/devices'), []);
  const groups = useLoad(() => get<{ items: Group[] }>('/device-groups'), []);
  const gateways = useLoad(() => get<{ items: Gateway[] }>('/gateways'), []);
  const [selId, setSelId] = useState<number | null>(focus || null);
  const [q, setQ] = useState('');
  const [group, setGroup] = useState('all'); // all, none (unassigned) or a group id
  const [checked, setChecked] = useState<number[]>([]);
  const [dialog, setDialog] = useState<DevDialog>(null);
  const { run } = useRun('Hardware');
  const manage = ws.can('devices.manage');
  const devices = list.data ? list.data.items : [];
  const G = groups.data ? groups.data.items : [];
  const GW = gateways.data ? gateways.data.items : [];
  useTopic('device', (d) => { if (d && d.id && list.data) list.setData({ items: list.data.items.map((x) => (x.id === d.id ? Object.assign({}, x, { status: d.status, statusMessage: d.message }) : x)) }); else list.reload(); });
  useEffect(() => { if (focus) setSelId(focus); }, [focus]);
  useEffect(() => { if (!selId && devices.length) setSelId(devices[0].id); }, [devices.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = () => { list.reload(); groups.reload(); gateways.reload(); };
  const inGroup = group === 'all' ? devices : group === 'none' ? devices.filter((d) => d.groupId === null)
    : devices.filter((d) => d.groupId !== null && subtreeIds(G, Number(group)).indexOf(d.groupId) >= 0);
  const needle = q.trim().toLowerCase();
  const shown = needle ? inGroup.filter((d) => (d.code + ' ' + d.name + ' ' + (d.location || '') + ' ' + d.type + ' ' + d.protocol + ' ' + (d.gatewayCode || '')).toLowerCase().indexOf(needle) >= 0) : inGroup;
  const sel = devices.find((d) => d.id === selId) || null;
  const curGroup = G.find((g) => String(g.id) === group) || null;
  const groupName = (id: number | null) => { const g = G.find((x) => x.id === id); return g ? g.name : 'Unassigned'; };
  const exportCsv = () => run('Export', async () => {
    const rows = (checked.length ? devices.filter((d) => checked.indexOf(d.id) >= 0) : shown).map((d) => ({ code: d.code, name: d.name, type: d.type, protocol: d.protocol, host: d.host, port: d.port, unitId: d.unitId, gateway: d.gatewayCode, group: groupName(d.groupId), location: d.location, status: d.status, enabled: d.enabled, lastSeen: d.lastSeenAt }));
    const r = await bridge.saveFile({ defaultName: 'cps-devices.csv', content: toCsv(rows, ['code', 'name', 'type', 'protocol', 'host', 'port', 'unitId', 'gateway', 'group', 'location', 'status', 'enabled', 'lastSeen']), filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.saved) ws.log('success', 'Hardware', 'Exported ' + rows.length + ' device(s) to ' + r.path);
  });
  const deleteGroup = (g: Group) => { if (window.confirm('Delete device group ' + g.name + '? Its devices become unassigned.')) run('Delete group', async () => { await del('/device-groups/' + g.id); setGroup('all'); reload(); }); };
  const allShown = !!shown.length && shown.every((d) => checked.indexOf(d.id) >= 0);
  return (
    <div className="split-2 devices-view">
      <div className="side-list">
        <div className="side-head"><b>Devices</b><span className="dim small">{shown.length === devices.length ? devices.length : shown.length + ' / ' + devices.length}</span><span className="grow" />
          <Btn small icon="plus" disabled={!manage} title={manage ? '' : 'Needs devices.manage'} onClick={() => setDialog({ kind: 'device' })}>Register</Btn></div>
        <div className="dev-filter">
          <Input value={q} onValue={setQ} placeholder="Search code, name, location…" />
          <div className="row gap-s">
            <select className="grow" value={group} onChange={(e) => { setGroup(e.target.value); setChecked([]); }} title="Device group">
              <option value="all">All devices ({devices.length})</option>
              {groupTree(G).map(({ g, depth }) => <option key={g.id} value={String(g.id)}>{'  '.repeat(depth) + g.name + ' (' + devices.filter((d) => d.groupId !== null && subtreeIds(G, g.id).indexOf(d.groupId) >= 0).length + ')'}</option>)}
              <option value="none">Unassigned ({devices.filter((d) => d.groupId === null).length})</option>
            </select>
            {manage ? <>
              <button className="icon-btn" title="Add device group" onClick={() => setDialog({ kind: 'group' })}><Icon name="plus" size={13} /></button>
              <button className="icon-btn" title="Edit this group" disabled={!curGroup} onClick={() => curGroup && setDialog({ kind: 'group', group: curGroup })}><Icon name="edit" size={13} /></button>
              <button className="icon-btn" title="Delete this group" disabled={!curGroup} onClick={() => curGroup && deleteGroup(curGroup)}><Icon name="trash" size={13} /></button>
            </> : null}
          </div>
        </div>
        {list.error ? <ErrorBox error={list.error} /> : null}
        {list.loading && !list.data ? <Loading /> : null}
        <div className="grow scroll">
          {shown.map((d) => (
            <div key={d.id} className={'list-item' + (d.id === selId ? ' active' : '')} onClick={() => setSelId(d.id)}>
              {manage ? <input type="checkbox" title="Select for a bulk move or export" checked={checked.indexOf(d.id) >= 0} onClick={(e) => e.stopPropagation()} onChange={(e) => setChecked(e.target.checked ? checked.concat([d.id]) : checked.filter((x) => x !== d.id))} /> : null}
              <span className={'dot ' + statusClass(d.status)} /><Icon name={PROTO_ICON[d.protocol] || 'chip'} size={14} className="c-blue" /><div className="grow"><div>{d.code}</div><div className="dim small">{d.name} · {d.protocol}{d.gatewayCode ? ' → ' + d.gatewayCode : ''}</div></div>
              {d.alarmCount ? <Badge status="failed">{d.alarmCount}</Badge> : null}
              {!d.enabled ? <Badge status="disabled">off</Badge> : null}
            </div>
          ))}
          {list.data && !devices.length ? <Empty icon="chip">No devices registered</Empty> : list.data && !shown.length ? <Empty icon="search">No devices match</Empty> : null}
        </div>
        <div className="dev-foot row gap-s">
          {manage ? <label className="row gap-s small" title="Select all shown"><input type="checkbox" checked={allShown} onChange={(e) => setChecked(e.target.checked ? shown.map((d) => d.id) : [])} />{checked.length ? checked.length + ' selected' : 'All'}</label> : null}
          <span className="grow" />
          {checked.length && manage ? <Btn small icon="move" onClick={() => setDialog({ kind: 'move' })}>Move to group</Btn> : null}
          <Btn small icon="upload" disabled={!devices.length} title={checked.length ? 'Export the selected devices' : 'Export the devices shown'} onClick={exportCsv}>Export</Btn>
          <Btn small icon="server" onClick={() => setDialog({ kind: 'gateways' })}>Gateways ({GW.length})</Btn>
        </div>
      </div>
      {sel ? <DeviceDetail key={sel.id} device={sel} groupName={groupName(sel.groupId)} onEdit={() => setDialog({ kind: 'device', device: sel })} onConfigure={() => setDialog({ kind: 'config', device: sel })} onChanged={list.reload} onAddChannel={() => setDialog({ kind: 'channel' })} onEditChannel={(c) => setDialog({ kind: 'channel', channel: c })} /> : <Empty icon="chip">Select or register a device</Empty>}
      {dialog && dialog.kind === 'device' ? <DeviceDialog device={dialog.device} groups={G} gateways={GW} defaultGroup={curGroup ? curGroup.id : null} onClose={() => setDialog(null)} onSaved={(d) => { reload(); setSelId(d.id); }} /> : null}
      {dialog && dialog.kind === 'channel' && sel ? <ChannelDialog device={sel} channel={dialog.channel} onClose={() => setDialog(null)} onSaved={() => { list.reload(); ws.refresh(); }} /> : null}
      {dialog && dialog.kind === 'group' ? <GroupDialog group={dialog.group} groups={G} parent={curGroup && !dialog.group ? curGroup.id : null} onClose={() => setDialog(null)} onSaved={reload} /> : null}
      {dialog && dialog.kind === 'move' ? <MoveDialog ids={checked} groups={G} onClose={() => setDialog(null)} onMoved={() => { setChecked([]); reload(); }} /> : null}
      {dialog && dialog.kind === 'gateways' ? <GatewaysDialog gateways={GW} onClose={() => setDialog(null)} onChanged={reload} /> : null}
      {dialog && dialog.kind === 'config' ? <ConfigDialog device={dialog.device} onClose={() => setDialog(null)} onSaved={reload} /> : null}
    </div>
  );
}

// Units of measured values: the ISO 80000 / SI symbols, grouped by quantity; a unit set before keeps its place.
const unitOptions = (cur: string) => [{ value: '', label: '(none)' }].concat(cur && !unitOf(cur) ? [{ value: cur, label: cur + ' (not an ISO 80000 symbol)' }] : [])
  .concat(ISO_UNITS.map((u) => ({ value: u.symbol, label: u.symbol + ' · ' + u.name + ' (' + u.quantity.toLowerCase() + ')' })));

// IEC 62264-1 equipment hierarchy: the enterprise holds sites, a site areas, an area work centres (production lines,
// process cells, production units, storage zones), a work centre work units; devices are the control equipment below.
const ISA95_LEVELS = [{ value: 'site', label: 'Site' }, { value: 'area', label: 'Area' }, { value: 'work_center', label: 'Work centre' }, { value: 'work_unit', label: 'Work unit' }];

function GroupDialog({ group, groups, parent, onClose, onSaved }: { group?: Group; groups: Group[]; parent: number | null; onClose(): void; onSaved(): void }) {
  const ws = useWs();
  const [f, setF] = useState<any>(group ? { code: group.code, name: group.name, parentId: group.parentId === null ? '' : String(group.parentId), description: group.description || '', isa95Level: group.isa95Level || '' } : { code: '', name: '', parentId: parent === null ? '' : String(parent), description: '', isa95Level: '' });
  const set = (k: string) => (v: string) => setF(Object.assign({}, f, { [k]: v }));
  const { run, busy } = useRun('Hardware');
  const below = group ? subtreeIds(groups, group.id) : [];
  return (
    <Modal title={group ? 'Edit device group ' + group.name : 'Add device group'} icon="folder" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={!!busy} disabled={!f.code.trim() || !f.name.trim()} onClick={() => run('Save group', async () => {
        const body = { code: f.code.trim(), name: f.name.trim(), parentId: f.parentId === '' ? null : Number(f.parentId), description: f.description, isa95Level: f.isa95Level || null };
        if (group) await put('/device-groups/' + group.id, body); else await post('/device-groups', body);
        ws.log('success', 'Hardware', 'Device group ' + body.name + ' saved'); onSaved(); onClose();
      })}>{group ? 'Save' : 'Add'}</Btn></>}>
      <div className="form-grid">
        <Field label="Group code"><Input value={f.code} onValue={set('code')} disabled={!!group} /></Field>
        <Field label="Name"><Input value={f.name} onValue={set('name')} /></Field>
        <Field label="Parent group"><Select value={f.parentId} onValue={set('parentId')} placeholder="(top level)" options={groupTree(groups).filter(({ g }) => below.indexOf(g.id) < 0).map(({ g, depth }) => ({ value: String(g.id), label: '  '.repeat(depth) + g.name }))} /></Field>
        <Field label="ISA-95 level (IEC 62264)"><Select value={f.isa95Level} onValue={set('isa95Level')} placeholder="(not classified)" options={ISA95_LEVELS} /></Field>
        <Field label="Description" wide><Input value={f.description} onValue={set('description')} /></Field>
      </div>
    </Modal>
  );
}

function MoveDialog({ ids, groups, onClose, onMoved }: { ids: number[]; groups: Group[]; onClose(): void; onMoved(): void }) {
  const ws = useWs();
  const [to, setTo] = useState('');
  const { run, busy } = useRun('Hardware');
  return (
    <Modal title={'Move ' + ids.length + ' device(s) to a group'} icon="move" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={!!busy} onClick={() => run('Move devices', async () => {
        for (const id of ids) await put('/devices/' + id + '/group', { groupId: to === '' ? null : Number(to) }); // one by one: each move is audited
        ws.log('success', 'Hardware', ids.length + ' device(s) moved'); onMoved(); onClose();
      })}>Move</Btn></>}>
      <Field label="Device group"><Select value={to} onValue={setTo} placeholder="(unassigned)" options={groupTree(groups).map(({ g, depth }) => ({ value: String(g.id), label: '  '.repeat(depth) + g.name }))} /></Field>
    </Modal>
  );
}

// Gateways: the serial device servers and edge gateways devices are reached through.
function GatewaysDialog({ gateways, onClose, onChanged }: { gateways: Gateway[]; onClose(): void; onChanged(): void }) {
  const ws = useWs();
  const manage = ws.can('devices.manage');
  const blank = { code: '', name: '', host: '', location: '', description: '', enabled: true };
  const [edit, setEdit] = useState<null | { id?: number; f: any }>(null);
  const { run, busy } = useRun('Hardware');
  const set = (k: string) => (v: any) => edit && setEdit({ id: edit.id, f: Object.assign({}, edit.f, { [k]: v }) });
  return (
    <Modal title="Gateways" icon="server" wide onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn>{manage && !edit ? <Btn kind="primary" icon="plus" onClick={() => setEdit({ f: blank })}>Add gateway</Btn> : null}</>}>
      <table className="grid-table">
        <thead><tr><th>Code</th><th>Name</th><th>Host</th><th>Location</th><th className="num">Devices</th><th>Enabled</th><th /></tr></thead>
        <tbody>{gateways.map((g) => (
          <tr key={g.id}><td className="mono">{g.code}</td><td>{g.name}</td><td className="mono">{g.host || '-'}</td><td>{g.location || '-'}</td><td className="num">{g.devices}</td><td>{g.enabled ? 'yes' : 'no'}</td>
            <td className="nowrap">{manage ? <>
              <button className="icon-btn" title="Edit" onClick={() => setEdit({ id: g.id, f: { code: g.code, name: g.name, host: g.host || '', location: g.location || '', description: g.description || '', enabled: g.enabled } })}><Icon name="edit" size={13} /></button>
              <button className="icon-btn" title={g.devices ? 'Move its devices first' : 'Delete'} disabled={!!g.devices} onClick={() => { if (window.confirm('Delete gateway ' + g.code + '?')) run('Delete gateway', async () => { await del('/gateways/' + g.id); onChanged(); }); }}><Icon name="trash" size={13} /></button>
            </> : null}</td></tr>))}
          {!gateways.length ? <tr><td colSpan={7} className="dim">No gateways. Devices connect directly unless a gateway is set.</td></tr> : null}</tbody>
      </table>
      {edit ? <div className="form-grid mt">
        <Field label="Gateway code"><Input value={edit.f.code} onValue={set('code')} disabled={!!edit.id} /></Field>
        <Field label="Name"><Input value={edit.f.name} onValue={set('name')} /></Field>
        <Field label="Host / IP"><Input value={edit.f.host} onValue={set('host')} /></Field>
        <Field label="Location"><Input value={edit.f.location} onValue={set('location')} /></Field>
        <Field label="Description" wide><Input value={edit.f.description} onValue={set('description')} /></Field>
        <Field label="Enabled"><Toggle value={!!edit.f.enabled} onValue={set('enabled')} /></Field>
        <div className="row gap wide"><span className="grow" /><Btn onClick={() => setEdit(null)}>Cancel</Btn>
          <Btn kind="primary" busy={!!busy} disabled={!edit.f.code.trim() || !edit.f.name.trim()} onClick={() => run('Save gateway', async () => {
            if (edit.id) await put('/gateways/' + edit.id, edit.f); else await post('/gateways', edit.f);
            ws.log('success', 'Hardware', 'Gateway ' + edit.f.code + ' saved'); setEdit(null); onChanged();
          })}>Save gateway</Btn></div>
      </div> : null}
    </Modal>
  );
}

// The adapter's whole configuration, for settings the device form has no field for (e.g. byteOrder), as a form.
function ConfigDialog({ device, onClose, onSaved }: { device: Device; onClose(): void; onSaved(): void }) {
  const ws = useWs();
  const [cfg, setCfg] = useState<any>(() => Object.assign({}, device.config || {}));
  const { run, busy } = useRun('Hardware');
  const err: string | null = !cfg || typeof cfg !== 'object' || Array.isArray(cfg) ? 'The configuration must be a group of fields' : null;
  return (
    <Modal title={'Adapter configuration of ' + device.code} icon="gear" wide onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={!!busy} disabled={!!err} onClick={() => run('Save configuration', async () => {
        const d = device;
        await put('/devices/' + d.id, { code: d.code, name: d.name, type: d.type, protocol: d.protocol, host: d.host, port: d.port, unitId: d.unitId, gatewayId: d.gatewayId, location: d.location, description: d.description, enabled: d.enabled, config: cfg });
        ws.log('success', 'Hardware', 'Configuration of ' + d.code + ' saved'); onSaved(); onClose();
      })}>Save configuration</Btn></>}>
      <div className="dim small">Protocol settings kept with the device, e.g. pollMs (number) = 1000 or byteOrder (text) = BE. The device form edits the common ones.</div>
      <JsonBox value={cfg} onValue={setCfg} rows={14} />
      {err ? <div className="error-text small">{err}</div> : null}
    </Modal>
  );
}

// Registration history: the audited changes to one device, read again when the device changes (stamp).
function DeviceHistory({ code, stamp }: { code: string; stamp: string }) {
  const ws = useWs();
  const can = ws.can('audit.view');
  const h = useLoad(() => (can ? get<{ items: any[] }>('/logs/audit?resourceType=device&resourceId=' + encodeURIComponent(code) + '&limit=50') : Promise.resolve(null)), [code, stamp]);
  if (!can) return <div className="dim small">Needs the audit.view permission.</div>;
  if (h.error) return <ErrorBox error={h.error} />;
  if (!h.data) return <Loading />;
  return (
    <table className="grid-table compact"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Result</th></tr></thead>
      <tbody>{h.data.items.map((x) => <tr key={x.id}><td className="small dim">{fmtTime(x.ts)}</td><td>{x.username || '-'}</td><td>{x.action}</td><td><Badge status={x.outcome === 'success' ? 'completed' : 'failed'}>{x.outcome}</Badge></td></tr>)}
        {!h.data.items.length ? <tr><td colSpan={4} className="dim">No recorded changes.</td></tr> : null}</tbody></table>
  );
}

const IO_KINDS: { k: 'DI' | 'DO' | 'AI' | 'AO'; label: string; icon: string; color: string }[] = [
  { k: 'DI', label: 'Digital Input', icon: 'target', color: 'green' }, { k: 'DO', label: 'Digital Output', icon: 'power', color: 'yellow' },
  { k: 'AI', label: 'Analog Input', icon: 'signal', color: 'purple' }, { k: 'AO', label: 'Analog Output', icon: 'gauge', color: 'orange' }
];

function DeviceDetail({ device, groupName, onEdit, onConfigure, onChanged, onAddChannel, onEditChannel }: { device: Device; groupName: string; onEdit(): void; onConfigure(): void; onChanged(): void; onAddChannel(): void; onEditChannel(c: Channel): void }) {
  const ws = useWs();
  const detail = useLoad(() => get<Device & { channels: Channel[]; events: any[] }>('/devices/' + device.id), [device.id]);
  const live = useLiveChannels(device.id);
  const chans = live.channels;
  const [cmd, setCmd] = useState<{ channel: Channel; preset?: number } | null>(null);
  const [chartIds, setChartIds] = useState<number[]>([]);
  const { run, busy } = useRun('Hardware');
  useEffect(() => { if (!chartIds.length && chans.length) setChartIds(chans.filter((c) => c.dataType !== 'bool').slice(0, 2).map((c) => c.id)); }, [chans.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = ws.can('devices.manage');
  const counts: Record<string, number> = { DI: 0, DO: 0, AI: 0, AO: 0 };
  chans.forEach((c) => { counts[ioClass(c)]++; });
  const inAlarm = chans.filter((c) => c.alarm !== 'normal').length;
  const cfg = device.config || {};
  return (
    <div className="device-detail">
      <div className="pad scroll grow">
        <div className="row gap">
          <Icon name={PROTO_ICON[device.protocol] || 'chip'} size={22} className="c-orange" />
          <div className="grow"><h3 className="m0">{device.code} <span className="dim">· {device.name}</span></h3>
            <div className="dim small">{device.type} · {device.protocol}{device.host ? ' · ' + device.host + ':' + (device.port || 502) : ''}{device.unitId !== null ? ' · unit ' + device.unitId : ''}{device.location ? ' · ' + device.location : ''}</div></div>
          <Badge status={device.status}>{device.status}</Badge>
          <Btn small icon="edit" disabled={!manage} onClick={onEdit}>Edit</Btn>
          <Btn small icon="gear" disabled={!manage} title="Adapter configuration" onClick={onConfigure}>Configure</Btn>
          <Btn small icon={device.enabled ? 'pause' : 'play'} disabled={!manage} busy={busy === 'toggle'} onClick={() => run('toggle', async () => { await post('/devices/' + device.id + '/' + (device.enabled ? 'disable' : 'enable')); onChanged(); })}>{device.enabled ? 'Disable' : 'Enable'}</Btn>
          <Btn small kind="danger" icon="trash" disabled={!manage} onClick={() => { if (window.confirm('Delete device ' + device.code + ' and its channels? Measurement history of its channels is removed too.')) run('Delete', async () => { await del('/devices/' + device.id); onChanged(); }); }}>Delete</Btn>
        </div>
        {device.statusMessage ? <div className="dim small">{device.statusMessage}</div> : null}
        <FlowDiagram leftTitle="Physical I/O" rightTitle="Eagle IIMS core"
          left={IO_KINDS.map((x) => ({ icon: x.icon, label: x.label + ' (' + x.k + ')', sub: counts[x.k] + ' channel(s)', color: counts[x.k] ? x.color : 'purple' }))}
          center={{ title: 'Eagle Device Adapter', sub: device.code + ' · ' + device.protocol + (device.host ? ' · ' + device.host : ''), chips: ['IO', 'Protocol', 'Driver', 'Data'] }}
          right={[{ icon: 'gear', label: 'Business Activity', sub: 'Events and alarms', color: 'purple' }, { icon: 'db', label: 'BizDB (MySQL 5.6)', sub: 'Measurement history', color: 'blue' }, { icon: 'cpu', label: 'CPS / MES', sub: 'Verified commands', color: 'cyan' }, { icon: 'monitor', label: 'Monitoring & HMI', sub: 'Live values over WebSocket', color: 'green' }]} />
        <div className="side-head mt"><b>I/O status</b><span className="dim small">{chans.length} channel(s)</span><span className="grow" /><Btn small icon="plus" disabled={!manage} onClick={onAddChannel}>Channel</Btn></div>
        {live.error ? <ErrorBox error={live.error} /> : null}
        <table className="grid-table">
          <thead><tr><th title="Show in the chart" /><th>Channel</th><th>Type</th><th>Name</th><th>Address</th><th className="num">Value</th><th>Trend</th><th>Limits</th><th>Status</th><th>Updated</th><th /></tr></thead>
          <tbody>{chans.map((c) => {
            const k = ioClass(c);
            return (
              <tr key={c.id} className={c.alarm !== 'normal' ? 'alarm' : ''}>
                <td>{c.dataType !== 'bool' ? <input type="checkbox" checked={chartIds.indexOf(c.id) >= 0} onChange={(e) => setChartIds(e.target.checked ? chartIds.concat([c.id]).slice(-4) : chartIds.filter((x) => x !== c.id))} /> : null}</td>
                <td className="mono">{c.code}</td><td><span className={'io-kind k-' + k}>{k}</span></td><td>{c.name}</td><td className="mono">{c.address || '-'}</td>
                <td className="num">{k === 'DO' ? <IoSwitch channel={c} onCommand={(ch, p) => setCmd({ channel: ch, preset: p })} /> : k === 'DI' ? <><span className={'dot ' + (c.value ? 'green' : 'gray')} /> {c.value === null ? '-' : c.value ? 'ON' : 'OFF'}</> : <><b>{c.value === null ? '-' : fmtValue(c.value)}</b> {c.unit || ''}</>}</td>
                <td style={{ width: 110 }}><Sparkline values={(live.trend[c.id] || []).map((p) => p.v)} height={24} color={c.alarm !== 'normal' ? '#ff4d5e' : undefined} /></td>
                <td className="small dim">{c.lowLimit !== null || c.highLimit !== null ? (c.lowLimit ?? '…') + ' – ' + (c.highLimit ?? '…') : ''}{c.direction !== 'in' ? ' [' + c.minValue + '…' + c.maxValue + ']' : ''}</td>
                <td><Badge status={c.alarm !== 'normal' ? 'failed' : c.quality === 'good' ? (k === 'DO' && c.value ? 'active' : 'completed') : 'pending'}>{c.alarm !== 'normal' ? c.alarm : c.quality === 'good' ? (k === 'DO' && c.value ? 'Active' : 'Normal') : c.quality || '-'}</Badge></td>
                <td className="small dim">{fmtTime(c.ts)}</td>
                <td className="nowrap">
                  {c.direction !== 'in' && k !== 'DO' ? <Btn small icon="send" disabled={!ws.can('devices.command')} title={ws.can('devices.command') ? 'Send a command' : 'Needs the devices.command permission'} onClick={() => setCmd({ channel: c })}>Command</Btn> : null}
                  <button className="icon-btn" title="Edit" disabled={!manage} onClick={() => onEditChannel(c)}><Icon name="edit" size={13} /></button>
                  <button className="icon-btn" title="Delete" disabled={!manage} onClick={() => { if (window.confirm('Delete channel ' + c.code + '?')) run('Delete channel', async () => { await del('/channels/' + c.id); live.reload(); onChanged(); }); }}><Icon name="trash" size={13} /></button>
                </td>
              </tr>
            );
          })}</tbody>
        </table>
        {live.loaded && !chans.length ? <Empty icon="chip">No channels. Add one, or create them from an I/O Configuration.</Empty> : null}
        {device.protocol === 'camera' ? <Panel title="Latest picture" icon="camera"><CameraPicture deviceId={device.id} /></Panel> : null}
        <div className="io-bottom two mt">
          <Panel title="Real-time monitoring" icon="chart">
            <TrendChart series={chartIds.map((id, i) => { const c = chans.find((x) => x.id === id); return { label: c ? c.name + (c.unit ? ' (' + c.unit + ')' : '') : '#' + id, points: live.trend[id] || [], color: SERIES[i % 4] }; })} />
          </Panel>
          <Panel title="Recent device events" icon="bell">
            <div className="log-list">{detail.data ? detail.data.events.slice(0, 30).map((e: any) => <div key={e.id} className="log-line"><span className="dim">{fmtTime(e.createdAt || e.ts)}</span> <Badge status={sevStatus(e.severity || 'info')}>{e.eventType || e.type || e.kind}</Badge> {e.message}</div>) : null}
              {detail.data && !detail.data.events.length ? <div className="dim small">No events recorded for this device.</div> : null}</div>
            {detail.error ? <ErrorBox error={detail.error} /> : null}
          </Panel>
        </div>
        <Panel title="Registration history" icon="history"><DeviceHistory code={device.code} stamp={JSON.stringify([device.name, device.groupId, device.gatewayId, device.enabled, device.config])} /></Panel>
      </div>
      <div className="side-panel props-panel adapter-props">
        <div className="side-head"><b>Adapter properties</b></div>
        <PropSection title="General">
          <PropRow label="Code"><span className="mono">{device.code}</span></PropRow><PropRow label="Name">{device.name}</PropRow>
          <PropRow label="Type">{device.type}</PropRow><PropRow label="Protocol">{device.protocol}</PropRow>
          <PropRow label="Location">{device.location || '-'}</PropRow><PropRow label="Group">{groupName}</PropRow><PropRow label="Enabled">{device.enabled ? 'yes' : 'no'}</PropRow>
          {device.description ? <PropRow label="Description">{device.description}</PropRow> : null}
        </PropSection>
        <PropSection title="Connection settings">
          <PropRow label="Gateway">{device.gatewayCode || 'Direct'}</PropRow><PropRow label="Host">{device.host || '-'}</PropRow><PropRow label="Port">{device.port || (device.protocol === 'modbus-tcp' ? 502 : '-')}</PropRow>
          <PropRow label="Unit ID">{device.unitId ?? '-'}</PropRow><PropRow label="Scan interval">{(cfg.pollMs || cfg.pollIntervalMs || 1000) + ' ms'}</PropRow>
          <PropRow label="Last seen">{fmtTime(device.lastSeenAt)}</PropRow><PropRow label="Status"><Badge status={device.status}>{device.status}</Badge></PropRow>
        </PropSection>
        <PropSection title="I/O configuration">
          {IO_KINDS.map((x) => <PropRow key={x.k} label={x.k + ' channels'}>{counts[x.k]}</PropRow>)}
          <PropRow label="In alarm"><span className={inAlarm ? 'c-red' : ''}>{inAlarm}</span></PropRow>
        </PropSection>
        <PropSection title="Security & access" open={false}>
          <div className="dim small">Viewing needs devices.view, changing the adapter devices.manage, and every write devices.command with a reason. The server checks the channel limits and verifies each write by read-back. PLC safety interlocks always take precedence.</div>
          <PropRow label="You can manage">{manage ? 'yes' : 'no'}</PropRow><PropRow label="You can command">{ws.can('devices.command') ? 'yes' : 'no'}</PropRow>
        </PropSection>
      </div>
      {cmd ? <CommandDialog channel={cmd.channel} preset={cmd.preset} onClose={() => { setCmd(null); }} /> : null}
    </div>
  );
}

// The camera's latest snapshot as Eagle Engine's CPS service fetched it, refreshed every few seconds.
function CameraPicture({ deviceId }: { deviceId: number }) {
  const [pic, setPic] = useState<{ at: string; contentType: string; data: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () => get<any>('/devices/' + deviceId + '/snapshot?format=json').then((p) => { if (!stop) { setPic(p); setErr(null); } }).catch((e) => { if (!stop) setErr(errorText(e)); });
    load(); const t = setInterval(load, 5000);
    return () => { stop = true; clearInterval(t); };
  }, [deviceId]);
  if (!pic) return <div className="dim small pad-s">{err ? 'No picture yet: ' + err : 'Waiting for the first picture…'}</div>;
  return <div className="camera-pic"><img alt="Latest camera picture" src={'data:' + pic.contentType + ';base64,' + pic.data} /><div className="dim small">Taken {fmtTime(pic.at)}</div></div>;
}

function CommandDialog({ channel, preset, onClose }: { channel: Channel; preset?: number; onClose(): void }) {
  const ws = useWs();
  const [value, setValue] = useState(preset !== undefined ? String(preset) : channel.value === null ? '' : String(channel.value));
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = Number(value);
  const inRange = value !== '' && Number.isFinite(n) && (channel.minValue === null || n >= channel.minValue) && (channel.maxValue === null || n <= channel.maxValue);
  return (
    <Modal title={'Command: ' + channel.deviceCode + ' / ' + channel.code} icon="send" onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn>
      <Btn kind="danger" icon="send" busy={busy} disabled={!inRange || reason.trim().length < 3 || !!result} onClick={async () => {
        if (!window.confirm('Write ' + n + (channel.unit ? ' ' + channel.unit : '') + ' to ' + channel.deviceCode + '/' + channel.code + ' on the real equipment?')) return;
        setBusy(true); setErr(null);
        try { const r = await post('/channels/' + channel.id + '/command', { value: channel.dataType === 'bool' ? (n ? 1 : 0) : n, reason }); setResult(r); ws.log(r.status === 'verified' ? 'success' : 'error', 'Hardware', 'Command ' + channel.deviceCode + '/' + channel.code + ' = ' + n + ': ' + r.status + (r.error ? ' (' + r.error + ')' : '')); }
        catch (e: any) { setErr(errorText(e)); }
        finally { setBusy(false); }
      }}>Send command</Btn></>}>
      <div className="warn-box"><Icon name="alert" size={16} /> This writes to physical equipment through Eagle Engine. The server checks your permission and the channel limits, then verifies the value by reading it back. PLC safety interlocks always take precedence.</div>
      <div className="kv small"><span>Current value</span><b>{channel.value === null ? '-' : fmtValue(channel.value)} {channel.unit || ''}</b><span>Allowed range</span><b>{channel.minValue} … {channel.maxValue} {channel.unit || ''}</b><span>Address</span><b className="mono">{channel.address}</b></div>
      <Field label={'New value' + (channel.dataType === 'bool' ? ' (0 or 1)' : '')}><Input type="number" value={value} onValue={setValue} /></Field>
      {!inRange && value !== '' ? <div className="error-text small">Outside the allowed range</div> : null}
      <Field label="Reason (recorded in the audit log)"><Input value={reason} onValue={setReason} placeholder="e.g. Setpoint change requested by shift lead" /></Field>
      {err ? <ErrorBox error={err} /> : null}
      {result ? <div className="kv small"><span>Status</span><Badge status={result.status === 'verified' ? 'completed' : 'failed'}>{result.status}</Badge><span>Verified value</span><b>{fmtValue(result.verifiedValue)}</b>{result.error ? <><span>Error</span><b>{result.error}</b></> : null}</div> : null}
    </Modal>
  );
}

function DeviceDialog({ device, groups, gateways, defaultGroup, onClose, onSaved }: { device?: Device; groups: Group[]; gateways: Gateway[]; defaultGroup: number | null; onClose(): void; onSaved(d: Device): void }) {
  const ws = useWs();
  const meta = useLoad(() => get<any>('/cps/protocols'), []);
  const [f, setF] = useState<any>(device ? { code: device.code, name: device.name, type: device.type, protocol: device.protocol, host: device.host || '', port: device.port || '', unitId: device.unitId ?? '', location: device.location || '', description: device.description || '', gatewayId: device.gatewayId === null ? '' : String(device.gatewayId), groupId: device.groupId === null ? '' : String(device.groupId) }
    : { code: '', name: '', type: 'plc', protocol: 'modbus-tcp', host: '', port: 502, unitId: 1, location: '', description: '', gatewayId: '', groupId: defaultGroup === null ? '' : String(defaultGroup) });
  const [pollMs, setPollMs] = useState(device && device.config && device.config.pollMs ? String(device.config.pollMs) : '1000');
  // Protocol settings kept in the device's config (serial line, broker login, HTTP paths, camera snapshot).
  const [cfg, setCfg] = useState<any>(Object.assign({}, device ? device.config : {}));
  const [rtuVia, setRtuVia] = useState(device && device.protocol === 'modbus-rtu' && !device.host ? 'serial' : 'gateway');
  const { run, busy } = useRun('Hardware');
  const set = (k: string) => (v: string) => setF(Object.assign({}, f, { [k]: v }));
  const setC = (k: string, numeric?: boolean) => (v: string) => setCfg(Object.assign({}, cfg, { [k]: v === '' ? undefined : numeric ? Number(v) : v }));
  const protos = meta.data ? meta.data.items.filter((p: any) => p.available) : [];
  const usesHost = ['modbus-tcp', 'mqtt', 'http', 'camera', 'opcua', 'plc-s7'].indexOf(f.protocol) >= 0 || (f.protocol === 'modbus-rtu' && rtuVia === 'gateway');
  const usesSerial = f.protocol === 'serial' || (f.protocol === 'modbus-rtu' && rtuVia === 'serial');
  const DEFAULT_PORT: Record<string, number> = { 'modbus-tcp': 502, 'modbus-rtu': 4001, mqtt: 1883, http: 80, camera: 80, opcua: 4840, 'plc-s7': 102 };
  return (
    <Modal title={device ? 'Edit device ' + device.code : 'Register device'} icon="chip" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={!!busy} onClick={() => run(device ? 'Update device' : 'Register device', async () => {
        const c = Object.assign({}, cfg, { pollMs: Number(pollMs) || 1000, pollIntervalMs: Number(pollMs) || 1000 });
        if (!usesSerial) ['port', 'baudRate', 'parity', 'dataBits', 'stopBits', 'pollCommand', 'writeFormat'].forEach((k) => { delete c[k]; });
        const body = Object.assign({}, f, { host: usesHost ? f.host : '', port: !usesHost || f.port === '' ? null : Number(f.port), unitId: f.unitId === '' ? null : Number(f.unitId), gatewayId: f.gatewayId === '' ? null : Number(f.gatewayId), config: c });
        delete body.groupId;
        const d = device ? await put<Device>('/devices/' + device.id, body) : await post<Device>('/devices', body);
        const gid = f.groupId === '' ? null : Number(f.groupId);
        if (gid !== (device ? device.groupId : null)) await put('/devices/' + d.id + '/group', { groupId: gid });
        ws.log('success', 'Hardware', 'Device ' + d.code + (device ? ' updated' : ' registered'));
        onSaved(d); onClose();
      })}>{device ? 'Save' : 'Register'}</Btn></>}>
      {meta.error ? <ErrorBox error={meta.error} /> : null}
      <div className="form-grid">
        <Field label="Code"><Input value={f.code} onValue={set('code')} disabled={!!device} /></Field>
        <Field label="Name"><Input value={f.name} onValue={set('name')} /></Field>
        <Field label="Type"><Select value={f.type} onValue={set('type')} options={meta.data ? meta.data.deviceTypes : [f.type]} /></Field>
        <Field label="Protocol"><Select value={f.protocol} onValue={(v) => setF(Object.assign({}, f, { protocol: v, port: device ? f.port : DEFAULT_PORT[v] || '' }))} options={protos.map((p: any) => ({ value: p.code, label: p.name }))} /></Field>
        {f.protocol === 'modbus-rtu' ? <Field label="Connected through"><Select value={rtuVia} onValue={setRtuVia} options={[{ value: 'serial', label: 'A serial port of this server (RS-232/485)' }, { value: 'gateway', label: 'A serial device server (TCP)' }]} /></Field> : null}
        {usesHost ? <>
          <Field label={f.protocol === 'mqtt' ? 'Broker host / IP' : 'Host / IP'}><Input value={f.host} onValue={set('host')} placeholder="192.168.1.10" /></Field>
          <Field label="Port"><Input type="number" value={f.port} onValue={set('port')} /></Field>
        </> : null}
        {f.protocol === 'modbus-tcp' || f.protocol === 'modbus-rtu' ? <Field label="Unit ID"><Input type="number" value={f.unitId} onValue={set('unitId')} /></Field> : null}
        {usesSerial ? <>
          <Field label="Serial port" hint="COM3, or TCP:host:port for a device server in raw mode"><Input value={cfg.port || ''} onValue={setC('port')} placeholder="COM3" /></Field>
          <Field label="Baud rate"><Select value={String(cfg.baudRate || 9600)} onValue={setC('baudRate', true)} options={['1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200']} /></Field>
          <Field label="Parity"><Select value={cfg.parity || 'none'} onValue={setC('parity')} options={['none', 'even', 'odd']} /></Field>
          <Field label="Data bits / stop bits"><span className="row gap"><Select value={String(cfg.dataBits || 8)} onValue={setC('dataBits', true)} options={['7', '8']} /><Select value={String(cfg.stopBits || 1)} onValue={setC('stopBits', true)} options={['1', '2']} /></span></Field>
        </> : null}
        {f.protocol === 'serial' ? <>
          <Field label="Data format" hint={SERIAL_FORMAT_HINT[cfg.format || 'values']}><Select value={cfg.format || 'values'} onValue={setC('format')} options={[{ value: 'values', label: 'Readings as NAME:value lines' }, { value: 'scale', label: 'Weighing scale' }, { value: 'nmea', label: 'GPS receiver (NMEA)' }, { value: 'scanner', label: 'RFID / barcode / QR scanner' }]} /></Field>
          <Field label="Poll command" hint="Text sent before each read (optional), e.g. READ"><SerialPoll value={cfg.pollCommand || ''} onValue={setC('pollCommand')} /></Field>
          <Field label="Write format" hint="How a value is sent: channel address, separator, value, line ending"><SerialWrite value={cfg.writeFormat || ''} onValue={setC('writeFormat')} /></Field>
        </> : null}
        {f.protocol === 'mqtt' ? <>
          <Field label="User name"><Input value={cfg.username || ''} onValue={setC('username')} /></Field>
          <Field label="Password"><Input type="password" value={cfg.password || ''} onValue={setC('password')} /></Field>
          <Field label="Client id" hint="Default eagle-<device>"><Input value={cfg.clientId || ''} onValue={setC('clientId')} /></Field>
          <Field label="QoS"><Select value={String(cfg.qos || 0)} onValue={setC('qos', true)} options={[{ value: '0', label: '0 (at most once)' }, { value: '1', label: '1 (at least once)' }]} /></Field>
        </> : null}
        {f.protocol === 'http' || f.protocol === 'camera' ? <>
          {f.protocol === 'camera' ? <Field label="Snapshot path"><Input value={cfg.snapshotPath || ''} onValue={setC('snapshotPath')} placeholder="/snapshot.jpg" /></Field> : <Field label="Base path"><Input value={cfg.basePath || ''} onValue={setC('basePath')} placeholder="/api" /></Field>}
          <Field label="User name"><Input value={cfg.username || ''} onValue={setC('username')} /></Field>
          <Field label="Password"><Input type="password" value={cfg.password || ''} onValue={setC('password')} /></Field>
          <Field label="HTTPS"><span className="row gap"><Toggle value={!!cfg.https} onValue={(v) => setCfg(Object.assign({}, cfg, { https: v || undefined }))} /><span className="small dim">{cfg.https ? 'TLS' : 'plain HTTP'}</span></span></Field>
        </> : null}
        {f.protocol === 'plc-s7' ? <>
          <Field label="Rack" hint="0 on S7-1200/1500 and most S7-300"><Input type="number" value={cfg.rack === undefined ? '0' : String(cfg.rack)} onValue={setC('rack', true)} /></Field>
          <Field label="Slot" hint="1 on S7-1200/1500, 2 on S7-300"><Input type="number" value={cfg.slot === undefined ? '1' : String(cfg.slot)} onValue={setC('slot', true)} /></Field>
          <div className="warn-box small wide"><Icon name="alert" size={14} /> S7 communication has no password or encryption. On S7-1200/1500 allow PUT/GET access in the CPU and use data blocks without optimized access. Use it on a separated plant network.</div>
        </> : null}
        {f.protocol === 'opcua' ? <>
          <Field label="Endpoint path" hint={'opc.tcp://' + (f.host || 'host') + ':' + (f.port || 4840) + '/' + (cfg.path || '')}><Input value={cfg.path || ''} onValue={setC('path')} placeholder="(none)" /></Field>
          <div className="warn-box small wide"><Icon name="alert" size={14} /> OPC UA is used with SecurityPolicy None and anonymous sign-in: messages are not signed or encrypted. Use it on a separated plant network.</div>
        </> : null}
        <Field label="Poll interval (ms)"><Input type="number" value={pollMs} onValue={setPollMs} /></Field>
        <Field label="Gateway"><Select value={f.gatewayId} onValue={set('gatewayId')} placeholder="(direct)" options={gateways.map((g) => ({ value: String(g.id), label: g.code + ' - ' + g.name }))} /></Field>
        <Field label="Device group"><Select value={f.groupId} onValue={set('groupId')} placeholder="(unassigned)" options={groupTree(groups).map(({ g, depth }) => ({ value: String(g.id), label: '  '.repeat(depth) + g.name }))} /></Field>
        <Field label="Location" wide><Input value={f.location} onValue={set('location')} /></Field>
        <Field label="Description" wide><textarea rows={2} value={f.description} onChange={(e) => set('description')(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

const SERIAL_FORMAT_HINT: Record<string, string> = {
  values: 'Channels are the names the device prints, such as TEMP',
  scale: 'Channels WEIGHT and STABLE (0 while the scale is moving)',
  nmea: 'Channels LAT, LON, ALT, SATS, FIX, SPEED (km/h), COURSE',
  scanner: 'Every code is a device event and the business event device.scan; channels SCANS and LENGTH'
};

const ADDRESS_HINT: Record<string, string> = {
  'modbus-tcp': 'HR:n, IR:n, CO:n or DI:n', 'modbus-rtu': 'HR:n, IR:n, CO:n or DI:n',
  mqtt: 'state/topic, state/topic#json.key; outputs may add > command/topic (default <topic>/set)',
  http: '/path#json.key; outputs may add > PUT /path (default POST to the same path)',
  camera: 'online, bytes, latency or changed', serial: 'The name the device prints before the value, e.g. TEMP',
  opcua: 'Node id: ns=2;s=Tank1.Level, ns=3;i=1001 or i=2258 (numeric and Boolean variables)',
  'plc-s7': 'DB1.DBD0 (4 bytes: float, int32), DB1.DBW4 (2 bytes), DB1.DBB8, DB1.DBX6.0 (bit); M, I (read-only) and Q areas: MW10, M0.1, IW64, Q0.0'
};

// OPC UA: walks the server's address space one level at a time; picking a variable fills in its node id.
function OpcUaBrowser({ device, onPick }: { device: Device; onPick(nodeId: string, name: string, dataType?: string): void }) {
  const [path, setPath] = useState<{ nodeId: string; name: string }[]>([{ nodeId: 'i=85', name: 'Objects' }]);
  const here = path[path.length - 1];
  const list = useLoad(() => get<any>('/devices/' + device.id + '/browse?node=' + encodeURIComponent(here.nodeId)), [here.nodeId]);
  return (
    <div className="opc-browser wide">
      <div className="row gap small">{path.map((p, i) => <a key={p.nodeId} onClick={() => setPath(path.slice(0, i + 1))}>{p.name}{i < path.length - 1 ? ' /' : ''}</a>)}</div>
      {list.error ? <ErrorBox error={list.error} /> : null}
      {list.loading ? <div className="small dim">Browsing…</div> : null}
      {list.data ? <table className="grid small"><tbody>{list.data.items.map((x: any) => (
        <tr key={x.nodeId}>
          <td><Icon name={x.nodeClass === 'Variable' ? 'gauge' : 'folder'} size={13} /> {x.displayName}</td>
          <td className="mono dim">{x.nodeId}</td>
          <td>{x.dataType ? x.dataType + (x.value !== undefined && x.value !== null ? ' = ' + String(x.value) : '') : x.nodeClass}</td>
          <td>{x.nodeClass === 'Variable' ? <Btn small onClick={() => onPick(x.nodeId, x.displayName, x.dataType)}>Use</Btn>
            : <Btn small onClick={() => setPath(path.concat([{ nodeId: x.nodeId, name: x.displayName }]))}>Open</Btn>}</td>
        </tr>))}</tbody></table> : null}
    </div>
  );
}

function ChannelDialog({ device, channel, onClose, onSaved }: { device: Device; channel?: Channel; onClose(): void; onSaved(): void }) {
  const ws = useWs();
  const meta = useLoad(() => get<any>('/cps/protocols'), []);
  const c = channel;
  const [f, setF] = useState<any>(c ? { code: c.code, name: c.name, direction: c.direction, dataType: c.dataType, address: c.address || '', scale: c.scale, offset: c.offset, unit: c.unit || '', lowLimit: c.lowLimit ?? '', highLimit: c.highLimit ?? '', minValue: c.minValue ?? '', maxValue: c.maxValue ?? '' }
    : { code: '', name: '', direction: 'in', dataType: 'float', address: /^modbus/.test(device.protocol) ? 'HR:0' : '', scale: 1, offset: 0, unit: '', lowLimit: '', highLimit: '', minValue: '', maxValue: '' });
  const set = (k: string) => (v: string) => setF(Object.assign({}, f, { [k]: v }));
  const { run, busy } = useRun('Hardware');
  return (
    <Modal title={(c ? 'Edit channel ' + c.code : 'New channel') + ' on ' + device.code} icon="chip" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={!!busy} onClick={() => run('Save channel', async () => {
        const body: any = Object.assign({}, f); ['lowLimit', 'highLimit', 'minValue', 'maxValue'].forEach((k) => { body[k] = body[k] === '' ? null : Number(body[k]); });
        if (c) await put('/channels/' + c.id, body); else await post('/devices/' + device.id + '/channels', body);
        ws.log('success', 'Hardware', 'Channel ' + device.code + '/' + f.code + ' saved'); onSaved(); onClose();
      })}>Save</Btn></>}>
      <div className="form-grid">
        <Field label="Code"><Input value={f.code} onValue={set('code')} disabled={!!c} /></Field>
        <Field label="Name"><Input value={f.name} onValue={set('name')} /></Field>
        <Field label="Direction"><Select value={f.direction} onValue={set('direction')} options={[{ value: 'in', label: 'in (read)' }, { value: 'out', label: 'out (write)' }, { value: 'inout', label: 'in/out' }]} /></Field>
        <Field label="Data type"><Select value={f.dataType} onValue={set('dataType')} options={meta.data ? meta.data.dataTypes : [f.dataType]} /></Field>
        <Field label="Address" wide hint={device.protocol === 'opcua' ? ADDRESS_HINT.opcua + ' — or pick it below' : undefined}>{device.protocol === 'opcua' ? <Input className="mono" value={f.address} onValue={set('address')} /> : <AddressBuilder protocol={device.protocol} value={f.address} output={f.direction !== 'in'} onValue={set('address')} />}</Field>
        {device.protocol === 'opcua' ? <OpcUaBrowser device={device} onPick={(nodeId, name, dataType) => setF(Object.assign({}, f, { address: nodeId, name: f.name || name, dataType: dataType === 'Boolean' ? 'bool' : f.dataType }))} /> : null}
        <Field label="Unit (ISO 80000 / SI)"><Select value={f.unit} onValue={set('unit')} placeholder="(none)" options={unitOptions(f.unit)} /></Field>
        <Field label="Scale"><Input type="number" value={f.scale} onValue={set('scale')} /></Field>
        <Field label="Offset"><Input type="number" value={f.offset} onValue={set('offset')} /></Field>
        <Field label="Alarm low"><Input type="number" value={f.lowLimit} onValue={set('lowLimit')} /></Field>
        <Field label="Alarm high"><Input type="number" value={f.highLimit} onValue={set('highLimit')} /></Field>
        {f.direction !== 'in' ? <>
          <Field label="Command minimum" hint="Required for outputs"><Input type="number" value={f.minValue} onValue={set('minValue')} /></Field>
          <Field label="Command maximum" hint="Required for outputs"><Input type="number" value={f.maxValue} onValue={set('maxValue')} /></Field>
        </> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Modbus probe (read only)
function ModbusProbe() {
  const ws = useWs();
  const [f, setF] = useState({ host: '127.0.0.1', port: '502', unitId: '1', address: 'HR:0', count: '10' });
  const [res, setRes] = useState<{ area: string; offset: number; values: number[]; ms: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const set = (k: string) => (v: string) => setF(Object.assign({}, f, { [k]: v }));
  const read = async () => {
    if (!ADDR_RE.test(f.address)) { setErr('Address must be HR:n, IR:n, CO:n or DI:n'); return; }
    setBusy(true); setErr(null);
    try { setRes(await bridge.modbusRead({ host: f.host, port: Number(f.port) || 502, unitId: Number(f.unitId) || 0, address: f.address, count: Math.max(1, Math.min(125, Number(f.count) || 1)) })); }
    catch (e: any) { setErr(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); setAuto(false); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (!auto) return undefined; const t = setInterval(read, 1000); return () => clearInterval(t); }); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="pad scroll">
      <p className="dim">Reads registers or bits straight from a Modbus TCP device to check wiring and addresses before registering channels. Function codes 1–4 only: the probe cannot write.</p>
      <div className="form-grid five">
        <Field label="Host"><Input value={f.host} onValue={set('host')} /></Field>
        <Field label="Port"><Input type="number" value={f.port} onValue={set('port')} /></Field>
        <Field label="Unit ID"><Input type="number" value={f.unitId} onValue={set('unitId')} /></Field>
        <Field label="Start address"><Input className="mono" value={f.address} onValue={set('address')} /></Field>
        <Field label="Count"><Input type="number" value={f.count} onValue={set('count')} /></Field>
      </div>
      <div className="row gap"><Btn kind="primary" icon="target" busy={busy} onClick={read}>Read</Btn><label className="row gap small"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Poll every second</label></div>
      {err ? <ErrorBox error={err} /> : null}
      {res ? (
        <>
          <div className="dim small mt">{res.values.length} value(s) in {res.ms} ms</div>
          <table className="grid-table"><thead><tr><th>Address</th><th className="num">Unsigned</th><th className="num">Signed</th><th className="num">Hex</th><th>Binary</th></tr></thead>
            <tbody>{res.values.map((v, i) => <tr key={i}><td className="mono">{res.area}:{res.offset + i}</td><td className="num">{v}</td><td className="num">{v > 32767 ? v - 65536 : v}</td><td className="num mono">0x{v.toString(16).padStart(res.area === 'CO' || res.area === 'DI' ? 1 : 4, '0')}</td><td className="mono small">{res.area === 'CO' || res.area === 'DI' ? (v ? 'ON' : 'OFF') : v.toString(2).padStart(16, '0')}</td></tr>)}</tbody></table>
        </>
      ) : null}
      {ws.can('devices.manage') ? <p className="dim small">Use Devices &amp; Channels to register a channel for these addresses.</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------- serial monitor (Web Serial, mockup 25)
type SerialLine = { dir: 'rx' | 'tx' | 'sys'; bytes?: Uint8Array; text: string; ts: number };
type QuickCmd = { id: string; name: string; data: string; hex: boolean };
const QUICK_KEY = 'ide.serial.quick';
const toHex = (bytes: Uint8Array) => Array.from(bytes).map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
const showText = (t: string) => t.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
const hexBytes = (t: string): Uint8Array | null => { const h = t.replace(/[^0-9a-f]/gi, ''); return h && !(h.length % 2) ? new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16))) : null; };
// Modbus RTU CRC-16 (poly 0xA001), appended low byte first: lets the frame builder produce valid RTU requests.
function crc16(bytes: Uint8Array): number { let crc = 0xffff; bytes.forEach((b) => { crc ^= b; for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1; }); return crc; }
function loadQuick(): QuickCmd[] {
  try {
    const q = JSON.parse(localStorage.getItem(QUICK_KEY) || '[]');
    if (!Array.isArray(q)) return [];
    return q.map((x: any) => (typeof x === 'string' ? { id: uid('q'), name: x, data: x, hex: false } : x && typeof x.data === 'string' ? { id: x.id || uid('q'), name: String(x.name || x.data), data: x.data, hex: !!x.hex } : null)).filter(Boolean) as QuickCmd[];
  } catch (e) { return []; }
}
// "TEMP:26.8C", "HUM=68.2%", "CO2: 412ppm" -> named readings for the data viewer.
const READING_RE = /([A-Za-z][A-Za-z0-9_ ]{0,23}?)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*([A-Za-z%°/]*)/g;

function SerialMonitor() {
  const ws = useWs();
  const [ports, setPorts] = useState<SerialPortInfo[] | null>(null);
  const [baud, setBaud] = useState('9600');
  const [dataBits, setDataBits] = useState('8');
  const [parity, setParity] = useState('none');
  const [stopBits, setStopBits] = useState('1');
  const [flow, setFlow] = useState('none');
  const [port, setPort] = useState<any>(null);
  const [info, setInfo] = useState<{ usbVendorId?: number; usbProductId?: number } | null>(null);
  const [lines, setLines] = useState<SerialLine[]>([]);
  const [hexView, setHexView] = useState(false);
  const [sendHex, setSendHex] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [showTs, setShowTs] = useState(true);
  const [cr, setCr] = useState(true);
  const [lf, setLf] = useState(true);
  const [stats, setStats] = useState({ rx: 0, tx: 0, rxFrames: 0, txFrames: 0, errors: 0, since: 0 });
  const [quick, setQuick] = useState<QuickCmd[]>(loadQuick);
  const [editQuick, setEditQuick] = useState<QuickCmd | 'new' | null>(null);
  const [readings, setReadings] = useState<Record<string, { value: number; unit: string; hist: number[]; ts: number }>>({});
  const [frame, setFrame] = useState<Uint8Array | null>(null);
  const [poll, setPoll] = useState(false);
  const [pollMs, setPollMs] = useState('2000');
  const [out, setOut] = useState('');
  const reader = useRef<any>(null);
  const term = useRef<HTMLDivElement>(null);
  const rxBuf = useRef('');
  const pollIdx = useRef(0);
  const canSend = ws.can('devices.command');
  const serial = (navigator as any).serial;
  useEffect(() => bridge.onSerialPorts((p) => setPorts(p)), []);
  useEffect(() => { if (autoScroll && term.current) term.current.scrollTop = term.current.scrollHeight; }, [lines, autoScroll, hexView]);
  useEffect(() => { localStorage.setItem(QUICK_KEY, JSON.stringify(quick)); }, [quick]);
  const add = (dir: 'rx' | 'tx' | 'sys', text: string, bytes?: Uint8Array) => setLines((l) => l.concat([{ dir, text, bytes, ts: Date.now() }]).slice(-2000));
  const parse = (chunk: string) => {
    rxBuf.current = (rxBuf.current + chunk).slice(-4096);
    const parts = rxBuf.current.split(/\r?\n/);
    rxBuf.current = parts.pop() || '';
    const found: { k: string; v: number; u: string }[] = [];
    parts.forEach((line) => { let m: RegExpExecArray | null; READING_RE.lastIndex = 0; while ((m = READING_RE.exec(line))) found.push({ k: m[1].trim().toUpperCase(), v: Number(m[2]), u: m[3] }); });
    if (found.length) setReadings((r) => { const n = { ...r }; found.forEach((f) => { const o = n[f.k]; n[f.k] = { value: f.v, unit: f.u || (o ? o.unit : ''), hist: (o ? o.hist : []).concat([f.v]).slice(-60), ts: Date.now() }; }); return n; });
  };
  const connect = async () => {
    if (!serial) { add('sys', 'Web Serial is not available'); return; }
    try {
      const p = await serial.requestPort();
      await p.open({ baudRate: Number(baud) || 9600, dataBits: Number(dataBits), parity, stopBits: Number(stopBits), flowControl: flow });
      setPort(p); setInfo(p.getInfo ? p.getInfo() : null); setStats({ rx: 0, tx: 0, rxFrames: 0, txFrames: 0, errors: 0, since: Date.now() }); rxBuf.current = '';
      add('sys', 'Opened at ' + baud + ' baud, ' + dataBits + '-' + parity.charAt(0).toUpperCase() + '-' + stopBits + (flow !== 'none' ? ', RTS/CTS' : ''));
      (async () => {
        while (p.readable) {
          const r = p.readable.getReader(); reader.current = r;
          try {
            for (;;) {
              const { value, done } = await r.read(); if (done) break;
              if (value) {
                const v = value as Uint8Array; const text = new TextDecoder().decode(v);
                setStats((s) => ({ ...s, rx: s.rx + v.length, rxFrames: s.rxFrames + 1 })); setFrame(v); add('rx', text, v); parse(text);
              }
            }
          } catch (e: any) { setStats((s) => ({ ...s, errors: s.errors + 1 })); add('sys', 'Read error: ' + e.message); if (!/break|framing|parity|overrun/i.test(e.message || '')) break; }
          finally { r.releaseLock(); }
        }
      })();
    } catch (e: any) { add('sys', e.name === 'NotFoundError' ? 'No port chosen' : e.message); }
  };
  const disconnect = async () => { setPoll(false); try { if (reader.current) await reader.current.cancel(); await port.close(); } catch (e) { /* already closed */ } setPort(null); add('sys', 'Closed'); };
  useEffect(() => () => { if (port) { try { if (reader.current) reader.current.cancel(); port.close(); } catch (e) { /* closing */ } } }, [port]);
  const send = async (data: string, asHex: boolean, label?: string) => {
    if (!port || !canSend || !data) return false;
    let bytes: Uint8Array;
    if (asHex) { const b = hexBytes(data); if (!b) { ws.toast('Hex needs pairs of digits', 'error'); return false; } bytes = b; }
    else bytes = new TextEncoder().encode(data + (cr ? '\r' : '') + (lf ? '\n' : ''));
    const w = port.writable.getWriter();
    try { await w.write(bytes); setStats((s) => ({ ...s, tx: s.tx + bytes.length, txFrames: s.txFrames + 1 })); add('tx', (label ? label + ': ' : '') + new TextDecoder().decode(bytes), bytes); return true; }
    catch (e: any) { setStats((s) => ({ ...s, errors: s.errors + 1 })); add('sys', 'Write error: ' + e.message); return false; }
    finally { w.releaseLock(); }
  };
  const sendRef = useRef(send); sendRef.current = send;
  // Auto polling: sends the quick commands in turn. Needs devices.command like any other send.
  useEffect(() => {
    if (!poll || !port || !canSend || !quick.length) return undefined;
    const t = setInterval(() => { const q = quick[pollIdx.current++ % quick.length]; if (q) sendRef.current(q.data, q.hex, q.name); }, Math.max(200, Number(pollMs) || 2000));
    return () => clearInterval(t);
  }, [poll, port, canSend, quick, pollMs]);
  const appendCrc = () => { const b = hexBytes(out); if (!b) { ws.toast('Enter hex bytes first', 'error'); return; } const c = crc16(b); setOut(toHex(b) + ' ' + toHex(new Uint8Array([c & 0xff, c >> 8]))); };
  const exportLog = () => {
    const txt = lines.map((l) => new Date(l.ts).toISOString() + ' ' + (l.dir === 'rx' ? '<' : l.dir === 'tx' ? '>' : '*') + ' ' + (l.bytes && hexView ? toHex(l.bytes) : l.text)).join('\r\n');
    bridge.saveFile({ defaultName: 'serial-log.txt', content: txt, filters: [{ name: 'Text', extensions: ['txt', 'log'] }] }).then((r) => { if (r.saved) ws.log('success', 'Serial', 'Log saved to ' + r.path); });
  };
  const secs = stats.since && port ? Math.max(1, (Date.now() - stats.since) / 1000) : 0;
  const locked = !!port;
  const sel = ports;
  const fmtLine = (l: SerialLine) => (l.bytes && hexView ? toHex(l.bytes) : showText(l.text));
  const readingKeys = Object.keys(readings).slice(0, 6);
  return (
    <div className="serial-studio">
      <div className="serial-top">
        <Panel title="Connection settings" icon="plug" actions={port ? <Badge status="completed">Connected</Badge> : <Badge status="disabled">Closed</Badge>}>
          <div className="prop-list">
            <PropRow label="Baud rate"><Select value={baud} onValue={setBaud} options={['1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200']} disabled={locked} /></PropRow>
            <PropRow label="Data bits"><Select value={dataBits} onValue={setDataBits} options={['7', '8']} disabled={locked} /></PropRow>
            <PropRow label="Parity"><Select value={parity} onValue={setParity} options={[{ value: 'none', label: 'None' }, { value: 'even', label: 'Even' }, { value: 'odd', label: 'Odd' }]} disabled={locked} /></PropRow>
            <PropRow label="Stop bits"><Select value={stopBits} onValue={setStopBits} options={['1', '2']} disabled={locked} /></PropRow>
            <PropRow label="Flow control"><Select value={flow} onValue={setFlow} options={[{ value: 'none', label: 'None' }, { value: 'hardware', label: 'RTS/CTS' }]} disabled={locked} /></PropRow>
          </div>
          {port ? <Btn kind="success" icon="x" onClick={disconnect}>Disconnect</Btn> : <Btn kind="primary" icon="link" onClick={connect}>Connect…</Btn>}
          {!canSend ? <div className="dim small mt"><Icon name="lock" size={12} /> Monitor only: sending needs devices.command</div> : null}
        </Panel>
        <Panel title={'Serial terminal' + (port ? ' (open)' : '')} icon="terminal" className="serial-term" actions={<>
          <label className="row gap-s small"><input type="checkbox" checked={showTs} onChange={(e) => setShowTs(e.target.checked)} /> Time</label>
          <label className="row gap-s small"><input type="checkbox" checked={hexView} onChange={(e) => setHexView(e.target.checked)} /> HEX</label>
          <label className="row gap-s small"><input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} /> Auto scroll</label>
          <button className="icon-btn" title="Save log" disabled={!lines.length} onClick={exportLog}><Icon name="download" size={14} /></button>
          <button className="icon-btn" title="Clear" onClick={() => { setLines([]); setFrame(null); }}><Icon name="trash" size={14} /></button>
        </>}>
          <div className="terminal" ref={term}>{lines.map((l, i) => <div key={i} className={'t-' + l.dir}><span className="dim">{showTs ? '[' + new Date(l.ts).toLocaleTimeString() + '.' + String(l.ts % 1000).padStart(3, '0') + '] ' : ''}{l.dir === 'rx' ? '<<' : l.dir === 'tx' ? '>>' : '••'}</span> {fmtLine(l)}</div>)}{!lines.length ? <div className="dim">Connect a COM port to see its data.</div> : null}</div>
          <div className="row gap">
            <span className="small dim">Send</span>
            <div className="seg"><button className={!sendHex ? 'on' : ''} onClick={() => setSendHex(false)}>ASCII</button><button className={sendHex ? 'on' : ''} onClick={() => setSendHex(true)}>HEX</button></div>
            <input className="grow mono" value={out} onChange={(e) => setOut(e.target.value)} disabled={!port || !canSend} placeholder={sendHex ? '01 03 00 00 00 02' : 'TEMP?'} onKeyDown={(e) => { if (e.key === 'Enter') send(out, sendHex).then((ok) => { if (ok) setOut(''); }); }} />
            {sendHex ? <Btn small icon="hash" disabled={!out} title="Append the Modbus RTU CRC-16" onClick={appendCrc}>CRC</Btn> : <>
              <label className="row gap-s small"><input type="checkbox" checked={cr} onChange={(e) => setCr(e.target.checked)} /> CR</label>
              <label className="row gap-s small"><input type="checkbox" checked={lf} onChange={(e) => setLf(e.target.checked)} /> LF</label></>}
            <Btn kind="primary" icon="send" disabled={!port || !canSend || !out} onClick={() => send(out, sendHex).then((ok) => { if (ok) setOut(''); })}>Send</Btn>
          </div>
        </Panel>
        <div className="side-panel props-panel">
          <div className="side-head"><b>Device information</b></div>
          <PropSection title="Port">
            <PropRow label="Status">{port ? <><span className="dot green" /> Connected</> : 'Not connected'}</PropRow>
            <PropRow label="Vendor ID">{info && info.usbVendorId !== undefined ? '0x' + info.usbVendorId.toString(16).toUpperCase().padStart(4, '0') : '-'}</PropRow>
            <PropRow label="Product ID">{info && info.usbProductId !== undefined ? '0x' + info.usbProductId.toString(16).toUpperCase().padStart(4, '0') : '-'}</PropRow>
            <PropRow label="Settings">{baud + ' ' + dataBits + parity.charAt(0).toUpperCase() + stopBits}</PropRow>
          </PropSection>
          <PropSection title="Statistics">
            <PropRow label="Tx (send)">{stats.tx} bytes · {stats.txFrames} frames</PropRow>
            <PropRow label="Rx (receive)">{stats.rx} bytes · {stats.rxFrames} chunks</PropRow>
            <PropRow label="Rate">{secs ? Math.round(stats.rx / secs) + ' B/s' : '-'}</PropRow>
            <PropRow label="Errors"><span className={stats.errors ? 'c-red' : ''}>{stats.errors}</span></PropRow>
          </PropSection>
          <PropSection title="Auto polling">
            <PropRow label="Enabled"><Toggle value={poll} onValue={setPoll} disabled={!port || !canSend || !quick.length} /></PropRow>
            <PropRow label="Interval (ms)"><Input type="number" value={pollMs} onValue={setPollMs} /></PropRow>
            <div className="dim small">{!canSend ? 'Needs devices.command.' : !quick.length ? 'Add quick commands to poll.' : 'Sends the ' + quick.length + ' quick command(s) in turn.'}</div>
          </PropSection>
        </div>
      </div>
      <div className="io-bottom">
        <Panel title="Real-time data viewer" icon="gauge">
          {readingKeys.length ? <div className="reading-cards">{readingKeys.map((k, i) => { const r = readings[k]; return <div key={k} className="reading"><small>{k}</small><b>{fmtValue(r.value)} <span className="dim small">{r.unit}</span></b><Sparkline values={r.hist} height={34} color={SERIES[i % 4]} /></div>; })}</div>
            : <div className="dim small pad-s">Readings like TEMP:26.8C, HUM=68.2% or CO2: 412ppm in received text lines are shown here.</div>}
        </Panel>
        <Panel title="Data frame analyzer" icon="hash" actions={<span className="dim small">{frame ? frame.length + ' byte(s), last chunk' : ''}</span>}>
          {frame ? <table className="grid-table compact mono"><thead><tr><th>Byte</th><th>HEX</th><th>DEC</th><th>BIN</th><th>ASCII</th></tr></thead>
            <tbody>{Array.from(frame.slice(0, 64)).map((b, i) => <tr key={i}><td>{i}</td><td>{b.toString(16).padStart(2, '0').toUpperCase()}</td><td>{b}</td><td className="dim">{b.toString(2).padStart(8, '0')}</td><td>{b >= 32 && b < 127 ? String.fromCharCode(b) : '·'}</td></tr>)}</tbody></table>
            : <div className="dim small pad-s">The bytes of the last received chunk are broken down here.</div>}
          {frame && frame.length > 2 ? <div className="dim small">CRC-16 of bytes 0..{frame.length - 3}: {(() => { const c = crc16(frame.slice(0, frame.length - 2)); const okCrc = frame[frame.length - 2] === (c & 0xff) && frame[frame.length - 1] === c >> 8; return toHex(new Uint8Array([c & 0xff, c >> 8])) + (okCrc ? ' (matches: valid Modbus RTU frame)' : ' (does not match the last two bytes)'); })()}</div> : null}
        </Panel>
        <Panel title="Quick commands" icon="zap" actions={<Btn small kind="success" icon="plus" onClick={() => setEditQuick('new')}>Add</Btn>}>
          {quick.map((q) => (
            <div key={q.id} className="quick-row">
              <button className="icon-btn" title={canSend ? 'Send' : 'Needs devices.command'} disabled={!port || !canSend} onClick={() => send(q.data, q.hex, q.name)}><Icon name="play" size={13} className="c-green" /></button>
              <div className="grow"><b>{q.name}</b><div className="mono small dim">{q.hex ? q.data : showText(q.data)}{q.hex ? ' (hex)' : ''}</div></div>
              <button className="icon-btn" title="Edit" onClick={() => setEditQuick(q)}><Icon name="edit" size={13} /></button>
              <button className="icon-btn" title="Delete" onClick={() => setQuick(quick.filter((x) => x.id !== q.id))}><Icon name="trash" size={13} className="c-red" /></button>
            </div>
          ))}
          {!quick.length ? <div className="dim small pad-s">Save frequently sent commands, e.g. "Read temperature" = 01 03 00 00 00 02 C4 0B.</div> : null}
        </Panel>
      </div>
      {editQuick ? <PromptDialog title={editQuick === 'new' ? 'New quick command' : 'Edit quick command'} submitLabel="Save"
        fields={[{ name: 'name', label: 'Name', value: editQuick === 'new' ? '' : editQuick.name }, { name: 'data', label: 'Data', value: editQuick === 'new' ? out : editQuick.data, hint: 'Text (CR/LF added as set) or hex bytes' }, { name: 'format', label: 'Format', value: editQuick === 'new' ? (sendHex ? 'hex' : 'ascii') : editQuick.hex ? 'hex' : 'ascii', options: [{ value: 'ascii', label: 'ASCII' }, { value: 'hex', label: 'HEX' }] }]}
        onClose={() => setEditQuick(null)}
        onSubmit={(v) => {
          if (!v.name.trim() || !v.data.trim()) throw new Error('Name and data are required');
          if (v.format === 'hex' && !hexBytes(v.data)) throw new Error('Hex data needs pairs of hex digits');
          const q: QuickCmd = { id: editQuick === 'new' ? uid('q') : editQuick.id, name: v.name.trim().slice(0, 60), data: v.data, hex: v.format === 'hex' };
          setQuick(editQuick === 'new' ? quick.concat([q]).slice(-30) : quick.map((x) => (x.id === q.id ? q : x))); setEditQuick(null);
        }} /> : null}
      {sel ? <Modal title="Choose a serial port" icon="terminal" onClose={() => { bridge.pickSerial(''); setPorts(null); }}>
        {sel.length ? sel.map((p) => <div key={p.portId} className="list-item" onClick={() => { bridge.pickSerial(p.portId); setPorts(null); }}><Icon name="terminal" size={14} /><b>{p.portName}</b><span className="dim small">{p.displayName}{p.vendorId ? ' · VID ' + p.vendorId + ' PID ' + p.productId : ''}</span></div>) : <Empty>No serial ports found</Empty>}
      </Modal> : null}
    </div>
  );
}

// ---------------------------------------------------------------- camera (mockup 24)
// Plant detection is colour based, not an AI model: it finds connected regions of green pixels in a 96x72 copy of the
// frame and reports each region's box and how densely green it is. Good enough for counting plants on a bench or tray.
type Region = { x: number; y: number; w: number; h: number; area: number; density: number };
const DW = 96; const DH = 72;
function greenRegions(d: Uint8ClampedArray, minAreaPct: number): { regions: Region[]; coverage: number } {
  const mask = new Uint8Array(DW * DH); let green = 0;
  for (let i = 0; i < DW * DH; i++) { const r = d[i * 4]; const g = d[i * 4 + 1]; const b = d[i * 4 + 2]; if (g > 60 && g > r * 1.12 && g > b * 1.12) { mask[i] = 1; green++; } }
  const seen = new Uint8Array(DW * DH); const regions: Region[] = []; const minArea = (minAreaPct / 100) * DW * DH; const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    let x0 = DW; let y0 = DH; let x1 = 0; let y1 = 0; let n = 0; stack.push(s); seen[s] = 1;
    while (stack.length) {
      const p = stack.pop()!; const px = p % DW; const py = (p - px) / DW; n++;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      const nb = [px > 0 ? p - 1 : -1, px < DW - 1 ? p + 1 : -1, py > 0 ? p - DW : -1, py < DH - 1 ? p + DW : -1];
      for (const q of nb) if (q >= 0 && mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    if (n >= minArea) { const w = x1 - x0 + 1; const h = y1 - y0 + 1; regions.push({ x: x0 / DW, y: y0 / DH, w: w / DW, h: h / DH, area: n / (DW * DH), density: n / (w * h) }); }
  }
  regions.sort((a, b) => b.area - a.area);
  return { regions: regions.slice(0, 12), coverage: green / (DW * DH) };
}
const RESOLUTIONS = [{ value: '', label: 'Camera default' }, { value: '640x480', label: '640 × 480' }, { value: '1280x720', label: '1280 × 720 (HD)' }, { value: '1920x1080', label: '1920 × 1080 (FHD)' }];
function blobBase64(b: Blob): Promise<string> { return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(r.error); r.readAsDataURL(b); }); }

function Camera() {
  const ws = useWs();
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [camId, setCamId] = useState('');
  const [res, setRes] = useState('');
  const [fps, setFps] = useState('30');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [settings, setSettings] = useState<MediaTrackSettings | null>(null);
  const [paused, setPaused] = useState(false);
  const [vf, setVf] = useState({ brightness: 100, contrast: 100, saturation: 100 });
  const [motion, setMotion] = useState(false);
  const [level, setLevel] = useState(0);
  const [threshold, setThreshold] = useState('8');
  const [eventCode, setEventCode] = useState('');
  const [hits, setHits] = useState<{ ts: number; level: number }[]>([]);
  const [detect, setDetect] = useState(true);
  const [minArea, setMinArea] = useState('1.5');
  const [regions, setRegions] = useState<Region[]>([]);
  const [analysis, setAnalysis] = useState<{ count: Pt[]; coverage: Pt[] }>({ count: [], coverage: [] });
  const [overlayIds, setOverlayIds] = useState<number[]>([]);
  const [shots, setShots] = useState<{ ts: number; url: string }[]>([]);
  const [rec, setRec] = useState<{ r: MediaRecorder; started: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const last = useRef<Uint8ClampedArray | null>(null);
  const lastHit = useRef(0);
  const chunks = useRef<Blob[]>([]);
  const live = useLiveChannels();
  const sensors = live.channels.filter((c) => c.dataType !== 'bool' && c.direction === 'in');
  useEffect(() => { navigator.mediaDevices.enumerateDevices().then((d) => setCams(d.filter((x) => x.kind === 'videoinput'))).catch(() => undefined); }, [stream]);
  useEffect(() => { if (!overlayIds.length && sensors.length) setOverlayIds(sensors.slice(0, 3).map((c) => c.id)); }, [sensors.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!stream) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [stream]);
  const filter = 'brightness(' + vf.brightness + '%) contrast(' + vf.contrast + '%) saturate(' + vf.saturation + '%)';
  const camLabel = (() => { const c = cams.find((x) => x.deviceId === camId) || (stream ? cams.find((x) => x.label === stream.getVideoTracks()[0].label) : undefined); return c && c.label ? c.label : stream ? stream.getVideoTracks()[0].label || 'Camera' : 'Camera'; })();
  const start = async () => {
    try {
      const v: MediaTrackConstraints = {};
      if (camId) v.deviceId = { exact: camId };
      if (res) { const [w, h] = res.split('x').map(Number); v.width = { ideal: w }; v.height = { ideal: h }; }
      if (fps) v.frameRate = { ideal: Number(fps) };
      const s = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
      setStream(s); setSettings(s.getVideoTracks()[0].getSettings()); setPaused(false);
      if (video.current) { video.current.srcObject = s; await video.current.play(); }
      ws.log('info', 'Camera', 'Started ' + (s.getVideoTracks()[0].label || 'camera'));
    } catch (e: any) { ws.toast('Camera: ' + e.message, 'error'); }
  };
  const stop = () => { if (rec) rec.r.stop(); if (stream) stream.getTracks().forEach((t) => t.stop()); setStream(null); setSettings(null); last.current = null; setRegions([]); };
  useEffect(() => () => { if (stream) stream.getTracks().forEach((t) => t.stop()); }, [stream]);
  // Frame analysis: motion (difference to the previous frame) and green regions, about twice a second.
  useEffect(() => {
    if (!stream || paused || (!motion && !detect)) { if (!detect) setRegions([]); return undefined; }
    const t = setInterval(() => {
      const v = video.current; const c = canvas.current; if (!v || !c || !v.videoWidth) return;
      c.width = DW; c.height = DH; const g = c.getContext('2d')!; g.drawImage(v, 0, 0, DW, DH);
      const d = g.getImageData(0, 0, DW, DH).data;
      if (detect) {
        const r = greenRegions(d, Number(minArea) || 1.5); setRegions(r.regions);
        const ts = Date.now(); setAnalysis((a) => ({ count: a.count.concat([{ t: ts, v: r.regions.length }]).slice(-120), coverage: a.coverage.concat([{ t: ts, v: Math.round(r.coverage * 1000) / 10 }]).slice(-120) }));
      }
      if (motion && last.current) {
        let changed = 0;
        for (let i = 0; i < d.length; i += 4) { const a = (d[i] + d[i + 1] + d[i + 2]) / 3; const b = (last.current[i] + last.current[i + 1] + last.current[i + 2]) / 3; if (Math.abs(a - b) > 30) changed++; }
        const pct = (changed / (DW * DH)) * 100; setLevel(pct);
        if (pct >= (Number(threshold) || 8) && Date.now() - lastHit.current > 5000) {
          lastHit.current = Date.now();
          setHits((h) => [{ ts: Date.now(), level: pct }].concat(h).slice(0, 50));
          ws.log('warn', 'Camera', 'Motion detected (' + pct.toFixed(1) + '% of the image changed)');
          if (eventCode) post('/events/publish', { code: eventCode, payload: { source: 'ide-camera', level: Number(pct.toFixed(2)), at: new Date().toISOString() } }).catch((e) => ws.log('error', 'Camera', 'Event ' + eventCode + ': ' + errorText(e)));
        }
      }
      last.current = new Uint8ClampedArray(d);
    }, 500);
    return () => clearInterval(t);
  }, [stream, paused, motion, detect, threshold, eventCode, minArea]); // eslint-disable-line react-hooks/exhaustive-deps
  const grab = (): string | null => {
    const v = video.current; if (!v || !v.videoWidth) return null;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const g = c.getContext('2d')!; g.filter = filter; g.drawImage(v, 0, 0);
    return c.toDataURL('image/png');
  };
  const snapshot = () => { const url = grab(); if (!url) return; setShots((s) => [{ ts: Date.now(), url }].concat(s).slice(0, 8)); ws.log('info', 'Camera', 'Snapshot taken (in the gallery; click it to save)'); };
  const saveShot = async (s: { ts: number; url: string }) => {
    const r = await bridge.saveFile({ defaultName: 'snapshot-' + new Date(s.ts).toISOString().replace(/[:.]/g, '-') + '.png', content: s.url.split(',')[1], base64: true, filters: [{ name: 'PNG image', extensions: ['png'] }] });
    if (r.saved) ws.log('success', 'Camera', 'Snapshot saved to ' + r.path);
  };
  const toggleRecord = () => {
    if (rec) { rec.r.stop(); return; }
    if (!stream || typeof MediaRecorder === 'undefined') return;
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks.current = [];
    r.ondataavailable = (e) => { if (e.data && e.data.size) chunks.current.push(e.data); };
    r.onstop = async () => {
      setRec(null);
      const blob = new Blob(chunks.current, { type: 'video/webm' }); chunks.current = [];
      if (!blob.size) return;
      const saved = await bridge.saveFile({ defaultName: 'recording-' + new Date().toISOString().replace(/[:.]/g, '-') + '.webm', content: await blobBase64(blob), base64: true, filters: [{ name: 'WebM video', extensions: ['webm'] }] });
      ws.log(saved.saved ? 'success' : 'info', 'Camera', saved.saved ? 'Recording saved to ' + saved.path + ' (' + Math.round(blob.size / 1024) + ' KB)' : 'Recording discarded');
    };
    r.start(1000); setRec({ r, started: Date.now() }); ws.log('info', 'Camera', 'Recording started');
  };
  const togglePause = () => { const v = video.current; if (!v) return; if (paused) { v.play(); setPaused(false); } else { v.pause(); setPaused(true); } };
  const fullscreen = () => { if (box.current) box.current.requestFullscreen().catch(() => undefined); };
  const recSecs = rec ? Math.floor((now - rec.started) / 1000) : 0;
  const latest = (pts: Pt[]) => (pts.length ? pts[pts.length - 1].v : null);
  return (
    <div className="camera-studio">
      <div className="camera-main">
        <div className="row gap wrap">
          <Select value={camId} onValue={setCamId} placeholder="Default camera" options={cams.map((c, i) => ({ value: c.deviceId, label: c.label || 'Camera ' + (i + 1) }))} disabled={!!stream} />
          {stream ? <Btn icon="x" onClick={stop}>Disconnect</Btn> : <Btn kind="primary" icon="video" onClick={start}>Connect</Btn>}
          <Btn icon="snapshot" disabled={!stream} onClick={snapshot}>Snapshot</Btn>
          <Btn icon="record" kind={rec ? 'danger' : undefined} disabled={!stream} onClick={toggleRecord}>{rec ? 'Stop recording ' + Math.floor(recSecs / 60) + ':' + String(recSecs % 60).padStart(2, '0') : 'Record'}</Btn>
          <label className="row gap-s small"><input type="checkbox" checked={detect} onChange={(e) => setDetect(e.target.checked)} /> Plant detection</label>
          <label className="row gap-s small"><input type="checkbox" checked={motion} onChange={(e) => setMotion(e.target.checked)} /> Motion</label>
        </div>
        <div className="video-box" ref={box}>
          <div className="video-wrap">
            <video ref={video} muted playsInline style={{ filter }} />
            {stream && detect ? regions.map((r, i) => <div key={i} className="det-box" style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }}><span>Plant {r.density.toFixed(2)}</span></div>) : null}
          </div>
          {!stream ? <div className="dim cam-off"><Icon name="camera" size={28} /><div>Camera off. Choose a camera and press Connect.</div></div> : <>
            <div className="cam-tag"><span className="dot green" /> {camLabel}</div>
            <div className={'cam-live' + (rec ? ' rec' : '')}>{rec ? '● REC' : paused ? 'PAUSED' : 'LIVE'}</div>
            <div className="cam-clock">{new Date(now).toLocaleString()}</div>
            {overlayIds.length ? <div className="cam-sensors">{overlayIds.map((id) => { const c = live.channels.find((x) => x.id === id); return c ? <div key={id}><span>{c.name}:</span><b>{c.value === null ? '-' : fmtValue(c.value)}</b><small>{c.unit || ''}</small></div> : null; })}</div> : null}
            {motion ? <div className="motion-meter"><div style={{ width: Math.min(100, level * 4) + '%' }} /></div> : null}
            <div className="cam-controls">
              <button className="icon-btn" title={paused ? 'Resume' : 'Pause'} onClick={togglePause}><Icon name={paused ? 'play' : 'pause'} size={16} /></button>
              <button className="icon-btn" title="Snapshot" onClick={snapshot}><Icon name="snapshot" size={16} /></button>
              <button className={'icon-btn' + (rec ? ' c-red' : '')} title={rec ? 'Stop recording' : 'Record'} onClick={toggleRecord}><Icon name="record" size={16} /></button>
              <span className="grow" />
              <button className="icon-btn" title="Full screen" onClick={fullscreen}><Icon name="fullscreen" size={16} /></button>
            </div>
          </>}
        </div>
        <canvas ref={canvas} style={{ display: 'none' }} />
        <div className="io-bottom">
          <Panel title="Detected objects (colour based)" icon="target">
            <table className="grid-table compact"><thead><tr><th>#</th><th>Type</th><th className="num">Confidence</th><th className="num">Area</th></tr></thead>
              <tbody>{regions.map((r, i) => <tr key={i}><td>{i + 1}</td><td><Icon name="leaf" size={13} className="c-green" /> Plant</td><td className="num">{r.density.toFixed(2)}</td><td className="num">{(r.area * 100).toFixed(1)}%</td></tr>)}</tbody></table>
            {!regions.length ? <div className="dim small pad-s">{stream ? (detect ? 'No green regions above the minimum area.' : 'Plant detection is off.') : 'Start the camera.'}</div> : null}
          </Panel>
          <Panel title="Real-time analysis" icon="chart">
            <div className="row gap small"><span><span className="dot green" /> Plants <b>{latest(analysis.count) ?? '-'}</b></span><span><span className="dot blue" /> Green coverage <b>{latest(analysis.coverage) === null ? '-' : latest(analysis.coverage) + '%'}</b></span><span><span className="dot yellow" /> Motion <b>{level.toFixed(1)}%</b></span></div>
            <TrendChart height={150} series={[{ label: 'Plants', points: analysis.count, color: '#22d36b' }, { label: 'Green %', points: analysis.coverage, color: '#3fa9ff' }]} />
          </Panel>
          <Panel title="Snapshots" icon="image" actions={shots.length ? <button className="icon-btn" title="Clear the gallery" onClick={() => setShots([])}><Icon name="trash" size={13} className="c-red" /></button> : null}>
            <div className="shot-grid">{shots.map((s) => <figure key={s.ts} title="Save as PNG" onClick={() => saveShot(s)}><img src={s.url} alt="" /><figcaption>{new Date(s.ts).toLocaleTimeString()}</figcaption></figure>)}</div>
            {!shots.length ? <div className="dim small pad-s">Snapshots appear here; click one to save it.</div> : null}
          </Panel>
        </div>
      </div>
      <div className="side-panel props-panel">
        <div className="side-head"><b>Camera properties</b></div>
        <PropSection title="Device information">
          <PropRow label="Device">{camLabel}</PropRow>
          <PropRow label="Resolution">{settings && settings.width ? settings.width + ' × ' + settings.height : '-'}</PropRow>
          <PropRow label="Frame rate">{settings && settings.frameRate ? Math.round(settings.frameRate) + ' fps' : '-'}</PropRow>
          <PropRow label="Status">{stream ? <><span className="dot green" /> Connected</> : 'Off'}</PropRow>
        </PropSection>
        <PropSection title="Video settings">
          <PropRow label="Resolution"><Select value={res} onValue={setRes} options={RESOLUTIONS} disabled={!!stream} /></PropRow>
          <PropRow label="Frame rate"><Select value={fps} onValue={setFps} options={['15', '25', '30']} disabled={!!stream} /></PropRow>
          {(['brightness', 'contrast', 'saturation'] as const).map((k) => <PropRow key={k} label={k.charAt(0).toUpperCase() + k.slice(1)}><div className="row gap-s"><input type="range" min={20} max={200} value={vf[k]} onChange={(e) => setVf({ ...vf, [k]: Number(e.target.value) })} /><span className="small">{vf[k]}</span></div></PropRow>)}
          <Btn small icon="restart" onClick={() => setVf({ brightness: 100, contrast: 100, saturation: 100 })}>Reset</Btn>
        </PropSection>
        <PropSection title="Plant detection">
          <PropRow label="Enabled"><Toggle value={detect} onValue={setDetect} /></PropRow>
          <PropRow label="Min. area (%)"><Input type="number" value={minArea} onValue={setMinArea} /></PropRow>
          <div className="dim small">Colour based (green regions), not an AI model. Confidence is how densely green the box is.</div>
        </PropSection>
        <PropSection title="Event & alarm">
          <PropRow label="Motion"><Toggle value={motion} onValue={setMotion} /></PropRow>
          <PropRow label="Threshold (%)"><Input type="number" value={threshold} onValue={setThreshold} /></PropRow>
          <Field label="Publish event (optional)" hint={ws.can('events.publish') ? 'Event code published on motion, max once per 5 s' : 'Needs events.publish'}><Input value={eventCode} onValue={setEventCode} placeholder="camera.motion" disabled={!ws.can('events.publish')} /></Field>
          <div className="log-list short">{hits.map((h) => <div key={h.ts} className="log-line"><span className="dim">{new Date(h.ts).toLocaleTimeString()}</span> motion {h.level.toFixed(1)}%</div>)}</div>
        </PropSection>
        <PropSection title="Sensor overlay" count={overlayIds.length}>
          {sensors.length ? sensors.slice(0, 30).map((c) => <label key={c.id} className="row gap-s small"><input type="checkbox" checked={overlayIds.indexOf(c.id) >= 0} onChange={(e) => setOverlayIds(e.target.checked ? overlayIds.concat([c.id]).slice(-4) : overlayIds.filter((x) => x !== c.id))} /> {c.deviceCode}/{c.code} <span className="dim">{c.name}</span></label>)
            : <div className="dim small">Register analog input channels to show their live values on the video.</div>}
        </PropSection>
      </div>
    </div>
  );
}

function Protocols() {
  const { data, error } = useLoad(() => get<any>('/cps/protocols'), []);
  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="pad scroll">
      <table className="grid-table"><thead><tr><th>Protocol</th><th>Family</th><th>Status</th><th className="num">Devices</th><th>Description</th></tr></thead>
        <tbody>{data.items.map((p: any) => <tr key={p.code}><td><b>{p.name}</b> <span className="dim mono small">{p.code}</span></td><td>{p.family}</td><td><Badge status={p.available ? 'completed' : 'disabled'}>{p.available ? 'available' : 'not installed'}</Badge></td><td className="num">{p.devices}</td><td className="dim">{p.description}</td></tr>)}</tbody></table>
      <p className="dim small">The IDE also offers a read-only Modbus probe, a serial monitor (Web Serial) and USB/IP cameras.</p>
    </div>
  );
}

// ---------------------------------------------------------------- I/O configuration designer
interface Point { id: string; code: string; name: string; direction: string; dataType: string; address: string; scale: number; offset: number; unit: string; lowLimit: string; highLimit: string; minValue: string; maxValue: string }

export function IoConfigEditor({ res, content, setContent, readOnly, register, active }: DesignerProps) {
  const ws = useWs();
  const devices = useLoad(() => (ws.can('devices.view') ? get<{ items: Device[] }>('/devices') : Promise.resolve({ items: [] as Device[] })), []);
  const points: Point[] = content.points || [];
  const dev = devices.data ? devices.data.items.find((d) => d.code === content.device) : undefined;
  const [existing, setExisting] = useState<Channel[]>([]);
  const [busy, setBusy] = useState(false);
  const meta = useLoad(() => (ws.can('devices.view') ? get<any>('/cps/protocols') : Promise.resolve({ dataTypes: ['float', 'int16', 'uint16', 'int32', 'uint32', 'bool'] })), []);
  const loadExisting = () => { if (dev) get<{ items: Channel[] }>('/channels?deviceId=' + dev.id).then((r) => setExisting(r.items)).catch(() => setExisting([])); else setExisting([]); };
  useEffect(loadExisting, [dev && dev.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setPoints = (p: Point[]) => setContent(Object.assign({}, content, { points: p }));
  const patch = (i: number, p: Partial<Point>) => setPoints(points.map((x, j) => (j === i ? Object.assign({}, x, p) : x)));
  const problems = useMemo(() => {
    const out: string[] = []; const seen = new Set<string>();
    points.forEach((p, i) => {
      const w = 'Point #' + (i + 1) + (p.code ? ' ' + p.code : '');
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(p.code)) out.push(w + ': code may contain letters, digits, _ . -');
      if (seen.has(p.code)) out.push(w + ': duplicate code'); seen.add(p.code);
      if (!p.name) out.push(w + ': name is required');
      if (dev && dev.protocol === 'modbus-tcp' && !ADDR_RE.test(p.address)) out.push(w + ': address must be HR:n, IR:n, CO:n or DI:n');
      if (p.direction !== 'in' && (p.minValue === '' || p.maxValue === '')) out.push(w + ': outputs need a command minimum and maximum');
      if (p.minValue !== '' && p.maxValue !== '' && Number(p.minValue) > Number(p.maxValue)) out.push(w + ': minimum exceeds maximum');
    });
    if (!content.device) out.push('Choose the device these points belong to');
    return out;
  }, [points, dev, content.device]);
  const apply = async () => {
    if (!dev) return;
    if (problems.length) { problems.forEach((p) => ws.log('error', res.code, p)); ws.toast('Fix the problems first', 'error'); return; }
    if (!window.confirm('Create or update ' + points.length + ' channel(s) on ' + dev.code + '? Channels not in this configuration are left unchanged.')) return;
    setBusy(true); let ok = 0; let bad = 0;
    for (const p of points) {
      const body: any = { code: p.code, name: p.name, direction: p.direction, dataType: p.dataType, address: p.address, scale: Number(p.scale) || 1, offset: Number(p.offset) || 0, unit: p.unit || null };
      ['lowLimit', 'highLimit', 'minValue', 'maxValue'].forEach((k) => { body[k] = (p as any)[k] === '' ? null : Number((p as any)[k]); });
      const ex = existing.find((c) => c.code === p.code);
      try { if (ex) await put('/channels/' + ex.id, body); else await post('/devices/' + dev.id + '/channels', body); ok++; ws.log('info', res.code, (ex ? 'Updated ' : 'Created ') + dev.code + '/' + p.code); }
      catch (e: any) { bad++; ws.log('error', res.code, p.code + ': ' + errorText(e)); }
    }
    setBusy(false); loadExisting(); ws.refresh();
    ws.toast(ok + ' channel(s) applied' + (bad ? ', ' + bad + ' failed (see Output)' : ''), bad ? 'error' : 'success');
  };
  const importFromDevice = () => {
    if (!existing.length) { ws.toast('The device has no channels'); return; }
    const have = new Set(points.map((p) => p.code));
    const add = existing.filter((c) => !have.has(c.code)).map((c) => ({ id: uid('p'), code: c.code, name: c.name, direction: c.direction, dataType: c.dataType, address: c.address || '', scale: c.scale, offset: c.offset, unit: c.unit || '', lowLimit: c.lowLimit === null ? '' : String(c.lowLimit), highLimit: c.highLimit === null ? '' : String(c.highLimit), minValue: c.minValue === null ? '' : String(c.minValue), maxValue: c.maxValue === null ? '' : String(c.maxValue) }));
    setPoints(points.concat(add)); ws.toast(add.length + ' point(s) imported');
  };
  const nextAddr = () => { const last = points[points.length - 1]; if (!last) return 'HR:0'; const m = /^(\w+):(\d+)$/.exec(last.address); return m ? m[1] + ':' + (Number(m[2]) + (/32|float/.test(last.dataType) ? 2 : 1)) : ''; };
  useEffect(() => { register({ validate: () => { if (problems.length) problems.forEach((p) => ws.log('error', res.code, p)); else ws.log('success', res.code, 'I/O configuration is valid (' + points.length + ' points)'); }, deploy: apply }); });
  useEffect(() => { if (active) ws.setStatus({ Points: String(points.length), Device: content.device || '(none)' }); }, [active, points.length, content.device]); // eslint-disable-line react-hooks/exhaustive-deps
  const dataTypes: string[] = meta.data ? meta.data.dataTypes : ['float'];
  return (
    <div className="pad scroll">
      <div className="row gap wrap">
        <Field label="Device"><Select value={content.device || ''} onValue={(v) => setContent(Object.assign({}, content, { device: v }))} placeholder="(choose)" disabled={readOnly} options={(devices.data ? devices.data.items : []).map((d) => ({ value: d.code, label: d.code + ' · ' + d.name + ' (' + d.protocol + ')' }))} /></Field>
        {dev ? <Badge status={dev.status}>{dev.status}</Badge> : null}
        <span className="grow" />
        <Btn small icon="plus" disabled={readOnly} onClick={() => setPoints(points.concat([{ id: uid('p'), code: 'P' + (points.length + 1), name: 'Point ' + (points.length + 1), direction: 'in', dataType: 'uint16', address: nextAddr(), scale: 1, offset: 0, unit: '', lowLimit: '', highLimit: '', minValue: '', maxValue: '' }]))}>Point</Btn>
        <Btn small icon="download" disabled={readOnly || !dev} onClick={importFromDevice}>From device</Btn>
        <Btn small kind="primary" icon="upload" busy={busy} disabled={!dev || !ws.can('devices.manage') || !points.length} title={ws.can('devices.manage') ? 'Create / update the channels on the device' : 'Needs devices.manage'} onClick={apply}>Apply to device</Btn>
      </div>
      {problems.length ? <div className="problems">{problems.slice(0, 8).map((p) => <div key={p} className="problem"><Icon name="alert" size={13} />{p}</div>)}</div> : null}
      <table className="grid-table edit">
        <thead><tr><th>Code</th><th>Name</th><th>Dir</th><th>Type</th><th>Address</th><th>Scale</th><th>Offset</th><th>Unit</th><th>Alarm low</th><th>Alarm high</th><th>Cmd min</th><th>Cmd max</th><th>On device</th><th /></tr></thead>
        <tbody>{points.map((p, i) => {
          const ex = existing.find((c) => c.code === p.code);
          const cell = (k: keyof Point, w?: number, type?: string) => <td><input style={{ width: w || 80 }} type={type} className={k === 'address' || k === 'code' ? 'mono' : ''} value={String(p[k])} disabled={readOnly} onChange={(e) => patch(i, { [k]: e.target.value } as any)} /></td>;
          return (
            <tr key={p.id}>
              {cell('code', 90)}{cell('name', 140)}
              <td><select value={p.direction} disabled={readOnly} onChange={(e) => patch(i, { direction: e.target.value })}><option>in</option><option>out</option><option>inout</option></select></td>
              <td><select value={p.dataType} disabled={readOnly} onChange={(e) => patch(i, { dataType: e.target.value })}>{dataTypes.map((t) => <option key={t}>{t}</option>)}</select></td>
              {cell('address', 80)}{cell('scale', 60, 'number')}{cell('offset', 60, 'number')}{cell('unit', 50)}{cell('lowLimit', 70, 'number')}{cell('highLimit', 70, 'number')}{cell('minValue', 70, 'number')}{cell('maxValue', 70, 'number')}
              <td>{ex ? <Badge status="completed">{ex.value === null ? 'yes' : fmtValue(ex.value)}</Badge> : <Badge status="pending">new</Badge>}</td>
              <td>{!readOnly ? <button className="icon-btn" onClick={() => setPoints(points.filter((_, j) => j !== i))}><Icon name="x" size={13} /></button> : null}</td>
            </tr>
          );
        })}</tbody>
      </table>
      {!points.length ? <Empty icon="chip">Map device addresses to named points, then apply them as channels.</Empty> : null}
    </div>
  );
}

// Serial line endings as choices; the driver reads the escapes \r and \n.
const ENDINGS = [{ value: '\r\n', label: 'new line (CR LF)' }, { value: '\n', label: 'new line (LF)' }, { value: '\r', label: 'carriage return (CR)' }, { value: '', label: 'nothing' }];
function splitEnding(v: string): [string, string] { for (const e of ['\r\n', '\n', '\r']) if (v.endsWith(e)) return [v.slice(0, -e.length), e]; return [v, '']; }

function SerialPoll({ value, onValue }: { value: string; onValue(v: string): void }) {
  const [text, end] = splitEnding(value);
  const [ending, setEnding] = useState(value ? end : '\r\n');
  return (
    <span className="row gap">
      <Input value={text} placeholder="(nothing)" onValue={(t) => onValue(t ? t + ending : '')} />
      <Select value={ending} onValue={(e) => { setEnding(e); if (text) onValue(text + e); }} options={ENDINGS} />
    </span>
  );
}

const SEPARATORS = [{ value: '=', label: 'address=value' }, { value: ':', label: 'address:value' }, { value: ',', label: 'address,value' }, { value: ' ', label: 'address value' }];
function SerialWrite({ value, onValue }: { value: string; onValue(v: string): void }) {
  const expert = useExpert();
  const m = /^\{address\}(.*)\{value\}((?:\r)?(?:\n)?)$/.exec(value || '{address}={value}\r\n');
  if (!m || SEPARATORS.every((x) => x.value !== m[1])) {
    return expert ? <Input className="mono" value={value} onValue={onValue} /> : <span className="row gap"><span className="mono dim">{value}</span><Btn small onClick={() => onValue('')}>Use the standard format</Btn></span>;
  }
  const put = (sep: string, end: string) => { const v = '{address}' + sep + '{value}' + end; onValue(v === '{address}={value}\r\n' ? '' : v); };
  return (
    <span className="row gap">
      <Select value={m[1]} onValue={(x) => put(x, m[2])} options={SEPARATORS} />
      <Select value={m[2]} onValue={(x) => put(m[1], x)} options={ENDINGS} />
    </span>
  );
}
