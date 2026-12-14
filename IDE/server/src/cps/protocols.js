'use strict';
// Protocol catalogue. "available" means an adapter is implemented in this Eagle Engine build. Every adapter is plain
// Node.js (serial ports through Windows PowerShell's .NET SerialPort), so nothing needs to be downloaded on site.
const PROTOCOLS = [
  { code: 'modbus-tcp', name: 'Modbus TCP', family: 'Modbus (TCP/RTU)', available: true, description: 'Holding/input registers, coils and discrete inputs over TCP (FC 1-6, 16)' },
  { code: 'modbus-rtu', name: 'Modbus RTU', family: 'Modbus (TCP/RTU)', available: true, description: 'Modbus RTU on an RS-232/RS-485 port (settings: port, baud rate, parity) or through a serial device server (host and port)' },
  { code: 'serial', name: 'Serial RS-232/485 (text)', family: 'Serial (RS232/485)', available: true, description: 'Devices that print readings as text lines such as TEMP:26.8 (settings: port, baud rate; optional poll command)' },
  { code: 'mqtt', name: 'MQTT', family: 'MQTT', available: true, description: 'MQTT 3.1.1 broker: state topics (number or JSON) and command topics with verified state' },
  { code: 'http', name: 'HTTP / JSON', family: 'HTTP', available: true, description: 'REST devices and gateways: GET /path#json.key, writes by POST or PUT, verified by reading back' },
  { code: 'camera', name: 'Camera (HTTP snapshot)', family: 'Camera', available: true, description: 'IP camera JPEG snapshot URL: latest picture, online, size, latency and picture change' },
  { code: 'sim', name: 'Simulator', family: 'Simulator', available: true, description: 'Built-in simulated device for development and testing' },
  { code: 'opcua', name: 'OPC UA', family: 'OPC UA', available: true, description: 'OPC UA binary client (opc.tcp, default port 4840): numeric and Boolean variables by node id such as ns=2;s=Tank1.Level, written in the node\'s own type and verified by reading back. SecurityPolicy None with anonymous sign-in only: use on a separated plant network' },
  { code: 'plc-s7', name: 'Siemens S7', family: 'PLC (Siemens/Omron)', available: false, description: 'Siemens S7 ISO-on-TCP (not in this build: use the PLC\'s Modbus TCP server)' },
  { code: 'usb', name: 'USB device', family: 'USB (Devices)', available: false, description: 'USB serial devices appear as COM ports: use Modbus RTU or Serial' }
];

const DEVICE_TYPES = ['plc', 'sensor', 'rtu', 'machine', 'camera', 'actuator', 'gateway', 'meter', 'other'];
const DATA_TYPES = ['float', 'int16', 'uint16', 'int32', 'uint32', 'bool'];

function get(code) { return PROTOCOLS.find((p) => p.code === code) || null; }

module.exports = { PROTOCOLS, DEVICE_TYPES, DATA_TYPES, get };
