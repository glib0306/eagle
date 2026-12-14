// ERP Configuration (mockup 50) and MES Configuration (mockup 45): the domain's settings, edited section by section
// from the schema Eagle Engine sends. Saved values are validated by Eagle Engine and read by business scripts
// with eagle.config(domain, section); Apply announces the saved configuration to running services and clients.
import React, { useEffect, useMemo, useState } from 'react';
import { bridge, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession, useTopic } from '../store';
import { Badge, Btn, ConfirmDialog, ErrorBox, fmtTime, Kpis, label, Loading, Modal, NoAccess, PageHead, Panel, SideMenu, Toggle, useAction, useLoad } from '@shared/ui';
import { moduleIcon } from './Business';

interface Field { key: string; label: string; type: string; options?: any[]; optionLabels?: Record<string, string>; min?: number; max?: number; columns?: Field[]; default?: any }
interface Section { id: string; label: string; icon: string; modules?: boolean; fields: Field[] }

const ICONS: Record<string, string> = { gear: 'gear', grid: 'grid', layers: 'layers', workflow: 'sliders', db: 'db', hash: 'list', file: 'file', shield: 'checkCircle', link: 'link', sliders: 'gear', package: 'cube', chart: 'chart', bell: 'bell', factory: 'factory', route: 'route', list: 'list', calendar: 'calendar', monitor: 'db', wrench: 'wrench', barcode: 'qr', clipboard: 'file' };
const tileColors = ['', '', 't-yellow', 't-yellow', '', 't-green', '', 't-green', 't-yellow', '', '', ''];

export default function AppConfig({ domain }: { domain: 'erp' | 'mes' }) {
  const s = useSession();
  const { run, busy } = useAction();
  const cfg = useLoad(() => get<any>('/appconfig/' + domain), [domain]);
  const [section, setSection] = useState('general');
  const [draft, setDraft] = useState<Record<string, Record<string, any>> | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [errors, setErrors] = useState<string[]>([]);
  useTopic('appconfig', (d) => { if (d && d.domain === domain && !dirty.size) cfg.reload(); }, [domain, dirty.size]);
  useEffect(() => { if (cfg.data) { setDraft(JSON.parse(JSON.stringify(cfg.data.values))); setDirty(new Set()); } }, [cfg.data]);
  const canManage = s.can('appconfig.manage');
  if (!s.can('appconfig.view')) return <div className="page"><NoAccess perm="appconfig.view" /></div>;
  const schema: { name: string; sections: Section[] } | null = cfg.data ? cfg.data.schema : null;
  const st = cfg.data ? cfg.data.stats : null;
  const D = domain.toUpperCase();
  const v: Record<string, Record<string, any>> = draft || (cfg.data ? cfg.data.values : {});
  const set = (sid: string, key: string, value: any) => { setDraft(Object.assign({}, v, { [sid]: Object.assign({}, v[sid], { [key]: value }) })); setDirty(new Set(Array.from(dirty).concat([sid]))); };

  const save = async () => {
    if (!dirty.size) return true;
    const values: Record<string, any> = {}; dirty.forEach((sid) => { values[sid] = v[sid]; });
    setErrors([]);
    const r = await run('Save ' + D + ' configuration', async () => {
      try { return await put('/appconfig/' + domain, { values }); }
      catch (e: any) { if (Array.isArray(e.details)) setErrors(e.details); throw e; }
    }, D + ' configuration saved (' + Array.from(dirty).length + ' section(s))');
    if (r) { await cfg.reload(); return true; }
    return false;
  };
  const apply = async () => { if (!(await save())) return; await run('Apply', () => post('/appconfig/' + domain + '/apply'), D + ' configuration applied to running services'); };
  const exportCfg = () => run('Export', async () => {
    const doc = await get<any>('/appconfig/' + domain + '/export');
    const r = await bridge.saveFile({ defaultName: domain + '-configuration.json', content: JSON.stringify(doc, null, 2), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.saved) s.toast('Exported to ' + r.path, 'success');
  });
  const importCfg = async () => {
    const f = await bridge.openFile({ filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!f.opened || !f.content) return;
    let doc: any; try { doc = JSON.parse(f.content); } catch (e) { s.toast('The file is not valid JSON', 'error'); return; }
    setDlg(<ConfirmDialog title={'Import ' + D + ' configuration'} confirmLabel="Import" message={<>Replace the {D} settings with the values in <b>{f.name}</b>? Every value is validated by Eagle Engine first; nothing is changed if one is invalid.</>}
      onClose={() => setDlg(null)} onConfirm={async () => { await post('/appconfig/' + domain + '/import', doc); s.toast(D + ' configuration imported from ' + f.name, 'success'); await cfg.reload(); }} />);
  };
  const reset = () => {
    const sec = schema ? schema.sections.find((x) => x.id === section) : null;
    setDlg(
      <Modal title={'Reset ' + D + ' configuration'} icon="restart" onClose={() => setDlg(null)} footer={<>
        <Btn onClick={() => setDlg(null)}>Cancel</Btn>
        <Btn icon="restart" onClick={() => run('Reset', async () => { await post('/appconfig/' + domain + '/reset', { section }); await cfg.reload(); setDlg(null); }, (sec ? sec.label : section) + ' reset to defaults')}>Reset "{sec ? sec.label : section}"</Btn>
        <Btn kind="danger" icon="restart" onClick={() => run('Reset', async () => { await post('/appconfig/' + domain + '/reset', {}); await cfg.reload(); setDlg(null); }, 'All ' + D + ' settings reset to defaults')}>Reset all sections</Btn></>}>
        <div className="confirm-text">Stored values are removed and the defaults apply again. Unsaved edits are discarded. The reset is recorded in the audit trail.</div>
      </Modal>);
  };

  const kpis = !st ? [] : domain === 'erp' ? [
    { icon: 'grid', label: 'ERP Status', value: <Badge status={v.general ? v.general.status : st.status} />, color: 'blue' as const },
    { icon: 'cube', label: 'Modules', value: st.modulesEnabled + ' / ' + st.modulesTotal, color: 'green' as const, onClick: () => setSection('modules') },
    { icon: 'sitemap', label: 'Workflows', value: st.workflows, color: 'purple' as const, onClick: () => setSection('workflows') },
    { icon: 'db', label: 'Master Data', value: st.masterData, color: 'yellow' as const, onClick: () => setSection('masterData') },
    { icon: 'sliders', label: 'Parameters', value: st.parameters, color: 'cyan' as const, onClick: () => setSection('parameters') }
  ] : [
    { icon: 'factory', label: 'MES Status', value: <Badge status={v.general ? v.general.status : st.status} />, color: 'blue' as const },
    { icon: 'gear', label: 'Work Centers', value: st.workCenters, color: 'green' as const, onClick: () => setSection('workCenters') },
    { icon: 'robot', label: 'Production Lines', value: st.productionLines, color: 'purple' as const, onClick: () => setSection('productionLines') },
    { icon: 'layers', label: 'Operations', value: st.operations, color: 'yellow' as const, onClick: () => setSection('operations') },
    { icon: 'gear', label: 'Equipment', value: st.equipment, color: 'cyan' as const, onClick: () => s.go('devices') }
  ];
  const sec = schema ? schema.sections.find((x) => x.id === section) || schema.sections[0] : null;
  const modSec = schema ? schema.sections.find((x) => x.modules) : null;
  return (
    <div className="page">
      <PageHead icon={domain === 'erp' ? 'gear' : 'factory'} title={D + ' Configuration'} subtitle={domain === 'erp' ? 'Configure ERP modules, business settings, workflows and parameters' : 'Manufacturing Execution System Configuration & Management'}>
        <Btn kind="primary" icon="save" disabled={!canManage || !dirty.size} busy={busy === 'Save ' + D + ' configuration'} onClick={save}>Save</Btn>
        <Btn icon="checkCircle" disabled={!canManage} busy={busy === 'Apply'} onClick={apply}>Apply</Btn>
        <Btn icon="download" disabled={!canManage} onClick={importCfg}>Import</Btn>
        <Btn icon="upload" onClick={exportCfg}>Export</Btn>
        <Btn icon="restart" disabled={!canManage} onClick={reset}>Reset</Btn>
      </PageHead>
      {cfg.error ? <ErrorBox error={cfg.error} /> : null}
      {errors.length ? <ErrorBox error={errors.join(' · ')} /> : null}
      {st ? <Kpis items={kpis} /> : null}
      {!schema || !sec || !draft ? <Loading /> : (
        <div className="split" style={{ gridTemplateColumns: '310px minmax(0, 1fr)' }}>
          <SideMenu title={D + ' Setup Menu'} value={sec.id} onChange={setSection} items={schema.sections.map((x) => ({ id: x.id, label: x.label + (dirty.has(x.id) ? ' *' : ''), icon: ICONS[x.icon] || 'gear' }))} />
          <div className="col">
            {sec.id === 'general' ? (
              <>
                <Panel title="General Settings" icon="gear" actions={<span className="badge green">{D}: {label(v.general.status)}</span>}>
                  <div className="row gap-l">
                    <div className="hero-icon" style={{ width: 150, height: 120 }}><Icon name={domain === 'erp' ? 'desktop' : 'factory'} size={56} />{D}</div>
                    <div className="grow"><GeneralFields sec={sec} values={v.general} canEdit={canManage} onSet={(k, x) => set('general', k, x)} code={D} /></div>
                    <div className="hero-img" style={{ width: 250, height: 140 }}><Icon name={domain === 'erp' ? 'building' : 'robot'} size={70} /></div>
                  </div>
                  {cfg.data.lastChange ? <div className="dim small mt">Last change {fmtTime(cfg.data.lastChange.at)} by {cfg.data.lastChange.by} · {cfg.data.customised} customised setting(s)</div> : <div className="dim small mt">All settings have their default values.</div>}
                </Panel>
                {modSec ? <ModuleTiles sec={modSec} values={v[modSec.id]} canEdit={canManage} onSet={(k, x) => set(modSec.id, k, x)} title={domain === 'erp' ? 'Module Configuration' : 'MES Module Configuration'} /> : null}
              </>
            ) : sec.modules ? <ModuleTiles sec={sec} values={v[sec.id]} canEdit={canManage} onSet={(k, x) => set(sec.id, k, x)} title={sec.label} />
              : (
                <Panel title={sec.label} icon={ICONS[sec.icon] || 'gear'} style={{ flex: 1 }} actions={dirty.has(sec.id) ? <span className="badge yellow">Not saved</span> : null}>
                  <SectionForm sec={sec} values={v[sec.id] || {}} canEdit={canManage} onSet={(k, x) => set(sec.id, k, x)} />
                  {domain === 'erp' && sec.id === 'workflows' && !(sec.fields[0].options || []).filter((o: any) => o.value).length ? <div className="note-box mt">No ERP workflows exist yet. Workflows are designed in the IDE and deployed with their business project.</div> : null}
                </Panel>
              )}
            <div className="note-box">Business scripts read these settings with <span className="mono">await eagle.config('{domain}', '{sec.id}')</span>. Saved changes take effect for the next execution; Apply notifies running services and other IDE sessions.</div>
          </div>
        </div>
      )}
      {dlg}
    </div>
  );
}

function GeneralFields({ sec, values, canEdit, onSet, code }: { sec: Section; values: Record<string, any>; canEdit: boolean; onSet(k: string, v: any): void; code: string }) {
  return (
    <div className="info-rows" style={{ gridTemplateColumns: '190px 1fr', alignItems: 'center', rowGap: 8 }}>
      <span>{code} Code</span><b>{code}</b>
      {sec.fields.map((f) => <React.Fragment key={f.key}><span>{f.label}</span><div><FieldControl f={f} value={values[f.key]} canEdit={canEdit} onValue={(x) => onSet(f.key, x)} /></div></React.Fragment>)}
    </div>
  );
}

function ModuleTiles({ sec, values, canEdit, onSet, title }: { sec: Section; values: Record<string, any>; canEdit: boolean; onSet(k: string, v: any): void; title: string }) {
  const cols = sec.fields.length > 10 ? 6 : 5;
  return (
    <Panel title={title} icon="grid">
      <div className="tiles" style={{ gridTemplateColumns: 'repeat(' + cols + ', minmax(0, 1fr))' }}>
        {sec.fields.map((f, i) => {
          const on = values ? !!values[f.key] : false;
          return (
            <button key={f.key} className={'tile ' + tileColors[i % tileColors.length] + (on ? '' : ' off')} style={{ cursor: canEdit ? 'pointer' : 'default' }} onClick={() => canEdit && onSet(f.key, !on)} title={canEdit ? 'Click to ' + (on ? 'disable' : 'enable') : ''}>
              <Icon name={moduleIcon(f.key, f.label)} size={30} />{f.label}<Badge status={on ? 'enabled' : 'disabled'}><Icon name={on ? 'checkCircle' : 'x'} size={12} />{on ? 'Enabled' : 'Disabled'}</Badge>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}

function SectionForm({ sec, values, canEdit, onSet }: { sec: Section; values: Record<string, any>; canEdit: boolean; onSet(k: string, v: any): void }) {
  const scalars = sec.fields.filter((f) => f.type !== 'table' && f.type !== 'textarea');
  const big = sec.fields.filter((f) => f.type === 'table' || f.type === 'textarea');
  return (
    <div className="col">
      {scalars.length ? (
        <div className="cfg-fields">
          {scalars.map((f) => (
            <label key={f.key} className="field" style={f.type === 'bool' ? { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' } : undefined}>
              <span style={{ fontSize: 14.5 }}>{f.label}{f.min !== undefined || f.max !== undefined ? <small className="dim"> ({f.min !== undefined ? f.min : ''}-{f.max !== undefined ? f.max : ''})</small> : null}</span>
              <FieldControl f={f} value={values[f.key]} canEdit={canEdit} onValue={(x) => onSet(f.key, x)} />
            </label>
          ))}
        </div>
      ) : null}
      {big.map((f) => (
        <div key={f.key}>
          <b style={{ display: 'block', margin: '4px 0 6px' }}>{f.label}</b>
          {f.type === 'textarea' ? <textarea rows={6} style={{ width: '100%' }} disabled={!canEdit} value={values[f.key] || ''} onChange={(e) => onSet(f.key, e.target.value)} />
            : <TableEditor f={f} rows={Array.isArray(values[f.key]) ? values[f.key] : []} canEdit={canEdit} onRows={(r) => onSet(f.key, r)} />}
        </div>
      ))}
    </div>
  );
}

function TableEditor({ f, rows, canEdit, onRows }: { f: Field; rows: any[]; canEdit: boolean; onRows(r: any[]): void }) {
  const cols = f.columns || [];
  const blank = () => { const o: any = {}; cols.forEach((c) => { o[c.key] = c.type === 'number' ? (c.min !== undefined ? c.min : 0) : c.type === 'bool' ? false : c.type === 'select' && c.options ? (typeof c.options[0] === 'string' ? c.options[0] : c.options[0].value) : ''; }); return o; };
  return (
    <>
      <table className="cfg-table">
        <thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}<th style={{ width: 40 }} /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c.key}><FieldControl f={c} value={r[c.key]} canEdit={canEdit} onValue={(x) => onRows(rows.map((row, j) => (j === i ? Object.assign({}, row, { [c.key]: x }) : row)))} /></td>)}
              <td>{canEdit ? <Btn small icon="trash" onClick={() => onRows(rows.filter((_, j) => j !== i))} title="Remove row" /> : null}</td></tr>
          ))}
          {!rows.length ? <tr><td colSpan={cols.length + 1} className="dim">No entries.</td></tr> : null}
        </tbody>
      </table>
      {canEdit ? <div className="mt"><Btn small icon="plus" onClick={() => onRows(rows.concat([blank()]))}>Add row</Btn></div> : null}
    </>
  );
}

function FieldControl({ f, value, canEdit, onValue }: { f: Field; value: any; canEdit: boolean; onValue(v: any): void }) {
  const opts = useMemo(() => (f.options || []).map((o: any) => (typeof o === 'string' ? { value: o, label: f.optionLabels && f.optionLabels[o] !== undefined ? f.optionLabels[o] : o === '' ? '(none)' : label(o) } : o)), [f.options, f.optionLabels]);
  if (f.type === 'bool') return <Toggle value={!!value} disabled={!canEdit} onValue={onValue} />;
  if (f.type === 'select' || f.type === 'workflow' || f.type === 'role' || f.type === 'project') {
    const known = opts.some((o: any) => o.value === (value === null || value === undefined ? '' : value));
    return (
      <select disabled={!canEdit} value={value === null || value === undefined ? '' : value} onChange={(e) => onValue(e.target.value)} style={{ width: '100%' }}>
        {!known ? <option value={value}>{String(value)} (missing)</option> : null}
        {opts.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  if (f.type === 'number') return <input type="number" disabled={!canEdit} min={f.min} max={f.max} value={value === null || value === undefined ? '' : value} onChange={(e) => onValue(e.target.value === '' ? '' : Number(e.target.value))} style={{ width: '100%' }} />;
  return <input disabled={!canEdit} value={value === null || value === undefined ? '' : value} onChange={(e) => onValue(e.target.value)} style={{ width: '100%' }} />;
}

