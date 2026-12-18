// Application designer (resource kind "app"): what end users get as a web application and a Windows exe, both run by the Eagle App Runtime. Screens over the data model, forms, reports, dashboards, maps, 3D scenes,
// sheets, activities, tasks and messages; the menu; branding; users' own views; the offline copy; preview and builds.
import { useEffect, useMemo, useState } from 'react';
import { get, bridge, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Select, Toggle, Empty, ErrorBox, Tabs, Badge, fmtTime, DOMAINS } from '../ui';
import { Icon } from '@shared/icons';
import { useSession } from '../admin/store';
import { DesignerProps } from './index';

const TYPES: { id: string; label: string; icon: string; hint: string }[] = [
  { id: 'table', label: 'Table', icon: 'table', hint: 'List, search, detail and edit screens of a data model table' },
  { id: 'form', label: 'Form', icon: 'form', hint: 'A form of the Business Interface studio' },
  { id: 'dashboard', label: 'Dashboard', icon: 'chart', hint: 'A dashboard with live values and charts' },
  { id: 'report', label: 'Report', icon: 'report', hint: 'A report, printable and exportable to CSV' },
  { id: 'map', label: 'Map', icon: 'map', hint: 'A map of sites, routes and zones, and rows of tables as points' },
  { id: 'scene', label: '3D scene', icon: 'cube', hint: 'A 3D view of a plant, line or yard, coloured live from the data' },
  { id: 'spreadsheet', label: 'Spreadsheet', icon: 'sheet', hint: 'A formula sheet' },
  { id: 'activity', label: 'Activity', icon: 'zap', hint: 'Run a Business Activity with an input form' },
  { id: 'tasks', label: 'My tasks', icon: 'userTask', hint: "The user's workflow tasks: approve, reject, complete" },
  { id: 'messages', label: 'Messages', icon: 'message', hint: "The user's messages" },
  { id: 'catalog', label: 'All activities', icon: 'zap', hint: 'Every Business Activity the user may run, with search and favourites' },
  { id: 'history', label: 'My runs', icon: 'history', hint: "The user's own runs: result, log, cancel, run again" },
  { id: 'alarms', label: 'Alarms', icon: 'alert', hint: 'Equipment alarms of CPS programs: acknowledge with a note (needs devices.view)' },
  { id: 'controls', label: 'Equipment control', icon: 'gauge', hint: 'Control loops of CPS programs: live values, manual override, emergency stop' },
  { id: 'predict', label: 'Prediction', icon: 'flask', hint: 'Users type values and get the answer of a deployed prediction model (needs models.run)' }
];
const RESOURCE_TYPES = ['form', 'dashboard', 'report', 'map', 'scene', 'spreadsheet'];
const ICONS = ['table', 'form', 'chart', 'report', 'map', 'sheet', 'zap', 'userTask', 'message', 'cart', 'factory', 'boxes', 'users', 'wrench', 'gauge', 'thermo', 'leaf', 'calendar', 'list', 'idcard', 'building', 'cube', 'barcode', 'clock'];
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

interface Screen { id: string; title?: string; icon?: string; type: string; table?: string; columns?: string[]; board?: { column: string; title?: string }; calendar?: { column: string; title?: string }; create?: boolean; edit?: boolean; delete?: boolean; pageSize?: number; orderBy?: string; desc?: boolean; form?: string; resource?: string; activity?: string; program?: string; model?: string; permission?: string }
interface Group { label: string; icon?: string; screens: string[] }

export default function AppDesigner({ res, content, setContent, readOnly }: DesignerProps) {
  const [tab, setTab] = useState('screens');
  const c = content || {};
  const set = (p: any) => setContent(Object.assign({}, c, p));
  const screens: Screen[] = Array.isArray(c.screens) ? c.screens : [];
  const tables = useLoad(() => get<{ items: { name: string; label?: string }[] }>('/data/tables'), []);
  const resources = useLoad(() => get<{ items: { kind: string; code: string; name: string }[] }>('/resources?kind=' + RESOURCE_TYPES.concat(['cpsconfig']).join(',')), []);
  const activities = useLoad(() => get<{ items: { code: string; name: string }[] }>('/activities'), []);
  const models = useLoad(() => get<{ items: { code: string; name: string; deployedVersion: number | null }[] }>('/models').catch(() => ({ items: [] })), []);
  // Permission codes for screen guards (system and package permissions); needs users.view, otherwise typed by hand.
  const perms = useLoad(() => get<{ items: { code: string; description: string; packageName?: string }[] }>('/permissions').catch(() => ({ items: [] })), []);
  const tableNames = (tables.data ? tables.data.items : []).map((t) => t.name);
  const lists = { tables: tableNames, resources: resources.data ? resources.data.items : [], activities: activities.data ? activities.data.items : [], permissions: perms.data ? perms.data.items : [], models: models.data ? models.data.items : [] };
  return (
    <div className="designer-body">
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'screens', label: 'Screens (' + screens.length + ')', icon: 'layers' }, { id: 'menu', label: 'Menu', icon: 'menu' },
        { id: 'general', label: 'General & branding', icon: 'brush' }, { id: 'offline', label: 'Offline', icon: 'wifi' },
        { id: 'build', label: 'Preview & build', icon: 'rocket' }]} />
      {tables.error ? <ErrorBox error={tables.error} /> : null}
      {tab === 'screens' ? <ScreensTab c={c} set={set} readOnly={readOnly} lists={lists} /> : null}
      {tab === 'menu' ? <MenuTab c={c} set={set} readOnly={readOnly} /> : null}
      {tab === 'general' ? <GeneralTab c={c} set={set} readOnly={readOnly} /> : null}
      {tab === 'offline' ? <OfflineTab c={c} set={set} readOnly={readOnly} lists={lists} /> : null}
      {tab === 'build' ? <BuildTab res={res} c={c} /> : null}
    </div>
  );
}

type Lists = { tables: string[]; resources: { kind: string; code: string; name: string }[]; activities: { code: string; name: string }[]; permissions: { code: string; description: string; packageName?: string }[]; models: { code: string; name: string; deployedVersion: number | null }[] };
type TabProps = { c: any; set(p: any): void; readOnly: boolean };

// ---------------------------------------------------------------- screens
function ScreensTab({ c, set, readOnly, lists }: TabProps & { lists: Lists }) {
  const screens: Screen[] = Array.isArray(c.screens) ? c.screens : [];
  const [selId, setSelId] = useState<string>(screens[0] ? screens[0].id : '');
  const sel = screens.find((s) => s.id === selId) || null;
  const setScreens = (list: Screen[], extra?: any) => set(Object.assign({ screens: list }, extra));
  const update = (p: Partial<Screen>) => {
    if (!sel) return;
    const next = Object.assign({}, sel, p);
    Object.keys(next).forEach((k) => { if ((next as any)[k] === undefined || (next as any)[k] === '') delete (next as any)[k]; });
    const extra: any = {};
    if (p.id !== undefined && p.id !== sel.id) {
      // a renamed screen keeps its place as home and in the menu
      if (c.home === sel.id) extra.home = p.id;
      if (Array.isArray(c.menu)) extra.menu = c.menu.map((g: Group) => Object.assign({}, g, { screens: g.screens.map((x) => (x === sel.id ? p.id : x)) }));
      setSelId(p.id as string);
    }
    setScreens(screens.map((s) => (s.id === sel.id ? next : s)), extra);
  };
  const add = (type: string) => {
    let n = 1; while (screens.some((s) => s.id === type + n)) n++;
    const t = TYPES.find((x) => x.id === type)!;
    const s: Screen = { id: type + n, type, title: t.label + (n > 1 ? ' ' + n : ''), icon: t.icon };
    if (type === 'table') { s.create = true; s.edit = true; }
    setScreens(screens.concat([s]), c.home ? undefined : { home: s.id });
    setSelId(s.id);
  };
  const move = (d: number) => {
    const i = screens.findIndex((s) => s.id === selId); const j = i + d;
    if (i < 0 || j < 0 || j >= screens.length) return;
    const list = screens.slice(); const t = list[i]; list[i] = list[j]; list[j] = t; setScreens(list);
  };
  const remove = () => {
    if (!sel || !window.confirm('Remove screen ' + (sel.title || sel.id) + '?')) return;
    const extra: any = {};
    if (c.home === sel.id) extra.home = screens.filter((s) => s.id !== sel.id)[0] ? screens.filter((s) => s.id !== sel.id)[0].id : undefined;
    if (Array.isArray(c.menu)) extra.menu = c.menu.map((g: Group) => Object.assign({}, g, { screens: g.screens.filter((x) => x !== sel.id) }));
    setScreens(screens.filter((s) => s.id !== sel.id), extra);
    setSelId('');
  };
  return (
    <div className="split-2 app-split">
      <div className="side-list">
        <div className="side-head"><b>Screens</b><span className="grow" /><Btn small icon="chevronLeft" title="Move up" disabled={readOnly || !sel} onClick={() => move(-1)} /><Btn small icon="chevronDown" title="Move down" disabled={readOnly || !sel} onClick={() => move(1)} /></div>
        {screens.map((s) => {
          const t = TYPES.find((x) => x.id === s.type);
          return (
            <button key={s.id} className={'app-screen-item' + (s.id === selId ? ' on' : '')} onClick={() => setSelId(s.id)}>
              <Icon name={s.icon || (t ? t.icon : 'file')} size={15} /><span><b>{s.title || s.id}</b><small>{t ? t.label : s.type}{s.table ? ' · ' + s.table : s.resource ? ' · ' + s.resource : s.form ? ' · ' + s.form : s.activity ? ' · ' + s.activity : ''}</small></span>
              {c.home === s.id ? <Badge status="ok">home</Badge> : null}
            </button>
          );
        })}
        {!screens.length ? <div className="dim pad">No screens yet. Add the first one below.</div> : null}
        <div className="side-foot app-add">
          <small className="dim">Add a screen</small>
          <div className="app-add-grid">{TYPES.map((t) => <Btn key={t.id} small icon={t.icon} disabled={readOnly} title={t.hint} onClick={() => add(t.id)}>{t.label}</Btn>)}</div>
        </div>
      </div>
      <div className="pad app-screen-edit">
        {sel ? <ScreenEditor key={sel.id} s={sel} all={screens} update={update} remove={remove} readOnly={readOnly} lists={lists} isHome={c.home === sel.id} setHome={() => set({ home: sel.id })} /> : <Empty icon="layers">Choose a screen, or add one. Each screen is one entry of the application's menu.</Empty>}
      </div>
    </div>
  );
}

function ScreenEditor({ s, all, update, remove, readOnly, lists, isHome, setHome }: { s: Screen; all: Screen[]; update(p: Partial<Screen>): void; remove(): void; readOnly: boolean; lists: Lists; isHome: boolean; setHome(): void }) {
  const [id, setId] = useState(s.id);
  const [cols, setCols] = useState<{ name: string; type: string }[]>([]);
  useEffect(() => { if (s.type === 'table' && s.table) get<any>('/data/tables/' + s.table).then((d) => setCols(d.columns || [])).catch(() => setCols([])); else setCols([]); }, [s.type, s.table]);
  const idError = !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id) ? 'Starts with a letter; letters, digits, _ and -' : id !== s.id && all.some((x) => x.id === id) ? 'Another screen has this id' : '';
  const t = TYPES.find((x) => x.id === s.type);
  const chosen = s.columns || [];
  return (
    <div className="app-form">
      <div className="row gap"><Icon name={t ? t.icon : 'file'} size={22} /><h3>{t ? t.label : s.type} screen</h3><span className="grow" />
        {isHome ? <Badge status="ok">Home screen</Badge> : <Btn small icon="home" disabled={readOnly} onClick={setHome}>Make home screen</Btn>}
        <Btn small kind="danger" icon="trash" disabled={readOnly} onClick={remove}>Remove</Btn></div>
      {t ? <p className="dim">{t.hint}.</p> : null}
      <div className="form-grid">
        <Field label="Title"><Input value={s.title || ''} disabled={readOnly} onValue={(v) => update({ title: v })} /></Field>
        <Field label="Id" hint={idError || 'Used in links: #/APP/' + id}><Input value={id} disabled={readOnly} onValue={setId} onBlur={() => { if (!idError && id !== s.id) update({ id }); }} /></Field>
        <Field label="Icon"><Select value={s.icon || ''} onValue={(v) => update({ icon: v })} disabled={readOnly} options={ICONS} placeholder="(default)" /></Field>
        <Field label="Permission" hint={s.permission ? 'Only users with ' + s.permission + ' see this screen and get its rights' : 'Everyone with the application\'s access role'}>
          <Input list="app-perms" value={s.permission || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => update({ permission: v.trim() || undefined })} />
          <datalist id="app-perms">{lists.permissions.map((p) => <option key={p.code} value={p.code}>{(p.packageName ? '[' + p.packageName + '] ' : '') + p.description}</option>)}</datalist>
        </Field>
        {s.type === 'table' ? <>
          <Field label="Table"><Select value={s.table || ''} onValue={(v) => update({ table: v, columns: undefined, orderBy: undefined, board: undefined, calendar: undefined })} disabled={readOnly} options={lists.tables} placeholder="Choose a table" /></Field>
          <Field label="Sort by"><Select value={s.orderBy || ''} onValue={(v) => update({ orderBy: v })} disabled={readOnly} options={cols.map((x) => x.name)} placeholder="(primary key)" /></Field>
          <Field label="Rows per page"><Input type="number" min={5} max={500} value={s.pageSize || 50} disabled={readOnly} onValue={(v) => update({ pageSize: Math.max(5, Math.min(500, Number(v) || 50)) })} /></Field>
          <Field label="Board by" hint="Cards in a column per value (a status, choice or state); users drag cards to change it">
            <Select value={s.board ? s.board.column : ''} disabled={readOnly} placeholder="(no board)" options={cols.filter((x) => !/blob|binary|text$|json/.test(x.type)).map((x) => x.name)}
              onValue={(v) => update({ board: v ? Object.assign({}, s.board, { column: v }) : undefined })} />
          </Field>
          <Field label="Calendar by" hint="Rows placed on a month calendar by this date">
            <Select value={s.calendar ? s.calendar.column : ''} disabled={readOnly} placeholder="(no calendar)" options={cols.filter((x) => /^(date|datetime|timestamp)$/.test(x.type)).map((x) => x.name)}
              onValue={(v) => update({ calendar: v ? Object.assign({}, s.calendar, { column: v }) : undefined })} />
          </Field>
          {s.board || s.calendar ? <Field label="Card title" hint="The column shown on board cards and calendar entries">
            <Select value={(s.board && s.board.title) || (s.calendar && s.calendar.title) || ''} disabled={readOnly} placeholder="(name, title or code)" options={cols.map((x) => x.name)}
              onValue={(v) => update({ board: s.board ? Object.assign({}, s.board, { title: v || undefined }) : undefined, calendar: s.calendar ? Object.assign({}, s.calendar, { title: v || undefined }) : undefined })} />
          </Field> : null}
          <Field label="Users may"><div className="row gap wrap">
            <label className="check"><Toggle value={!!s.create} disabled={readOnly} onValue={(v) => update({ create: v || undefined })} /> add rows</label>
            <label className="check"><Toggle value={!!s.edit} disabled={readOnly} onValue={(v) => update({ edit: v || undefined })} /> edit rows</label>
            <label className="check"><Toggle value={!!s.delete} disabled={readOnly} onValue={(v) => update({ delete: v || undefined })} /> delete rows</label>
            <label className="check"><Toggle value={!!s.desc} disabled={readOnly} onValue={(v) => update({ desc: v || undefined })} /> newest first</label>
          </div></Field>
          <Field label="Columns" wide hint={chosen.length ? chosen.length + ' chosen' : 'All columns are shown'}>
            <div className="app-cols">{cols.map((col) => (
              <label key={col.name} className="check"><input type="checkbox" disabled={readOnly} checked={chosen.indexOf(col.name) >= 0} onChange={(e) => {
                const next = e.target.checked ? cols.map((x) => x.name).filter((n) => n === col.name || chosen.indexOf(n) >= 0) : chosen.filter((n) => n !== col.name);
                update({ columns: next.length ? next : undefined });
              }} /> {col.name} <small className="dim">{col.type}</small></label>))}
              {s.table && !cols.length ? <span className="dim">Loading columns…</span> : null}</div>
          </Field>
        </> : null}
        {s.type === 'form' ? <Field label="Form"><Select value={s.form || ''} onValue={(v) => update({ form: v })} disabled={readOnly} options={lists.resources.filter((r) => r.kind === 'form').map((r) => ({ value: r.code, label: r.code + ' · ' + r.name }))} placeholder="Choose a form" /></Field> : null}
        {RESOURCE_TYPES.indexOf(s.type) >= 0 && s.type !== 'form' ? <Field label={t ? t.label : 'Resource'}><Select value={s.resource || ''} onValue={(v) => update({ resource: v })} disabled={readOnly} options={lists.resources.filter((r) => r.kind === s.type).map((r) => ({ value: r.code, label: r.code + ' · ' + r.name }))} placeholder={'Choose a ' + s.type} /></Field> : null}
        {s.type === 'alarms' || s.type === 'controls' ? <Field label="CPS program" hint="Leave empty for every running program"><Select value={s.program || ''} onValue={(v) => update({ program: v || undefined })} disabled={readOnly} options={lists.resources.filter((r) => r.kind === 'cpsconfig').map((r) => ({ value: r.code, label: r.code + ' · ' + r.name }))} placeholder="(all programs)" /></Field> : null}
        {s.type === 'predict' ? <Field label="Prediction model" hint="Only deployed models answer; build them in the Models studio"><Select value={s.model || ''} onValue={(v) => update({ model: v || undefined })} disabled={readOnly} options={lists.models.map((m) => ({ value: m.code, label: m.code + ' · ' + m.name + (m.deployedVersion ? ' (v' + m.deployedVersion + ')' : ' (not deployed)') }))} placeholder="Choose a model" /></Field> : null}
        {s.type === 'activity' ? <Field label="Business Activity"><Select value={s.activity || ''} onValue={(v) => update({ activity: v })} disabled={readOnly} options={lists.activities.map((a) => ({ value: a.code, label: a.code + ' · ' + a.name }))} placeholder="Choose an activity" /></Field> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- menu
function MenuTab({ c, set, readOnly }: TabProps) {
  const screens: Screen[] = Array.isArray(c.screens) ? c.screens : [];
  const custom = Array.isArray(c.menu);
  const menu: Group[] = custom ? c.menu : [];
  const setMenu = (m: Group[]) => set({ menu: m });
  const unplaced = screens.filter((s) => !menu.some((g) => g.screens.indexOf(s.id) >= 0));
  return (
    <div className="pad app-form">
      <div className="row gap"><h3>Menu</h3><span className="grow" />
        <label className="check"><Toggle value={custom} disabled={readOnly} onValue={(v) => set({ menu: v ? [{ label: 'Main', screens: screens.map((s) => s.id) }] : undefined })} /> custom menu groups</label></div>
      {!custom ? <p className="dim">The runtime groups the screens by type (Data, Actions, Work, Reports, Dashboards). Turn on custom groups to name and order them yourself.</p> : (
        <>
          {menu.map((g, gi) => (
            <div key={gi} className="app-group">
              <div className="row gap">
                <Input value={g.label} disabled={readOnly} placeholder="Group label" onValue={(v) => setMenu(menu.map((x, i) => (i === gi ? Object.assign({}, x, { label: v }) : x)))} />
                <Btn small icon="chevronLeft" title="Move up" disabled={readOnly || gi === 0} onClick={() => { const m = menu.slice(); const t = m[gi]; m[gi] = m[gi - 1]; m[gi - 1] = t; setMenu(m); }} />
                <Btn small kind="danger" icon="trash" disabled={readOnly} onClick={() => setMenu(menu.filter((_, i) => i !== gi))} />
              </div>
              <div className="app-cols">{screens.map((s) => (
                <label key={s.id} className="check"><input type="checkbox" disabled={readOnly} checked={g.screens.indexOf(s.id) >= 0} onChange={(e) => setMenu(menu.map((x, i) => {
                  if (i === gi) return Object.assign({}, x, { screens: e.target.checked ? screens.map((y) => y.id).filter((id) => id === s.id || x.screens.indexOf(id) >= 0) : x.screens.filter((id) => id !== s.id) });
                  return e.target.checked ? Object.assign({}, x, { screens: x.screens.filter((id) => id !== s.id) }) : x; // a screen is in one group
                }))} /> {s.title || s.id}</label>))}</div>
            </div>
          ))}
          <Btn small icon="plus" disabled={readOnly} onClick={() => setMenu(menu.concat([{ label: 'Group ' + (menu.length + 1), screens: [] }]))}>Add group</Btn>
          {unplaced.length ? <p className="warn-text">Not in the menu: {unplaced.map((s) => s.title || s.id).join(', ')}. They open only by link or as the home screen.</p> : null}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- general & branding
function GeneralTab({ c, set, readOnly }: TabProps) {
  const ws = useWs();
  const b = c.branding || {};
  const setB = (p: any) => { const n = Object.assign({}, b, p); Object.keys(n).forEach((k) => { if (n[k] === undefined || n[k] === '') delete n[k]; }); set({ branding: n }); };
  const screens: Screen[] = Array.isArray(c.screens) ? c.screens : [];
  const [color, setColor] = useState(b.color || '#1f6fb2');
  const pickLogo = (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(f.type)) { ws.toast('The logo must be a PNG, JPEG or SVG image', 'error'); return; }
    if (f.size > 220 * 1024) { ws.toast('The logo must be under 220 KB', 'error'); return; }
    const r = new FileReader(); r.onload = () => setB({ logo: String(r.result) }); r.readAsDataURL(f);
  };
  return (
    <div className="pad app-form">
      <div className="form-grid">
        <Field label="Title"><Input value={c.title || ''} disabled={readOnly} onValue={(v) => set({ title: v })} /></Field>
        <Field label="Domain"><Select value={c.domain || 'common'} onValue={(v) => set({ domain: v })} options={DOMAINS} disabled={readOnly} /></Field>
        <Field label="Home screen"><Select value={c.home || ''} onValue={(v) => set({ home: v || undefined })} options={screens.map((s) => ({ value: s.id, label: s.title || s.id }))} placeholder="(first screen)" disabled={readOnly} /></Field>
        <Field label="Company" hint="Shown in the application and written into the exe"><Input value={b.company || ''} disabled={readOnly} onValue={(v) => setB({ company: v })} /></Field>
        <Field label="Description" wide><textarea rows={2} value={c.description || ''} disabled={readOnly} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Field label="Brand color" hint={COLOR_RE.test(color) ? 'Top bar, buttons and icon' : 'Like #1f6fb2'}>
          <div className="row gap"><input type="color" value={COLOR_RE.test(color) ? color : '#1f6fb2'} disabled={readOnly} onChange={(e) => { setColor(e.target.value); setB({ color: e.target.value }); }} />
            <Input value={color} disabled={readOnly} onValue={(v) => { setColor(v); if (COLOR_RE.test(v)) setB({ color: v }); }} /></div>
        </Field>
        <Field label="Logo" hint="PNG, JPEG or SVG under 220 KB; also the icon of the exe">
          <div className="row gap">
            {b.logo ? <img className="app-logo-preview" src={b.logo} alt="" /> : <span className="app-logo-preview round" style={{ background: b.color || '#1f6fb2' }} />}
            <label className={'btn small' + (readOnly ? ' disabled' : '')}><Icon name="upload" size={13} /> Choose…<input type="file" accept="image/png,image/jpeg,image/svg+xml" hidden disabled={readOnly} onChange={(e) => pickLogo(e.target.files ? e.target.files[0] : undefined)} /></label>
            {b.logo ? <Btn small icon="trash" disabled={readOnly} onClick={() => setB({ logo: undefined })}>Remove</Btn> : null}
          </div>
        </Field>
      </div>
      <div className="app-brand-sample" style={{ ['--b' as any]: b.color || '#1f6fb2' }}>
        <div className="bar">{b.logo ? <img src={b.logo} alt="" /> : null}<b>{c.title || 'Application'}</b><span className="grow" /><small>{b.company || ''}</small></div>
        <div className="body"><span className="pill">{screens.length} screen(s)</span><span className="btnlike">Save</span></div>
      </div>
      <SelfServiceSection c={c} set={set} readOnly={readOnly} />
    </div>
  );
}

// Users' own dashboards, reports and maps, over the tables the application lets each of them read.
function SelfServiceSection({ c, set, readOnly }: TabProps) {
  const s = c.selfService || { enabled: false };
  const setS = (p: any) => { const n = Object.assign({}, s, p); Object.keys(n).forEach((k) => { if (n[k] === undefined || n[k] === '' || n[k] === false) delete n[k]; }); set({ selfService: n.enabled ? n : undefined }); };
  return (
    <section className="app-self">
      <div className="row gap"><h3>Users' own views</h3><span className="grow" /><label className="check"><Toggle value={!!s.enabled} disabled={readOnly} onValue={(v) => setS({ enabled: v })} /> users may make their own dashboards, reports and maps</label></div>
      <p className="dim">They appear under <b>My views</b> in the application. A view reads only the tables the application lets its user read (its table screens and the extra tables of the Offline tab), and Eagle Engine checks that each time it reads.</p>
      {s.enabled ? (
        <div className="form-grid">
          <Field label="Sharing"><label className="check"><Toggle value={!!s.share} disabled={readOnly} onValue={(v) => setS({ share: v })} /> users may share their views with the application's other users</label></Field>
          <Field label="Permission" hint={s.permission ? 'Only users with ' + s.permission + ' make views' : 'Everyone who may open the application'}><Input value={s.permission || ''} placeholder="(none)" disabled={readOnly} onValue={(v) => setS({ permission: v.trim() || undefined })} /></Field>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- offline
function OfflineTab({ c, set, readOnly, lists }: TabProps & { lists: Lists }) {
  const o = c.offline || { enabled: false, tables: [] };
  const setO = (p: any) => set({ offline: Object.assign({}, o, p) });
  const tables: { table: string; edit?: boolean; conflict?: string }[] = Array.isArray(o.tables) ? o.tables : [];
  const POLICIES = [{ value: 'ask', label: 'Ask the user (Sync screen)' }, { value: 'server', label: 'Keep the row of the server' }, { value: 'device', label: 'Apply the change of the device' }, { value: 'merge', label: 'Merge: keep columns changed on the server' }];
  const acts: string[] = Array.isArray(o.activities) ? o.activities : [];
  const read: string[] = Array.isArray(c.read) ? c.read : [];
  const screenTables: string[] = Array.from(new Set<string>((c.screens || []).filter((s: Screen) => s.type === 'table' && s.table).map((s: Screen) => s.table as string)));
  return (
    <div className="pad app-form">
      <div className="row gap"><h3>Work without the network</h3><span className="grow" /><label className="check"><Toggle value={!!o.enabled} disabled={readOnly} onValue={(v) => setO({ enabled: v })} /> offline copy on each device</label></div>
      <p className="dim">The Windows edition (and the web edition where the browser allows it) keep a copy of these tables on the device. Users keep working without the network; their changes are sent when Eagle Engine is reachable again, and conflicting changes are shown on the Sync screen. Tables that these tables refer to come along read-only.</p>
      {o.enabled ? <>
        <table className="grid-table app-off">
          <thead><tr><th>Table</th><th>Users may change it offline</th><th>When the row was changed on the server too</th><th /></tr></thead>
          <tbody>
            {tables.map((t, i) => (
              <tr key={i}><td><Select value={t.table} disabled={readOnly} options={lists.tables} onValue={(v) => setO({ tables: tables.map((x, k) => (k === i ? Object.assign({}, x, { table: v }) : x)) })} /></td>
                <td><Toggle value={!!t.edit} disabled={readOnly} onValue={(v) => setO({ tables: tables.map((x, k) => (k === i ? Object.assign({}, x, { edit: v || undefined }) : x)) })} /></td>
                <td className="off-conflict"><Select value={t.conflict || ''} disabled={readOnly || !t.edit} options={[{ value: '', label: 'As the application' }].concat(POLICIES)} onValue={(v) => setO({ tables: tables.map((x, k) => (k === i ? Object.assign({}, x, { conflict: v || undefined }) : x)) })} /></td>
                <td><Btn small kind="danger" icon="trash" disabled={readOnly} onClick={() => setO({ tables: tables.filter((_, k) => k !== i) })} /></td></tr>
            ))}
          </tbody>
        </table>
        <div className="row gap app-conflict"><b>Conflicts</b><span className="dim">A change made offline to a row that was also changed on the server:</span>
          <Select value={o.conflict || 'ask'} disabled={readOnly} options={POLICIES} onValue={(v) => setO({ conflict: v === 'ask' ? undefined : v })} /></div>
        <div className="row gap wrap">
          <Btn small icon="plus" disabled={readOnly} onClick={() => setO({ tables: tables.concat([{ table: lists.tables[0] || '' }]) })}>Add table</Btn>
          {screenTables.filter((t) => !tables.some((x) => x.table === t)).map((t) => <Btn key={t} small icon="plus" disabled={readOnly} onClick={() => setO({ tables: tables.concat([{ table: t }]) })}>{t}</Btn>)}
        </div>
        <h4>Activities users may start offline</h4>
        <p className="dim">They are queued on the device and run once, in order, when it reconnects.</p>
        <div className="app-cols">{lists.activities.map((a) => <label key={a.code} className="check"><input type="checkbox" disabled={readOnly} checked={acts.indexOf(a.code) >= 0} onChange={(e) => setO({ activities: e.target.checked ? acts.concat([a.code]) : acts.filter((x) => x !== a.code) })} /> {a.code} <small className="dim">{a.name}</small></label>)}</div>
      </> : null}
      <h4>More tables the application reads</h4>
      <p className="dim">Tables its forms, dashboards, reports, maps and 3D scenes read besides those of its table screens; users' own views may read them too.</p>
      <div className="app-cols">{lists.tables.map((t) => <label key={t} className="check"><input type="checkbox" disabled={readOnly} checked={read.indexOf(t) >= 0} onChange={(e) => { const n = e.target.checked ? read.concat([t]) : read.filter((x) => x !== t); set({ read: n.length ? n : undefined }); }} /> {t}</label>)}</div>
    </div>
  );
}

// ---------------------------------------------------------------- preview & build
// The application opens in any browser on the network as soon as it is saved. Its Windows exe and web editions are
// built and published from Build & Publish, which this tab opens for the application.
type BuildInfo = { mode: string; server: string; servers: string[]; outDir: string; editions: string[]; canPublish: boolean };
function BuildTab({ res }: { res: { id: number; code: string; version: number }; c: any }) {
  const ws = useWs();
  const admin = useSession();
  const [info, setInfo] = useState<BuildInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const devices = useLoad(() => get<{ items: any[] }>('/app-devices?app=' + encodeURIComponent(res.code)).catch(() => ({ items: [] })), [res.code]);
  useEffect(() => { bridge.appBuildInfo(res.code).then((i: BuildInfo) => setInfo(i)).catch((e: any) => setErr(errorText(e))); }, [res.code]);
  const preview = useMemo(() => (info ? (info.servers.find((s) => /127\.0\.0\.1/.test(s)) || info.server) : '') + '/run/#/' + res.code, [info, res.code]);
  const network = info ? info.servers.find((s) => !/\/\/(127\.|localhost)/.test(s)) : null;
  const dirty = ws.tabs.some((t) => t.id === 'resource:' + res.id && t.dirty);
  return (
    <div className="pad app-form">
      {err ? <ErrorBox error={err} /> : null}
      <div className="app-build-grid">
        <section className="panel pad">
          <h3><Icon name="globe" size={18} /> Preview in the browser</h3>
          <p className="dim">Eagle Engine serves every application to browsers on the network. Users sign in with their own account and see the applications their roles open.</p>
          <div className="row gap"><Input readOnly value={preview} /><Btn icon="eye" onClick={() => window.open(preview)}>Open preview</Btn></div>
          {network ? <p className="dim mt">Other computers on the network: <span className="mono">{network + '/run/#/' + res.code}</span></p> : null}
        </section>
        <section className="panel pad">
          <h3><Icon name="rocket" size={18} /> Build &amp; publish</h3>
          <p className="dim">Build the application as a Windows exe (Windows 7 SP1 x64 or later, with offline work) and as a web edition for any web server, then publish the exe on the local network for users to download.</p>
          {dirty ? <p className="warn-text">Save the application first: builds use the saved definition.</p> : null}
          <div className="row gap">
            <Btn kind="primary" icon="desktop" disabled={!admin.can('packages.deploy')} title={admin.can('packages.deploy') ? '' : 'Needs the packages.deploy permission'} onClick={() => admin.go('build', { app: res.code })}>Build {res.code} (exe, web)…</Btn>
          </div>
        </section>
      </div>      <section className="panel pad">
        <h3><Icon name="phone" size={18} /> Devices using this application</h3>
        {devices.data && devices.data.items.length ? (
          <table className="grid-table"><thead><tr><th>User</th><th>Platform</th><th>Version</th><th>Last copy</th><th>Last sent</th><th>Changes</th><th>Conflicts</th></tr></thead>
            <tbody>{devices.data.items.map((d: any) => <tr key={d.deviceId + d.username}><td>{d.username}</td><td>{d.platform}</td><td>{d.appVersion || '-'}</td><td>{fmtTime(d.lastSnapshotAt)}</td><td>{fmtTime(d.lastPushAt)}</td><td>{d.applied}</td><td>{d.conflicts}</td></tr>)}</tbody></table>
        ) : <p className="dim">No device has synchronised this application yet.</p>}
      </section>
    </div>
  );
}
