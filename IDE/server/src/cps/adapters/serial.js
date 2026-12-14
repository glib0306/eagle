'use strict';
// Serial line (RS-232 / RS-485) adapters. The port is opened by serial-bridge.ps1 (.NET SerialPort under Windows
// PowerShell, part of every supported Windows): no native Node module and nothing to download.
//   ModbusRtuSerialAdapter  Modbus RTU master on a local port (protocol modbus-rtu with config.port)
//   SerialAsciiAdapter      text devices that print readings as lines such as "TEMP:26.8" or "HUM=68.2"
// Device config: { port: "COM3", baudRate: 9600, parity: "none", dataBits: 8, stopBits: 1 }; port "TCP:host:port" reaches a
// serial device server in raw TCP mode through the same bridge.
const path = require('path');
const { spawn } = require('child_process');
const { ModbusMaster, rtuFrame } = require('./modbus-tcp');

const BRIDGE = path.join(__dirname, 'serial-bridge.ps1');
const PORT_RE = /^(COM\d{1,3}|TCP:[A-Za-z0-9.-]{1,253}:\d{1,5})$/i;
const STOP = { 1: 'One', 1.5: 'OnePointFive', 2: 'Two' };

function serialSettings(cfg) {
  const c = cfg || {};
  if (!PORT_RE.test(String(c.port || ''))) throw new Error('Serial device needs config.port such as COM3 (or TCP:host:port for a serial device server)');
  const parity = String(c.parity || 'none').toLowerCase();
  if (['none', 'even', 'odd', 'mark', 'space'].indexOf(parity) < 0) throw new Error('Parity must be none, even, odd, mark or space');
  const stop = STOP[Number(c.stopBits || 1)];
  if (!stop) throw new Error('Stop bits must be 1, 1.5 or 2');
  const baud = Number(c.baudRate || 9600);
  if (!Number.isInteger(baud) || baud < 300 || baud > 921600) throw new Error('Baud rate must be 300-921600');
  const dataBits = Number(c.dataBits || 8);
  if ([5, 6, 7, 8].indexOf(dataBits) < 0) throw new Error('Data bits must be 5-8');
  return { port: /^tcp:/i.test(c.port) ? 'TCP:' + String(c.port).slice(4) : String(c.port).toUpperCase(), baud, parity: parity[0].toUpperCase() + parity.slice(1), dataBits, stopBits: stop };
}

// One PowerShell bridge process per open port.
class SerialLink {
  constructor(settings, onBytes, onLost) {
    this.s = settings; this.onBytes = onBytes; this.onLost = onLost;
    this.proc = null; this.open = false; this.lastError = null;
  }
  start(timeoutMs) {
    return new Promise((resolve, reject) => {
      const exe = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
      const p = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE, '-Port', this.s.port, '-Baud', String(this.s.baud),
        '-Parity', this.s.parity, '-DataBits', String(this.s.dataBits), '-StopBits', this.s.stopBits], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc = p;
      let settled = false; let out = ''; let err = '';
      const done = (e) => { if (settled) return; settled = true; clearTimeout(t); if (e) { reject(e); try { p.kill(); } catch (x) { /* gone */ } } else resolve(); };
      const t = setTimeout(() => done(new Error('Serial port ' + this.s.port + ' did not open in time')), Math.max(timeoutMs || 0, 15000));
      p.stdout.on('data', (d) => {
        out += d;
        let i;
        while ((i = out.indexOf('\n')) >= 0) {
          const line = out.slice(0, i).trim(); out = out.slice(i + 1);
          if (line === 'OPEN') { this.open = true; done(); }
          else if (line.indexOf('R ') === 0) this.onBytes(Buffer.from(line.slice(2), 'hex'));
          else if (line.indexOf('ERR ') === 0) { this.lastError = line.slice(4); if (!this.open) done(new Error('Serial port ' + this.s.port + ': ' + this.lastError)); }
        }
      });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => done(new Error('Cannot start the serial bridge: ' + e.message)));
      p.on('exit', () => {
        const was = this.open; this.open = false; this.proc = null;
        done(new Error('Serial port ' + this.s.port + ': ' + (this.lastError || err.trim().split(/\r?\n/)[0] || 'bridge stopped')));
        if (was && this.onLost) this.onLost(new Error('Serial port ' + this.s.port + ' closed' + (this.lastError ? ': ' + this.lastError : '')));
      });
    });
  }
  write(bytes) { if (!this.open || !this.proc) throw new Error('Not connected'); this.proc.stdin.write('W ' + bytes.toString('hex') + '\n'); }
  stop() { const p = this.proc; this.open = false; if (p) { try { p.stdin.write('Q\n'); } catch (e) { /* closed */ } setTimeout(() => { try { p.kill(); } catch (e) { /* gone */ } }, 1500); } }
}

class ModbusRtuSerialAdapter extends ModbusMaster {
  constructor(device, opts) { super(device, opts); this.link = null; }
  isOpen() { return !!(this.link && this.link.open); }
  async connect() {
    const s = serialSettings(this.device.config);
    this.link = new SerialLink(s, (b) => this.onRtuData(b), (e) => this.fail(e));
    await this.link.start(this.timeoutMs);
  }
  sendPdu(pdu) { this.link.write(rtuFrame(this.unit, pdu)); }
  close() { if (this.link) { this.link.stop(); this.link = null; } }
}

// "KEY:value" / "KEY=value" lines (KEY is the channel address, case-insensitive). Optional config.pollCommand is sent
// before every read (e.g. "READ\r\n"), config.writeFormat formats writes (default "{address}={value}\r\n"); a write is
// verified when the device reports the new value within the command time-out.
const LINE_RE = /([A-Za-z][A-Za-z0-9_.-]{0,31})\s*[:=]\s*(-?\d+(?:\.\d+)?)/g;
class SerialAsciiAdapter {
  constructor(device, opts) {
    this.device = device; this.cfg = device.config || {}; this.timeoutMs = (opts && opts.timeoutMs) || 3000;
    this.link = null; this.values = new Map(); this.text = ''; this.waiters = [];
  }
  async connect() {
    this.link = new SerialLink(serialSettings(this.cfg), (b) => this.onBytes(b), null);
    await this.link.start(this.timeoutMs);
  }
  onBytes(b) {
    this.text += b.toString('latin1');
    let i;
    while ((i = this.text.search(/[\r\n]/)) >= 0) {
      const line = this.text.slice(0, i); this.text = this.text.slice(i + 1);
      let m; LINE_RE.lastIndex = 0;
      while ((m = LINE_RE.exec(line))) this.values.set(m[1].toUpperCase(), { value: Number(m[2]), at: Date.now() });
    }
    if (this.text.length > 4096) this.text = this.text.slice(-1024);
    this.waiters = this.waiters.filter((w) => !w());
  }
  async read(channels) {
    if (!this.link || !this.link.open) throw new Error('Not connected');
    if (this.cfg.pollCommand) { this.link.write(Buffer.from(String(this.cfg.pollCommand).replace(/\\r/g, '\r').replace(/\\n/g, '\n'), 'latin1')); await new Promise((r) => setTimeout(r, Math.min(1000, Number(this.cfg.replyMs) || 200))); }
    const staleMs = (Number(this.cfg.staleSec) || 30) * 1000;
    return channels.map((ch) => {
      const v = this.values.get(String(ch.address || ch.code).toUpperCase());
      if (!v) return { channelId: ch.id, value: null, quality: 'bad', error: 'No value received for ' + (ch.address || ch.code) };
      if (Date.now() - v.at > staleMs) return { channelId: ch.id, value: v.value * ch.scale + ch.offset, quality: 'uncertain', error: 'Last value is older than ' + staleMs / 1000 + ' s' };
      return { channelId: ch.id, value: v.value * ch.scale + ch.offset, quality: 'good' };
    });
  }
  async write(ch, value) {
    if (!this.link || !this.link.open) throw new Error('Not connected');
    const raw = (value - ch.offset) / ch.scale;
    const key = String(ch.address || ch.code);
    const line = String(this.cfg.writeFormat || '{address}={value}\\r\\n').replace(/\{address\}/g, key).replace(/\{value\}/g, String(raw)).replace(/\\r/g, '\r').replace(/\\n/g, '\n');
    const since = Date.now();
    this.link.write(Buffer.from(line, 'latin1'));
    await new Promise((resolve) => {
      const t = setTimeout(() => { resolve(); }, this.timeoutMs);
      this.waiters.push(() => { const v = this.values.get(key.toUpperCase()); if (v && v.at >= since && Math.abs(v.value - raw) < 1e-6) { clearTimeout(t); resolve(); return true; } return false; });
    });
  }
  close() { if (this.link) { this.link.stop(); this.link = null; } }
}

module.exports = { ModbusRtuSerialAdapter, SerialAsciiAdapter, SerialLink, serialSettings };
