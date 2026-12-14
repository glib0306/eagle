// Business Logic studio (Business Scripts): the logic is built from blocks (no code); the generated JavaScript, and
// hand-written scripts, are shown in expert mode. Server validation and runs; a local step debugger that follows the
// blocks (or lines, with breakpoints, in code); variables; properties and version history.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LogicEditor from './LogicEditor';
import { parseSource, compile, emptyLogic, Logic } from '../lib/logic';
import { useExpert, setExpert } from '../lib/expert';
import { get, put, post, Script, Project, Execution, Activity, runAndWait, errorText } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Input, Select, Badge, Tabs, Loading, ErrorBox, JsonBox, fmtDur, fmtTime, useRun, useSaveKey, DOMAINS, Empty, PropSection, PropRow, useToolbox, Toggle } from '../ui';
import { openStudio } from '../App';
import { Icon } from '@shared/icons';
import { useCommands } from '../kinds';
import { CodeEditor, CodeEditorHandle } from '../lib/CodeEditor';
import { instrument, checkSyntax, ScriptSyntaxError } from '../lib/instrument';
import DebugWorker from '../lib/debug-worker?worker&inline';
import { VersionsDialog } from './index';
import { ExecutionView } from './Activity';

interface Props { name: string; description: string; domain: string; projectId: number | null; timeoutMs: string }
interface OutLine { level: string; text: string; line?: number; ts: number }
type DebugState = 'idle' | 'running' | 'paused';

const SNIPPETS: { label: string; code: string }[] = [
  { label: 'Call an activity', code: "const r = await eagle.call('BA_Code', { key: input.key });\n" },
  { label: 'Query business data', code: "const rows = await eagle.call('BA_QueryData', { filters: [{ column: 'status', op: 'eq', value: 'open' }] });\n" },
  { label: 'Publish an event', code: "await eagle.publish('order.created', { id: input.id });\n" },
  { label: 'Validate input', code: "if (!input.customerId) throw new Error('Customer is required');\n" },
  { label: 'Loop with progress', code: "for (let i = 0; i < items.length; i++) {\n  eagle.progress(Math.round((i + 1) * 100 / items.length));\n}\n" },
  { label: 'Try / catch', code: "try {\n  \n} catch (e) {\n  eagle.error(e.message);\n  throw e;\n}\n" }
];

export default function ScriptEditor({ id, tab, active }: { id: number; tab: Tab; active: boolean }) {
  const ws = useWs();
  const key = tabId('script', id);
  const editor = useRef<CodeEditorHandle>(null);
  const [script, setScript] = useState<Script | null>(null);
  const [source, setSourceState] = useState('');
  const [props, setPropsState] = useState<Props | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<number, string>>({});
  const [bottom, setBottom] = useState('output');
  const [out, setOut] = useState<OutLine[]>([]);
  const [input, setInput] = useState<any>(() => { try { return JSON.parse(localStorage.getItem('ide.scriptInput.' + id) || '{}'); } catch (e) { return {}; } });
  const [serverRun, setServerRun] = useState<Execution | null>(null);
  const [versions, setVersions] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [bps, setBps] = useState<number[]>(() => { try { return JSON.parse(localStorage.getItem('ide.bp.' + id) || '[]'); } catch (e) { return []; } });
  const [bpOff, setBpOff] = useState<number[]>(() => { try { return JSON.parse(localStorage.getItem('ide.bpoff.' + id) || '[]'); } catch (e) { return []; } });
  const [dbg, setDbg] = useState<DebugState>('idle');
  const [curLine, setCurLine] = useState<number | null>(null);
  const [vars, setVars] = useState<Record<string, any> | null>(null);
  const [result, setResult] = useState<any>(undefined);
  const worker = useRef<Worker | null>(null);
  const { run, busy } = useRun('Script');
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);

  const print = useCallback((level: string, text: string, line?: number) => setOut((o) => o.concat([{ level, text, line, ts: Date.now() }]).slice(-2000)), []);

  const load = useCallback(() => get<Script>('/scripts/' + id).then((s) => {
    setScript(s); setSourceState(s.source || '');
    setPropsState({ name: s.name, description: s.description || '', domain: s.domain, projectId: s.projectId, timeoutMs: s.timeoutMs ? String(s.timeoutMs) : '' });
    setDirtyState(false); ws.setDirty(key, false);
  }).catch((e) => setError(e.message)), [id, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { if (worker.current) worker.current.terminate(); }, []);
  const liveBps = bps.filter((b) => bpOff.indexOf(b) < 0);
  useEffect(() => { localStorage.setItem('ide.bp.' + id, JSON.stringify(bps)); localStorage.setItem('ide.bpoff.' + id, JSON.stringify(bpOff)); if (worker.current) worker.current.postMessage({ type: 'breakpoints', lines: bps.filter((b) => bpOff.indexOf(b) < 0) }); }, [bps, bpOff, id]);
  const related = useLoad(() => get<{ items: Activity[] }>('/activities').then((r) => r.items).catch(() => [] as Activity[]), []);
  const execLog = useLoad(() => (script ? get<{ items: Execution[] }>('/executions?type=script&limit=20&q=' + encodeURIComponent(script.code)).then((r) => r.items).catch(() => [] as Execution[]) : Promise.resolve([] as Execution[])), [script ? script.code : '', serverRun ? serverRun.status : '']);
  useEffect(() => { localStorage.setItem('ide.scriptInput.' + id, JSON.stringify(input)); }, [input, id]);

  const markDirty = () => { setDirtyState(true); ws.setDirty(key, true); };
  const setSource = (v: string) => { setSourceState(v); markDirty(); if (Object.keys(problems).length) setProblems({}); };
  // Visual logic: the blocks kept in the first line of the source, and which block each generated line belongs to.
  const expert = useExpert();
  const logic = useMemo(() => parseSource(source), [source]);
  const compiled = useMemo(() => (logic ? compile(logic) : null), [logic]);
  const [view, setView] = useState<'blocks' | 'code'>('blocks');
  const [blockProblems, setBlockProblems] = useState<Record<string, string>>({});
  useEffect(() => { if (!expert) setView('blocks'); }, [expert]);
  useEffect(() => { if (script && expert && !parseSource(script.source || '') && (script.source || '').trim()) setView('code'); }, [script ? script.id : 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const setLogic = (l: Logic) => setSource(compile(l).code);
  const blockAt = (line: number | null): string | null => {
    if (!compiled || !line) return null;
    let best = 0;
    Object.keys(compiled.lines).forEach((k) => { const n = Number(k); if (n <= line && n > best) best = n; });
    return best ? compiled.lines[best] : null;
  };
  // Editing the generated code turns the script into hand-written code: the blocks line is dropped.
  const setCode = (v: string) => { if (logic && v.split('\n', 1)[0] === source.split('\n', 1)[0]) { setSource(v.split('\n').slice(1).join('\n')); print('warn', 'The script is now hand-written JavaScript: its blocks were removed'); } else setSource(v); };
  const setProps = (p: Props) => { setPropsState(p); markDirty(); };

  // Lint: syntax (same wrapper as Eagle Engine) plus a few checks for common mistakes.
  const lint = useCallback((src: string, report: boolean) => {
    const found: Record<number, string> = {};
    const se = checkSyntax(src);
    if (se) found[se.line] = se.message;
    src.split('\n').forEach((l, i) => {
      const n = i + 1;
      if (/\brequire\s*\(/.test(l)) found[n] = found[n] || 'require() is not available in Business Scripts (sandbox)';
      if (/\bprocess\./.test(l)) found[n] = found[n] || 'process is not available in Business Scripts (sandbox)';
      if (/\beval\s*\(|new\s+Function\s*\(/.test(l)) found[n] = found[n] || 'Code generation (eval / new Function) is blocked by Eagle Engine';
      if (/eagle\.call\s*\(/.test(l) && !/await\s+eagle\.call|return\s+eagle\.call|=\s*eagle\.call\s*\(.*\)\.then/.test(l)) found[n] = found[n] || 'eagle.call returns a Promise: use await';
    });
    setProblems(found);
    if (report) {
      const ks = Object.keys(found);
      if (!ks.length) print('success', 'Lint: no problems found');
      ks.forEach((k) => { print('error', 'Line ' + k + ': ' + found[Number(k)], Number(k)); ws.log('warn', script ? script.code : 'Script', 'Line ' + k + ': ' + found[Number(k)]); });
    }
    return found;
  }, [print, script]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async () => {
    if (!script || !props) return;
    await run('Save', async () => {
      const s = await put<Script>('/scripts/' + id, { code: script.code, name: props.name, description: props.description, domain: props.domain, projectId: props.projectId, timeoutMs: props.timeoutMs ? Number(props.timeoutMs) : null, source });
      setScript(s); setDirtyState(false); ws.setDirty(key, false); ws.refresh();
      print('success', 'Saved ' + s.code + ' (version ' + s.version + ')');
      ws.log('success', 'Script', s.code + ' saved (version ' + s.version + ')');
    });
  }, [script, props, source, id, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const validate = useCallback(async () => {
    lint(source, true);
    await run('Validate', async () => {
      const v = await post<{ ok: boolean; error?: string }>('/scripts/validate', { source });
      if (v.ok) print('success', 'Eagle Engine validation: OK');
      else print('error', 'Eagle Engine validation: ' + v.error);
    });
  }, [source, lint]); // eslint-disable-line react-hooks/exhaustive-deps

  const format = useCallback(async () => {
    try {
      const [prettier, babel] = await Promise.all([import('prettier/standalone'), import('prettier/parser-babel')]);
      const tabSize = ws.settings.editor.tabSize || 2;
      const wrapped = 'async function __script__() {\n' + source + '\n}\n';
      const f = prettier.format(wrapped, { parser: 'babel', plugins: [babel], tabWidth: tabSize, singleQuote: true, printWidth: 120, semi: true, trailingComma: 'none' });
      const body = f.split('\n'); body.shift();
      while (body.length && body[body.length - 1].trim() === '') body.pop();
      body.pop(); // closing brace of the wrapper
      const pad = ' '.repeat(tabSize);
      const next = body.map((l: string) => (l.startsWith(pad) ? l.slice(tabSize) : l)).join('\n') + '\n';
      if (next !== source) { setSource(next); print('info', 'Formatted'); } else print('info', 'Already formatted');
    } catch (e: any) { print('error', 'Format failed: ' + String(e.message).split('\n')[0]); }
  }, [source, ws.settings.editor.tabSize]); // eslint-disable-line react-hooks/exhaustive-deps

  const runServer = useCallback(async () => {
    if (!script) return;
    if (dirty) { ws.toast('Save the script first: Eagle Engine runs the saved version', 'error'); return; }
    setBottom('result'); setServerRun(null);
    print('info', 'Run on Eagle Engine: ' + script.code + ' input ' + JSON.stringify(input));
    await run('Run', async () => {
      const e = await runAndWait('script', script.code, input, setServerRun);
      setServerRun(e);
      print(e.status === 'completed' ? 'success' : 'error', 'Result: ' + e.status.toUpperCase() + ' in ' + fmtDur(e.durationMs) + (e.error ? ' · ' + e.error : ''));
    });
  }, [script, dirty, input]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- local debugger ----
  const stopDebug = useCallback((why?: string) => {
    if (worker.current) { worker.current.postMessage({ type: 'stop' }); const w = worker.current; setTimeout(() => w.terminate(), 300); worker.current = null; }
    setDbg('idle'); setCurLine(null);
    if (why) print('warn', why);
  }, [print]);

  const startDebug = useCallback((stepFirst: boolean) => {
    if (worker.current) stopDebug();
    let code: string;
    try { code = instrument(source).code; } catch (e: any) {
      if (e instanceof ScriptSyntaxError) setProblems({ [e.line]: e.message });
      print('error', 'Cannot debug: ' + e.message); setBottom('output'); return;
    }
    const w: Worker = new DebugWorker();
    worker.current = w;
    setDbg('running'); setVars(null); setResult(undefined); setBottom('debug');
    print('info', 'Debugging ' + (script ? script.code : '') + ' locally (unsaved changes included). eagle.call and eagle.publish run on Eagle Engine as ' + ws.user.username + '.');
    w.onmessage = async (ev: MessageEvent) => {
      const m = ev.data;
      if (worker.current !== w) return;
      if (m.type === 'paused') { setDbg('paused'); setCurLine(m.line); setVars(m.vars); }
      else if (m.type === 'log') print(m.level, m.text, m.line);
      else if (m.type === 'progress') print('info', 'Progress ' + m.value + '%');
      else if (m.type === 'call') {
        print('info', 'eagle.call(' + m.target + ') → Eagle Engine', m.line);
        try {
          const e = await runAndWait('activity', m.target, m.payload);
          if (e.status === 'completed') { print('success', m.target + ' completed in ' + fmtDur(e.durationMs)); w.postMessage({ type: 'reply', id: m.id, ok: true, value: e.output }); }
          else { print('error', m.target + ' ' + e.status + ': ' + (e.error || '')); w.postMessage({ type: 'reply', id: m.id, ok: false, error: e.error || e.status }); }
        } catch (x: any) { print('error', m.target + ': ' + errorText(x)); w.postMessage({ type: 'reply', id: m.id, ok: false, error: errorText(x) }); }
      } else if (m.type === 'publish') {
        try { const r = await post('/events/publish', { code: m.target, payload: m.payload }); print('info', 'Event ' + m.target + ' published'); w.postMessage({ type: 'reply', id: m.id, ok: true, value: r }); }
        catch (x: any) { print('error', 'Publish ' + m.target + ': ' + errorText(x)); w.postMessage({ type: 'reply', id: m.id, ok: false, error: errorText(x) }); }
      } else if (m.type === 'done') {
        setVars(null); setResult(m.result); print('success', 'Result: SUCCESS in ' + m.ms + ' ms (' + m.steps + ' steps) · ' + JSON.stringify(m.raw));
        setDbg('idle'); setCurLine(null); w.terminate(); worker.current = null;
      } else if (m.type === 'error') {
        print('error', 'Error at line ' + m.line + ': ' + m.message, m.line);
        if (m.line) setProblems({ [m.line]: m.message });
        setDbg('idle'); setCurLine(null); w.terminate(); worker.current = null;
      } else if (m.type === 'stopped') { setDbg('idle'); setCurLine(null); }
    };
    w.onerror = (e) => { print('error', 'Debugger: ' + e.message); stopDebug(); };
    w.postMessage({ type: 'start', code, input, breakpoints: bps.filter((b) => bpOff.indexOf(b) < 0), stepFirst });
  }, [source, input, bps, bpOff, script, print, stopDebug]); // eslint-disable-line react-hooks/exhaustive-deps

  const resume = (how: 'continue' | 'step') => { if (worker.current && dbg === 'paused') { setDbg('running'); setCurLine(null); worker.current.postMessage({ type: how }); } };
  const toggleBp = (line: number) => { setBps((b) => (b.indexOf(line) >= 0 ? b.filter((x) => x !== line) : b.concat([line]).sort((a, c) => a - c))); setBpOff((o) => o.filter((x) => x !== line)); };

  useSaveKey(active, save);
  useCommands(key, { save, validate, run: runServer, debug: () => (dbg === 'paused' ? resume('continue') : startDebug(false)), format, test: runServer });
  useEffect(() => {
    if (!active) return undefined;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'F10') { e.preventDefault(); if (dbg === 'paused') resume('step'); else if (dbg === 'idle') startDebug(true); }
      if (e.key === 'F9') { e.preventDefault(); toggleBp(cursor.line); }
      if (e.key === 'F8') { e.preventDefault(); resume('continue'); }
      if (e.shiftKey && e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); format(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  useEffect(() => { if (script) ws.setStatus({ Script: script.code + '.js', Line: cursor.line + ':' + cursor.col, Language: 'JavaScript', Runtime: 'Node 12 (Eagle Engine sandbox)', Debug: dbg === 'idle' ? '' : dbg }); }, [script, cursor, dbg]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = !!script && !script.packageName && ws.can('scripts.manage');
  useToolbox(() => ({ title: 'Script Tools', groups: [{ items: [
    { icon: 'plus', label: 'New Script', run: () => ws.toast('Use New (Ctrl+N) and choose Business Script') },
    { icon: 'folderOpen', label: 'Open Script', run: () => openStudio(ws, 'script') },
    { icon: 'template', label: 'Templates', run: () => setBottom('snippets') },
    { icon: 'play', label: 'Run Script', run: () => runServer() },
    { icon: 'bug', label: 'Debug', run: () => startDebug(false) },
    { icon: 'test', label: 'Test', run: () => setBottom('input') },
    { icon: 'braces', label: 'Format', run: () => format(), disabled: !canEdit },
    { icon: 'lint', label: 'Lint', run: () => { lint(source, true); setBottom('output'); } },
    { icon: 'api', label: 'API Client', run: () => openStudio(ws, 'api') },
    { icon: 'db', label: 'DB Client', run: () => ws.open('data', 'all', 'Business Data', 'table') },
    { icon: 'history', label: 'Versions', run: () => setVersions(true) }
  ] }] }), [source, canEdit, runServer, startDebug, format, lint]);

  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!script || !props) return <Loading />;
  const readOnly = !!script.packageName || !ws.can('scripts.manage');
  const showBlocks = view === 'blocks' || !expert;
  const problemCount = showBlocks && logic ? Object.keys(blockProblems).length : Object.keys(problems).length;

  const calls = uniq(source.match(/eagle\.call\(\s*['"][^'"]+['"]/g) || []).map((x) => x.replace(/.*['"]([^'"]+)['"]/, '$1'));
  const events = uniq(source.match(/eagle\.publish\(\s*['"][^'"]+['"]/g) || []).map((x) => x.replace(/.*['"]([^'"]+)['"]/, '$1'));
  const users = (related.data || []).filter((a) => a.scriptCode === script.code);
  const inArgs: any[] = []; const outArgs: any[] = [];
  users.forEach((a) => { a.inputArgs.forEach((x) => { if (!inArgs.some((y) => y.name === x.name)) inArgs.push(x); }); a.outputArgs.forEach((x) => { if (!outArgs.some((y) => y.name === x.name)) outArgs.push(x); }); });
  const varRows = vars ? flatVars(vars) : result !== undefined ? flatVars(result !== null && typeof result === 'object' ? result : { result }) : [];
  return (
    <div className="designer">
      <div className="designer-head">
        <Icon name="code" size={22} className="c-green" />
        <div className="title"><b>Business Logic: {script.code}</b><small>{props.name} · v{script.version}{script.projectCode ? ' · ' + script.projectCode + ' (' + script.projectStatus + ')' : ''}{script.packageName ? ' · package ' + script.packageName : ''}</small></div>
        {readOnly ? <Badge status="disabled">Read-only</Badge> : null}
        {dirty ? <Badge status="pending">Unsaved</Badge> : null}
        <span className="grow" />
        <div className="btn-group">
          <Btn small icon="play" kind="success" busy={busy === 'Run'} onClick={runServer} title="Run the saved script on Eagle Engine (F5)">Run</Btn>
          {dbg === 'idle' ? <Btn small icon="bug" onClick={() => startDebug(false)} title="Debug locally, stopping at breakpoints (Shift+F5)">Debug</Btn> : null}
          {dbg === 'idle' ? <Btn small icon="stepInto" onClick={() => startDebug(true)} title="Start debugging at the first line (F10)">Step</Btn> : null}
          {dbg !== 'idle' ? <Btn small icon="play" disabled={dbg !== 'paused'} onClick={() => resume('continue')} title="Continue (F8)">Continue</Btn> : null}
          {dbg !== 'idle' ? <Btn small icon="stepOver" disabled={dbg !== 'paused'} onClick={() => resume('step')} title="Step to the next statement (F10)">Step</Btn> : null}
          {dbg !== 'idle' ? <Btn small icon="stop" kind="danger" onClick={() => stopDebug('Debugging stopped')} title="Stop">Stop</Btn> : null}
        </div>
        <Btn small icon="check" busy={busy === 'Validate'} onClick={validate}>Validate</Btn>
        {!showBlocks ? <>
          <Btn small icon="braces" onClick={format} disabled={readOnly} title="Format (Shift+Alt+F)">Format</Btn>
          <Btn small icon="lint" onClick={() => { lint(source, true); setBottom('output'); }} title="Lint: syntax and sandbox rules">Lint</Btn>
          <Btn small icon="search" onClick={() => editor.current && editor.current.openFind()} title="Find / replace (Ctrl+F)">Find</Btn>
        </> : null}
        <Btn small icon="history" onClick={() => setVersions(true)}>Versions</Btn>
        <Btn small icon="save" kind="primary" busy={busy === 'Save'} disabled={readOnly || !dirty} onClick={save}>Save</Btn>
      </div>
      <div className="lang-tabs">
        <button className={showBlocks ? 'on' : ''} onClick={() => setView('blocks')}><Icon name="puzzle" size={13} /> Blocks</button>
        {expert ? <button className={!showBlocks ? 'on' : ''} onClick={() => setView('code')} title="The JavaScript Eagle Engine runs (expert mode)"><Icon name="code" size={13} /> JavaScript</button> : null}
        <span className="grow" />
        <span className="dim small">{logic ? countSteps(logic) + ' blocks' : source.split('\n').length + ' lines of code'} · {problemCount ? problemCount + ' problem(s)' : 'no problems'}</span>
      </div>
      <div className="script-layout">
        <div className="script-main">
          <div className="script-code-row">
            {showBlocks ? (
              logic ? <LogicEditor logic={logic} onChange={setLogic} readOnly={readOnly} expert={expert} current={blockAt(curLine)} onProblems={setBlockProblems} />
                : (
                  <div className="logic-handwritten">
                    <Icon name="code" size={40} className="c-blue" />
                    <b>{script.code} is written in JavaScript</b>
                    <span className="dim">It was written as code, so it has no blocks. Turn on expert mode to read and change the code, or rebuild the logic with blocks (the code is replaced; earlier versions stay in Versions).</span>
                    <div className="row gap">
                      {!expert ? <Btn icon="code" onClick={() => { setExpert(true); setView('code'); }}>Turn on expert mode</Btn> : <Btn icon="code" onClick={() => setView('code')}>Show the code</Btn>}
                      <Btn kind="primary" icon="puzzle" disabled={readOnly} onClick={() => { if (window.confirm('Replace the JavaScript of ' + script.code + ' with blocks? Earlier versions stay in Versions.')) setLogic(emptyLogic(props.name)); }}>Rebuild with blocks</Btn>
                    </div>
                  </div>
                )
            ) : <>
              {logic ? <div className="logic-banner"><Icon name="info" size={14} />This code is generated from the blocks. Changing it here turns the script into hand-written JavaScript and removes its blocks.</div> : null}
              <CodeEditor ref={editor} value={source} onChange={setCode} readOnly={readOnly} breakpoints={liveBps} onToggleBreakpoint={toggleBp} currentLine={curLine}
                errorLines={problems} fontSize={ws.settings.editor.fontSize} tabSize={ws.settings.editor.tabSize} onCursor={(line, col) => setCursor({ line, col })} />
            </>}
          </div>
          <div className="script-bottom-row">
            <div className="script-bottom">
              <Tabs value={bottom} onChange={setBottom} tabs={[{ id: 'output', label: 'Output' }, { id: 'debug', label: 'Debug' }, { id: 'result', label: 'Test Result' }, { id: 'log', label: 'Execution Log' }, { id: 'input', label: 'Test Input' }, { id: 'problems', label: 'Problems' + (problemCount ? ' (' + problemCount + ')' : '') }, { id: 'snippets', label: 'Templates' }]}
                right={<button className="x" title="Clear" onClick={() => setOut([])}><Icon name="broom" size={13} /></button>} />
              <div className="bottom-body">
                {bottom === 'output' || bottom === 'debug' ? (
                  <div className="console">
                    {out.filter((l) => bottom === 'output' || l.line !== undefined || /Debug|Result|Error/.test(l.text)).map((l, i) => (
                      <div key={i} className={'log-line ' + l.level} onClick={() => l.line && editor.current && editor.current.goto(l.line)}>
                        <span className="ts">[{new Date(l.ts).toLocaleTimeString()}]</span>{l.line ? <span className="lv info">L{l.line}</span> : null}<span className="msg">{l.text}</span>
                      </div>
                    ))}
                    {!out.length ? <div className="dim">{showBlocks ? 'Run (F5) runs the saved logic on Eagle Engine. Debug (Shift+F5) runs it here and Step (F10) goes block by block, showing the kept values.' : 'Run (F5) executes the saved script on Eagle Engine. Debug (Shift+F5) runs it here step by step: click a line number to set a breakpoint.'}</div> : null}
                  </div>
                ) : null}
                {bottom === 'input' ? <div className="pad"><p className="dim small">The script receives this object as <code>input</code> (Run and Debug).</p><JsonBox rows={8} value={input} onValue={setInput} /></div> : null}
                {bottom === 'result' ? <ExecutionView exec={serverRun} title="Eagle Engine run" /> : null}
                {bottom === 'log' ? (
                  <table className="grid-table hover">
                    <thead><tr><th>#</th><th>Status</th><th>User</th><th>Started</th><th>Duration</th><th>Error</th></tr></thead>
                    <tbody>{(execLog.data || []).map((e) => <tr key={e.id} className="clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}><td>{e.id}</td><td><Badge status={e.status} /></td><td>{e.username}</td><td>{fmtTime(e.startedAt || e.queuedAt)}</td><td>{fmtDur(e.durationMs)}</td><td className="dim ellipsis">{e.error || ''}</td></tr>)}
                      {execLog.data && !execLog.data.length ? <tr><td colSpan={6} className="dim">No server runs of {script.code} yet.</td></tr> : null}</tbody>
                  </table>
                ) : null}
                {bottom === 'problems' ? (
                  <div className="console">
                    {showBlocks && logic ? Object.keys(blockProblems).map((id) => <div key={id} className="log-line error clickable" onClick={() => { const el = document.querySelector('.logic-block[data-step="' + id + '"]') as HTMLElement | null; if (el) { el.scrollIntoView({ block: 'center' }); el.click(); } }}><span className="lv error">Block</span><span className="msg">{blockProblems[id]}</span></div>)
                      : Object.keys(problems).map((l) => <div key={l} className="log-line error clickable" onClick={() => editor.current && editor.current.goto(Number(l))}><span className="lv error">Line {l}</span><span className="msg">{problems[Number(l)]}</span></div>)}
                    {!problemCount ? <div className="dim">No problems. Use Validate to check the script with Eagle Engine.</div> : null}
                  </div>
                ) : null}
                {bottom === 'snippets' && !showBlocks ? <div className="pad snippets">{SNIPPETS.map((sn) => <button key={sn.label} className="snippet" disabled={readOnly} onClick={() => editor.current && editor.current.insert(sn.code)}>{sn.label}</button>)}</div> : null}
              </div>
            </div>
            <section className="var-panel">
              <header><b>{showBlocks ? 'Values (Debug)' : 'Variables (Debug)'}{dbg === 'paused' ? (showBlocks ? ' · paused' : ' · line ' + curLine) : vars === null && result !== undefined ? ' · return value' : ''}</b></header>
              <div className="var-body">
                {varRows.length ? (
                  <table className="grid-table var-grid"><thead><tr><th>#</th><th>Name</th><th>Type</th><th>Value</th></tr></thead>
                    <tbody>{varRows.map((r, i) => <tr key={r.name}><td className="dim">{i + 1}</td><td className="v-name">{r.name}</td><td className="dim">{r.type}</td><td className="mono ellipsis" title={r.value}>{r.value}</td></tr>)}</tbody></table>
                ) : <div className="dim small pad">Pause at a breakpoint or step to see variables.</div>}
                {vars ? <details className="var-tree"><summary className="dim small">Tree view</summary><VarTree value={vars} /></details> : null}
              </div>
            </section>
            {!showBlocks ? <section className="bp-panel">
              <header><b>Breakpoints</b><span className="grow" /><button className="x" title="Add a breakpoint on the cursor line (F9)" onClick={() => toggleBp(cursor.line)}><Icon name="plus" size={13} /></button>{bps.length ? <button className="x" title="Remove all" onClick={() => { setBps([]); setBpOff([]); }}><Icon name="trash" size={13} /></button> : null}</header>
              <div className="var-body">
                {bps.map((b) => (
                  <div key={b} className="list-row clickable" onClick={() => editor.current && editor.current.goto(b)}>
                    <input type="checkbox" checked={bpOff.indexOf(b) < 0} onClick={(e) => e.stopPropagation()} onChange={(e) => setBpOff((o) => (e.target.checked ? o.filter((x) => x !== b) : o.concat([b])))} title="Enabled" />
                    <span className="bp-dot" />Line {b}<span className="dim grow ellipsis">{(source.split('\n')[b - 1] || '').trim()}</span>
                    <button className="x" onClick={(e) => { e.stopPropagation(); toggleBp(b); }}><Icon name="x" size={12} /></button>
                  </div>
                ))}
                {!bps.length ? <div className="dim small pad">Click a line number (or F9) to add one.</div> : null}
              </div>
            </section> : null}
          </div>
        </div>
        <aside className="props-panel">
          <div className="props-title"><Icon name="file" size={18} className="c-blue" /><b>{script.code}.js</b></div>
          <PropSection title="General">
            <PropRow label="Script Name"><Input value={script.code} disabled /></PropRow>
            <PropRow label="Display Name"><Input value={props.name} disabled={readOnly} onValue={(v) => setProps(Object.assign({}, props, { name: v }))} /></PropRow>
            <PropRow label="Built with"><Input value={logic ? 'Blocks (no code)' : 'JavaScript (expert)'} disabled /></PropRow>
            <PropRow label="Type"><Input value="Business Script" disabled /></PropRow>
            <PropRow label="Category"><Select value={props.domain} disabled={readOnly} onValue={(v) => setProps(Object.assign({}, props, { domain: v }))} options={DOMAINS.map((d) => ({ value: d, label: d.toUpperCase() }))} /></PropRow>
            <PropRow label="Project"><Select value={props.projectId || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setProps(Object.assign({}, props, { projectId: Number(v) || null }))} options={(projects.data ? projects.data.items : []).map((p) => ({ value: String(p.id), label: p.code }))} /></PropRow>
            <PropRow label="Version"><Input value={'v' + script.version} disabled /></PropRow>
            <PropRow label="Status"><Badge status={script.projectStatus === 'deployed' ? 'deployed' : 'pending'}>{script.projectStatus === 'deployed' ? 'Deployed' : 'In Development'}</Badge></PropRow>
            <PropRow label="Description"><textarea rows={2} value={props.description} disabled={readOnly} onChange={(e) => setProps(Object.assign({}, props, { description: e.target.value }))} /></PropRow>
          </PropSection>
          <PropSection title="Input Parameters" count={inArgs.length} open={false}>{inArgs.length ? inArgs.map((a) => <div key={a.name} className="list-row"><b>{a.name}</b><span className="dim">{a.type}{a.required ? ' · required' : ''}</span></div>) : <div className="dim small">Defined by the Business Activities that run this script.</div>}</PropSection>
          <PropSection title="Output Parameters" count={outArgs.length} open={false}>{outArgs.length ? outArgs.map((a) => <div key={a.name} className="list-row"><b>{a.name}</b><span className="dim">{a.type}</span></div>) : <div className="dim small">The returned object is the output.</div>}</PropSection>
          <PropSection title="Dependencies" count={calls.length} open={false}>{calls.length ? calls.map((c) => <div key={c} className="list-row"><Icon name="zap" size={13} className="c-purple" />{c}<span className="dim">eagle.call</span></div>) : <div className="dim small">No eagle.call in the source.</div>}</PropSection>
          <PropSection title="Related Activities" count={users.length} open={false}>{users.length ? users.map((a) => <div key={a.id} className="list-row clickable" onClick={() => ws.open('activity', a.id, a.code, 'zap')}><Icon name="zap" size={13} className="c-purple" />{a.code}<span className="dim">{a.name}</span></div>) : <div className="dim small">No scripting activity runs this script yet.</div>}</PropSection>
          <PropSection title="Related Events" count={events.length} open={false}>{events.length ? events.map((c) => <div key={c} className="list-row"><Icon name="bell" size={13} className="c-yellow" />{c}<span className="dim">eagle.publish</span></div>) : <div className="dim small">No eagle.publish in the source.</div>}</PropSection>
          <PropSection title="Execution Settings">
            <PropRow label="Timeout (ms)"><Input value={props.timeoutMs} disabled={readOnly} placeholder="server default" onValue={(v) => setProps(Object.assign({}, props, { timeoutMs: v.replace(/[^0-9]/g, '') }))} /></PropRow>
            <PropRow label="Run Mode"><Input value="Server (ECU sandbox)" disabled /></PropRow>
            <PropRow label="Log Execution"><Toggle value={true} disabled onValue={() => undefined} /></PropRow>
            <PropRow label="Error Handling"><Input value="Fail execution, keep logs" disabled /></PropRow>
          </PropSection>
        </aside>
      </div>
      {versions ? <VersionsDialog path={'/scripts/' + id} current={script.version} readOnly={readOnly} onClose={() => setVersions(false)}
        render={(c) => <pre className="code-view">{c.source}</pre>} onRestore={(c) => { setSource(c.source || ''); setVersions(false); ws.toast('Version loaded; save to keep it'); }} /> : null}
    </div>
  );
  void tab; void Empty;
}

function countSteps(l: Logic): number { let n = 0; const go = (s: any[]) => s.forEach((x) => { n++; ['steps', 'otherwise', 'onError'].forEach((k) => { if (Array.isArray(x[k])) go(x[k]); }); (x.branches || []).forEach((b: any) => go(b.steps)); }); go(l.steps); return n; }
function uniq<T>(a: T[]): T[] { return a.filter((x, i) => a.indexOf(x) === i); }

// Debugger variables as table rows (Name / Type / Value), like the mockup's Variables (Debug) panel.
function flatVars(v: Record<string, any>): { name: string; type: string; value: string }[] {
  return Object.keys(v || {}).map((k) => {
    const x = v[k];
    const t = typeOf(x);
    let val: string;
    if (x && typeof x === 'object' && (x.__undef || x.__unavailable || x.__fn || x.__error)) val = x.__undef ? 'undefined' : x.__unavailable ? 'not initialized' : x.__fn ? 'ƒ ' + x.__fn + '()' : 'Error: ' + x.__error;
    else if (typeof x === 'string') val = JSON.stringify(x);
    else { try { val = JSON.stringify(x); } catch (e) { val = String(x); } }
    return { name: k, type: t, value: val.length > 200 ? val.slice(0, 200) + '…' : val };
  });
}

// Debugger variable view.
function typeOf(v: any): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (v && typeof v === 'object') return v.__undef ? 'undefined' : v.__unavailable ? '-' : v.__fn ? 'function' : v.__error ? 'error' : 'object';
  return typeof v;
}
export function VarTree({ value, depth }: { value: any; depth?: number }) {
  const d = depth || 0;
  const show = (v: any): React.ReactNode => {
    if (v && typeof v === 'object') {
      if (v.__undef) return <span className="v-undef">undefined</span>;
      if (v.__unavailable) return <span className="v-undef">not initialized</span>;
      if (v.__fn) return <span className="v-fn">ƒ {v.__fn}()</span>;
      if (v.__error) return <span className="v-err">Error: {v.__error}</span>;
      return null;
    }
    if (typeof v === 'string') return <span className="v-str">"{v}"</span>;
    if (typeof v === 'number') return <span className="v-num">{v}</span>;
    if (typeof v === 'boolean') return <span className="v-lit">{String(v)}</span>;
    if (v === null) return <span className="v-lit">null</span>;
    return String(v);
  };
  return (
    <table className="var-table">
      <tbody>
        {Object.keys(value || {}).map((k) => {
          const v = value[k];
          const simple = show(v);
          const isObj = v && typeof v === 'object' && simple === null;
          return (
            <tr key={k}>
              <td className="v-name" style={{ paddingLeft: d * 12 }}>{k}</td>
              <td className="v-type dim small">{typeOf(v)}</td>
              <td>{isObj ? <details><summary>{Array.isArray(v) ? 'Array(' + v.length + ')' : '{…} ' + Object.keys(v).length + ' keys'}</summary><VarTree value={v} depth={d + 1} /></details> : simple}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
