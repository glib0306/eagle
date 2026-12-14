'use strict';
// Builds the Eagle sample Business Package (samples/eagle-samples-<version>.epkg).
// Import it on the Projects & Packages page to get runnable activities, scripts and a workflow.
const fs = require('fs');
const path = require('path');
const { checksum } = require('../src/packages/manager');

const OUT = path.join(__dirname, '..', 'samples');

const calcQuality = [
  "// Business Script: quality ratio of a production lot.",
  "const good = Number(input.good) || 0;",
  "const reject = Number(input.reject) || 0;",
  "const total = good + reject;",
  "eagle.progress(30);",
  "if (total <= 0) throw new Error('No quantities reported');",
  "const quality = Math.round((good / total) * 10000) / 100;",
  "eagle.log('Lot quality', quality + '%', 'of', total, 'pieces');",
  "eagle.progress(90);",
  "return { total, quality, passed: quality >= (input.threshold || 95) };"
].join('\n');

const hello = "eagle.log('Hello from Eagle IIMS');\nreturn { greeting: 'Hello, ' + (input.name || 'Eagle') };";

const workflow = {
  nodes: [
    { id: 'start', type: 'start', name: 'Start' },
    { id: 'calc', type: 'script', name: 'Calculate quality', ref: 'BS_CalculateQuality' },
    { id: 'gw', type: 'exclusive', name: 'Passed?' },
    { id: 'accept', type: 'assign', name: 'Accept lot', assign: { decision: "'accepted'" } },
    { id: 'reject', type: 'assign', name: 'Reject lot', assign: { decision: "'rejected'" } },
    { id: 'merge', type: 'exclusive', name: 'Merge' },
    { id: 'split', type: 'parallel', name: 'Split' },
    { id: 'log', type: 'activity', name: 'Record decision', ref: 'BA_Log', input: { message: "'Lot ' + decision + ' with quality ' + quality + '%'" } },
    { id: 'wait', type: 'timer', name: 'Settle time', duration: 300 },
    { id: 'join', type: 'parallel', name: 'Join' },
    { id: 'end', type: 'end', name: 'End' }
  ],
  flows: [
    { id: 'f1', from: 'start', to: 'calc' },
    { id: 'f2', from: 'calc', to: 'gw' },
    { id: 'f3', from: 'gw', to: 'accept', condition: 'passed == true' },
    { id: 'f4', from: 'gw', to: 'reject', isDefault: true },
    { id: 'f5', from: 'accept', to: 'merge' },
    { id: 'f6', from: 'reject', to: 'merge' },
    { id: 'f7', from: 'merge', to: 'split' },
    { id: 'f8', from: 'split', to: 'log' },
    { id: 'f9', from: 'split', to: 'wait' },
    { id: 'f10', from: 'log', to: 'join' },
    { id: 'f11', from: 'wait', to: 'join' },
    { id: 'f12', from: 'join', to: 'end' }
  ],
  output: ['total', 'quality', 'passed', 'decision']
};

function contents(version) {
  const c = {
    scripts: [
      { code: 'BS_CalculateQuality', name: 'Calculate lot quality', description: 'Quality ratio from good and reject quantities', domain: 'mes', language: 'javascript', source: calcQuality, timeoutMs: 10000 }
    ],
    workflows: [
      { code: 'WF_QualityCheck', name: 'Lot quality check', description: 'Calculates quality, decides accept/reject, records the decision in parallel with a settle timer', domain: 'mes', definition: workflow, timeoutMs: 60000 }
    ],
    activities: [
      { code: 'BA_Echo', name: 'Echo', description: 'Returns its input', type: 'simple', domain: 'common', handler: 'common.echo', script: null, workflow: null, inputArgs: [], outputArgs: [], config: {}, requiredPermission: null, timeoutMs: null, enabled: true },
      { code: 'BA_Log', name: 'Write log message', description: 'Writes a message to the execution log', type: 'simple', domain: 'common', handler: 'common.log', script: null, workflow: null,
        inputArgs: [{ name: 'message', type: 'string', required: true }], outputArgs: [], config: {}, requiredPermission: null, timeoutMs: null, enabled: true },
      { code: 'BA_Delay', name: 'Timed delay', description: 'Waits with progress reporting', type: 'simple', domain: 'common', handler: 'common.delay', script: null, workflow: null,
        inputArgs: [{ name: 'ms', type: 'integer', required: true, default: 3000 }], outputArgs: [], config: { steps: 20 }, requiredPermission: null, timeoutMs: 600000, enabled: true },
      { code: 'BA_CalculateQuality', name: 'Calculate quality', description: 'Scripting activity around BS_CalculateQuality', type: 'scripting', domain: 'mes', handler: null, script: 'BS_CalculateQuality', workflow: null,
        inputArgs: [{ name: 'good', type: 'integer', required: true }, { name: 'reject', type: 'integer', required: true, default: 0 }, { name: 'threshold', type: 'number', default: 95 }],
        outputArgs: [{ name: 'quality', type: 'number', required: true }, { name: 'passed', type: 'boolean', required: true }], config: {}, requiredPermission: null, timeoutMs: null, enabled: true },
      { code: 'BA_QualityCheck', name: 'Lot quality check', description: 'Process activity running WF_QualityCheck', type: 'process', domain: 'mes', handler: null, script: null, workflow: 'WF_QualityCheck',
        inputArgs: [{ name: 'good', type: 'integer', required: true }, { name: 'reject', type: 'integer', required: true, default: 0 }], outputArgs: [{ name: 'decision', type: 'string', required: true }],
        config: {}, requiredPermission: null, timeoutMs: null, enabled: true }
    ],
    events: [
      { code: 'sample.quality.checked', name: 'Sample quality checked', description: 'Published by sample workflows', domain: 'mes', payloadSchema: null }
    ]
  };
  if (version !== '1.0.0') {
    c.scripts.push({ code: 'BS_Hello', name: 'Hello script', description: 'Greets', domain: 'common', language: 'javascript', source: hello, timeoutMs: null });
    c.activities.push({ code: 'BA_Hello', name: 'Hello', description: 'Scripting activity around BS_Hello', type: 'scripting', domain: 'common', handler: null, script: 'BS_Hello', workflow: null,
      inputArgs: [{ name: 'name', type: 'string' }], outputArgs: [{ name: 'greeting', type: 'string', required: true }], config: {}, requiredPermission: null, timeoutMs: null, enabled: true });
  }
  return c;
}

function build(version) {
  const manifest = {
    name: 'EagleSamples', version, description: 'Eagle IIMS sample activities, scripts and workflow',
    project: { code: 'EagleSamples', name: 'Eagle Samples', domain: 'mes' },
    requires: { eagleEngine: '>=2.0.0' }, dependencies: {},
    createdAt: '2026-12-06T00:00:00.000Z', createdBy: 'eagle'
  };
  const c = contents(version);
  return { format: 'eagle-package', formatVersion: 1, manifest, contents: c, checksum: checksum(manifest, c) };
}

if (require.main === module) {
  fs.mkdirSync(OUT, { recursive: true });
  ['1.0.0', '1.1.0'].forEach((v) => {
    const file = path.join(OUT, 'eagle-samples-' + v + '.epkg');
    fs.writeFileSync(file, JSON.stringify(build(v), null, 2));
    console.log('Wrote ' + file);
  });
}

module.exports = { build };
