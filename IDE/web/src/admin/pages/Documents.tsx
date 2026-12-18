// Documents (SRS DOC-001): folders, upload, versions, details, search, the trash; files are kept in BizDB by Eagle Engine.
import React, { useMemo, useRef, useState } from 'react';
import { bridge, del, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession, useTopic } from '../store';
import { Btn, Empty, ErrorBox, fmtBytes, fmtTime, FormDialog, PageHead, Panel, useAction, useLoad } from '@shared/ui';

interface Folder { id: number; parentId: number | null; name: string; documents: number; roles?: string[]; limitedBy?: string[] }
interface Preview { kind: 'image' | 'text' | 'none'; mime: string; data?: string; text?: string; more?: boolean }
interface Doc { id: number; name: string; title: string; mime: string; size: number; version: number; tags: string[]; description: string; folderId: number | null; record: { table: string; key: string } | null; aiApproved?: boolean; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string; deletedAt: string | null }
interface DocFull extends Doc { versions: { version: number; name: string; size: number; comment: string; createdBy: string; createdAt: string }[] }

const MAX = 25 * 1024 * 1024;
const readFile = (f: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => { const s = String(r.result || ''); resolve(s.slice(s.indexOf(',') + 1)); }; r.onerror = () => reject(new Error('The file cannot be read')); r.readAsDataURL(f); });
const iconOf = (mime: string) => (/^image\//.test(mime) ? 'image' : /pdf/.test(mime) ? 'report' : /sheet|excel|csv/.test(mime) ? 'table' : /^text\//.test(mime) ? 'file' : 'file');

export default function Documents() {
  const s = useSession();
  const canEdit = s.can('documents.manage');
  const { run, busy } = useAction();
  const [folder, setFolder] = useState<number | 'root' | 'all' | 'trash'>('all');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const verRef = useRef<HTMLInputElement>(null);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const folders = useLoad(() => get<{ items: Folder[] }>('/doc-folders').then((r) => r.items), []);
  const docs = useLoad(() => {
    const p = new URLSearchParams();
    if (search) p.set('q', search);
    else if (folder === 'trash') p.set('trash', '1');
    else if (folder !== 'all') p.set('folder', String(folder));
    p.set('limit', '200');
    return get<{ items: Doc[]; total: number }>('/documents?' + p.toString());
  }, [folder, search]);
  const doc = useLoad(() => (sel ? get<DocFull>('/documents/' + sel) : Promise.resolve(null)), [sel]);
  const pv = useLoad(() => (sel ? get<Preview>('/documents/' + sel + '/preview').catch(() => null) : Promise.resolve(null)), [sel]);
  const roleList = useLoad(() => get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items).catch(() => [] as { code: string; name: string }[]), []);
  // Documents added or changed elsewhere (another user, a scheduled report) show up here at once.
  useTopic('audit', (a) => { if (a && /^document\./.test(String(a.action || ''))) { folders.reload(); docs.reload(); } }, []);
  const reloadAll = async () => { await Promise.all([docs.reload(), folders.reload(), doc.reload()]); };

  // The folder tree, indented.
  const tree = useMemo(() => {
    const all = folders.data || [];
    const out: { f: Folder; depth: number }[] = [];
    const walk = (parent: number | null, depth: number) => all.filter((f) => f.parentId === parent).forEach((f) => { out.push({ f, depth }); walk(f.id, depth + 1); });
    walk(null, 0);
    return out;
  }, [folders.data]);
  const folderId = typeof folder === 'number' ? folder : null;

  const upload = async (files: FileList | null) => {
    if (!files || !files.length) return;
    for (const f of Array.from(files)) {
      if (f.size > MAX) { s.toast(f.name + ': larger than 25 MB', 'error'); continue; }
      const d = await run('Upload ' + f.name, async () => post<Doc>('/documents', { name: f.name, mime: f.type, data: await readFile(f), folderId }), f.name + ' uploaded');
      if (d) setSel(d.id);
    }
    if (fileRef.current) fileRef.current.value = '';
    await reloadAll();
  };
  const newVersion = async (files: FileList | null) => {
    const f = files && files[0];
    if (!f || !sel) return;
    if (f.size > MAX) { s.toast(f.name + ': larger than 25 MB', 'error'); return; }
    const id = sel;
    if (verRef.current) verRef.current.value = '';
    setDlg(<FormDialog title={'New version: ' + f.name} icon="upload" fields={[{ key: 'comment', label: 'What changed in this version? (optional)', wide: true }]} submitLabel="Save version" onClose={() => setDlg(null)}
      onSubmit={async (v) => { await post('/documents/' + id + '/versions', { name: f.name, mime: f.type, data: await readFile(f), comment: v.comment || '' }); s.toast('New version saved', 'success'); setDlg(null); await reloadAll(); }} />);
  };
  const newFolder = () => setDlg(<FormDialog title={folderId ? 'Name of the new folder inside this one' : 'Name of the new folder'} icon="folder" fields={[{ key: 'name', label: 'Name', required: true }]} submitLabel="Create folder" onClose={() => setDlg(null)}
    onSubmit={async (v) => { const f = await post<Folder>('/doc-folders', { name: v.name, parentId: folderId }); s.toast('Folder ' + f.name + ' created', 'success'); setDlg(null); await folders.reload(); setFolder(f.id); }} />);
  const folderAccess = (f: Folder) => setDlg(<FormDialog title={'Who may use ' + f.name} icon="lock" onClose={() => setDlg(null)} submitLabel="Save"
    intro={<div className="note-box" style={{ marginBottom: 12 }}>Only users with one of these roles see the folder, its subfolders and their documents (system administrators always). None chosen: everyone who may see documents.</div>}
    fields={[{ key: 'roles', label: 'Roles', type: 'multi', options: (roleList.data || []).map((r) => ({ value: r.code, label: r.name })) }]} initial={{ roles: f.roles || [] }}
    onSubmit={async (v) => { await put('/doc-folders/' + f.id + '/access', { roles: v.roles || [] }); s.toast('Folder access saved', 'success'); folders.reload(); docs.reload(); }} />);
  const reindex = () => run('Reindex', async () => { const r = await post<{ checked: number; indexed: number }>('/documents/reindex'); s.toast(r.indexed + ' of ' + r.checked + ' documents indexed', 'success'); docs.reload(); });
  const renameFolder = (f: Folder) => setDlg(<FormDialog title="New name of the folder" icon="edit" fields={[{ key: 'name', label: 'Name', required: true }]} initial={{ name: f.name }} submitLabel="Rename" onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/doc-folders/' + f.id, { name: v.name }); s.toast('Folder renamed', 'success'); setDlg(null); await folders.reload(); }} />);
  const removeFolder = async (f: Folder) => {
    if (!window.confirm('Delete the empty folder ' + f.name + '?')) return;
    const ok = await run('Delete folder', () => del('/doc-folders/' + f.id), 'Folder deleted');
    if (ok) { setFolder('all'); await folders.reload(); }
  };
  const download = (d: { id: number; name: string }, version?: number) => run('Download', () => bridge.download({ path: '/api/documents/' + d.id + '/content' + (version ? '?version=' + version : ''), defaultName: d.name }));
  const saveDetails = (d: DocFull, patch: Partial<Doc> & { tags?: any }) => run('Save', () => put('/documents/' + d.id, patch), 'Saved').then(reloadAll);

  const list = docs.data ? docs.data.items : [];
  const d = doc.data;
  return (
    <div className="page docs-page">
      <PageHead icon="folder" title="Documents" subtitle="Files in folders, with versions and details; kept in BizDB, so every backup holds them">
        <span className="docs-search"><Icon name="search" size={14} /><input placeholder="Search names, tags and text…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') setSearch(q.trim()); }} />{search ? <button className="x" title="Clear the search" onClick={() => { setQ(''); setSearch(''); }}>×</button> : null}</span>
        <Btn icon="refresh" title="Refresh" onClick={() => { folders.reload(); docs.reload(); if (sel) doc.reload(); }} />
        {canEdit ? <Btn icon="search" title="Read the text of documents again (Word, Excel, PowerPoint, PDF) for search" busy={busy === 'Reindex'} onClick={reindex}>Reindex</Btn> : null}
        {canEdit ? <><input ref={fileRef} type="file" multiple hidden onChange={(e) => upload(e.target.files)} /><Btn kind="primary" icon="upload" busy={!!busy && /^Upload/.test(busy)} disabled={folder === 'trash'} onClick={() => fileRef.current && fileRef.current.click()}>Upload</Btn></> : null}
      </PageHead>
      <div className="docs-body">
        <Panel title="Folders" icon="folder" className="docs-folders" actions={canEdit ? <Btn small icon="plus" onClick={newFolder}>Folder</Btn> : null}>
          <button className={'docs-folder' + (folder === 'all' && !search ? ' on' : '')} onClick={() => { setSearch(''); setQ(''); setFolder('all'); }}><Icon name="layers" size={14} />All documents</button>
          <button className={'docs-folder' + (folder === 'root' && !search ? ' on' : '')} onClick={() => { setSearch(''); setFolder('root'); }}><Icon name="folder" size={14} />Not in a folder</button>
          {tree.map(({ f, depth }) => (
            <div key={f.id} className={'docs-folder' + (folder === f.id && !search ? ' on' : '')} style={{ paddingLeft: 8 + depth * 14 }}>
              <button className="grow" onClick={() => { setSearch(''); setFolder(f.id); }}><Icon name="folder" size={14} />{f.name}{f.limitedBy && f.limitedBy.length ? <span title={'Only for ' + f.limitedBy.join(', ')}><Icon name="lock" size={11} /></span> : null}<small className="dim"> {f.documents}</small></button>
              {canEdit && folder === f.id ? <><button className="x" title="Who may use this folder" onClick={() => folderAccess(f)}><Icon name="lock" size={12} /></button><button className="x" title="Rename" onClick={() => renameFolder(f)}><Icon name="edit" size={12} /></button><button className="x" title="Delete the empty folder" onClick={() => removeFolder(f)}><Icon name="trash" size={12} /></button></> : null}
            </div>
          ))}
          <button className={'docs-folder trash' + (folder === 'trash' && !search ? ' on' : '')} onClick={() => { setSearch(''); setFolder('trash'); }}><Icon name="trash" size={14} />Trash</button>
        </Panel>
        <Panel title={search ? 'Found: ' + search : folder === 'trash' ? 'Trash' : 'Documents'} icon="file" className="docs-list">
          {docs.error ? <ErrorBox error={docs.error} /> : !list.length ? <Empty icon="file">{search ? 'Nothing found.' : folder === 'trash' ? 'The trash is empty.' : 'No documents here yet.'}</Empty> : (
            <table className="grid-table hover">
              <thead><tr><th>Name</th><th>Version</th><th>Size</th><th>Changed</th><th>By</th></tr></thead>
              <tbody>{list.map((x) => (
                <tr key={x.id} className={'clickable' + (x.id === sel ? ' selected' : '')} onClick={() => setSel(x.id)} onDoubleClick={() => download(x)}>
                  <td><Icon name={iconOf(x.mime)} size={14} /> {x.title || x.name}{x.title ? <small className="dim"> {x.name}</small> : null}{x.record ? <small className="dim"> · {x.record.table} {x.record.key}</small> : null}</td>
                  <td>v{x.version}</td><td>{fmtBytes(x.size)}</td><td>{fmtTime(x.updatedAt)}</td><td>{x.updatedBy}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Panel>
        <Panel title="Details" icon="info" className="docs-detail">
          {!d ? <Empty icon="info">Choose a document.</Empty> : (
            <div className="docs-info">
              <div className="docs-name"><Icon name={iconOf(d.mime)} size={18} /><b>{d.title || d.name}</b></div>
              <div className="info-rows">
                <span>File</span><span className="mono">{d.name}</span>
                <span>Type</span><span>{d.mime}</span>
                <span>Size</span><span>{fmtBytes(d.size)}</span>
                <span>Version</span><span>v{d.version}</span>
                {d.record ? <><span>Attached to</span><span>{d.record.table} · {d.record.key}</span></> : null}
                <span>Uploaded</span><span>{fmtTime(d.createdAt)} · {d.createdBy}</span>
              </div>
              {pv.data && pv.data.kind === 'image' ? <img className="docs-preview-img" src={'data:' + pv.data.mime + ';base64,' + pv.data.data} alt={d.name} /> : null}
              {pv.data && pv.data.kind === 'text' ? <pre className="docs-preview-text">{pv.data.text}{pv.data.more ? '\n…' : ''}</pre> : null}
              <div className="row gap wrap">
                <Btn small icon="download" onClick={() => download(d)}>Download</Btn>
                {canEdit && !d.deletedAt ? <><input ref={verRef} type="file" hidden onChange={(e) => newVersion(e.target.files)} /><Btn small icon="upload" onClick={() => verRef.current && verRef.current.click()}>New version</Btn></> : null}
                {canEdit && !d.deletedAt ? <Btn small icon="ai" active={!!d.aiApproved} title="The AI knowledge base indexes the text of documents used for AI answers; each user still sees only documents they may open"
                  onClick={() => run('AI answers', () => put('/documents/' + d.id, { aiApproved: !d.aiApproved }), d.aiApproved ? d.name + ' is no longer used for AI answers' : d.name + ' is used for AI answers').then(reloadAll)}>{d.aiApproved ? 'Used for AI answers' : 'Use for AI answers'}</Btn> : null}
                {canEdit && !d.deletedAt ? <Btn small icon="trash" onClick={() => run('Move to the trash', () => post('/documents/' + d.id + '/trash'), d.name + ' moved to the trash').then(() => { setSel(null); reloadAll(); })}>Trash</Btn> : null}
                {canEdit && d.deletedAt ? <Btn small icon="undo" onClick={() => run('Restore', () => post('/documents/' + d.id + '/restore'), d.name + ' restored').then(reloadAll)}>Restore</Btn> : null}
                {canEdit && d.deletedAt ? <Btn small kind="danger" icon="x" onClick={() => { if (window.confirm('Delete ' + d.name + ' and all its versions for good?')) run('Delete', () => del('/documents/' + d.id), d.name + ' deleted').then(() => { setSel(null); reloadAll(); }); }}>Delete for good</Btn> : null}
              </div>
              {canEdit && !d.deletedAt ? <DetailsForm key={d.id + ':' + d.version + ':' + d.updatedAt} d={d} folders={tree} onSave={(p) => saveDetails(d, p)} /> : (
                <div className="info-rows"><span>Title</span><span>{d.title || '-'}</span><span>Tags</span><span>{d.tags.join(', ') || '-'}</span><span>Description</span><span>{d.description || '-'}</span></div>
              )}
              <h4>Versions</h4>
              <table className="grid-table docs-versions">
                <tbody>{d.versions.map((v) => (
                  <tr key={v.version}><td>v{v.version}</td><td>{fmtTime(v.createdAt)}<div className="dim small">{v.createdBy}{v.comment ? ' · ' + v.comment : ''}</div></td><td>{fmtBytes(v.size)}</td>
                    <td><button className="x" title="Download this version" onClick={() => download({ id: d.id, name: v.name }, v.version)}><Icon name="download" size={13} /></button></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
      {dlg}
    </div>
  );
}

function DetailsForm({ d, folders, onSave }: { d: DocFull; folders: { f: Folder; depth: number }[]; onSave(p: any): void }) {
  const [v, setV] = useState({ title: d.title, tags: d.tags.join(', '), description: d.description, folderId: d.folderId === null ? '' : String(d.folderId) });
  const changed = v.title !== d.title || v.tags !== d.tags.join(', ') || v.description !== d.description || v.folderId !== (d.folderId === null ? '' : String(d.folderId));
  return (
    <div className="docs-form">
      <label>Title<input name="doc-title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></label>
      <label>Tags<input name="doc-tags" value={v.tags} placeholder="e.g. sop, welding" onChange={(e) => setV({ ...v, tags: e.target.value })} /></label>
      <label>Folder<select value={v.folderId} onChange={(e) => setV({ ...v, folderId: e.target.value })}><option value="">(not in a folder)</option>{folders.map(({ f, depth }) => <option key={f.id} value={String(f.id)}>{'  '.repeat(depth) + f.name}</option>)}</select></label>
      <label>Description<textarea rows={3} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
      <Btn small kind="primary" icon="save" disabled={!changed} onClick={() => onSave({ title: v.title, tags: v.tags, description: v.description, folderId: v.folderId === '' ? null : Number(v.folderId) })}>Save details</Btn>
    </div>
  );
}
