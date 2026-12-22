'use strict';
// Virtual users of the load test (core/loadtest.js), in a process of their own: forked by Eagle Engine so that the
// users' own work (sending requests, timing them) does not run on the engine's thread and is not counted as its time.
// Message in:  { port, headers, paths, users, seconds }
// Message out: { requests, errors, limited, lat: [ms of each answered request], cpuMs: this process's CPU time }
const http = require('http');

function request(agent, port, path, headers) {
  return new Promise((resolve) => {
    const t = process.hrtime();
    const done = (status) => { const d = process.hrtime(t); resolve({ status, ms: d[0] * 1000 + d[1] / 1e6 }); };
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers, agent }, (res) => {
      res.on('data', () => {});
      res.on('end', () => done(res.statusCode));
    });
    req.on('error', () => done(0));
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

async function run(o) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: o.users + 2 });
  const out = { requests: 0, errors: 0, limited: 0, lat: [] };
  const cpu0 = process.cpuUsage();
  const stopAt = Date.now() + o.seconds * 1000;
  const user = async (n) => {
    let i = n;
    while (Date.now() < stopAt) {
      const r = await request(agent, o.port, o.paths[i++ % o.paths.length], o.headers);
      out.requests++;
      if (r.status === 429) out.limited++;
      else if (r.status < 200 || r.status >= 400) out.errors++;
      else out.lat.push(Math.round(r.ms * 10) / 10);
    }
  };
  const users = [];
  for (let i = 0; i < o.users; i++) users.push(user(i));
  await Promise.all(users);
  agent.destroy();
  const cpu = process.cpuUsage(cpu0);
  out.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
  return out;
}

process.on('message', (o) => {
  run(o).then((out) => process.send(out, () => process.exit(0)))
    .catch((e) => process.send({ error: e.message }, () => process.exit(1)));
});
// The engine went away: stop too.
process.on('disconnect', () => process.exit(0));
