'use strict';
// Simulated device for development. Input channels follow a slow sine wave with noise inside
// [min_value, max_value]; output channels hold the last written value.
// Device config (JSON): { "offline": true } simulates an unreachable device,
//                       { "spikeEvery": 30 } adds a spike above the range every N reads (tests alarms),
//                       { "fixed": { "TEMP": 21.5 } } holds input channels at given values (tests alarms and control loops).
class SimulatorAdapter {
  constructor(device) {
    this.device = device;
    this.cfg = device.config || {};
    this.outputs = new Map();
    this.reads = 0;
    this.phase = (device.id * 1.7) % (Math.PI * 2);
  }

  async connect() {
    if (this.cfg.offline) throw new Error('Simulated device is configured offline');
  }

  valueFor(ch) {
    if (ch.direction !== 'in') {
      if (!this.outputs.has(ch.id)) this.outputs.set(ch.id, ch.dataType === 'bool' ? 0 : (ch.min !== null ? ch.min : 0));
      return this.outputs.get(ch.id);
    }
    const fixed = this.cfg.fixed && typeof this.cfg.fixed === 'object' ? this.cfg.fixed[ch.code] : undefined;
    if (typeof fixed === 'number' && isFinite(fixed)) return fixed;
    if (ch.dataType === 'bool') return Math.sin(Date.now() / 20000 + this.phase + ch.id) > 0 ? 1 : 0;
    const lo = ch.min !== null && ch.min !== undefined ? ch.min : 0;
    const hi = ch.max !== null && ch.max !== undefined ? ch.max : 100;
    const mid = (lo + hi) / 2; const amp = (hi - lo) * 0.35;
    let v = mid + amp * Math.sin(Date.now() / 15000 + this.phase + ch.id * 0.9) + (Math.random() - 0.5) * (hi - lo) * 0.04;
    if (this.cfg.spikeEvery && this.reads % this.cfg.spikeEvery === 0) v = hi + (hi - lo) * 0.1;
    if (ch.dataType !== 'float') v = Math.round(v);
    return Math.round(v * 1000) / 1000;
  }

  async read(channels) {
    this.reads++;
    return channels.map((ch) => ({ channelId: ch.id, value: this.valueFor(ch), quality: 'good' }));
  }

  async write(ch, value) {
    if (ch.direction === 'in') throw new Error('Channel is input-only');
    this.outputs.set(ch.id, ch.dataType === 'bool' ? (value ? 1 : 0) : value);
  }

  close() {}
}

module.exports = { SimulatorAdapter };
