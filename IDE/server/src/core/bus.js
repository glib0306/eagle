'use strict';
// In-process event bus connecting engines to the WebSocket hub and to each other.
// Topics: execution, ecu, device, channel, deviceEvent, command, metrics, log, audit, services, notification
const EventEmitter = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(100);

module.exports = bus;
