'use strict';
// Process-level runtime information and the link to the supervisor (bin/eagle-engine.js).
const log = require('./logger').child('Server');

const runtime = {
  startedAt: new Date(),
  supervised: typeof process.send === 'function',
  ports: {},
  shutdownHandler: null,
  requestRestart(reason) {
    if (!this.supervised) {
      const e = new Error('Eagle Engine was started without the supervisor (npm start); restart it manually');
      e.status = 409;
      throw e;
    }
    log.warn('Restart requested: ' + reason);
    setTimeout(() => process.send({ type: 'restart', reason }), 300);
  },
  // Graceful stop of Eagle Engine and its managed MySQL, the same path as "eagle-engine --stop".
  requestShutdown(reason) {
    if (!this.supervised) {
      const e = new Error('Eagle Engine was started without the supervisor (npm start); stop it in its console');
      e.status = 409;
      throw e;
    }
    log.warn('Shutdown requested: ' + reason);
    setTimeout(() => process.send({ type: 'shutdown', reason }), 300);
  }
};

module.exports = runtime;
