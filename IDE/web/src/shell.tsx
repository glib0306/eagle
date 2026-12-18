// IDE shell panels: the notification centre (the user's inbox messages and open tasks from Eagle Engine, live) and the
// AI assistant (a chat with the local AI model through Eagle Engine's AI gateway, optionally about the open design).
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, del, errorText } from './api';
import { Icon } from '@shared/icons';
import { copyText } from '@shared/clipboard';
import { useWs, Tab } from './store';
import { Btn, fmtTime } from './ui';

// ---------------------------------------------------------------- notification centre
interface Message { id: number; category: string; title: string; body: string | null; sender: string | null; read: boolean; createdAt: string }
interface Task { id: number; taskNo: string; kind: 'activity' | 'approval' | 'manual'; title: string; description: string | null; status: string; priority: string; dueAt: string | null; assigneeRole: string | null }

const CAT_ICON: Record<string, string> = { system: 'info', activity: 'zap', process: 'workflow', notice: 'message' };

// The bell in the title bar: unread messages + open tasks; the panel opens under it.
export function NotificationCenter({ open, onToggle }: { open: boolean; onToggle(v: boolean): void }) {
  const ws = useWs();
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [unread, setUnread] = useState(0);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [reject, setReject] = useState<{ id: number; comment: string } | null>(null);
  const load = useCallback(() => {
    Promise.all([get<{ items: Message[]; counts: { unread: number } }>('/messages?limit=20'), get<{ items: Task[] }>('/tasks?status=pending,in_progress&limit=20')])
      .then(([m, t]) => { setMsgs(m.items); setUnread(m.counts.unread); setTasks(t.items); setErr(null); })
      .catch((e) => setErr(errorText(e)));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    const offM = ws.on('message', (m: Message) => { load(); if (m && m.title) ws.toast('New message: ' + m.title); });
    const offT = ws.on('task', () => load());
    return () => { clearInterval(t); offM(); offT(); };
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = (p: Promise<any>, done?: string) => p.then(() => { if (done) ws.toast(done, 'success'); load(); }).catch((e) => ws.toast(errorText(e), 'error'));
  const markRead = (m: Message) => { if (!m.read) act(post('/messages/' + m.id + '/read')); };
  const count = unread + tasks.length;
  return (
    <div className="notif-root" onClick={(e) => e.stopPropagation()}>
      <button className={'notif-bell' + (open ? ' on' : '')} title={'Notifications: ' + unread + ' unread message(s), ' + tasks.length + ' open task(s)'} onClick={() => onToggle(!open)}>
        <Icon name="bell" size={16} />{count ? <b className="notif-count">{count > 99 ? '99+' : count}</b> : null}
      </button>
      {open ? (
        <div className="notif-panel">
          <div className="notif-head"><b>Notifications</b><span className="grow" />
            <Btn kind="ghost" small icon="check" disabled={!unread} onClick={() => act(post('/messages/read-all'), 'All messages are read')}>Mark all read</Btn>
            <Btn kind="ghost" small icon="refresh" title="Refresh" onClick={load} />
          </div>
          {err ? <div className="notif-err">{err}</div> : null}
          <div className="notif-section">My open tasks ({tasks.length})</div>
          {!tasks.length ? <div className="notif-empty">No open tasks</div> : tasks.map((t) => (
            <div key={'t' + t.id} className={'notif-item task prio-' + t.priority}>
              <Icon name="userTask" size={15} />
              <div className="grow">
                <div className="notif-title">{t.title}</div>
                <div className="notif-meta">{t.taskNo} · {t.kind === 'approval' ? 'Approval' : t.kind === 'activity' ? 'Activity' : 'Manual task'}{t.assigneeRole ? ' · role ' + t.assigneeRole : ''}{t.dueAt ? ' · due ' + fmtTime(t.dueAt) : ''}</div>
                {reject && reject.id === t.id ? <div className="notif-reject">
                  <input autoFocus placeholder="Why is it rejected?" value={reject.comment} onChange={(e) => setReject({ id: t.id, comment: e.target.value })} />
                  <Btn kind="danger" small disabled={!reject.comment.trim()} onClick={() => { act(post('/tasks/' + t.id + '/complete', { decision: 'rejected', comment: reject.comment }), t.taskNo + ' rejected'); setReject(null); }}>Reject</Btn>
                  <Btn kind="ghost" small onClick={() => setReject(null)}>Cancel</Btn>
                </div> : null}
              </div>
              {t.kind === 'approval' && !(reject && reject.id === t.id) ? <>
                <Btn kind="success" small onClick={() => act(post('/tasks/' + t.id + '/complete', { decision: 'approved' }), t.taskNo + ' approved')}>Approve</Btn>
                <Btn kind="ghost" small onClick={() => setReject({ id: t.id, comment: '' })}>Reject…</Btn>
              </> : t.kind === 'manual' ? <Btn kind="ghost" small icon="check" onClick={() => act(post('/tasks/' + t.id + '/complete', {}), t.taskNo + ' completed')}>Done</Btn>
                : <small className="dim" title="Activity tasks are run in the application (My tasks)">in the application</small>}
            </div>
          ))}
          <div className="notif-section">Messages ({unread} unread)</div>
          {!msgs.length ? <div className="notif-empty">No messages</div> : msgs.map((m) => (
            <div key={'m' + m.id} className={'notif-item msg' + (m.read ? '' : ' unread')} onClick={() => { setExpanded(expanded === m.id ? null : m.id); markRead(m); }}>
              <Icon name={CAT_ICON[m.category] || 'message'} size={15} />
              <div className="grow">
                <div className="notif-title">{m.title}</div>
                <div className="notif-meta">{m.sender || 'Eagle Engine'} · {fmtTime(m.createdAt)}</div>
                {m.body ? <div className={'notif-body' + (expanded === m.id ? ' full' : '')}>{m.body}</div> : null}
              </div>
              <button className="notif-x" title="Delete the message" onClick={(e) => { e.stopPropagation(); act(del('/messages/' + m.id)); }}><Icon name="x" size={12} /></button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- AI assistant
interface Source { n: number; source: string; ref: string; title: string }
interface ChatLine { role: 'user' | 'assistant'; content: string; error?: boolean; ms?: number; sources?: Source[] }

const SYSTEM = 'You are the assistant inside Eagle IIMS IDE, a local no-code platform for ERP, MES and CPS applications. ' +
  'Designers build data models (tables in BizDB, MySQL 5.6), Business Activities, Business Scripts (JavaScript on Node.js 12), workflows (BPMN-like steps: activity, script, decision, user task, approval, notify, loop, http, ai, wait), ' +
  'decision tables, forms and pages, reports, dashboards, applications for web, Windows and Android, and hardware programs. Eagle Engine runs them. ' +
  'Answer briefly and concretely for this IDE. When you give an expression, use Eagle expressions (fields by name, functions like IF, SUM, ROUND, TODAY, DATEADD).';

// The design of the open tab, as JSON the model can read (only for designs; pages and studios have none).
async function designOf(tab?: Tab): Promise<string | null> {
  if (!tab) return null;
  const path = tab.kind === 'resource' ? '/resources/' : tab.kind === 'activity' ? '/activities/' : tab.kind === 'script' ? '/scripts/' : tab.kind === 'workflow' ? '/workflows/' : tab.kind === 'project' ? '/projects/' : null;
  if (!path || !/^\d+$/.test(tab.ref)) return null;
  const d = await get<any>(path + tab.ref);
  const text = JSON.stringify(d, (k, v) => (k === 'history' || k === 'versions' ? undefined : v));
  return text.length > 12000 ? text.slice(0, 12000) + ' …(cut)' : text;
}

export function AssistantPanel({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const active = ws.tabs.find((t) => t.id === ws.active);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [withDesign, setWithDesign] = useState(true);
  const [withKb, setWithKb] = useState(() => localStorage.getItem('ide.assistant.kb') !== '0');
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [lines, busy]);
  const hasDesign = !!active && ['resource', 'activity', 'script', 'workflow', 'project'].indexOf(active.kind) >= 0;

  const send = async () => {
    const text = q.trim();
    if (!text || busy) return;
    const next = lines.concat([{ role: 'user', content: text }]);
    setLines(next); setQ(''); setBusy(true);
    try {
      let context = 'The user is on the tab "' + (active ? active.title : 'Start Page') + '" (' + (active ? active.kind : 'dashboard') + ').';
      if (withDesign && hasDesign) {
        const d = await designOf(active).catch(() => null);
        if (d) context += '\nThe design open in that tab (JSON):\n' + d;
      }
      const history = next.filter((l) => !l.error).slice(-12).map((l) => ({ role: l.role, content: l.content }));
      const r = await post<{ text: string; model: string | null; ms: number; sources?: Source[] }>('/ai/chat', { messages: [{ role: 'system', content: SYSTEM + '\n' + context }].concat(history), knowledge: withKb });
      setLines(next.concat([{ role: 'assistant', content: r.text, ms: r.ms, sources: r.sources && r.sources.length ? r.sources : undefined }]));
    } catch (e) {
      setLines(next.concat([{ role: 'assistant', content: errorText(e), error: true }]));
    } finally { setBusy(false); }
  };
  const copy = (t: string) => { copyText(t).then((ok) => ws.toast(ok ? 'Copied' : 'Copy failed', ok ? undefined : 'error')); };

  return (
    <aside className="assistant">
      <div className="assistant-head"><Icon name="ai" size={16} /><b>AI assistant</b><span className="grow" />
        <Btn kind="ghost" small icon="trash" title="Start a new conversation" disabled={!lines.length || busy} onClick={() => setLines([])} />
        <Btn kind="ghost" small icon="x" title="Close" onClick={onClose} />
      </div>
      <div className="assistant-list" ref={listRef}>
        {!lines.length ? <div className="assistant-hint">Ask about the open design, how to build something in the IDE, or for an expression or a script. The answer comes from the local AI model set under Settings › Parameters › AI Gateway; nothing leaves this network.</div> : null}
        {lines.map((l, i) => (
          <div key={i} className={'assistant-line ' + l.role + (l.error ? ' error' : '')}>
            <div className="assistant-text">{l.content}</div>
            {l.sources ? <div className="assistant-sources">{l.sources.map((s) => <span key={s.n} title={s.source + ' · ' + s.ref}>[{s.n}] {s.title}</span>)}</div> : null}
            {l.role === 'assistant' && !l.error ? <div className="assistant-meta">{l.ms !== undefined ? (l.ms / 1000).toFixed(1) + ' s' : ''}<button title="Copy the answer" onClick={() => copy(l.content)}><Icon name="copy" size={12} /></button></div> : null}
          </div>
        ))}
        {busy ? <div className="assistant-line assistant wait">Thinking…</div> : null}
      </div>
      <div className="assistant-input">
        <label className={'assistant-ctx' + (hasDesign ? '' : ' off')} title={hasDesign ? 'The design open in ' + (active ? active.title : '') + ' is sent with the question' : 'The open tab has no design to send'}>
          <input type="checkbox" checked={withDesign && hasDesign} disabled={!hasDesign} onChange={(e) => setWithDesign(e.target.checked)} />
          Include the open design{hasDesign && active ? ': ' + active.title : ''}
        </label>
        <label className="assistant-ctx kb" title="Passages of the local knowledge base (documentation, applications, tables, rules, approved documents) are found for the question and given to the model">
          <input type="checkbox" checked={withKb} onChange={(e) => { setWithKb(e.target.checked); localStorage.setItem('ide.assistant.kb', e.target.checked ? '1' : '0'); }} />
          Use the knowledge base
        </label>
        <textarea rows={3} value={q} placeholder="Ask the assistant (Ctrl+Enter sends)" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
        <Btn kind="primary" small icon="send" busy={busy} disabled={!q.trim()} onClick={send}>Send</Btn>
      </div>
    </aside>
  );
}
