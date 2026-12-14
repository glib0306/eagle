// Prediction screen: the user types the values a deployed model looks at and gets its answer (a number, a label with
// how sure the model is, or normal / anomaly; decision trees add the rule that led to the answer). Predictions run on Eagle Engine's local Python, so the screen needs a
// connection; the answers of this visit are kept in a short list for comparison.
import { useState } from 'react';
import { Screen } from '../source';
import { post, isOnline, errorText } from '../conn';
import { Btn, ErrorBox, Empty, Field, Note } from '../ui';

interface Answer { at: string; input: Record<string, string>; text: string; version: number; anomaly: boolean }
const NUMERIC =/int|decimal|float|double|real|bit|bool/i;
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(4));

export function answerText(p: any, target: string | null): string {
  if (p === null || p === undefined) return 'No answer: give every value as a number';
  if (typeof p === 'number') return (target || 'Value') + ' = ' + fmt(p);
  const why = p.rule ? ', because ' + p.rule : '';
  if (p.label !== undefined) return (target || 'Class') + ' = ' + String(p.label) + ' (' + Math.round(p.probability * 1000) / 10 + '% sure' + why + ')';
  if (typeof p.value === 'number') return (target || 'Value') + ' = ' + fmt(p.value) + (why ? ' (' + why.slice(2) + ')' : '');
  if (p.anomaly !== undefined) return (p.anomaly ? 'Anomaly' : 'Normal') + ' (deviation ' + fmt(p.score) + ')';
  return JSON.stringify(p);
}

export function PredictScreen({ screen }: { screen: Screen }) {
  const m = screen.modelMeta;
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  if (!m) return <Empty icon="alert">This screen has no model</Empty>;
  const missing = m.features.filter((f) => !String(values[f.name] || '').trim());
  const bad = m.features.filter((f) => NUMERIC.test(f.type) && String(values[f.name] || '').trim() && isNaN(Number(values[f.name])));
  const go = async () => {
    setBusy(true); setError(null);
    try {
      const row: Record<string, any> = {};
      m.features.forEach((f) => { const v = String(values[f.name] || '').trim(); row[f.name] = NUMERIC.test(f.type) ? Number(v) : v; });
      const r = await post<{ prediction: any; version: number }>('/models/' + encodeURIComponent(m.code) + '/predict', { row });
      const p = r.prediction;
      const a: Answer = { at: new Date().toLocaleTimeString(), input: Object.assign({}, values), text: answerText(p, m.target), version: r.version, anomaly: !!(p && p.anomaly) };
      setAnswers([a].concat(answers).slice(0, 20));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const last = answers[0];
  return (
    <div className="screen predict-screen">
      {m.description ? <p className="dim">{m.description}</p> : null}
      {!isOnline() ? <Note kind="warn">Predictions are made on the server: connect to get an answer.</Note> : null}
      <div className="predict-form">
        {m.features.map((f) => (
          <Field key={f.name} label={f.label} required>
            <input inputMode={NUMERIC.test(f.type) ? 'decimal' : 'text'} value={values[f.name] || ''} onChange={(e) => setValues(Object.assign({}, values, { [f.name]: e.target.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter' && !missing.length && !bad.length && isOnline()) go(); }} />
          </Field>
        ))}
      </div>
      <div className="toolbar">
        <Btn kind="primary" icon="play" busy={busy} disabled={!!missing.length || !!bad.length || !isOnline()} title={missing.length ? 'Fill in ' + missing.map((f) => f.label).join(', ') : ''} onClick={go}>Predict</Btn>
        <Btn icon="x" onClick={() => setValues({})}>Clear</Btn>
        <span className="grow" />
        <span className="dim small">{m.name} · version {m.version}</span>
      </div>
      {bad.length ? <Note kind="warn">{bad.map((f) => f.label).join(', ')} must be a number</Note> : null}
      <ErrorBox error={error} />
      {last ? <div className={'predict-answer' + (last.anomaly ? ' bad' : '')}>{last.text}</div> : null}
      {answers.length > 1 ? (
        <table className="grid predict-history">
          <thead><tr><th>Time</th>{m.features.map((f) => <th key={f.name}>{f.label}</th>)}<th>Answer</th></tr></thead>
          <tbody>{answers.map((a, i) => <tr key={i}><td>{a.at}</td>{m.features.map((f) => <td key={f.name}>{a.input[f.name]}</td>)}<td>{a.text}</td></tr>)}</tbody>
        </table>
      ) : null}
    </div>
  );
}
