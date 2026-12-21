import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { FileText, FolderOpen, Layers, X } from 'lucide-react'
import { useValue, type Editor, type TLFrameShape, type TLShapeId } from '../../canvas/engine/index.ts'
import { paneContextSlug, type EffectiveContext, type ListSubcontextsResponse, type MarkdownContextFile, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'
import { inspectContextBoxIdAtom, openPaneContextIdAtom, paneContextsAtom } from '../../state/appState'
import { AgentContextInspectorDialog } from './AgentContextInspectorDialog'

export function PaneContextDialog({ workspace, editor, flush }: { workspace: Workspace; editor: Editor | null; flush: () => Promise<void> }) {
  const boxId=useValue('inspecting agent context target',()=>inspectContextBoxIdAtom.get(),[])
  return boxId?<AgentContextInspectorDialog key={`${workspace.id}:${boxId}`} workspaceId={workspace.id} boxId={boxId} flush={flush}/>:<PaneContextEditor workspace={workspace} editor={editor} flush={flush}/>
}

function PaneContextEditor({ workspace, editor, flush }: { workspace: Workspace; editor: Editor | null; flush: () => Promise<void> }) {
  const paneId = useValue('editing pane context', () => openPaneContextIdAtom.get(), [])
  const boxId = useValue('inspecting agent context', () => inspectContextBoxIdAtom.get(), [])
  const pane = useValue('editing pane', () => {
    const shape = paneId ? editor?.getShape(paneId as TLShapeId) : null
    return shape?.type === 'frame' ? shape as TLFrameShape : null
  }, [editor, paneId])
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [workspaceContent, setWorkspaceContent] = useState('')
  const [projectSources, setProjectSources] = useState<MarkdownContextFile[]>([])
  const [tree, setTree] = useState<ListSubcontextsResponse | null>(null)
  const [effective, setEffective] = useState<EffectiveContext | null>(null)
  const [selectedFile, setSelectedFile] = useState<'workspace' | 'pane' | 'agent' | 'combined'>('pane')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const slug = pane ? paneContextSlug(pane.id, pane.meta['subcontextSlug']) : null
  const open = Boolean(pane || boxId)

  useEffect(() => {
    if (!paneId && !boxId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setSaved(false)
    setEffective(null)
    setName(pane?.props.name ?? '')
    setSelectedFile(boxId ? 'combined' : 'pane')
    async function load() {
      try {
        // Context must describe the persisted attachment, including the latest drag.
        await flush()
        const [files, root, scoped, resolved] = await Promise.all([
          api.listSubcontexts(workspace.id),
          api.getContext(workspace.id),
          slug ? api.getSubcontext(workspace.id, slug, pane?.props.name ?? 'Sub-context') : null,
          boxId ? api.getEffectiveContext(workspace.id, boxId) : null,
        ])
        if (cancelled) return
        setTree(files)
        setProjectSources(root.projectSources ?? [])
        setWorkspaceContent(root.projectSources ? root.projectSources.map(file => `<!-- Project context: ${file.name} (${file.path}) -->\n${file.content.trimEnd()}`).join('\n\n---\n\n') : root.content)
        setContent(scoped?.subcontext.content ?? resolved?.subcontext ?? '')
        setEffective(resolved)
        if (scoped) paneContextsAtom.update(previous => ({ ...previous, [scoped.subcontext.slug]: scoped.subcontext }))
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load context')
      } finally { if (!cancelled) setLoading(false) }
    }
    void load()
    return () => { cancelled = true }
    // Load once per target; canvas label edits must not reset a Markdown draft.
  }, [workspace.id, workspace.projectDir, paneId, boxId, slug, flush])

  const close = () => { openPaneContextIdAtom.set(null); inspectContextBoxIdAtom.set(null) }
  const save = async () => {
    if (!pane || !slug || !editor) return
    setSaving(true)
    setError(null)
    try {
      const { subcontext } = await api.putSubcontext(workspace.id, slug, content)
      paneContextsAtom.update(previous => ({ ...previous, [slug]: subcontext }))
      editor.updateShape<TLFrameShape>({ id: pane.id, type: 'frame', props: { name: name.trim() || 'Sub-context' } })
      await flush()
      setTree(await api.listSubcontexts(workspace.id))
      setSaved(true)
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to save sub-context') }
    finally { setSaving(false) }
  }
  const subPath = effective?.subcontextPath ?? (slug ? `subcontexts/${slug}.md` : null)
  const shownContent = selectedFile === 'workspace' ? workspaceContent : selectedFile === 'agent'
    ? effective?.agentRequirements || 'No SOUL.md content added yet.'
    : selectedFile === 'combined'
      ? effective?.combinedMarkdown ?? `${workspaceContent.trimEnd()}\n\n---\n\n${content}` : content

  return (
    <Dialog.Root open={open} onOpenChange={value => { if (!value && !saving) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content data-testid="pane-context-dialog" className="fixed top-1/2 left-1/2 z-[510] flex max-h-[90vh] w-[calc(100vw-1rem)] max-w-4xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none">
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Layers className="h-4 w-4 text-indigo-600" />{boxId ? 'Agent context' : 'Pane sub-context'}</Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-slate-500">{boxId ? 'Project context, pane skills and rules, then this agent’s SOUL.md.' : 'Project context comes first. The attached pane adds its skills and rules.'}</Dialog.Description>
            </div>
            <Dialog.Close disabled={saving} aria-label="Close context" className="cursor-pointer rounded-lg p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <aside className="max-h-44 shrink-0 overflow-auto border-b border-slate-200 bg-slate-50 p-4 md:max-h-none md:w-60 md:border-r md:border-b-0">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-700"><FolderOpen className="h-4 w-4" />{workspace.name}</div>
              <p className="mb-3 break-all font-mono text-[10px] text-slate-400">{tree?.workspaceDir}</p>
              <button onClick={() => setSelectedFile('workspace')} className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs ${selectedFile === 'workspace' ? 'bg-indigo-100 text-indigo-800' : 'text-slate-600 hover:bg-slate-100'}`}><FileText className="h-3 w-3" />{workspace.projectDir ? 'Project Markdown' : 'CONTEXT.md'} <span className="ml-auto text-[10px]">all agents</span></button>
              {projectSources.map(file => <p key={file.name} title={file.path} className="my-1 break-all pl-4 font-mono text-[10px] text-slate-500">{file.name}</p>)}
              <div title={tree?.subcontextsDir} className="mt-2 px-2 font-mono text-[11px] text-slate-500">Canvas subcontexts/</div>
              {tree?.subcontexts.map(file => {
                const active = file.slug === (effective?.subcontextSlug ?? slug)
                return <button key={file.slug} disabled={!active} onClick={() => setSelectedFile('pane')} title={file.path} className={`mt-1 flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 pl-4 text-left font-mono text-[10px] ${active ? 'cursor-pointer bg-indigo-50 text-indigo-700' : 'text-slate-400'}`}><FileText className="h-3 w-3 shrink-0" /><span className="truncate">{file.slug}.md</span>{active && <span className="ml-auto shrink-0 font-sans">attached</span>}</button>
              })}
              {boxId && <button type="button" data-testid="agent-requirements-source" onClick={() => setSelectedFile('agent')} className={`mt-3 w-full cursor-pointer rounded-lg border px-2 py-2 text-left text-xs ${selectedFile === 'agent' ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-600'}`}><span className="block truncate font-medium">{effective?.agentName ?? 'Agent card'}</span><span className="mt-0.5 block text-[10px]">SOUL.md</span></button>}
              {(boxId || pane) && <button onClick={() => setSelectedFile('combined')} className={`mt-4 w-full cursor-pointer rounded-lg border px-2 py-2 text-left text-xs font-medium ${selectedFile === 'combined' ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-600'}`}>View combined agent context</button>}
            </aside>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
              {pane && <label className="text-xs font-medium text-slate-600">Pane name<input aria-label="Pane name" maxLength={120} value={name} onChange={e => { setName(e.target.value); setSaved(false) }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500" /></label>}
              <div className="break-all font-mono text-[11px] text-slate-500">{selectedFile === 'workspace' ? workspace.projectDir || tree?.contextPath : selectedFile === 'pane' ? subPath : selectedFile === 'agent' ? effective?.agentSoulPath ?? `${effective?.agentName ?? 'Agent card'} → SOUL.md` : `${workspace.projectDir ? 'Project Markdown' : 'CONTEXT.md'} → ${subPath ?? 'no pane'}${effective?.agentRequirements.trim() ? ' → SOUL.md' : ''}`}</div>
              {loading ? <p className="py-16 text-center text-xs text-slate-400">Loading context…</p> : <textarea data-testid="pane-context-markdown" aria-label={selectedFile === 'pane' && pane ? 'Pane skills and rules' : 'Inherited context Markdown'} spellCheck={false} readOnly={selectedFile !== 'pane' || !pane} value={shownContent} onChange={e => { setContent(e.target.value); setSaved(false) }} className="min-h-48 w-full flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 outline-none focus:border-indigo-500 md:min-h-80" />}
              <p className="text-[11px] text-slate-500">{boxId ? (effective?.frameName ? `Attached pane: ${effective.frameName}. This agent’s SOUL.md instructions are added to its inherited context on the next message.` : 'No pane attached. Project context and this agent’s SOUL.md instructions apply on the next message.') : 'Write skills, references, and rules as Markdown. Every Agent card in this pane inherits this file; renaming the pane keeps its file.'}</p>
              {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
            </div>
          </div>
          <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-3">
            {saved && <span role="status" className="text-xs text-emerald-700">Sub-context saved</span>}
            <Dialog.Close disabled={saving} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600">Close</Dialog.Close>
            {pane && <button data-testid="save-pane-context" disabled={loading || saving} onClick={() => void save()} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save skills & rules'}</button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
