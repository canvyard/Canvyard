import { useState } from 'react'
import { ArrowUp, Folder, FolderOpen, Loader2 } from 'lucide-react'
import type { LocalFolderResponse } from '@canvyard/shared'
import { api } from '../../api/rest'

export function ProjectFolderField({ value, onChange, disabled = false }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const [listing, setListing] = useState<LocalFolderResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const browse = async (directory?: string) => {
    setLoading(true)
    setError(null)
    try { const result = await api.browseFolder(directory); setListing(result); onChange(result.path) }
    catch (err) { setError(err instanceof Error ? err.message : 'Cannot open this folder') }
    finally { setLoading(false) }
  }
  return <div className="space-y-2">
    <label className="block text-xs font-medium text-slate-700" htmlFor="project-folder-path">Project folder</label>
    <div className="flex gap-2">
      <input id="project-folder-path" data-testid="project-folder-path" disabled={disabled || loading} value={value}
        onChange={event => { onChange(event.target.value); setListing(null); setError(null) }}
        placeholder="/absolute/path/to/your/project" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-800 outline-none focus:border-indigo-500" />
      <button type="button" data-testid="browse-project-folder" disabled={disabled || loading} onClick={() => void browse(value.trim() || undefined)} className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 disabled:opacity-50">{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}Browse</button>
    </div>
    <p className="text-[11px] leading-relaxed text-slate-500">Agents work directly in this folder. Existing AGENTS.md, CLAUDE.md, .claude/CLAUDE.md, and CONTEXT.md are read on every turn. Leave blank to use the managed project folder.</p>
    {listing && <div data-testid="local-folder-browser" className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      <div className="flex items-center gap-2 border-b border-slate-200 p-2">
        <button type="button" aria-label="Parent folder" disabled={!listing.parent || loading} onClick={() => { if (listing.parent) void browse(listing.parent) }} className="cursor-pointer rounded p-1 text-slate-600 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
        <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-slate-600">{listing.path}</span>
      </div>
      <div className="max-h-44 overflow-y-auto p-1">
        {listing.folders.length === 0 && <p className="p-3 text-xs text-slate-400">No subfolders. You can use this folder.</p>}
        {listing.folders.map(folder => <button key={folder.path} type="button" disabled={disabled || loading} onClick={() => void browse(folder.path)} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-indigo-50"><Folder className="h-3.5 w-3.5 shrink-0 text-indigo-500" /><span className="truncate">{folder.name}</span></button>)}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-200 p-2">
        <span className="min-w-0 text-[10px] text-slate-500">{listing.contextFiles.length ? `Context: ${listing.contextFiles.join(', ')}` : 'No standard context files found.'}</span>
        <button type="button" disabled={disabled || loading} onClick={() => setListing(null)} className="shrink-0 cursor-pointer rounded-md bg-indigo-600 px-2 py-1.5 text-xs text-white">Use this folder</button>
      </div>
    </div>}
    {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
  </div>
}
