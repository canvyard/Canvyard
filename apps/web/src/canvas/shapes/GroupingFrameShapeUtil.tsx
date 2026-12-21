import { stopEventPropagation, useEditor, useValue, type TLFrameShape } from '../engine/index.ts'
import { FileText, Plus, SlidersHorizontal } from 'lucide-react'
import { paneContextSlug } from '@canvyard/shared'
import { activeWorkspaceAtom, openPaneContextIdAtom, paneContextsAtom, triggerSpawnAgentCard } from '../../state/appState'

export function ContextPaneNode({ shape }: { shape: TLFrameShape }) {
  const editor = useEditor()
  const locked = useValue('pane editing locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  const slug = paneContextSlug(shape.id, shape.meta['subcontextSlug'])
  const context = useValue('pane context', () => paneContextsAtom.get()[slug], [slug])
  const projectLinked = useValue('pane project context', () => Boolean(activeWorkspaceAtom.get()?.projectDir), [])
  const count = useValue('pane agents', () => editor.getCurrentPageShapes().filter(s => s.type === 'agent-box' && editor.hasAncestor(s, shape.id)).length, [editor, shape.id])
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <div data-testid="subcontext-pane" data-pane-id={shape.id}
        onDoubleClick={e => { stopEventPropagation(e); if (!locked) { editor.complete(); openPaneContextIdAtom.set(shape.id) } }}
        className="pointer-events-auto h-full w-full rounded-xl border border-indigo-200 bg-indigo-50/40 shadow-xs">
        <div className="canvas-pane-drag-handle flex h-[72px] items-center justify-between gap-3 rounded-t-xl border-b border-indigo-200/80 bg-white/95 px-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><FileText className="h-4 w-4 shrink-0 text-indigo-600" /><span className="truncate">{shape.props.name || 'Sub-context'}</span></div>
            <div className="mt-1 truncate text-[11px] text-slate-500">{count} {count === 1 ? 'agent' : 'agents'} · {context?.hasContent ? 'Skills & rules active' : 'Add skills & rules'}</div>
          </div>
          <div className="flex shrink-0 items-center gap-1" onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation}>
            <button type="button" disabled={locked} title="Add Agent card to this pane" aria-label="Add Agent card to this pane" onClick={e => { stopEventPropagation(e); triggerSpawnAgentCard(shape.id) }} className="cursor-pointer rounded-lg p-2 text-indigo-600 hover:bg-indigo-50 disabled:cursor-default disabled:opacity-40"><Plus className="h-4 w-4" /></button>
            <button type="button" disabled={locked} data-testid="pane-context-button" title="Edit pane skills and rules" aria-label="Edit pane skills and rules" onClick={e => { stopEventPropagation(e); openPaneContextIdAtom.set(shape.id) }} className="cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 p-2 text-indigo-700 hover:bg-indigo-100 disabled:cursor-default disabled:opacity-40"><SlidersHorizontal className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="pointer-events-none absolute right-3 bottom-2 left-3 truncate font-mono text-[10px] text-indigo-400">{projectLinked ? 'Project Markdown' : 'CONTEXT.md'} + subcontexts/{slug}.md</div>
      </div>
    </div>
  )
}

