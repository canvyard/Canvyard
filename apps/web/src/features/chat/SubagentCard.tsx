import { Bot, CheckCircle2, MessageSquare, Network } from 'lucide-react'
import { stopEventPropagation, useEditor, useValue } from '../../canvas/engine/index.ts'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import { boxExecutionAtom, boxPreviewAtom, openChatForBox, subagentsAtom, triggerSettleFromShape } from '../../state/appState'
import { AgentActivityBadge } from './AgentActivityBadge'
import { AgentCardCollapseButton } from './AgentCardCollapseButton'
import { AgentCardContextIndicator } from './AgentCardContextIndicator'
import { getBoxPalette } from '../../lib/palette'

export function SubagentCard({ shape }: { shape: AgentCardShape }) {
  const editor = useEditor()
  const locked = useValue('subagent editing locked', () => editor.getIsReadonly(), [editor])
  const usage = useValue('child context usage', () => boxExecutionAtom.get()[shape.id]?.contextUsage, [shape.id])
  const task = useValue('child task', () => subagentsAtom.get().find(task => task.childBoxId === shape.id), [shape.id])
  const preview = useValue('child preview', () => boxPreviewAtom.get()[shape.id] ?? task?.preview ?? shape.props.lastPreview, [shape.id, task?.preview, shape.props.lastPreview])
  const parent = useValue('child parent', () => {
    const id = shape.meta['subagentParentBoxId']
    const candidate = typeof id === 'string' ? editor.getShape(id as AgentCardShape['id']) : undefined
    return candidate?.type === 'agent-box' ? candidate as AgentCardShape : undefined
  }, [editor, shape.meta])
  const status = task?.status === 'unknown' ? 'unknown' : shape.props.status === 'working' ? 'running' : shape.props.status === 'needs_attention' ? 'needs_attention' : task?.status ?? 'loading'
  const palette = getBoxPalette(shape.props.color)
  return <div data-testid="subagent-box-card" data-status={status} className="pointer-events-auto flex h-full w-full select-none flex-col overflow-hidden rounded-xl border-2 bg-clip-padding shadow-sm hover:shadow-md" style={{ backgroundColor: palette.cardBg, borderColor: palette.border }}>
    <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2" style={{ backgroundColor: palette.headerBg, color: palette.headerText, borderColor: palette.border }}>
      <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"><Network className="h-3 w-3" />{shape.meta['nativeSubagent'] ? 'Native sub-agent' : 'Sub-agent'}</span>
      <AgentActivityBadge boxId={shape.id} status={status} fallbackActivity={task?.activity} testId="subagent-activity" />
      <AgentCardCollapseButton shape={shape} />
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-1 px-3 py-2"><p className="flex items-center gap-1.5 truncate text-xs font-semibold text-slate-800"><Bot className="h-3.5 w-3.5 shrink-0" />{shape.props.title}</p><p className={`line-clamp-2 text-[11px] leading-relaxed ${task?.error ? 'text-rose-700' : 'text-slate-500'}`}>{task?.error || (status === 'unknown' ? 'The CLI stopped reporting this task. Its final status is unavailable.' : preview || task?.task || shape.props.requirements)}</p><AgentCardContextIndicator usage={usage} /><button type="button" disabled={!parent} onPointerDown={stopEventPropagation} onClick={event => { event.stopPropagation(); if (parent) openChatForBox(parent.id) }} onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }} className="mt-auto cursor-pointer truncate text-left text-[10px] text-indigo-600 disabled:cursor-default disabled:text-slate-400">{parent ? `From ${String(parent.props['title'] ?? 'parent agent')}` : 'Parent no longer on canvas'}</button></div>
    <div className="flex shrink-0 items-center justify-end gap-1 border-t border-slate-200/60 px-2 py-1.5">
      <button type="button" aria-label={`Open chat with ${shape.props.title}`} onPointerDown={stopEventPropagation} onClick={event => { event.stopPropagation(); openChatForBox(shape.id) }} onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }} className="flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600 hover:bg-indigo-50"><MessageSquare className="h-3 w-3" />Chat</button>
      <button type="button" aria-label={`Settle ${shape.props.title}`} disabled={locked || Boolean(shape.meta['nativeSubagent']) && (status === 'running' || status === 'queued' || status === 'loading')} onPointerDown={stopEventPropagation} onClick={event => { event.stopPropagation(); triggerSettleFromShape({ boxId: shape.id, sessionId: shape.props.sessionId, title: shape.props.title, color: shape.props.color }) }} onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }} className="flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600 hover:bg-emerald-50 disabled:cursor-default disabled:opacity-40"><CheckCircle2 className="h-3 w-3" />Settle</button>
    </div>
  </div>
}
