'use strict';
// BPMN 2.0 import and export of Eagle workflow definitions (Axelor / Camunda / bpmn.io models). The executable
// process maps onto the engine's node types:
//   startEvent -> start, endEvent -> end, serviceTask | sendTask -> activity, scriptTask -> script,
//   businessRuleTask -> decision (a DMN decision table), userTask -> task (approval), manualTask -> task (manual),
//   exclusiveGateway | inclusiveGateway -> exclusive, parallelGateway -> parallel,
//   intermediateCatchEvent with a timer -> timer, intermediateThrowEvent -> event, task -> assign,
//   sequenceFlow (conditionExpression, a gateway's default) -> flows; BPMNShape bounds -> positions.
// What Eagle needs and BPMN has no place for (the activity, script, decision or event code, input and output
// mappings, assignments, task details) travels in attributes of the namespace eagle (EAGLE_NS); Camunda's assignee and
// candidateGroups are read too. Elements Eagle cannot run (sub-processes, boundary events, ...) are reported, not guessed.
const xml = require('./xml');

const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL';
const EAGLE_NS = 'http://eagle-iims.local/schema/bpmn/1.0';
const SIZE = { start: [36, 36], end: [36, 36], timer: [36, 36], event: [36, 36], exclusive: [50, 50], parallel: [50, 50] };
const sizeOf = (t) => SIZE[t] || [110, 70];

// ISO 8601 duration (PT1H30M, P1D, PT45S) -> milliseconds.
function durationMs(s) {
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(s || '').trim());
  if (!m || String(s).trim() === 'P' || String(s).trim() === 'PT') return null;
  return Math.round((Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0)) * 1000);
}
function isoDuration(ms) {
  let s = Math.max(0, Math.round(Number(ms) / 1000)); const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600; const mi = Math.floor(s / 60); s -= mi * 60;
  return 'P' + (d ? d + 'D' : '') + (h || mi || s || !d ? 'T' + (h ? h + 'H' : '') + (mi ? mi + 'M' : '') + (s || (!h && !mi) ? s + 'S' : '') : '');
}
const json = (s, what, warn) => { if (s === undefined || s === '') return undefined; try { return JSON.parse(s); } catch (e) { warn(what + ' is not valid JSON: ignored'); return undefined; } };
// ${ expr } / #{ expr } (Camunda, Axelor) -> expr
const unwrap = (s) => String(s || '').trim().replace(/^[$#]\{([\s\S]*)\}$/, '$1').trim();

// BPMN XML -> { definition: { nodes, flows }, name, processId, warnings }
function importBpmn(text) {
  const doc = xml.parse(text);
  if (xml.local(doc.name) !== 'definitions') throw new Error('Not a BPMN 2.0 file: the root element is ' + doc.name);
  const procs = xml.kids(doc, 'process');
  if (!procs.length) throw new Error('The BPMN file has no process');
  const proc = procs.find((p) => xml.attr(p, 'isExecutable') === 'true') || procs[0];
  const warnings = [];
  if (procs.length > 1) warnings.push('The file has ' + procs.length + ' processes; ' + (xml.attr(proc, 'id') || 'the first') + ' was imported');
  const warn = (w) => warnings.push(w);
  const ea = (el, n) => xml.attr(el, n) !== undefined && Object.keys(el.attrs).some((k) => xml.local(k) === n && /^eagle:/.test(k)) ? xml.attr(el, n) : undefined;
  const nodes = []; const flows = []; const defaults = {};
  for (const el of proc.children) {
    const t = xml.local(el.name); const id = xml.attr(el, 'id'); const name = xml.attr(el, 'name') || '';
    if (t === 'sequenceFlow') {
      const f = { id: id || 'f' + (flows.length + 1), from: xml.attr(el, 'sourceRef'), to: xml.attr(el, 'targetRef') };
      const ce = xml.kid(el, 'conditionExpression');
      if (ce && ce.text.trim()) f.condition = unwrap(ce.text);
      if (name) f.name = name;
      flows.push(f); continue;
    }
    if (['laneSet', 'documentation', 'extensionElements', 'textAnnotation', 'association', 'dataObject', 'dataObjectReference', 'dataStoreReference', 'property', 'ioSpecification'].indexOf(t) >= 0) continue;
    const n = { id, type: null };
    if (name) n.name = name;
    const ref = ea(el, 'ref');
    if (ref) n.ref = ref;
    const input = json(ea(el, 'input'), 'eagle:input of ' + id, warn); if (input) n.input = input;
    const output = ea(el, 'output'); if (output) n.output = output;
    if (t === 'startEvent') n.type = 'start';
    else if (t === 'endEvent') n.type = 'end';
    else if (t === 'serviceTask' || t === 'sendTask') { n.type = 'activity'; if (!n.ref) warn(id + ' (' + (name || t) + '): choose the Eagle activity it runs (eagle:ref)'); }
    else if (t === 'scriptTask') { n.type = 'script'; if (!n.ref) warn(id + ' (' + (name || t) + '): inline BPMN scripts are not run; choose an Eagle Business Script (eagle:ref)'); }
    else if (t === 'businessRuleTask') { n.type = 'decision'; if (!n.ref) { const dr = xml.attr(el, 'decisionRef'); if (dr) n.ref = dr; else warn(id + ' (' + (name || t) + '): choose the decision table it evaluates (eagle:ref)'); } }
    else if (t === 'userTask' || t === 'manualTask') {
      n.type = 'task'; n.kind = ea(el, 'kind') || (t === 'manualTask' ? 'manual' : 'approval');
      const cg = xml.attr(el, 'candidateGroups'); const as = xml.attr(el, 'assignee');
      n.assignee = ea(el, 'assignee') || (as ? 'user:' + unwrap(as) : cg ? 'role:' + unwrap(cg).split(',')[0].trim() : '');
      if (!n.assignee) warn(id + ' (' + (name || t) + '): choose who does the task (eagle:assignee role:<code> or user:<name>)');
      n.title = ea(el, 'title') || name;
      const desc = xml.kid(el, 'documentation'); if (desc && desc.text.trim()) n.description = desc.text.trim();
      const due = ea(el, 'dueMinutes'); if (due) n.dueMinutes = Number(due);
      const pr = ea(el, 'priority'); if (pr) n.priority = pr;
    } else if (t === 'exclusiveGateway' || t === 'inclusiveGateway') {
      n.type = 'exclusive'; if (t === 'inclusiveGateway') warn(id + ': an inclusive gateway runs as exclusive (the first true condition)');
      const d = xml.attr(el, 'default'); if (d) defaults[d] = true;
    } else if (t === 'parallelGateway') n.type = 'parallel';
    else if (t === 'intermediateCatchEvent' && xml.kid(el, 'timerEventDefinition')) {
      n.type = 'timer';
      const td = xml.kid(xml.kid(el, 'timerEventDefinition'), 'timeDuration');
      const ms = td ? durationMs(td.text) : null;
      if (ms === null) { warn(id + ': only a timer with a duration (timeDuration, ISO 8601 such as PT5M) runs; set to 1 minute'); n.duration = 60000; } else n.duration = ms;
    } else if (t === 'intermediateThrowEvent' || t === 'intermediateCatchEvent') {
      n.type = 'event';
      if (!n.ref) { const md = xml.kid(el, 'messageEventDefinition') || xml.kid(el, 'signalEventDefinition'); const mr = md && (xml.attr(md, 'messageRef') || xml.attr(md, 'signalRef')); if (mr) n.ref = mr; else warn(id + ' (' + (name || t) + '): choose the business event it raises (eagle:ref)'); }
    } else if (t === 'task') { n.type = 'assign'; n.assign = json(ea(el, 'assign'), 'eagle:assign of ' + id, warn) || {}; }
    else { warn(id + ': ' + t + ' is not supported by the Eagle workflow engine and was left out'); continue; }
    const assign = json(ea(el, 'assign'), 'eagle:assign of ' + id, warn); if (assign && n.type !== 'assign') n.assign = assign;
    ['retries'].forEach((k) => { const v = ea(el, k); if (v) n[k] = Number(v); });
    const oe = ea(el, 'onError'); if (oe) n.onError = oe;
    nodes.push(n);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const kept = flows.filter((f) => { if (ids.has(f.from) && ids.has(f.to)) return true; warn('Flow ' + f.id + ' joins an element that was left out: dropped'); return false; });
  kept.forEach((f) => { if (defaults[f.id]) f.isDefault = true; });
  // Positions from the diagram (top-left corner of each shape).
  xml.walk(doc, (el) => {
    if (xml.local(el.name) !== 'BPMNShape') return;
    const n = nodes.find((x) => x.id === xml.attr(el, 'bpmnElement')); const b = xml.kid(el, 'Bounds');
    if (n && b) { n.x = Math.round(Number(xml.attr(b, 'x')) || 0); n.y = Math.round(Number(xml.attr(b, 'y')) || 0); }
  });
  nodes.forEach((n, i) => { if (n.x === undefined) { n.x = 60 + i * 160; n.y = 120; } });
  const definition = { nodes, flows: kept };
  const outs = String(xml.attr(proc, 'output') || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (outs.length) definition.output = outs;
  return { definition, name: xml.attr(proc, 'name') || '', processId: xml.attr(proc, 'id') || '', warnings };
}

const TAG = { start: 'startEvent', end: 'endEvent', activity: 'serviceTask', script: 'scriptTask', decision: 'businessRuleTask', exclusive: 'exclusiveGateway', parallel: 'parallelGateway', assign: 'task', event: 'intermediateThrowEvent', timer: 'intermediateCatchEvent' };
const xmlId = (s) => (/^[A-Za-z_][\w.-]*$/.test(String(s)) ? String(s) : '_' + String(s).replace(/[^\w.-]/g, '_'));

// { nodes, flows } -> BPMN 2.0 XML with a diagram.
function exportBpmn(def, opts) {
  const o = opts || {}; const E = xml.E;
  const nodes = (def && def.nodes) || []; const flows = (def && def.flows) || [];
  const pid = xmlId(o.processId || 'Process_1');
  const els = nodes.map((n) => {
    const tag = n.type === 'task' ? (n.kind === 'manual' ? 'manualTask' : 'userTask') : TAG[n.type] || 'task';
    const at = { id: xmlId(n.id), name: n.name || undefined };
    if (n.ref) at['eagle:ref'] = n.ref;
    if (n.input && Object.keys(n.input).length) at['eagle:input'] = JSON.stringify(n.input);
    if (n.output) at['eagle:output'] = n.output;
    if (n.assign && Object.keys(n.assign).length) at['eagle:assign'] = JSON.stringify(n.assign);
    if (n.retries) at['eagle:retries'] = String(n.retries);
    if (n.onError) at['eagle:onError'] = n.onError;
    if (n.type === 'task') { at['eagle:kind'] = n.kind || 'approval'; at['eagle:assignee'] = n.assignee; if (n.title) at['eagle:title'] = n.title; if (n.dueMinutes) at['eagle:dueMinutes'] = String(n.dueMinutes); if (n.priority) at['eagle:priority'] = n.priority; }
    const def0 = flows.find((f) => f.from === n.id && f.isDefault);
    if (n.type === 'exclusive' && def0) at.default = xmlId(def0.id);
    const ch = [];
    if (n.type === 'task' && n.description) ch.push(E('bpmn:documentation', {}, [], n.description));
    flows.filter((f) => f.to === n.id).forEach((f) => ch.push(E('bpmn:incoming', {}, [], xmlId(f.id))));
    flows.filter((f) => f.from === n.id).forEach((f) => ch.push(E('bpmn:outgoing', {}, [], xmlId(f.id))));
    if (n.type === 'timer') ch.push(E('bpmn:timerEventDefinition', {}, [E('bpmn:timeDuration', { 'xsi:type': 'bpmn:tFormalExpression' }, [], isoDuration(n.duration || 0))]));
    return E('bpmn:' + tag, at, ch);
  }).concat(flows.map((f) => E('bpmn:sequenceFlow', { id: xmlId(f.id), name: f.name || undefined, sourceRef: xmlId(f.from), targetRef: xmlId(f.to) },
    f.condition && !f.isDefault ? [E('bpmn:conditionExpression', { 'xsi:type': 'bpmn:tFormalExpression' }, [], f.condition)] : [])));
  const pos = (n) => ({ x: Number(n.x) || 0, y: Number(n.y) || 0, w: sizeOf(n.type)[0], h: sizeOf(n.type)[1] });
  const shapes = nodes.map((n) => { const p = pos(n); return E('bpmndi:BPMNShape', { id: xmlId(n.id) + '_di', bpmnElement: xmlId(n.id) }, [E('dc:Bounds', { x: p.x, y: p.y, width: p.w, height: p.h })]); });
  const edges = flows.map((f) => {
    const a = nodes.find((n) => n.id === f.from); const b = nodes.find((n) => n.id === f.to);
    const pts = [a, b].filter(Boolean).map((n) => { const p = pos(n); return E('di:waypoint', { x: Math.round(p.x + p.w / 2), y: Math.round(p.y + p.h / 2) }); });
    return E('bpmndi:BPMNEdge', { id: xmlId(f.id) + '_di', bpmnElement: xmlId(f.id) }, pts);
  });
  const root = E('bpmn:definitions', { 'xmlns:bpmn': BPMN_NS, 'xmlns:bpmndi': 'http://www.omg.org/spec/BPMN/20100524/DI', 'xmlns:dc': 'http://www.omg.org/spec/DD/20100524/DC',
    'xmlns:di': 'http://www.omg.org/spec/DD/20100524/DI', 'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance', 'xmlns:eagle': EAGLE_NS,
    id: 'Definitions_' + pid, targetNamespace: 'http://eagle-iims.local/workflows', exporter: 'Eagle IIMS', exporterVersion: o.version || '2.0' }, [
    E('bpmn:process', { id: pid, name: o.name || undefined, isExecutable: 'true', 'eagle:output': def && Array.isArray(def.output) && def.output.length ? def.output.join(',') : undefined }, els),
    E('bpmndi:BPMNDiagram', { id: 'Diagram_' + pid }, [E('bpmndi:BPMNPlane', { id: 'Plane_' + pid, bpmnElement: pid }, shapes.concat(edges))])
  ]);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml.write(root) + '\n';
}

module.exports = { importBpmn, exportBpmn, durationMs, isoDuration, EAGLE_NS };
