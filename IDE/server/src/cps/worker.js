'use strict';
// CPS device worker process: polls devices through protocol adapters and executes write commands.
// Runs separately from Eagle Engine so a faulty device or adapter cannot crash the server.
const { ModbusTcpAdapter, ModbusRtuTcpAdapter } = require('./adapters/modbus-tcp');
const { ModbusRtuSerialAdapter, SerialAsciiAdapter } = require('./adapters/serial');
const { MqttAdapter } = require('./adapters/mqtt');
const { HttpJsonAdapter, CameraAdapter } = require('./adapters/http');
const { SimulatorAdapter } = require('./adapters/simulator');
const { OpcUaAdapter } = require('./adapters/opcua');
const { S7Adapter } = require('./adapters/s7');

let settings = { pollIntervalMs: 1000, reconnectMs: 5000, commandTimeoutMs: 5000 };
const runners = new Map(); // deviceId -> runner

function send(m) { if (process.connected) process.send(m); }

function makeAdapter(dev) {
  switch (dev.protocol) {
    case 'modbus-tcp': return new ModbusTcpAdapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 3000) });
    case 'modbus-rtu': return dev.host ? new ModbusRtuTcpAdapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 3000) }) : new ModbusRtuSerialAdapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 3000) });
    case 'serial': return new SerialAsciiAdapter(dev, { timeoutMs: settings.commandTimeoutMs });
    case 'mqtt': return new MqttAdapter(dev, { timeoutMs: settings.commandTimeoutMs });
    case 'http': return new HttpJsonAdapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 5000) });
    case 'camera': return new CameraAdapter(dev, { timeoutMs: settings.commandTimeoutMs });
    case 'sim': return new SimulatorAdapter(dev);
    case 'opcua': return new OpcUaAdapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 5000) });
    case 'plc-s7': return new S7Adapter(dev, { timeoutMs: Math.min(settings.commandTimeoutMs, 3000) });
    default: return null;
  }
}

class DeviceRunner {
  constructor(dev) {
    this.dev = dev;
    this.adapter = null;
    this.connected = false;
    this.stopped = false;
    this.timer = null;
    this.busy = false;
    this.lastStatus = null;
  }

  status(s, message) {
    if (this.lastStatus === s + '|' + (message || '')) return;
    this.lastStatus = s + '|' + (message || '');
    send({ type: 'status', deviceId: this.dev.id, status: s, message: message || null });
  }

  start() {
    this.adapter = makeAdapter(this.dev);
    if (!this.adapter) { this.status('unsupported', 'No adapter for protocol ' + this.dev.protocol + ' in this build'); return; }
    this.loop(0);
  }

  loop(delay) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.cycle(), delay);
  }

  async cycle() {
    if (this.stopped) return;
    if (!this.connected) {
      try {
        await this.adapter.connect();
        this.connected = true;
        this.status('online');
      } catch (e) {
        this.status('offline', e.message);
        this.loop(settings.reconnectMs);
        return;
      }
    }
    const inputs = this.dev.channels;
    if ((inputs.length || this.adapter.takeSnapshot || this.adapter.takeScans) && !this.busy) {
      this.busy = true;
      try {
        const items = await this.adapter.read(inputs);
        const ts = new Date().toISOString();
        if (items.length) send({ type: 'readings', deviceId: this.dev.id, ts, items });
        const snap = this.adapter.takeSnapshot ? this.adapter.takeSnapshot() : null;
        if (snap) send({ type: 'snapshot', deviceId: this.dev.id, at: snap.at, jpeg: snap.jpeg.toString('base64') });
        const scans = this.adapter.takeScans ? this.adapter.takeScans() : [];
        if (scans.length) send({ type: 'scans', deviceId: this.dev.id, items: scans });
        const bad = items.filter((i) => i.quality !== 'good');
        this.status(bad.length ? 'warning' : 'online', bad.length ? bad.length + ' channel(s) failed: ' + bad[0].error : null);
      } catch (e) {
        this.connected = false;
        try { this.adapter.close(); } catch (ce) { /* ignore */ }
        this.status('offline', e.message);
        this.busy = false;
        this.loop(settings.reconnectMs);
        return;
      }
      this.busy = false;
    }
    this.loop(this.dev.pollIntervalMs || settings.pollIntervalMs);
  }

  async write(channelId, value) {
    if (!this.connected) throw new Error('Device is not connected');
    const ch = this.dev.allChannels.find((c) => c.id === channelId);
    if (!ch) throw new Error('Channel not loaded in the CPS worker');
    await this.adapter.write(ch, value);
    // Physical state verification: read the point back and compare.
    const back = await this.adapter.read([ch]);
    return back[0];
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    try { if (this.adapter) this.adapter.close(); } catch (e) { /* ignore */ }
  }
}

function configure(msg) {
  settings = Object.assign(settings, msg.settings || {});
  runners.forEach((r) => r.stop());
  runners.clear();
  (msg.devices || []).forEach((d) => {
    d.allChannels = d.channels;
    const r = new DeviceRunner(d);
    runners.set(d.id, r);
    r.start();
  });
}

process.on('message', (m) => {
  if (!m) return;
  if (m.type === 'configure') configure(m);
  else if (m.type === 'write') {
    const r = runners.get(m.deviceId);
    const p = r ? r.write(m.channelId, m.value) : Promise.reject(new Error('Device is not running'));
    p.then((reading) => send({ type: 'writeResult', requestId: m.requestId, ok: true, reading }),
      (e) => send({ type: 'writeResult', requestId: m.requestId, ok: false, error: e.message }));
  } else if (m.type === 'shutdown') {
    runners.forEach((r) => r.stop());
    process.exit(0);
  }
});
process.on('disconnect', () => process.exit(0));
process.on('uncaughtException', (e) => { send({ type: 'workerError', error: String(e && e.stack || e) }); });
send({ type: 'ready' });
