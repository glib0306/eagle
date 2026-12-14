'use strict';
const os = require('os');
const net = require('net');

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, o) => (acc * 256) + Number(o), 0);
}

function expandIpv6(ip) {
  let parts = ip.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const fill = new Array(8 - head.length - tail.length).fill('0');
  return head.concat(parts.length > 1 ? fill : [], tail).map((h) => parseInt(h || '0', 16));
}

function parseCidr(cidr) {
  if (typeof cidr !== 'string') return null;
  const m = cidr.trim().split('/');
  const ip = m[0];
  const v = net.isIP(ip);
  if (!v) return null;
  const bits = m.length > 1 ? Number(m[1]) : (v === 4 ? 32 : 128);
  if (!Number.isInteger(bits) || bits < 0 || bits > (v === 4 ? 32 : 128)) return null;
  return { version: v, ip, bits };
}

function normalizeIp(ip) {
  if (!ip) return '';
  if (ip.indexOf('::ffff:') === 0 && net.isIPv4(ip.slice(7))) return ip.slice(7);
  return ip;
}

function ipInCidr(ipRaw, cidr) {
  const c = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
  if (!c) return false;
  const ip = normalizeIp(ipRaw);
  const v = net.isIP(ip);
  if (v !== c.version) return false;
  if (v === 4) {
    if (c.bits === 0) return true;
    const mask = c.bits === 32 ? 0xffffffff : (~((1 << (32 - c.bits)) - 1)) >>> 0;
    return ((ipv4ToInt(ip) & mask) >>> 0) === ((ipv4ToInt(c.ip) & mask) >>> 0);
  }
  const a = expandIpv6(ip); const b = expandIpv6(c.ip);
  let bits = c.bits;
  for (let i = 0; i < 8 && bits > 0; i++) {
    const take = Math.min(16, bits);
    const mask = take === 16 ? 0xffff : (0xffff << (16 - take)) & 0xffff;
    if ((a[i] & mask) !== (b[i] & mask)) return false;
    bits -= take;
  }
  return true;
}

function isLoopback(ip) {
  const n = normalizeIp(ip);
  return n === '::1' || n.indexOf('127.') === 0;
}

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    (ifs[name] || []).forEach((a) => {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    });
  });
  return out;
}

function primaryLanAddress() {
  const list = lanAddresses();
  const pref = list.find((a) => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(a.address));
  return (pref || list[0] || { address: '127.0.0.1' }).address;
}

// True when an allowed-networks entry is loopback or a private (RFC 1918) range.
function isPrivateNetwork(cidr) { return /^(127\.|::1|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(cidr); }

module.exports = { parseCidr, ipInCidr, normalizeIp, isLoopback, lanAddresses, primaryLanAddress, isPrivateNetwork };
