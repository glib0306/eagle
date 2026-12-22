// Report designer: banded layout (page header, report header, detail, report footer, page footer) over a
// BizDB data source (detail rows or grouped summary), parameters, fields, groups with subtotals, sorting;
// pivot table; live preview; PDF (page size, margins, repeating page header / footer with page numbers), Excel and CSV output.
// Reports can also run on a schedule (Operate › Report Schedules).
import { useCallback, useEffect, useState } from 'react';
import { bridge, get, post } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Select, Toggle, Panel, Empty, ErrorBox, fmtValue, useRun, download, Tabs, PropSection, PropRow, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { DesignerProps } from './index';
import { csvCell } from '../lib/text';
import { TemplateBuilder } from '../lib/ExprBuilder';
import { ExprField } from '../lib/expr-ast';

import { PIVOT_FNS } from '@shared/pivot';
import { RCol, Filter, Param, BandId, SIZES, PAGE_W, bandsOf, isSummary, paramValue, subst as substOf, reportQuery, availableFields, reportColumns, reportHtml } from '@shared/report';

const BAND_LABELS: Record<BandId, string> = { pageHeader: 'Page Header', reportHeader: 'Report Header', detail: 'Detail', reportFooter: 'Report Footer', pageFooter: 'Page Footer' };
export default function ReportDesigner({ res, content, setContent, readOnly, register, active }: DesignerProps) {
  const ws = useWs();
  const src = content.source || {};
  const summary = isSummary(content);
  const tables = useLoad(() => get<{ items: { name: string }[] }>('/data/tables'), []);
  const [cols, setCols] = useState<{ name: string; type: string }[]>([]);
  const [data, setData] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState('design');
  const [band, setBand] = useState<BandId>('reportHeader');
  const params: Param[] = content.params || [];
  const [pv, setPv] = useState<Record<string, string>>({});
  const { run, busy } = useRun('Report');
  const set = (p: any) => setContent(Object.assign({}, content, p));
  const setSrc = (p: any) => set({ source: Object.assign({}, src, p) });
  const bands = bandsOf(content);
  const setBandProps = (id: BandId, p: any) => set({ bands: Object.assign({}, bands, { [id]: Object.assign({}, bands[id], p) }) });
  const page = Object.assign({ size: 'A4', margins: { top: 12, bottom: 12, left: 12, right: 12 } }, content.page);
  const group = content.group || { field: '', subtotals: true };
  const pivot = content.pivot || { rows: '', cols: '', value: '', fn: 'sum', totals: true };
  const setPivot = (p: any) => set({ pivot: Object.assign({}, pivot, p) });
  useEffect(() => { if (src.table) get<any>('/data/tables/' + src.table).then((d) => setCols(d.columns)).catch(() => setCols([])); else setCols([]); }, [src.table]);

  // Parameter values: preview inputs, else defaults. {{name}} in filters and header/footer lines is replaced.
  const paramVal = (name: string) => paramValue(content, pv, name);
  const subst = (t: string, rows?: number) => substOf(content, res.name, pv, t, rows);
  const query = useCallback(async () => {
    const spec = reportQuery(content, res.name, pv);
    if (!spec) { setData(null); return; }
    try {
      const r = await post<any>('/data/query', spec);
      setData(r.items); setErr(null);
    } catch (e: any) { setErr(e.message); setData(null); }
  }, [JSON.stringify(src), JSON.stringify(pv), JSON.stringify(params)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) query(); }, [query, active]);

  const available: string[] = availableFields(content, cols);
  const columns: RCol[] = reportColumns(content, cols);
  const totals: string[] = content.totals || [];
  const chart = content.chart || { type: 'none' };

  const html = (light: boolean) => reportHtml(res, content, data, pv, cols, light);

  const pdf = () => run('PDF', async () => {
    if (!data) throw new Error('Nothing to export: choose a data source first');
    const r = await bridge.savePdf({ html: html(true), fileName: res.code, landscape: !!content.landscape, pageSize: page.size, margins: page.margins,
      pageHeader: bands.pageHeader.visible ? subst(bands.pageHeader.text) : '', pageFooter: bands.pageFooter.visible ? subst(bands.pageFooter.text) : '', pageNumbers: bands.pageFooter.visible && bands.pageFooter.pageNumbers });
    if (r.saved) ws.log('success', res.code, 'PDF saved to ' + r.path);
  });
  // Excel workbook made by Eagle Engine: the report table (groups, subtotals, totals) and the pivot on its own sheet.
  const excel = () => run('Excel', async () => {
    if (!src.table) throw new Error('Nothing to export: choose a data source first');
    const r = await post<{ name: string; base64: string; rows: number; more: boolean }>('/reports/export', { content, title: res.name, params: pv, format: 'xlsx' });
    const saved = await bridge.saveFile({ defaultName: r.name, content: r.base64, base64: true, filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }] });
    if (saved.saved) ws.log('success', res.code, 'Excel workbook saved to ' + saved.path + ' (' + r.rows + ' row(s)' + (r.more ? ', the row limit was reached' : '') + ')');
  });
  const csv = () => {
    if (!data) return;
    const q = (v: any) => csvCell(fmtValue(v));
    download(res.code + '.csv', columns.map((c) => q(c.label)).join(',') + '\n' + data.map((r) => columns.map((c) => q(r[c.field])).join(',')).join('\n'), [{ name: 'CSV', extensions: ['csv'] }]);
  };
  useEffect(() => { register({ run: query, test: pdf, preview: () => setTab('preview') }); }, [register, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { ws.setStatus({ Report: res.code, 'Data Source': src.table ? 'app_' + src.table : '(none)', Rows: data ? String(data.length) : '-', Page: page.size + (content.landscape ? ' landscape' : '') }); }, [src.table, data, page.size, content.landscape]); // eslint-disable-line react-hooks/exhaustive-deps

  const addLine = (text: string) => {
    if (band === 'reportHeader' || band === 'reportFooter') setBandProps(band, { lines: bands[band].lines.concat([text]), visible: true });
    else if (band === 'pageHeader' || band === 'pageFooter') setBandProps(band, { text: (bands[band].text ? bands[band].text + ' ' : '') + text, visible: true });
    else ws.toast('Select the report header, report footer or a page band first');
  };
  useToolbox(() => ({ title: 'Report Components', groups: [{ items: [
    { icon: 'type', label: 'Text', disabled: readOnly, title: 'Add a text line to the selected band', run: () => addLine('Text') },
    { icon: 'calendar', label: 'Date', disabled: readOnly, run: () => addLine('Printed {{date}} {{time}}') },
    { icon: 'hash', label: 'Row Count', disabled: readOnly, run: () => addLine('{{rows}} row(s)') },
    { icon: 'file', label: 'Page No.', disabled: readOnly, run: () => { setBand('pageFooter'); setBandProps('pageFooter', { pageNumbers: true, visible: true }); } },
    { icon: 'sliders', label: 'Parameter', disabled: readOnly, run: () => { set({ params: params.concat([{ name: 'param' + (params.length + 1), label: 'Parameter ' + (params.length + 1), type: 'text', default: '' }]) }); setTab('params'); } },
    { icon: 'list', label: 'Field', run: () => setTab('fields') },
    { icon: 'sigma', label: 'Totals', disabled: readOnly, run: () => { setBand('reportFooter'); setBandProps('reportFooter', { showTotals: true, visible: true }); setTab('fields'); } },
    { icon: 'chart', label: 'Chart', disabled: readOnly, run: () => { setBand('reportFooter'); setBandProps('reportFooter', { showChart: true, visible: true }); if (chart.type === 'none') set({ chart: Object.assign({}, chart, { type: 'bar', x: available[0], y: available[1] || available[0] }), bands: Object.assign({}, bands, { reportFooter: Object.assign({}, bands.reportFooter, { showChart: true, visible: true }) }) }); } },
    { icon: 'layers', label: 'Group', run: () => setTab('groups') },
    { icon: 'eye', label: 'Preview', run: () => setTab('preview') },
    { icon: 'file', label: 'PDF', disabled: !data, run: pdf },
    { icon: 'download', label: 'CSV', disabled: !data, run: csv },
    { icon: 'table', label: 'Excel', disabled: !data, run: excel }
  ] }] }), [readOnly, band, JSON.stringify(bands), params.length, !!data, chart.type]);

  const colNames = cols.map((c) => c.name);
  // Values a header / footer line or a filter can show, picked from "+ value" (stored as {{ name }}).
  const paramFields: ExprField[] = params.filter((p0) => p0.name).map((p0) => ({ path: p0.name, label: 'parameter ' + (p0.label || p0.name) }));
  const lineFields: ExprField[] = ([] as ExprField[]).concat([{ path: 'date', label: 'date printed' }, { path: 'time', label: 'time printed' }, { path: 'rows', label: 'number of rows' }, { path: 'title', label: 'report title' }], paramFields);
  const filters: Filter[] = src.filters || [];
  const ph = (f: string) => '(' + f + ')';

  const bandView = (id: BandId, children: React.ReactNode, hidden?: boolean) => (
    <div className={'rband' + (band === id ? ' sel' : '') + (hidden ? ' off' : '')} onClick={() => setBand(id)}>
      <div className="rband-label">{BAND_LABELS[id]}</div>
      <div className="rband-body">{children}</div>
    </div>
  );
  const designer = (
    <div className="report-design">
      <div className="rpaper" style={{ width: (content.landscape ? Math.round(PAGE_W[page.size] * 1.41) : PAGE_W[page.size]) || 794 }}>
        {bandView('pageHeader', bands.pageHeader.visible ? <div className="rline dim">{bands.pageHeader.text || '(empty)'}</div> : <div className="rline faint">hidden</div>, !bands.pageHeader.visible)}
        {bandView('reportHeader', bands.reportHeader.visible ? <>
          <div className="rbanner"><div><small>Eagle IIMS 2.0 · {res.domain.toUpperCase()}</small><b>{content.title || res.name}</b></div><Icon name="report" size={26} /></div>
          {content.subtitle ? <div className="rline">{content.subtitle}</div> : null}
          {bands.reportHeader.lines.map((l, i) => <div key={i} className="rline">{l}</div>)}
          {params.length ? <div className="rline dim">{params.map((p0) => (p0.label || p0.name) + ': {{' + p0.name + '}}').join('   ')}</div> : null}
        </> : <div className="rline faint">hidden</div>, !bands.reportHeader.visible)}
        {bandView('detail', <table className="rtable"><thead><tr>{columns.map((c) => <th key={c.field} style={{ textAlign: (c.align || 'left') as any }}>{c.label}</th>)}</tr></thead>
          <tbody>{group.field ? <tr className="grp"><td colSpan={columns.length}>{group.field}: ({group.field})</td></tr> : null}
            <tr>{columns.map((c) => <td key={c.field} style={{ textAlign: (c.align || 'left') as any }}>{ph(c.field)}</td>)}</tr></tbody></table>)}
        {bandView('reportFooter', bands.reportFooter.visible ? <>
          {bands.reportFooter.showTotals && totals.length ? <div className="rline"><b>Total:</b> {totals.map((t) => 'Σ ' + ph(t)).join('   ')}</div> : null}
          {bands.reportFooter.showChart && chart.type !== 'none' ? <div className="rline chart-ph"><Icon name="chart" size={18} /> {chart.type} chart · {chart.y} by {chart.x}</div> : null}
          {bands.reportFooter.lines.map((l, i) => <div key={i} className="rline">{l}</div>)}
          {!totals.length && !bands.reportFooter.lines.length && !(bands.reportFooter.showChart && chart.type !== 'none') ? <div className="rline faint">(empty)</div> : null}
        </> : <div className="rline faint">hidden</div>, !bands.reportFooter.visible)}
        {bandView('pageFooter', bands.pageFooter.visible ? <div className="rline dim row"><span>{bands.pageFooter.text || 'Generated by Eagle IIMS 2.0'}</span><span className="grow" /><span>{bands.pageFooter.pageNumbers ? 'Page (PageNumber) of (PageCount)' : ''}</span></div> : <div className="rline faint">hidden</div>, !bands.pageFooter.visible)}
      </div>
    </div>
  );

  const lineEditor = (id: 'reportHeader' | 'reportFooter') => (
    <>
      {bands[id].lines.map((l, i) => <div key={i} className="rel-add"><TemplateBuilder value={l} fields={lineFields} disabled={readOnly} onValue={(v) => setBandProps(id, { lines: bands[id].lines.map((x, j) => (j === i ? v : x)) })} /><button className="x" disabled={readOnly} onClick={() => setBandProps(id, { lines: bands[id].lines.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button></div>)}
      <Btn small icon="plus" disabled={readOnly} onClick={() => setBandProps(id, { lines: bands[id].lines.concat(['Text']) })}>Add line</Btn>
      <p className="dim small">+ value puts the date, the number of rows or a parameter into a line.</p>
    </>
  );
  const props = (
    <aside className="props-panel">
      <div className="props-title"><Icon name="report" size={18} className="c-yellow" /><b>{BAND_LABELS[band]}</b></div>
      <PropSection title="Band">
        {band === 'pageHeader' || band === 'pageFooter' ? <>
          <PropRow label="Visible"><Toggle value={bands[band].visible} disabled={readOnly} onValue={(v) => setBandProps(band, { visible: v })} /></PropRow>
          <Field label="Text" hint="Repeats on every PDF page"><TemplateBuilder value={bands[band].text} fields={lineFields} disabled={readOnly} onValue={(v) => setBandProps(band, { text: v })} /></Field>
          {band === 'pageFooter' ? <PropRow label="Page numbers"><Toggle value={bands.pageFooter.pageNumbers} disabled={readOnly} onValue={(v) => setBandProps('pageFooter', { pageNumbers: v })} /></PropRow> : null}
        </> : null}
        {band === 'reportHeader' ? <>
          <PropRow label="Visible"><Toggle value={bands.reportHeader.visible} disabled={readOnly} onValue={(v) => setBandProps('reportHeader', { visible: v })} /></PropRow>
          <Field label="Title"><Input value={content.title || ''} disabled={readOnly} onValue={(v) => set({ title: v })} /></Field>
          <Field label="Subtitle"><Input value={content.subtitle || ''} disabled={readOnly} onValue={(v) => set({ subtitle: v })} /></Field>
          {lineEditor('reportHeader')}
        </> : null}
        {band === 'detail' ? <>
          <PropRow label="Striped rows"><Toggle value={bands.detail.striped} disabled={readOnly} onValue={(v) => setBandProps('detail', { striped: v })} /></PropRow>
          <p className="dim small">{columns.length} column(s) from {src.table ? 'app_' + src.table : '(no data source)'}. Edit them in Fields; group them in Groups.</p>
          <Btn small icon="list" onClick={() => setTab('fields')}>Fields</Btn>
        </> : null}
        {band === 'reportFooter' ? <>
          <PropRow label="Visible"><Toggle value={bands.reportFooter.visible} disabled={readOnly} onValue={(v) => setBandProps('reportFooter', { visible: v })} /></PropRow>
          <PropRow label="Grand totals"><Toggle value={bands.reportFooter.showTotals} disabled={readOnly} onValue={(v) => setBandProps('reportFooter', { showTotals: v })} /></PropRow>
          <PropRow label="Chart"><Toggle value={bands.reportFooter.showChart} disabled={readOnly} onValue={(v) => setBandProps('reportFooter', { showChart: v })} /></PropRow>
          {lineEditor('reportFooter')}
        </> : null}
      </PropSection>
      <PropSection title="Page Setup">
        <PropRow label="Page size"><Select value={page.size} disabled={readOnly} onValue={(v) => set({ page: Object.assign({}, page, { size: v }) })} options={SIZES} /></PropRow>
        <PropRow label="Orientation"><Select value={content.landscape ? 'landscape' : 'portrait'} disabled={readOnly} onValue={(v) => set({ landscape: v === 'landscape' })} options={[{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]} /></PropRow>
        <div className="form-grid">
          {(['top', 'bottom', 'left', 'right'] as const).map((k) => <Field key={k} label={'Margin ' + k + ' (mm)'}><Input type="number" value={page.margins[k]} disabled={readOnly} onValue={(v) => set({ page: Object.assign({}, page, { margins: Object.assign({}, page.margins, { [k]: Math.max(0, Math.min(60, Number(v) || 0)) }) }) })} /></Field>)}
        </div>
      </PropSection>
      <PropSection title="Data Source" open={false}>
        <PropRow label="Table"><span className="mono">{src.table ? 'app_' + src.table : '(none)'}</span></PropRow>
        <PropRow label="Mode"><span>{summary ? 'Summary' : 'Detail rows'}</span></PropRow>
        <PropRow label="Rows"><span>{data ? data.length : '-'}</span></PropRow>
        <Btn small icon="db" onClick={() => setTab('source')}>Edit data source</Btn>
      </PropSection>
    </aside>
  );

  return (
    <div className="designer-body">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'design', label: 'Design', icon: 'edit' }, { id: 'source', label: 'Data Source', icon: 'db' }, { id: 'params', label: 'Parameters (' + params.length + ')', icon: 'sliders' }, { id: 'fields', label: 'Fields', icon: 'list' }, { id: 'groups', label: 'Groups', icon: 'layers' }, { id: 'sort', label: 'Sorting', icon: 'sort' }, { id: 'preview', label: 'Preview', icon: 'eye' }]}
        right={<><Btn small icon="refresh" onClick={query}>Refresh</Btn><Btn small icon="download" disabled={!data} onClick={csv}>CSV</Btn><Btn small icon="table" busy={busy === 'Excel'} disabled={!data} onClick={excel}>Excel</Btn><Btn small kind="primary" icon="file" busy={busy === 'PDF'} disabled={!data} onClick={pdf}>Export PDF</Btn></>} />
      {err ? <ErrorBox error={err} /> : null}
      {tab === 'design' ? <div className="report-layout2">{designer}{props}</div> : null}
      {tab === 'source' ? (
        <div className="pad scroll"><div className="narrow">
          <Panel title="Data source" icon="db">
            <Field label="Business data table"><Select value={src.table || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => set({ source: { table: v, fields: [], filters: [], groupBy: [], aggregates: [], orderBy: '', desc: false, limit: 1000 }, columns: [], totals: [], chart: { type: 'none' } })} options={(tables.data ? tables.data.items : []).map((t) => t.name)} /></Field>
            {tables.error ? <ErrorBox error={tables.error} /> : null}
            <div className="type-pick small">
              <button className={!summary ? 'on' : ''} disabled={readOnly} onClick={() => setSrc({ groupBy: [], aggregates: [] })}><Icon name="list" size={16} /><b>Detail rows</b></button>
              <button className={summary ? 'on' : ''} disabled={readOnly || !colNames.length} onClick={() => setSrc({ groupBy: [colNames[1] || colNames[0]], aggregates: [{ fn: 'count', column: '*', as: 'count' }], fields: [] })}><Icon name="sigma" size={16} /><b>Summary</b></button>
            </div>
            {!summary ? <Field label="Fields" hint="Empty = all columns"><div className="chips">{colNames.map((c) => <label key={c} className={'chip-check' + ((src.fields || []).indexOf(c) >= 0 ? ' on' : '')}><input type="checkbox" disabled={readOnly} checked={(src.fields || []).indexOf(c) >= 0} onChange={(e) => setSrc({ fields: e.target.checked ? (src.fields || []).concat([c]) : (src.fields || []).filter((x: string) => x !== c) })} />{c}</label>)}</div></Field> : (
              <>
                <Field label="Group by"><div className="chips">{colNames.map((c) => <label key={c} className={'chip-check' + ((src.groupBy || []).indexOf(c) >= 0 ? ' on' : '')}><input type="checkbox" disabled={readOnly} checked={(src.groupBy || []).indexOf(c) >= 0} onChange={(e) => setSrc({ groupBy: e.target.checked ? (src.groupBy || []).concat([c]) : (src.groupBy || []).filter((x: string) => x !== c) })} />{c}</label>)}</div></Field>
                <h4>Aggregates</h4>
                {(src.aggregates || []).map((a: any, i: number) => (
                  <div key={i} className="rel-add">
                    <Select value={a.fn} disabled={readOnly} onValue={(v) => setSrc({ aggregates: src.aggregates.map((x: any, j: number) => (j === i ? Object.assign({}, x, { fn: v, column: v === 'count' ? x.column : x.column === '*' ? colNames[0] : x.column }) : x)) })} options={[{ value: 'count', label: 'count' }, { value: 'sum', label: 'sum' }, { value: 'avg', label: 'average' }, { value: 'min', label: 'minimum' }, { value: 'max', label: 'maximum' }]} />
                    <Select value={a.column} disabled={readOnly} onValue={(v) => setSrc({ aggregates: src.aggregates.map((x: any, j: number) => (j === i ? Object.assign({}, x, { column: v }) : x)) })} options={(a.fn === 'count' ? ['*'] : []).concat(colNames)} />
                    <Input value={a.as || ''} disabled={readOnly} placeholder="as" onValue={(v) => setSrc({ aggregates: src.aggregates.map((x: any, j: number) => (j === i ? Object.assign({}, x, { as: v.replace(/[^A-Za-z0-9_]/g, '') }) : x)) })} />
                    <button className="x" disabled={readOnly} onClick={() => setSrc({ aggregates: src.aggregates.filter((_: any, j: number) => j !== i) })}><Icon name="trash" size={12} /></button>
                  </div>
                ))}
                <Btn small icon="plus" disabled={readOnly} onClick={() => setSrc({ aggregates: (src.aggregates || []).concat([{ fn: 'sum', column: colNames[0], as: 'total' + ((src.aggregates || []).length + 1) }]) })}>Add aggregate</Btn>
              </>
            )}
            <h4>Filters</h4>
            <p className="dim small">+ value compares with a report parameter, asked when the report runs.</p>
            {filters.map((f, i) => (
              <div key={i} className="rel-add">
                <Select value={f.column} disabled={readOnly} onValue={(v) => setSrc({ filters: filters.map((x, j) => (j === i ? Object.assign({}, x, { column: v }) : x)) })} options={colNames} />
                <Select value={f.op} disabled={readOnly} onValue={(v) => setSrc({ filters: filters.map((x, j) => (j === i ? Object.assign({}, x, { op: v }) : x)) })} options={[{ value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' }, { value: 'like', label: 'contains' }, { value: 'in', label: 'in list' }, { value: 'null', label: 'empty' }, { value: 'notnull', label: 'not empty' }]} />
                {f.op === 'null' || f.op === 'notnull' ? <span /> : <TemplateBuilder value={f.value} fields={paramFields} disabled={readOnly} placeholder={f.op === 'in' ? 'values, separated by commas' : 'value'} onValue={(v) => setSrc({ filters: filters.map((x, j) => (j === i ? Object.assign({}, x, { value: v }) : x)) })} />}
                <button className="x" disabled={readOnly} onClick={() => setSrc({ filters: filters.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button>
              </div>
            ))}
            <Btn small icon="plus" disabled={readOnly || !colNames.length} onClick={() => setSrc({ filters: filters.concat([{ column: colNames[0], op: 'eq', value: '' }]) })}>Add filter</Btn>
            <Field label="Row limit"><Input type="number" value={src.limit || 1000} disabled={readOnly} onValue={(v) => setSrc({ limit: Math.max(1, Math.min(5000, Number(v) || 1000)) })} /></Field>
          </Panel>
        </div></div>
      ) : null}
      {tab === 'params' ? (
        <div className="pad scroll"><div className="narrow">
          <Panel title="Report parameters" icon="sliders" actions={<Btn small icon="plus" disabled={readOnly} onClick={() => set({ params: params.concat([{ name: 'param' + (params.length + 1), label: 'Parameter ' + (params.length + 1), type: 'text', default: '' }]) })}>Add</Btn>}>
            <p className="dim small">Parameters are asked in Preview and when the report runs. Use them in filters and header lines with + value.</p>
            <table className="grid-table edit"><thead><tr><th>Name</th><th>Label</th><th>Type</th><th>Default</th><th /></tr></thead>
              <tbody>{params.map((p0, i) => <tr key={i}>
                <td><input value={p0.name} disabled={readOnly} onChange={(e) => set({ params: params.map((x, j) => (j === i ? Object.assign({}, x, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') }) : x)) })} /></td>
                <td><input value={p0.label} disabled={readOnly} onChange={(e) => set({ params: params.map((x, j) => (j === i ? Object.assign({}, x, { label: e.target.value }) : x)) })} /></td>
                <td><select value={p0.type} disabled={readOnly} onChange={(e) => set({ params: params.map((x, j) => (j === i ? Object.assign({}, x, { type: e.target.value }) : x)) })}><option value="text">text</option><option value="number">number</option><option value="date">date</option></select></td>
                <td><input type={p0.type === 'date' ? 'date' : p0.type === 'number' ? 'number' : 'text'} value={p0.default} disabled={readOnly} onChange={(e) => set({ params: params.map((x, j) => (j === i ? Object.assign({}, x, { default: e.target.value }) : x)) })} /></td>
                <td><button className="x" disabled={readOnly} onClick={() => set({ params: params.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button></td></tr>)}
                {!params.length ? <tr><td colSpan={5} className="dim">No parameters.</td></tr> : null}</tbody></table>
          </Panel>
        </div></div>
      ) : null}
      {tab === 'fields' ? (
        <div className="pad scroll"><div className="narrow">
          <Panel title="Columns" icon="list">
            <table className="grid-table">
              <thead><tr><th>Field</th><th>Label</th><th>Format</th><th>Align</th><th>Σ</th><th /></tr></thead>
              <tbody>{columns.map((c, i) => (
                <tr key={i}>
                  <td className="mono small">{c.field}</td>
                  <td><Input value={c.label} disabled={readOnly} onValue={(v) => set({ columns: columns.map((x, j) => (j === i ? Object.assign({}, x, { label: v }) : x)) })} /></td>
                  <td><Select value={c.format || ''} disabled={readOnly} onValue={(v) => set({ columns: columns.map((x, j) => (j === i ? Object.assign({}, x, { format: v }) : x)) })} options={[{ value: '', label: 'text' }, 'number', 'money', 'percent', 'date', 'datetime']} /></td>
                  <td><Select value={c.align || 'left'} disabled={readOnly} onValue={(v) => set({ columns: columns.map((x, j) => (j === i ? Object.assign({}, x, { align: v }) : x)) })} options={['left', 'center', 'right']} /></td>
                  <td><input type="checkbox" disabled={readOnly} checked={totals.indexOf(c.field) >= 0} onChange={(e) => set({ totals: e.target.checked ? totals.concat([c.field]) : totals.filter((x) => x !== c.field), columns })} /></td>
                  <td className="nowrap"><button className="x" disabled={readOnly || i === 0} onClick={() => { const cs = columns.slice(); const t = cs[i - 1]; cs[i - 1] = cs[i]; cs[i] = t; set({ columns: cs }); }}>↑</button><button className="x" disabled={readOnly} onClick={() => set({ columns: columns.filter((_, j) => j !== i) })}><Icon name="x" size={11} /></button></td>
                </tr>
              ))}</tbody>
            </table>
            {available.filter((f: string) => !columns.some((c) => c.field === f)).length ? <div className="chips">{available.filter((f: string) => !columns.some((c) => c.field === f)).map((f: string) => <button key={f} className="chip-check" disabled={readOnly} onClick={() => set({ columns: columns.concat([{ field: f, label: f }]) })}>+ {f}</button>)}</div> : null}
          </Panel>
          <Panel title="Chart (report footer)" icon="chart">
            <div className="form-grid">
              <Field label="Type"><Select value={chart.type} disabled={readOnly} onValue={(v) => set({ chart: Object.assign({}, chart, { type: v }), bands: Object.assign({}, bands, { reportFooter: Object.assign({}, bands.reportFooter, { showChart: v !== 'none' }) }) })} options={['none', 'bar', 'line', 'pie']} /></Field>
              <Field label="Category"><Select value={chart.x || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => set({ chart: Object.assign({}, chart, { x: v }) })} options={available} /></Field>
              <Field label="Value"><Select value={chart.y || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => set({ chart: Object.assign({}, chart, { y: v }) })} options={available} /></Field>
              <Field label="Color"><input type="color" value={chart.color || '#2f8cff'} disabled={readOnly} onChange={(e) => set({ chart: Object.assign({}, chart, { color: e.target.value }) })} /></Field>
            </div>
          </Panel>
        </div></div>
      ) : null}
      {tab === 'groups' ? (
        <div className="pad scroll"><div className="narrow">
          <Panel title="Report groups" icon="layers">
            <p className="dim small">Detail rows are grouped by this field in the printed report: a header row per value, its rows, then a subtotal of the Σ columns.</p>
            <div className="form-grid">
              <Field label="Group by"><Select value={group.field || ''} disabled={readOnly} placeholder="(no grouping)" onValue={(v) => set({ group: Object.assign({}, group, { field: v }), source: v && !src.orderBy ? Object.assign({}, src, { orderBy: v }) : src })} options={available} /></Field>
              <Field label="Subtotals"><Toggle value={group.subtotals !== false} disabled={readOnly} onValue={(v) => set({ group: Object.assign({}, group, { subtotals: v }) })} /></Field>
            </div>
            {group.field && src.orderBy !== group.field ? <p className="dim small"><Icon name="alert" size={13} className="c-yellow" /> Sort by {group.field} (Sorting) to keep each group together.</p> : null}
          </Panel>
          <Panel title="Pivot table" icon="grid">
            <p className="dim small">A cross tab of the report rows: one row per value of Rows, one column per value of Columns, and the chosen value summed, counted, averaged or its minimum / maximum. It prints below the report (or instead of it) and is a sheet of its own in Excel.</p>
            <div className="form-grid">
              <Field label="Rows"><Select value={pivot.rows || ''} disabled={readOnly} placeholder="(no pivot)" onValue={(v) => setPivot({ rows: v })} options={available} /></Field>
              <Field label="Columns"><Select value={pivot.cols || ''} disabled={readOnly || !pivot.rows} placeholder="(one column)" onValue={(v) => setPivot({ cols: v })} options={available.filter((f) => f !== pivot.rows)} /></Field>
              <Field label="Value"><Select value={pivot.value || ''} disabled={readOnly || !pivot.rows} placeholder="(count rows)" onValue={(v) => setPivot({ value: v, fn: v ? pivot.fn || 'sum' : 'count' })} options={available} /></Field>
              <Field label="Function"><Select value={pivot.value ? pivot.fn || 'sum' : 'count'} disabled={readOnly || !pivot.rows || !pivot.value} onValue={(v) => setPivot({ fn: v })} options={PIVOT_FNS.map((f) => ({ value: f, label: ({ avg: 'average', min: 'minimum', max: 'maximum' } as Record<string, string>)[f] || f }))} /></Field>
              <Field label="Totals"><Toggle value={pivot.totals !== false} disabled={readOnly || !pivot.rows} onValue={(v) => setPivot({ totals: v })} /></Field>
              <Field label="Pivot only" hint="Print the pivot instead of the detail table"><Toggle value={!!pivot.only} disabled={readOnly || !pivot.rows} onValue={(v) => setPivot({ only: v })} /></Field>
            </div>
            {pivot.rows ? <div className="row gap"><Btn small icon="eye" onClick={() => setTab('preview')}>Preview</Btn><Btn small icon="trash" disabled={readOnly} onClick={() => set({ pivot: undefined })}>Remove Pivot</Btn></div> : null}
          </Panel>
        </div></div>
      ) : null}
      {tab === 'sort' ? (
        <div className="pad scroll"><div className="narrow">
          <Panel title="Sorting" icon="sort">
            <div className="form-grid">
              <Field label="Sort by"><Select value={src.orderBy || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setSrc({ orderBy: v })} options={available} /></Field>
              <Field label="Descending"><Toggle value={!!src.desc} disabled={readOnly} onValue={(v) => setSrc({ desc: v })} /></Field>
            </div>
          </Panel>
        </div></div>
      ) : null}
      {tab === 'preview' ? (
        <div className="report-preview">
          {params.length ? <div className="row gap toolbar-row">{params.map((p0) => <label key={p0.name} className="row gap small">{p0.label || p0.name}<input type={p0.type === 'date' ? 'date' : p0.type === 'number' ? 'number' : 'text'} value={paramVal(p0.name)} onChange={(e) => setPv(Object.assign({}, pv, { [p0.name]: e.target.value }))} /></label>)}<Btn small icon="play" onClick={query}>Apply</Btn></div> : null}
          {!src.table ? <Empty icon="report">Choose a business data table as the report's source. Tables come from applied data models.</Empty> : (
            <div className={'paper' + (content.landscape ? ' landscape' : '')}><iframe title="report" sandbox="" srcDoc={html(false)} /></div>
          )}
        </div>
      ) : null}
    </div>
  );
}
