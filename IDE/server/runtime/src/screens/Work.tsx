// Work screens: run a Business Activity (input form from its arguments), the user's task inbox and messages.
import React, { useState } from 'react';
import { ArgsForm, buildInput, ArgDef } from '@shared/form';
import { Icon } from '@shared/icons';
import { AppSource, Screen } from '../source';
import { get, post, put, del, isOnline } from '../conn';
import { Btn, ErrorBox, Empty, Note, OutputView, useLoad, fmtTime, toast } from '../ui';

export function ActivityScreen({ src, screen }: { src: AppSource; screen: Screen }) {
  const offlineMeta = src.local ? src.local.meta.activities.find((a) => a.code === screen.activity) : null;
  const meta = screen.activityMeta || offlineMeta;
  const [raw, setRaw] = useState<Record<string, any>>({});
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  if (!meta) return <Empty icon="lock">This action is not available to you</Empty>;
  const args = (meta.inputArgs || []) as ArgDef[];
  const run = async () => {
    const b = buildInput(args, raw);
    if (b.errors.length) { setErr(b.errors.join('. ')); return; }
    setBusy(true); setErr(null); setResult(null);
    try {
      const ex = await src.run(meta.code, b.input, (e) => setResult(e));
      setResult(ex);
      if (ex.status === 'completed') toast(meta.name + ' completed', 'ok');
      else if (ex.status === 'queued-offline') toast(meta.name + ' will run when the server is reachable', 'info');
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="screen narrow">
      <div className="card">
        <h2>{screen.title || meta.name}</h2>
        {meta.description ? <p className="dim">{meta.description}</p> : null}
        {!isOnline() ? (offlineMeta && offlineMeta.local ? <Note kind="warn">Offline: answered from the data kept on this device.</Note>
          : src.canQueue(meta.code) ? <Note kind="warn">Offline: this action is queued and runs when the server is reachable.</Note> : <Note kind="warn">Offline: this action needs the connection to the server.</Note>) : null}
        <ArgsForm key={formKey} args={args} onChange={setRaw} disabled={busy} />
        <ErrorBox error={err} />
        <div className="actions">
          <Btn onClick={() => { setFormKey(formKey + 1); setResult(null); setErr(null); }}>Clear</Btn>
          <Btn kind="primary" icon="play" busy={busy} disabled={!isOnline() && !src.canQueue(meta.code)} onClick={run}>Run</Btn>
        </div>
      </div>
      {result ? (
        <div className={'card result ' + result.status}>
          <h3><Icon name={result.status === 'completed' ? 'checkCircle' : result.status === 'failed' ? 'alert' : 'clock'} size={20} />{result.status === 'queued-offline' ? 'Queued on this device' : result.status}</h3>
          {result.error ? <ErrorBox error={result.error} /> : null}
          {result.note ? <Note>{result.note}</Note> : null}
          {result.status === 'waiting' ? <Note>Waiting for a person to act on a task.</Note> : null}
          {result.output !== undefined ? <OutputView value={result.output} /> : null}
        </div>
      ) : null}
    </div>
  );
}

interface Task { id: number; taskNo: string; kind: 'activity' | 'approval' | 'manual'; title: string; description: string | null; activityCode: string | null; activityName: string | null; input: any; priority: string; status: string; dueAt: string | null; escalatedAt?: string | null; createdBy: string; createdAt: string; output: any; decision: string | null; comment: string | null }

export function TasksScreen() {
  const [scope, setScope] = useState('open');
  const list = useLoad(() => get<{ items: Task[] }>('/tasks?status=' + (scope === 'open' ? 'pending,in_progress' : 'completed,cancelled') + '&limit=100'), [scope]);
  const [cur, setCur] = useState<Task | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<any>(null);
  if (!isOnline()) return <Empty icon="wifi">Tasks need the connection to the server.</Empty>;
  const act = async (what: string, fn: () => Promise<any>, done: string) => {
    setBusy(what); setErr(null);
    try { await fn(); toast(done, 'ok'); setCur(null); setComment(''); list.reload(); } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  return (
    <div className="screen split">
      <div className="list-pane">
        <div className="seg">{['open', 'done'].map((s) => <button key={s} className={scope === s ? 'on' : ''} onClick={() => { setScope(s); setCur(null); }}>{s === 'open' ? 'To do' : 'Done'}</button>)}</div>
        <ErrorBox error={list.error} />
        {(list.data ? list.data.items : []).map((t) => (
          <button key={t.id} className={'list-item' + (cur && cur.id === t.id ? ' on' : '')} onClick={() => { setCur(t); setErr(null); }}>
            <b>{t.title}</b><small>{t.taskNo} · {t.kind}{t.dueAt ? ' · due ' + fmtTime(t.dueAt) : ''}</small><span className={'pill ' + t.priority}>{t.priority}</span>{t.escalatedAt ? <span className="pill escalated" title={'Escalated ' + fmtTime(t.escalatedAt)}>escalated</span> : null}
          </button>
        ))}
        {list.data && !list.data.items.length ? <Empty icon="check">{scope === 'open' ? 'Nothing to do' : 'No finished tasks'}</Empty> : null}
      </div>
      <div className="detail-pane">
        {cur ? (
          <div className="card">
            <h2>{cur.title}</h2>
            <p className="dim">{cur.taskNo} · from {cur.createdBy} · {fmtTime(cur.createdAt)}</p>
            {cur.description ? <p>{cur.description}</p> : null}
            {cur.activityCode ? <p><b>Activity:</b> {cur.activityName || cur.activityCode}</p> : null}
            {cur.input && Object.keys(cur.input).length ? <OutputView value={cur.input} /> : null}
            {cur.output ? <><h3>Result</h3><OutputView value={cur.output} /></> : null}
            {cur.decision ? <p><b>Decision:</b> {cur.decision}{cur.comment ? ' · ' + cur.comment : ''}</p> : null}
            <ErrorBox error={err} />
            {cur.status === 'pending' || cur.status === 'in_progress' ? (
              <>
                <label className="field"><span>Comment</span><textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
                <div className="actions">
                  {cur.kind === 'approval' ? <>
                    <Btn kind="danger" icon="x" busy={busy === 'reject'} onClick={() => act('reject', () => post('/tasks/' + cur.id + '/complete', { decision: 'rejected', comment }), cur.taskNo + ' rejected')}>Reject</Btn>
                    <Btn kind="primary" icon="check" busy={busy === 'approve'} onClick={() => act('approve', () => post('/tasks/' + cur.id + '/complete', { decision: 'approved', comment }), cur.taskNo + ' approved')}>Approve</Btn>
                  </> : cur.kind === 'activity' ? (
                    <Btn kind="primary" icon="play" busy={busy === 'run'} onClick={() => act('run', () => post('/tasks/' + cur.id + '/execute', { input: cur.input || {} }), cur.taskNo + ' started')}>Run {cur.activityName || cur.activityCode}</Btn>
                  ) : <Btn kind="primary" icon="check" busy={busy === 'done'} onClick={() => act('done', () => post('/tasks/' + cur.id + '/complete', { comment }), cur.taskNo + ' done')}>Mark done</Btn>}
                </div>
              </>
            ) : null}
          </div>
        ) : <Empty icon="list">Choose a task</Empty>}
      </div>
    </div>
  );
}

interface Message { id: number; title: string; body: string | null; category: string; level?: string; read: boolean; starred: boolean; sender?: string | null; createdAt: string }

export function MessagesScreen() {
  const list = useLoad(() => get<{ items: Message[] }>('/messages?limit=100'), []);
  const [cur, setCur] = useState<Message | null>(null);
  if (!isOnline()) return <Empty icon="wifi">Messages need the connection to the server.</Empty>;
  const openMsg = (m: Message) => {
    setCur(m);
    if (!m.read) post('/messages/' + m.id + '/read').then(() => list.setData({ items: (list.data ? list.data.items : []).map((x) => (x.id === m.id ? Object.assign({}, x, { read: true }) : x)) })).catch(() => undefined);
  };
  return (
    <div className="screen split">
      <div className="list-pane">
        <div className="toolbar"><span className="grow" /><Btn icon="check" onClick={() => post('/messages/read-all').then(list.reload)}>Mark all read</Btn></div>
        <ErrorBox error={list.error} />
        {(list.data ? list.data.items : []).map((m) => (
          <button key={m.id} className={'list-item' + (m.read ? '' : ' unread') + (cur && cur.id === m.id ? ' on' : '')} onClick={() => openMsg(m)}>
            <b>{m.title}</b><small>{m.category} · {fmtTime(m.createdAt)}</small>
          </button>
        ))}
        {list.data && !list.data.items.length ? <Empty icon="bell">No messages</Empty> : null}
      </div>
      <div className="detail-pane">
        {cur ? <div className="card"><h2>{cur.title}</h2><p className="dim">{cur.sender ? cur.sender + ' · ' : ''}{fmtTime(cur.createdAt)}</p><p className="pre">{cur.body}</p></div> : <Empty icon="bell">Choose a message</Empty>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- operator screens (activity catalog, my runs, tasks)
interface CatalogItem { code: string; name: string; description: string | null; domain: string | null; module: string | null; inputArgs: ArgDef[]; favorite: boolean; runs: number; lastRunAt: string | null; runnable: boolean }

// Every Business Activity the user may run (their roles and the activities' permissions decide), searchable,
// grouped by domain and module, with favourites; the chosen one runs with an input form from its arguments.
export function CatalogScreen({ src }: { src: AppSource }) {
  const [q, setQ] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const list = useLoad(() => get<{ items: CatalogItem[] }>('/terminal/activities'), []);
  const [cur, setCur] = useState<CatalogItem | null>(null);
  if (!isOnline()) return <Empty icon="wifi">The activity catalog needs the connection to the server.</Empty>;
  const items = (list.data ? list.data.items : []).filter((a) => (!favOnly || a.favorite) && (!q || (a.code + ' ' + a.name + ' ' + (a.description || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0));
  const groups: Record<string, CatalogItem[]> = {};
  items.forEach((a) => { const g = (a.domain || 'common').toUpperCase() + (a.module ? ' · ' + a.module : ''); (groups[g] = groups[g] || []).push(a); });
  const toggleFav = async (a: CatalogItem) => {
    try {
      if (a.favorite) await del('/terminal/favorites/' + encodeURIComponent(a.code)); else await put('/terminal/favorites/' + encodeURIComponent(a.code), {});
      const flip = (x: CatalogItem) => (x.code === a.code ? Object.assign({}, x, { favorite: !a.favorite }) : x);
      list.setData({ items: (list.data ? list.data.items : []).map(flip) });
      if (cur && cur.code === a.code) setCur(flip(cur));
    } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <div className="screen split">
      <div className="list-pane">
        <div className="toolbar"><label className="search grow"><Icon name="search" size={16} /><input placeholder="Search activities" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <Btn icon={favOnly ? 'starFill' : 'star'} onClick={() => setFavOnly(!favOnly)}>{favOnly ? 'Favourites' : 'All'}</Btn></div>
        <ErrorBox error={list.error} />
        {Object.keys(groups).map((g) => (
          <React.Fragment key={g}>
            <div className="list-group">{g}</div>
            {groups[g].map((a) => (
              <button key={a.code} className={'list-item' + (cur && cur.code === a.code ? ' on' : '')} onClick={() => setCur(a)}>
                <b>{a.favorite ? '★ ' : ''}{a.name}</b><small>{a.code}{a.runs ? ' · run ' + a.runs + ' time(s)' : ''}</small>
              </button>
            ))}
          </React.Fragment>
        ))}
        {list.data && !items.length ? <Empty icon="zap">{favOnly ? 'No favourites yet' : 'No activities you may run'}</Empty> : null}
      </div>
      <div className="detail-pane">
        {cur ? (
          <>
            <div className="toolbar"><span className="grow" /><Btn icon={cur.favorite ? 'starFill' : 'star'} onClick={() => toggleFav(cur)}>{cur.favorite ? 'Remove favourite' : 'Add to favourites'}</Btn></div>
            <ActivityScreen key={cur.code} src={src} screen={{ id: '_catalog', type: 'activity', activity: cur.code, title: cur.name, activityMeta: { code: cur.code, name: cur.name, description: cur.description, inputArgs: cur.inputArgs } } as Screen} />
          </>
        ) : <Empty icon="zap">Choose an activity to run</Empty>}
      </div>
    </div>
  );
}

interface Exec { id: number; targetCode: string; targetName: string; status: string; progress: number; input: any; output: any; error: string | null; queuedAt: string; durationMs: number | null; logs?: { ts: string; level: string; step: string | null; message: string }[] }
const RUN_STATES: Record<string, string> = { active: 'queued,running,paused', completed: 'completed', failed: 'failed,cancelled' };

// The user's own runs: state, result, log; cancel a running one, run a finished one again.
export function HistoryScreen() {
  const [scope, setScope] = useState('');
  const list = useLoad(() => get<{ items: Exec[] }>('/terminal/executions?limit=100' + (scope ? '&status=' + RUN_STATES[scope] : '')), [scope]);
  const [cur, setCur] = useState<Exec | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<any>(null);
  if (!isOnline()) return <Empty icon="wifi">Your run history needs the connection to the server.</Empty>;
  const open = async (x: Exec) => { setErr(null); setCur(x); try { setCur(await get<Exec>('/terminal/executions/' + x.id)); } catch (e) { setErr(e); } };
  const act = async (action: string) => {
    if (!cur) return;
    setBusy(action); setErr(null);
    try {
      const r = await post<any>('/terminal/executions/' + cur.id + '/' + action, {});
      toast(action === 'rerun' ? cur.targetName + ' started again' : cur.targetName + ' ' + action + (action.slice(-1) === 'e' ? 'd' : 'ed'), 'ok');
      await list.reload();
      if (r && r.id) open(r); else open(cur);
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  return (
    <div className="screen split">
      <div className="list-pane">
        <div className="seg">{[['', 'All'], ['active', 'Running'], ['completed', 'Completed'], ['failed', 'Failed']].map(([k, l]) => <button key={k} className={scope === k ? 'on' : ''} onClick={() => { setScope(k); setCur(null); }}>{l}</button>)}</div>
        <ErrorBox error={list.error} />
        {(list.data ? list.data.items : []).map((x) => (
          <button key={x.id} className={'list-item' + (cur && cur.id === x.id ? ' on' : '')} onClick={() => open(x)}>
            <b>{x.targetName || x.targetCode}</b><small>#{x.id} · {fmtTime(x.queuedAt)}{x.durationMs !== null && x.durationMs !== undefined ? ' · ' + x.durationMs + ' ms' : ''}</small><span className={'pill ' + x.status}>{x.status}</span>
          </button>
        ))}
        {list.data && !list.data.items.length ? <Empty icon="history">No runs yet</Empty> : null}
      </div>
      <div className="detail-pane">
        {cur ? (
          <div className="card">
            <h2>{cur.targetName || cur.targetCode}</h2>
            <p className="dim">#{cur.id} · {cur.status}{cur.status === 'running' ? ' ' + (cur.progress || 0) + '%' : ''} · {fmtTime(cur.queuedAt)}</p>
            <ErrorBox error={err || cur.error} />
            {cur.input && Object.keys(cur.input).length ? <><h3>Input</h3><OutputView value={cur.input} /></> : null}
            {cur.output !== undefined && cur.output !== null ? <><h3>Result</h3><OutputView value={cur.output} /></> : null}
            {cur.logs && cur.logs.length ? <><h3>Log</h3><pre className="log">{cur.logs.map((l) => fmtTime(l.ts) + '  ' + l.level.toUpperCase() + (l.step ? ' [' + l.step + ']' : '') + '  ' + l.message).join('\n')}</pre></> : null}
            <div className="actions">
              {['queued', 'running', 'paused'].indexOf(cur.status) >= 0 ? <Btn kind="danger" icon="x" busy={busy === 'cancel'} onClick={() => act('cancel')}>Cancel</Btn> : null}
              {['completed', 'failed', 'cancelled'].indexOf(cur.status) >= 0 ? <Btn kind="primary" icon="restart" busy={busy === 'rerun'} onClick={() => act('rerun')}>Run again</Btn> : null}
            </div>
          </div>
        ) : <Empty icon="history">Choose a run</Empty>}
      </div>
    </div>
  );
}

export default React.memo(ActivityScreen);
