// Decision Table designer (resource kind "decision", DMN 1.3): inputs tested by the rules, outputs they give, the hit
// policy, a test console that runs the table on Eagle Engine, and DMN import / export (Camunda, Axelor, bpmn.io modelers).
// Workflows use a table in a Business Rule step; activities through the handler decision.evaluate.
import { useEffect, useMemo, useState } from 'react';
import { bridge, post, errorText } from '../api';
import { useWs } from '../store';
import { Btn, Select, ErrorBox, JsonBox, PropSection, PropRow, download, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { DesignerProps } from './index';
import { TestCell, ResultCell, DmnType } from '../lib/DmnCell';
import { useExpert } from '../lib/expert';
import { ExprField } from '../lib/ExprBuilder';

interface DIn { id?: string; label?: string; expression: string; type?: string }
interface DOut { id?: string; label?: string; name: string; type?: string }
interface DRule { id?: string; inputEntries: string[]; outputEntries: string[]; description?: string }
export interface DecisionTable { hitPolicy?: string; aggregation?: string; inputs: DIn[]; outputs: DOut[]; rules: DRule[] }

const HIT = [
  { value: 'UNIQUE', label: 'Unique: at most one rule matches' }, { value: 'FIRST', label: 'First: the first matching rule' },
  { value: 'ANY', label: 'Any: matching rules give the same result' }, { value: 'RULE ORDER', label: 'Rule order: every matching rule, in order' },
  { value: 'COLLECT', label: 'Collect: every matching rule' }
];
const AGG = [{ value: '', label: 'List of results' }, { value: 'SUM', label: 'Sum' }, { value: 'MIN', label: 'Minimum' }, { value: 'MAX', label: 'Maximum' }, { value: 'COUNT', label: 'Count' }];
const TYPES = [{ value: '', label: '(any)' }, { value: 'number', label: 'Number' }, { value: 'string', label: 'Text' }, { value: 'boolean', label: 'Yes / no' }, { value: 'date', label: 'Date' }];
const TESTS = [
  { ex: '-', text: 'any value' }, { ex: '10, "gold"', text: 'equal to' }, { ex: '< 10, >= 2.5, != "x"', text: 'compared with' },
  { ex: '[1..10], [1..10)', text: 'in a range (] or ) leaves the end out)' }, { ex: '"gold","silver"', text: 'one of' }, { ex: 'not("x")', text: 'not' }, { ex: 'null', text: 'no value' }
];
const RESULTS = [{ ex: '0.15', text: 'a number' }, { ex: '"manager"', text: 'a text' }, { ex: 'amount * 0.1', text: 'computed from the inputs' }];
const WORDS = new Set(['and', 'or', 'not', 'true', 'false', 'null']);

// The names an expression reads (amount, customer.tier -> customer), for the test context.
function namesOf(t: DecisionTable): string[] {
  const out: string[] = [];
  t.inputs.forEach((x) => (String(x.expression || '').replace(/"(?:[^"\\]|\\.)*"/g, '').match(/[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g) || []).forEach((n) => {
    const root = n.split('.')[0];
    if (!WORDS.has(root) && out.indexOf(root) < 0) out.push(root);
  }));
  return out;
}

// Problems the designer can see before Eagle Engine checks the expressions.
export function checkTable(t: DecisionTable): string[] {
  const errs: string[] = [];
  if (!t.outputs.length) errs.push('A decision table needs at least one output');
  t.inputs.forEach((x, i) => { if (!String(x.expression || '').trim()) errs.push('Input ' + (i + 1) + ' needs an expression (the value it tests)'); });
  const seen = new Set<string>();
  t.outputs.forEach((x, i) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(x.name || '')) errs.push('Output ' + (i + 1) + ' needs a name (letters, digits, _)');
    else if (seen.has(x.name)) errs.push('Output ' + (i + 1) + ': duplicate name ' + x.name); else seen.add(x.name);
  });
  if (t.aggregation && t.outputs.length > 1) errs.push('An aggregating table has one output');
  if (!t.rules.length) errs.push('Add at least one rule');
  return errs;
}

export default function DecisionDesigner({ res, content, setContent, readOnly, register, active }: DesignerProps) {
  const ws = useWs();
  const expert = useExpert();
  const t: DecisionTable = { hitPolicy: content.hitPolicy || 'UNIQUE', aggregation: content.aggregation || undefined, inputs: content.inputs || [], outputs: content.outputs || [], rules: content.rules || [] };
  const [sel, setSel] = useState(0);
  const [ctx, setCtx] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const names = useMemo(() => namesOf(t), [JSON.stringify(t.inputs)]); // eslint-disable-line react-hooks/exhaustive-deps
  const context = ctx || {};
  const args = names.map((n) => { const x = t.inputs.find((i) => String(i.expression || '').trim() === n); return { name: n, type: x && x.type ? x.type : 'string' }; });
  const problems = checkTable(t);
  const matched = new Set<number>(result ? result.matched || [] : []);

  const set = (patch: Partial<DecisionTable>) => {
    const next: any = Object.assign({}, t, patch);
    if (next.hitPolicy !== 'COLLECT' || !next.aggregation) delete next.aggregation;
    setContent(next); setResult(null);
  };
  const setRule = (i: number, r: DRule) => set({ rules: t.rules.map((x, j) => (j === i ? r : x)) });
  const addInput = () => set({ inputs: t.inputs.concat([{ label: 'Input ' + (t.inputs.length + 1), expression: '', type: 'string' }]), rules: t.rules.map((r) => Object.assign({}, r, { inputEntries: r.inputEntries.concat(['-']) })) });
  const addOutput = () => set({ outputs: t.outputs.concat([{ name: 'output' + (t.outputs.length + 1), type: 'string' }]), rules: t.rules.map((r) => Object.assign({}, r, { outputEntries: r.outputEntries.concat(['']) })) });
  const dropInput = (i: number) => set({ inputs: t.inputs.filter((_, j) => j !== i), rules: t.rules.map((r) => Object.assign({}, r, { inputEntries: r.inputEntries.filter((_, j) => j !== i) })) });
  const dropOutput = (i: number) => set({ outputs: t.outputs.filter((_, j) => j !== i), rules: t.rules.map((r) => Object.assign({}, r, { outputEntries: r.outputEntries.filter((_, j) => j !== i) })) });
  const addRule = () => { set({ rules: t.rules.concat([{ inputEntries: t.inputs.map(() => '-'), outputEntries: t.outputs.map(() => '') }]) }); setSel(t.rules.length); };
  const dropRule = (i: number) => { set({ rules: t.rules.filter((_, j) => j !== i) }); setSel(Math.max(0, Math.min(sel, t.rules.length - 2))); };
  const moveRule = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= t.rules.length) return; const rs = t.rules.slice(); const x = rs[i]; rs[i] = rs[j]; rs[j] = x; set({ rules: rs }); setSel(j); };

  const test = async () => {
    setBusy(true); setTestErr(null); setResult(null);
    try { const r = await post<any>('/decisions/evaluate', { content: t, context }); setResult(r); ws.log('success', res.code, 'Rules matched: ' + (r.matched.length ? r.matched.join(', ') : 'none')); }
    catch (e: any) { setTestErr(errorText(e)); ws.log('error', res.code, errorText(e)); }
    finally { setBusy(false); }
  };
  const importDmn = async () => {
    const f = await bridge.openFile({ filters: [{ name: 'DMN', extensions: ['dmn', 'xml'] }] });
    if (!f.opened || !f.content) return;
    try {
      const r = await post<any>('/decisions/from-dmn', { xml: f.content });
      setContent(r.content); setResult(null); setSel(0);
      (r.warnings || []).concat(r.errors || []).forEach((w: string) => ws.log('warn', res.code, w));
      ws.toast('Imported ' + (r.name || r.decisionId || f.name) + ': ' + r.content.rules.length + ' rule(s)', 'success');
    } catch (e: any) { ws.toast(errorText(e), 'error'); }
  };
  const exportDmn = async () => {
    try { const r = await post<{ xml: string }>('/decisions/to-dmn', { content: t, code: res.code, name: res.name }); await download(res.code + '.dmn', r.xml, [{ name: 'DMN', extensions: ['dmn'] }]); }
    catch (e: any) { ws.toast(errorText(e), 'error'); }
  };
  useEffect(() => { register({ run: test, test, validate: () => { if (problems.length) problems.forEach((p) => ws.log('warn', res.code, p)); else ws.log('success', res.code, 'Decision table is complete (' + t.rules.length + ' rule(s))'); } }); });
  useToolbox(() => ({ title: 'Decision Table', groups: [{ items: [
    { icon: 'plus', label: 'Rule', title: 'Add a rule (a row)', disabled: readOnly, run: addRule },
    { icon: 'filter', label: 'Input', title: 'Add an input (a value the rules test)', disabled: readOnly, run: addInput },
    { icon: 'target', label: 'Output', title: 'Add an output (a value the rules give)', disabled: readOnly, run: addOutput },
    { icon: 'upload', label: 'Import DMN', title: 'Replace this table with one from a .dmn file', disabled: readOnly, run: importDmn },
    { icon: 'download', label: 'Export DMN', title: 'Save this table as a .dmn file', run: exportDmn }
  ] }] }), [readOnly, JSON.stringify(t)]); // eslint-disable-line react-hooks/exhaustive-deps
  void active;

  const inFields = t.inputs.filter((x) => /^[A-Za-z_][\w.]*$/.test(String(x.expression || '').trim())).map((x) => ({ path: String(x.expression).trim(), label: x.label || String(x.expression).trim(), type: x.type === 'number' ? 'number' : x.type === 'boolean' ? 'bool' : x.type === 'date' ? 'date' : 'text' } as ExprField));
  const cell = (v: string, on: (s: string) => void, ph?: string) => <input className="dt-cell mono" value={v} disabled={readOnly} placeholder={ph} onChange={(e) => on(e.target.value)} />;
  return (
    <div className="dt-designer">
      <div className="dt-main">
        <div className="dt-head">
          <Icon name="table" size={18} className="c-yellow" /><b>{res.name}</b><span className="dim mono">{res.code}</span>
          <span className="grow" />
          <span className="dim small">Hit policy</span>
          <Select value={t.hitPolicy} disabled={readOnly} onValue={(v) => set({ hitPolicy: v })} options={HIT} />
          {t.hitPolicy === 'COLLECT' ? <Select value={t.aggregation || ''} disabled={readOnly} onValue={(v) => set({ aggregation: v || undefined })} options={AGG} /> : null}
        </div>
        <div className="dt-scroll">
          <table className="dt-grid">
            <thead>
              <tr>
                <th rowSpan={2} className="dt-no">#</th>
                {t.inputs.length ? <th colSpan={t.inputs.length} className="dt-in">When (inputs)</th> : null}
                <th colSpan={Math.max(1, t.outputs.length)} className="dt-out">Then (outputs)</th>
                <th rowSpan={2}>Description</th>
                <th rowSpan={2} />
              </tr>
              <tr>
                {t.inputs.map((x, i) => (
                  <th key={'i' + i} className="dt-in">
                    <div className="dt-col"><input className="dt-label" value={x.label || ''} disabled={readOnly} placeholder={'Input ' + (i + 1)} onChange={(e) => set({ inputs: t.inputs.map((y, j) => (j === i ? Object.assign({}, y, { label: e.target.value }) : y)) })} />{!readOnly ? <button className="x" title="Remove this input" onClick={() => dropInput(i)}><Icon name="x" size={12} /></button> : null}</div>
                    <input className="dt-cell" value={x.expression} disabled={readOnly} placeholder="name of the value, e.g. amount" title="The name of the value this column tests, as the workflow or activity passes it" onChange={(e) => set({ inputs: t.inputs.map((y, j) => (j === i ? Object.assign({}, y, { expression: e.target.value }) : y)) })} />
                    <Select value={x.type || ''} disabled={readOnly} onValue={(v) => set({ inputs: t.inputs.map((y, j) => (j === i ? Object.assign({}, y, { type: v || undefined }) : y)) })} options={TYPES} />
                  </th>
                ))}
                {t.outputs.map((x, i) => (
                  <th key={'o' + i} className="dt-out">
                    <div className="dt-col">{cell(x.name, (s) => set({ outputs: t.outputs.map((y, j) => (j === i ? Object.assign({}, y, { name: s.replace(/[^A-Za-z0-9_]/g, '') }) : y)) }), 'name')}{!readOnly ? <button className="x" title="Remove this output" onClick={() => dropOutput(i)}><Icon name="x" size={12} /></button> : null}</div>
                    <Select value={x.type || ''} disabled={readOnly} onValue={(v) => set({ outputs: t.outputs.map((y, j) => (j === i ? Object.assign({}, y, { type: v || undefined }) : y)) })} options={TYPES} />
                  </th>
                ))}
                {!t.outputs.length ? <th className="dt-out dim">No outputs yet</th> : null}
              </tr>
            </thead>
            <tbody>
              {t.rules.map((r, i) => (
                <tr key={i} className={(sel === i ? 'on ' : '') + (matched.has(i + 1) ? 'dt-hit' : '')} onClick={() => setSel(i)}>
                  <td className="dt-no">{matched.has(i + 1) ? <Icon name="checkCircle" size={13} className="c-green" /> : null}{i + 1}</td>
                  {t.inputs.map((x, j) => <td key={'i' + j} className="dt-in">{<TestCell value={r.inputEntries[j] === undefined ? '-' : r.inputEntries[j]} type={x.type as DmnType} disabled={readOnly} onValue={(s) => setRule(i, Object.assign({}, r, { inputEntries: t.inputs.map((__, k) => (k === j ? s : r.inputEntries[k] === undefined ? '-' : r.inputEntries[k])) }))} />}</td>)}
                  {t.outputs.map((x, j) => <td key={'o' + j} className="dt-out"><ResultCell value={r.outputEntries[j] || ''} type={x.type as DmnType} fields={inFields} disabled={readOnly} onValue={(s) => setRule(i, Object.assign({}, r, { outputEntries: t.outputs.map((__, k) => (k === j ? s : r.outputEntries[k] || '')) }))} /></td>)}
                  {!t.outputs.length ? <td /> : null}
                  <td><input className="dt-cell" value={r.description || ''} disabled={readOnly} onChange={(e) => setRule(i, Object.assign({}, r, { description: e.target.value || undefined }))} /></td>
                  <td className="dt-tools">{!readOnly ? <><button className="x" title="Move up" onClick={() => moveRule(i, -1)}><Icon name="chevronDown" size={12} className="dt-up" /></button><button className="x" title="Move down" onClick={() => moveRule(i, 1)}><Icon name="chevronDown" size={12} /></button><button className="x" title="Remove this rule" onClick={() => dropRule(i)}><Icon name="trash" size={12} /></button></> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!readOnly ? <div className="dt-add"><Btn small icon="plus" onClick={addRule}>Add rule</Btn><Btn small icon="filter" onClick={addInput}>Add input</Btn><Btn small icon="target" onClick={addOutput}>Add output</Btn></div> : null}
        </div>
        {problems.length ? <div className="dt-problems">{problems.map((p) => <div key={p} className="c-yellow small"><Icon name="alert" size={12} /> {p}</div>)}</div> : null}
      </div>
      <aside className="dt-side">
        <PropSection title="How rules are written">
          <div className="small dim dt-help">
            <p>Each row is a rule. In a When cell, choose how the value is tested (any value, =, ≠, &lt;, ≤, &gt;, ≥, between, one of, not one of, empty) and fill in the values. In a Then cell, choose a value, a calculation from the inputs (built with blocks) or nothing.</p>
            {expert ? <>
              <p>As text (expert), inputs are tested with:</p>
              <table className="dt-examples"><tbody>{TESTS.map((x) => <tr key={x.ex}><td><code>{x.ex}</code></td><td>{x.text}</td></tr>)}</tbody></table>
              <p>Outputs are expressions:</p>
              <table className="dt-examples"><tbody>{RESULTS.map((x) => <tr key={x.ex}><td><code>{x.ex}</code></td><td>{x.text}</td></tr>)}</tbody></table>
            </> : null}
          </div>
        </PropSection>
        <PropSection title="Test">
          <p className="dim small">Values of the inputs; Run asks Eagle Engine which rules match.</p>
          <JsonBox rows={6} value={context} args={args} onValue={(v) => setCtx(v)} />
          <div className="dt-add"><Btn small kind="primary" icon="play" busy={busy} onClick={test}>Run</Btn>{ctx ? <Btn small icon="refresh" onClick={() => { setCtx(null); setResult(null); }}>Reset</Btn> : null}</div>
          {testErr ? <ErrorBox error={testErr} /> : null}
          {result ? (
            <div className="dt-result">
              <PropRow label="Rules matched"><b>{result.matched.length ? result.matched.join(', ') : 'none'}</b></PropRow>
              <PropRow label="Result"><code className="mono">{JSON.stringify(result.result)}</code></PropRow>
            </div>
          ) : null}
        </PropSection>
        <PropSection title="Use it" open={false}>
          <div className="small dim dt-help">
            <p>Workflows: add a Business Rule step and choose this table.</p>
            <p>Activities: the handler decision.evaluate, with this table's code as decision.</p>
            <p className="mono">{res.code}</p>
          </div>
        </PropSection>
      </aside>
    </div>
  );
}
