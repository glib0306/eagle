// Plugin designer (resource kind "plugin"): handlers written in JavaScript that Simple Business Activities, workflows
// and packages use like the built-in ones. Eagle Engine runs them in the Business Script sandbox with the rights of
// the user they run for (a plugin never adds rights). Saving registers them at once.
import { useEffect, useState } from 'react';
import { post, errorText, Activity } from '../api';
import { useWs } from '../store';
import { Btn, Select, Input, Field, ArgsEditor, PropSection, Empty, useToolbox, DOMAINS } from '../ui';
import { Icon } from '@shared/icons';
import { CodeEditor } from '../lib/CodeEditor';
import { DesignerProps } from './index';

interface Arg { name: string; type: string; required?: boolean; default?: any; description?: string }
interface PHandler { name: string; description?: string; domain?: string; permission?: string; timeoutMs?: number; inputs?: Arg[]; source: string }
export interface PluginContent { prefix: string; description?: string; handlers: PHandler[] }

const SAMPLE = '// input: the handler\'s inputs; eagle: data, call, publish, log, user (as in Business Scripts)\n' +
  'eagle.log(\'Hello from \' + eagle.user.username);\nreturn { text: \'Hello \' + (input.name || \'world\') };\n';

export function newHandler(prefix: string, taken: string[]): PHandler {
  let i = 1; while (taken.indexOf(prefix + '.handler' + i) >= 0) i++;
  return { name: prefix + '.handler' + i, description: '', domain: 'common', inputs: [{ name: 'name', type: 'string' }], source: SAMPLE };
}

export default function PluginDesigner({ res, content, setContent, readOnly, register, active, tabKey }: DesignerProps) {
  const ws = useWs();
  const c: PluginContent = { prefix: content.prefix || '', description: content.description || '', handlers: content.handlers || [] };
  const [sel, setSel] = useState(0);
  const h = c.handlers[Math.min(sel, c.handlers.length - 1)];
  const set = (patch: Partial<PluginContent>) => setContent(Object.assign({}, c, patch));
  const setH = (patch: Partial<PHandler>) => set({ handlers: c.handlers.map((x, i) => (x === h ? Object.assign({}, x, patch) : x)) });
  const short = h ? h.name.split('.').slice(1).join('.') : '';
  const setPrefix = (p: string) => { const v = p.toLowerCase().replace(/[^a-z0-9_]/g, ''); set({ prefix: v, handlers: c.handlers.map((x) => Object.assign({}, x, { name: v + '.' + x.name.split('.').slice(1).join('.') })) }); };
  const addHandler = () => { set({ handlers: c.handlers.concat([newHandler(c.prefix || 'plugin', c.handlers.map((x) => x.name))]) }); setSel(c.handlers.length); };
  const dropHandler = () => { if (!h || c.handlers.length < 2) return; set({ handlers: c.handlers.filter((x) => x !== h) }); setSel(0); };
  const makeActivity = async () => {
    if (!h) return;
    if ((ws.tabs.find((t) => t.id === tabKey) || { dirty: false }).dirty) { ws.toast('Save the plugin first: activities use the saved handlers', 'error'); return; }
    try {
      const code = ('BA_' + h.name.replace(/[^A-Za-z0-9]+/g, '_')).slice(0, 100);
      const a = await post<Activity>('/activities', { code, name: h.description || h.name, type: 'simple', handler: h.name, domain: h.domain || 'common', projectId: res.projectId, inputArgs: h.inputs || [], outputArgs: [] });
      ws.log('success', res.code, 'Activity ' + a.code + ' runs ' + h.name); ws.refresh();
      ws.open('activity', a.id, a.code, 'zap');
    } catch (e: any) { ws.toast(errorText(e), 'error'); }
  };
  useEffect(() => { register({ validate: () => ws.log('info', res.code, 'Eagle Engine checks the handlers when the plugin is saved') }); });
  useToolbox(() => ({ title: 'Plugin', groups: [{ items: [
    { icon: 'plus', label: 'Handler', title: 'Add a handler', disabled: readOnly, run: addHandler },
    { icon: 'zap', label: 'Make an activity', title: 'A Simple Business Activity that runs the selected handler (test it there)', run: makeActivity }
  ] }] }), [readOnly, JSON.stringify(c), sel]); // eslint-disable-line react-hooks/exhaustive-deps
  void active;

  return (
    <div className="plugin-designer">
      <aside className="plugin-side">
        <PropSection title="Plugin">
          <Field label="Prefix" hint="Handler names start with it, e.g. acme.label"><Input value={c.prefix} disabled={readOnly} onValue={setPrefix} /></Field>
          <Field label="Description"><textarea rows={3} value={c.description} disabled={readOnly} onChange={(e) => set({ description: e.target.value })} /></Field>
        </PropSection>
        <PropSection title="Handlers" count={c.handlers.length}>
          {c.handlers.map((x, i) => <div key={i} className={'list-row clickable' + (x === h ? ' on' : '')} onClick={() => setSel(i)}><Icon name="plug" size={13} /><span className="mono">{x.name}</span></div>)}
          {!readOnly ? <Btn small icon="plus" onClick={addHandler}>Add handler</Btn> : null}
        </PropSection>
        <p className="dim small pad">Handlers run in the Business Script sandbox with the rights of the user they run for, plus the grants of the activity that calls them.</p>
      </aside>
      {h ? (
        <div className="plugin-main">
          <div className="plugin-head">
            <Field label="Name"><div className="plugin-name"><span className="mono dim">{c.prefix || '?'}.</span><Input value={short} disabled={readOnly} onValue={(v) => setH({ name: c.prefix + '.' + v.replace(/[^A-Za-z0-9_]/g, '') })} /></div></Field>
            <Field label="Description"><Input value={h.description || ''} disabled={readOnly} onValue={(v) => setH({ description: v })} /></Field>
            <Field label="Domain"><Select value={h.domain || 'common'} disabled={readOnly} onValue={(v) => setH({ domain: v })} options={DOMAINS.map((d) => ({ value: d, label: d.toUpperCase() }))} /></Field>
            <Field label="Permission (optional)" hint="Users need it to run the handler"><Input value={h.permission || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setH({ permission: v || undefined })} /></Field>
            <Field label="Timeout (ms)"><Input value={h.timeoutMs ? String(h.timeoutMs) : ''} disabled={readOnly} placeholder="server default" onValue={(v) => setH({ timeoutMs: Number(v.replace(/[^0-9]/g, '')) || undefined })} /></Field>
            <span className="grow" />
            <Btn small icon="zap" onClick={makeActivity}>Make an activity</Btn>
            {!readOnly && c.handlers.length > 1 ? <Btn small kind="danger" icon="trash" onClick={dropHandler}>Remove handler</Btn> : null}
          </div>
          <PropSection title="Inputs" count={(h.inputs || []).length}><ArgsEditor value={h.inputs || []} readOnly={readOnly} direction="IN" onValue={(v) => setH({ inputs: v })} /></PropSection>
          <div className="plugin-code"><CodeEditor value={h.source} readOnly={readOnly} onChange={(v) => setH({ source: v })} /></div>
        </div>
      ) : <Empty icon="plug">Add a handler to the plugin.</Empty>}
    </div>
  );
}
