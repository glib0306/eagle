// Generate an application: a short description (or free text the local AI model turns into one) becomes a data model
// and an application in the project; both are saved as ordinary resources and can be changed in their studios.
import { useState } from 'react';
import { get, post } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, ErrorBox } from '../ui';
import { Modal } from '@shared/ui';
import { Icon } from '@shared/icons';

interface Preview { datamodel: { tables: { name: string; label: string; columns: { name: string; type: string; values?: string[] }[] }[]; relations: any[] }; app: any; warnings: string[]; errors: string[]; things: string[] }

const EXAMPLE = 'Customer: name, phone, email, city\nOrder: number, customer -> Customer, order date, status (new, paid, shipped), amount money, notes long text';
const codeOf = (s: string) => s.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('').replace(/^(\d)/, 'A$1').slice(0, 40) || 'Generated';

export default function GenerateAppDialog({ projectId, onClose, onDone }: { projectId: number; onClose(): void; onDone(): void }) {
  const ws = useWs();
  const ai = useLoad(() => get<{ enabled: boolean; problem: string | null }>('/ai/status').catch(() => ({ enabled: false, problem: null })), []);
  const templates = useLoad(() => get<{ items: { id: string; industry: string; title: string; prefix: string; summary: string; spec: string }[] }>('/ai/templates').then((r) => r.items).catch(() => []), []);
  const [title, setTitle] = useState('');
  const [prefix, setPrefix] = useState('');
  const [text, setText] = useState('');
  const [spec, setSpec] = useState(EXAMPLE);
  const [apply, setApply] = useState(true);
  const [pv, setPv] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const aiOn = !!(ai.data && ai.data.enabled && !ai.data.problem);

  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(null); try { await fn(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(null); } };
  const fromText = () => run('ai', async () => { const r = await post<{ spec: string }>('/ai/spec', { text }); setSpec(r.spec); setPv(null); });
  const preview = () => run('preview', async () => { setPv(await post<Preview>('/ai/generate/preview', { spec, title: title || undefined, prefix })); });
  const create = () => run('create', async () => {
    const p = pv || (await post<Preview>('/ai/generate/preview', { spec, title: title || undefined, prefix }));
    if (p.errors.length) { setPv(p); throw new Error('Fix the description first'); }
    const code = codeOf(title || p.app.title);
    const dm = await post<{ id: number }>('/resources', { kind: 'datamodel', code: 'DM_' + code, name: (title || p.app.title) + ' data', projectId, content: p.datamodel });
    if (apply) await post('/resources/' + dm.id + '/apply');
    const app = await post<{ id: number }>('/resources', { kind: 'app', code: 'APP_' + code, name: title || p.app.title, projectId, content: p.app });
    ws.log('success', 'APP_' + code, 'Generated ' + p.datamodel.tables.length + ' table(s) and the application APP_' + code + (apply ? '; the tables are made in BizDB' : ''));
    ws.toast('Application APP_' + code + ' generated', 'success');
    onDone(); onClose();
    ws.open('resource', app.id, 'APP_' + code, 'app');
  });

  return (
    <Modal title="Generate Application" icon="zap" wide onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn icon="eye" busy={busy === 'preview'} disabled={!spec.trim()} onClick={preview}>Preview</Btn>
      <Btn kind="primary" icon="zap" busy={busy === 'create'} disabled={!spec.trim()} onClick={create}>Generate</Btn>
    </>}>
      <div className="gen-app">
        <div className="form-grid">
          <Field label="Application title"><Input value={title} placeholder="e.g. Sales" onValue={setTitle} /></Field>
          <Field label="Table name prefix" hint="Keeps the tables apart from others, e.g. sales"><Input value={prefix} placeholder="(none)" onValue={(v) => setPrefix(v.replace(/[^A-Za-z0-9_]/g, '').toLowerCase())} /></Field>
        </div>
        <Field label="Start from an industry template" wide>
          <select value="" onChange={(e) => { const t = (templates.data || []).find((x) => x.id === e.target.value); if (t) { setSpec(t.spec); setTitle(t.title); setPrefix(t.prefix); setPv(null); } }}>
            <option value="">(choose a template, or write your own below)</option>
            {(templates.data || []).map((t) => <option key={t.id} value={t.id}>{t.industry + ' · ' + t.title}</option>)}
          </select>
        </Field>
        {aiOn ? (
          <Field label="Describe it in your own words (local AI model)" wide>
            <textarea rows={3} value={text} placeholder="We buy parts from suppliers and track each order until it arrives…" onChange={(e) => setText(e.target.value)} />
            <div className="row gap mt"><Btn small icon="cpu" busy={busy === 'ai'} disabled={!text.trim()} onClick={fromText}>Make the description</Btn><span className="dim small">The local model writes the description below; check it before generating.</span></div>
          </Field>
        ) : <div className="note-box small"><Icon name="info" size={14} /> Write the description below. With a local AI model set under Settings › Parameters, free text can be turned into one.</div>}
        <Field label="Description" wide hint="One thing per line: Thing: field, field type, field (choice, choice), field -> Other thing">
          <textarea className="code" rows={7} value={spec} onChange={(e) => { setSpec(e.target.value); setPv(null); }} />
        </Field>
        <label className="check"><input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} /> Make the tables in BizDB now</label>
        {err ? <ErrorBox error={err} /> : null}
        {pv ? (
          <div className="gen-preview">
            {pv.errors.map((e) => <div key={e} className="c-red small">{e}</div>)}
            {pv.warnings.map((w) => <div key={w} className="c-yellow small"><Icon name="alert" size={12} /> {w}</div>)}
            {pv.datamodel.tables.map((t) => {
              const s = pv.app.screens.find((x: any) => x.table === t.name) || {};
              return (
                <div key={t.name} className="gen-table">
                  <b>{t.label}</b> <span className="mono dim small">app_{t.name}</span>
                  {s.board ? <span className="pill small">board by {s.board.column}</span> : null}{s.calendar ? <span className="pill small">calendar by {s.calendar.column}</span> : null}
                  <div className="small">{t.columns.filter((c) => c.name !== 'id').map((c) => <span key={c.name} className="gen-col"><span className="mono">{c.name}</span> <span className="dim">{c.type}{c.values ? ' (' + c.values.join(', ') + ')' : ''}</span></span>)}</div>
                </div>
              );
            })}
            <div className="dim small">{pv.datamodel.relations.length} link(s) between tables · {pv.app.screens.length} screen(s)</div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
