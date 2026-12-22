// Channel addresses chosen instead of typed: the parts each driver needs (Modbus register kind and number; S7 area,
// data block, size, byte and bit; MQTT topic and JSON key; HTTP path and JSON key; camera measurement), written as the
// address text the drivers read (server/src/cps/adapters). Other protocols take a name; expert mode shows the text.
import { useEffect } from 'react';
import { useExpert } from './expert';

type Parts = Record<string, string>;
const MODBUS = /^(HR|IR|CO|DI):(\d{1,5})$/i;
const S7DB = /^DB(\d{1,5})\.DB([XBWD])(\d{1,6})(?:\.([0-7]))?$/i;
const S7 = /^([IQM])([BWD]?)(\d{1,6})(?:\.([0-7]))?$/i;

export function parseAddress(protocol: string, a: string): Parts | null {
  const s = (a || '').trim();
  if (protocol === 'modbus-tcp' || protocol === 'modbus-rtu') { if (!s) return { area: 'HR', n: '0' }; const m = MODBUS.exec(s); return m ? { area: m[1].toUpperCase(), n: m[2] } : null; }
  if (protocol === 'plc-s7') {
    if (!s) return { area: 'DB', db: '1', size: 'D', byte: '0', bit: '0' };
    let m = S7DB.exec(s); if (m) return { area: 'DB', db: m[1], size: m[2].toUpperCase(), byte: m[3], bit: m[4] || '0' };
    m = S7.exec(s); return m ? { area: m[1].toUpperCase(), db: '1', size: (m[2] || 'X').toUpperCase(), byte: m[3], bit: m[4] || '0' } : null;
  }
  if (protocol === 'mqtt' || protocol === 'http') {
    const [read, write] = s.split('>').map((x) => x.trim());
    const i = (read || '').indexOf('#');
    const p: Parts = { path: i < 0 ? read || '' : read.slice(0, i), key: i < 0 ? '' : read.slice(i + 1), write: write || '' };
    if (protocol === 'http') { const w = /^(GET|POST|PUT|PATCH|DELETE)?\s*(\S*)$/i.exec(p.write); p.method = w && w[1] ? w[1].toUpperCase() : ''; p.write = w ? w[2] : p.write; }
    return p;
  }
  if (protocol === 'camera') return ['online', 'bytes', 'latency', 'changed'].indexOf(s || 'online') >= 0 ? { m: s || 'online' } : null;
  return { name: s };
}

export function printAddress(protocol: string, p: Parts): string {
  const n = (v: string) => String(Number(v) || 0);
  if (protocol === 'modbus-tcp' || protocol === 'modbus-rtu') return p.area + ':' + n(p.n);
  if (protocol === 'plc-s7') {
    const bit = p.size === 'X' ? '.' + Math.min(7, Math.max(0, Number(p.bit) || 0)) : '';
    return p.area === 'DB' ? 'DB' + Math.max(1, Number(p.db) || 1) + '.DB' + p.size + n(p.byte) + bit : p.area + (p.size === 'X' ? '' : p.size) + n(p.byte) + bit;
  }
  if (protocol === 'mqtt') return p.path + (p.key ? '#' + p.key : '') + (p.write ? ' > ' + p.write : '');
  if (protocol === 'http') { const path = p.path && p.path[0] !== '/' ? '/' + p.path : p.path; return path + (p.key ? '#' + p.key : '') + (p.write || p.method ? ' > ' + ((p.method || 'POST') + ' ' + (p.write || path)).trim() : ''); }
  if (protocol === 'camera') return p.m;
  return p.name;
}

const opt = (v: string, l: string) => <option key={v} value={v}>{l}</option>;

export function AddressBuilder({ protocol, value, onValue, output }: { protocol: string; value: string; onValue(v: string): void; output?: boolean }) {
  const expert = useExpert();
  const p = parseAddress(protocol, value);
  // A new channel starts with the first address of its kind (HR:0, DB1.DBD0, online).
  const start = !value && p ? printAddress(protocol, p) : '';
  useEffect(() => { if (start) onValue(start); }, [protocol]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = <input className="mono addr-text" value={value} placeholder="address" onChange={(e) => onValue(e.target.value)} />;
  if (!p) return <span className="addr-builder">{text}<small className="c-yellow">This address is written by hand; it is kept as it is.</small></span>;
  const set = (k: string, v: string) => onValue(printAddress(protocol, Object.assign({}, p, { [k]: v })));
  const sel = (k: string, list: JSX.Element[]) => <select value={p[k]} onChange={(e) => set(k, e.target.value)}>{list}</select>;
  const num = (k: string, min: number, max: number, w = 70) => <input type="number" min={min} max={max} value={p[k]} style={{ width: w }} onChange={(e) => set(k, e.target.value)} />;
  const txt = (k: string, ph: string) => <input value={p[k] || ''} placeholder={ph} onChange={(e) => set(k, e.target.value)} />;
  let parts: JSX.Element | null = null;
  if (protocol === 'modbus-tcp' || protocol === 'modbus-rtu') {
    parts = <>{sel('area', [opt('HR', 'Holding register'), opt('IR', 'Input register (read only)'), opt('CO', 'Coil (on / off)'), opt('DI', 'Discrete input (read only)')])}<span className="dim small">number</span>{num('n', 0, 65535)}</>;
  } else if (protocol === 'plc-s7') {
    parts = <>
      {sel('area', [opt('DB', 'Data block'), opt('M', 'Memory (M)'), opt('I', 'Inputs (I, read only)'), opt('Q', 'Outputs (Q)')])}
      {p.area === 'DB' ? <><span className="dim small">DB</span>{num('db', 1, 65535, 60)}</> : null}
      {sel('size', [opt('X', 'Bit (on / off)'), opt('B', 'Byte'), opt('W', 'Word (2 bytes)'), opt('D', 'Double word (4 bytes: real, dint)')])}
      <span className="dim small">byte</span>{num('byte', 0, 999999)}
      {p.size === 'X' ? <><span className="dim small">bit</span>{num('bit', 0, 7, 50)}</> : null}
    </>;
  } else if (protocol === 'mqtt') {
    parts = <>{txt('path', 'topic, e.g. plant/line1/temp')}<span className="dim small">value in the JSON (optional)</span>{txt('key', 'e.g. data.value')}{output ? <><span className="dim small">command topic (optional)</span>{txt('write', 'default: topic/set')}</> : null}</>;
  } else if (protocol === 'http') {
    parts = <>{txt('path', '/path, e.g. /api/status')}<span className="dim small">value in the JSON</span>{txt('key', 'e.g. data.temp')}
      {output ? <><span className="dim small">write with</span>{sel('method', [opt('', 'POST (default)'), opt('PUT', 'PUT'), opt('PATCH', 'PATCH')])}{txt('write', 'to the same path')}</> : null}</>;
  } else if (protocol === 'camera') {
    parts = sel('m', [opt('online', 'Online (1 / 0)'), opt('bytes', 'Picture size (bytes)'), opt('latency', 'Answer time (ms)'), opt('changed', 'Change from the last picture (%)')]);
  } else {
    parts = txt('name', protocol === 'serial' ? 'the name the device prints, e.g. TEMP' : 'a name');
  }
  return (
    <span className="addr-builder">
      <span className="addr-parts">{parts}</span>
      {expert && protocol !== 'serial' && protocol !== 'simulator' && protocol !== 'opcua' ? text : protocol !== 'serial' && protocol !== 'simulator' && protocol !== 'opcua' ? <small className="dim mono">{value || printAddress(protocol, p)}</small> : null}
    </span>
  );
}
