import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowUp, Download, File, Folder, FolderPlus, Loader2, LockKeyhole, Trash2, Upload, X } from 'lucide-react'
import { PROJECT_FILE_UPLOAD_LIMIT, type ProjectFilesResponse, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'

export function ProjectFilesDialog({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const [directory, setDirectory] = useState('')
  const [listing, setListing] = useState<ProjectFilesResponse | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [folderName, setFolderName] = useState<string | null>(null)
  const [deletePath, setDeletePath] = useState<string | null>(null)
  const inLibrary = directory === 'library' || directory.startsWith('library/')
  const inAgents = directory === 'agent-workspace' || directory.startsWith('agent-workspace/')
  const [preview, setPreview] = useState<{ path: string; url?: string; text?: string; mime?: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const previewVersion = useRef(0)
  const blobUrl = useRef('')
  const clearPreview = () => {
    previewVersion.current++
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current)
    blobUrl.current = ''
    setPreview(null)
  }
  const navigate = (path: string) => {
    clearPreview(); setFolderName(null); setDeletePath(null); setDirectory(path)
  }
  useEffect(() => {
    let active = true
    setListing(null); setError('')
    void api.listProjectFiles(workspace.id, directory).then(result => { if (active) setListing(result) })
      .catch(error => { if (active) setError(error instanceof Error ? error.message : 'Could not load files') })
    return () => { active = false }
  }, [workspace.id, directory, refresh])
  useEffect(() => () => { previewVersion.current++; if (blobUrl.current) URL.revokeObjectURL(blobUrl.current) }, [])
  const openPreview = async (path: string) => {
    clearPreview(); setError(''); setPreview({ path })
    const version = previewVersion.current
    try {
      const response = await fetch(api.projectFileUrl(workspace.id, path, true))
      if (!response.ok) throw new Error((await response.json()).error ?? 'Could not preview file')
      const blob = await response.blob()
      const text = blob.type.startsWith('text/') ? await blob.text() : undefined
      if (version !== previewVersion.current) return
      if (text !== undefined) setPreview({ path, text })
      else { blobUrl.current = URL.createObjectURL(blob); setPreview({ path, url: blobUrl.current, mime: blob.type }) }
    } catch (error) {
      if (version === previewVersion.current) { setPreview(null); setError(error instanceof Error ? error.message : 'Could not preview file') }
    }
  }
  const upload = async (files: FileList | null) => {
    if (!files?.length || !inLibrary) return
    setBusy(true); setError('')
    try {
      for (const file of Array.from(files)) {
        if (file.size > PROJECT_FILE_UPLOAD_LIMIT) throw new Error(`${file.name}: maximum upload size is 25 MB`)
        await api.uploadProjectFile(workspace.id, [directory, file.name].filter(Boolean).join('/'), file)
      }
    } catch (error) { setError(error instanceof Error ? error.message : 'Upload failed') }
    finally { setBusy(false); setRefresh(value => value + 1); if (input.current) input.current.value = '' }
  }
  const createFolder = async () => {
    if (!folderName?.trim() || !inLibrary) return
    if (!/^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*$/.test(folderName.trim())) { setError('Use a folder name without slashes or a leading dot.'); return }
    setBusy(true); setError('')
    try { await api.createProjectFolder(workspace.id, `${directory}/${folderName.trim()}`); setFolderName(null); setRefresh(value => value + 1) }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not create folder') }
    finally { setBusy(false) }
  }
  const deleteFile = async () => {
    if (!deletePath || !inLibrary) return
    setBusy(true); setError('')
    try {
      await api.deleteProjectFile(workspace.id, deletePath)
      if (preview?.path === deletePath) clearPreview()
      setDeletePath(null); setRefresh(value => value + 1)
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not delete file') }
    finally { setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[520] bg-slate-900/35 backdrop-blur-xs" />
    <Dialog.Content className="fixed inset-4 z-[530] flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none md:inset-12" onKeyDown={event => event.stopPropagation()}>
      <div className="flex items-center justify-between gap-3">
        <Dialog.Title className="flex items-center gap-2 text-sm font-semibold"><Folder size={18} />Project files · {workspace.name}</Dialog.Title>
        <Dialog.Close aria-label="Close project files" disabled={busy} className="canvas-icon-button"><X size={18} /></Dialog.Close>
      </div>
      <Dialog.Description className="mt-2 text-xs text-slate-500">Your project library lives alongside a protected view of agent files. Preview and download files in either folder; add your own materials to Project library (up to 25 MB per file).</Dialog.Description>
      <div className="my-3 flex items-center gap-2 border-y border-slate-100 py-2">
        <button aria-label="Parent folder" disabled={!directory || busy} className="canvas-icon-button" onClick={() => navigate(directory.split('/').slice(0, -1).join('/'))}><ArrowUp size={17} /></button>
        <button disabled={busy} onClick={() => navigate('')} className="text-xs text-slate-500 hover:text-indigo-600">Project files</button>
        <span className="min-w-0 flex-1 truncate text-xs">{directory ? `/ ${directory.replace(/^agent-workspace/, 'Agent workspace').replace(/^library/, 'Project library')}` : '/'}</span>
        <input ref={input} type="file" multiple className="hidden" aria-label="Upload project files" onChange={event => void upload(event.target.files)} />
        {inLibrary && <><button disabled={busy} onClick={() => setFolderName('')} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium disabled:opacity-50"><FolderPlus size={15} />New folder</button>
        <button disabled={busy} onClick={() => input.current?.click()} className="flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">{busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}Upload files</button></>}
      </div>
      {inAgents && <p className="mb-3 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600"><LockKeyhole size={15} className="shrink-0" />Protected agent files · Preview and download only. This view groups existing project files without moving them. Edit context through Project settings. Hidden files and symbolic links are excluded.</p>}
      {inLibrary && <p className="mb-3 text-xs text-slate-500">Project library · Organize documents, references and other project materials. Existing files are never overwritten.</p>}
      {folderName !== null && <form className="mb-3 flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); void createFolder() }}>
        <input autoFocus aria-label="Folder name" placeholder="Folder name" value={folderName} disabled={busy} onChange={event => setFolderName(event.target.value)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs" />
        <button disabled={busy || !folderName.trim()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">Create folder</button>
        <button type="button" disabled={busy} onClick={() => setFolderName(null)} className="px-3 py-2 text-xs">Cancel</button>
      </form>}
      {deletePath && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-rose-50 p-3 text-xs text-rose-800"><span className="min-w-0 break-all">Delete {deletePath}? This cannot be undone. Folders must be empty.</span><button disabled={busy} onClick={() => void deleteFile()} className="rounded-lg bg-rose-700 px-3 py-2 text-white disabled:opacity-50">Delete permanently</button><button disabled={busy} onClick={() => setDeletePath(null)} className="px-3 py-2">Cancel</button></div>}
      {error && <p role="alert" className="mb-3 text-xs text-rose-700">{error}</p>}
      <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
        <div className="min-h-24 overflow-auto md:w-80 md:shrink-0">
          {!listing && !error && <Loader2 className="m-4 animate-spin text-slate-400" size={20} />}
          {listing?.entries.length === 0 && <p className="p-4 text-xs text-slate-500">{inLibrary ? 'Your library is ready. Upload files or create a folder to get started.' : 'This folder is empty.'}</p>}
          {listing?.entries.map(file => <div key={file.path} className={`flex items-center rounded-lg ${preview?.path === file.path ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
            <button disabled={busy} className="flex min-w-0 flex-1 items-center gap-2 p-2 text-left text-xs" onClick={() => { if (file.directory) navigate(file.path); else void openPreview(file.path) }}>
              {file.directory ? <Folder size={16} className="shrink-0 text-indigo-500" /> : <File size={16} className="shrink-0 text-slate-400" />}<span className="min-w-0"><span className="block truncate">{file.name}</span>{!directory && <span className="mt-1 block text-[11px] text-slate-500">{file.path === 'agent-workspace' ? 'Agent files · protected' : 'Your documents and references'}</span>}</span>
              {file.readOnly && file.directory && <LockKeyhole size={13} className="ml-auto shrink-0 text-slate-400" aria-hidden="true" />}
              {!file.directory && <span className="ml-auto shrink-0 text-[10px] text-slate-400">{Math.ceil(file.size / 1024)} KB</span>}
            </button>
            {!file.directory && <a className="canvas-icon-button" href={api.projectFileUrl(workspace.id, file.path)} download aria-label={`Download ${file.name}`}><Download size={15} /></a>}
            {inLibrary && !file.readOnly && <button disabled={busy} className="canvas-icon-button text-slate-400 hover:text-rose-600" aria-label={`Delete ${file.name}`} onClick={() => setDeletePath(file.path)}><Trash2 size={15} /></button>}
          </div>)}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
          {preview ? <><div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs"><span className="truncate">{preview.path}</span><a href={api.projectFileUrl(workspace.id, preview.path)} download className="canvas-icon-button" aria-label="Download previewed file"><Download size={16} /></a></div>
            {preview.text !== undefined ? <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 text-xs">{preview.text}</pre>
              : preview.url ? preview.mime === 'application/pdf' ? <iframe title="PDF preview" src={preview.url} className="min-h-0 w-full flex-1" /> : <img alt={preview.path} src={preview.url} className="min-h-0 flex-1 object-contain p-4" /> : <Loader2 className="m-auto animate-spin text-slate-400" size={20} />}</>
            : <div className="m-auto max-w-md p-6 text-center text-xs text-slate-500">{!directory ? <><Folder size={28} className="mx-auto mb-4 text-indigo-400" /><p className="text-sm font-medium text-slate-700">A place for your project knowledge</p><p className="mt-2 leading-relaxed">Open Project library to organize your materials, or Agent workspace to inspect agent context, sessions and scripts.</p></> : 'Select a file to preview text, code, images or PDF.'}</div>}
        </div>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
