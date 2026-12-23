import { stopEventPropagation, useEditor, useValue } from '../engine/index.ts'
import type { TLShape } from '../engine/index.ts'
import { Bot, CheckCircle2, FileText, Loader2, MessageSquare, MessagesSquare, Pencil } from 'lucide-react'
import { AgentExecutionPicker } from '../../features/chat/AgentExecutionPicker'
import { AgentCardContextIndicator } from '../../features/chat/AgentCardContextIndicator'
import { AgentActivityBadge } from '../../features/chat/AgentActivityBadge'
import { replyPreview } from '../../features/chat/agentReply'
import { AgentCardCollapseButton } from '../../features/chat/AgentCardCollapseButton'
import { openChatForBox } from '../../state/appState'
import { isAgentCardCollapsed, toggleAgentCardDisplay } from '../agentCardDisplay'
import { SubagentCard } from '../../features/chat/SubagentCard'
import { subagentsAtom } from '../../state/appState'
import { getBoxPalette } from '../../lib/palette'
import {
  boxPreviewAtom,
  boxActivityAtom,
  boxExecutionAtom,
  boxInboxCountsAtom,
  openCommunicationBoxIdAtom,
  activeWorkspaceAtom,
  openChatBoxIdsAtom,
  settlingBoxesAtom,
  toggleChatForBox,
  triggerSettleFromShape,
  inspectContextBoxIdAtom,
  openAgentEditorAtom,
  widgetsAtom,
  openWidgetIdAtom,
} from '../../state/appState'

export const AGENT_CARD_TYPE = 'agent-box' as const

export type AgentCardShape = TLShape<typeof AGENT_CARD_TYPE>

function AgentCard({ shape }: { shape: AgentCardShape }) {
  const editor = useEditor()
  const readonly = useValue('agent editing locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])

  const livePreview = useValue('boxPreview', () => boxPreviewAtom.get()[shape.id], [shape.id])
  const liveActivity = useValue('box work summary', () => boxActivityAtom.get()[shape.id], [shape.id])
  const inboxCount = useValue('agent inbox count', () => boxInboxCountsAtom.get()[shape.id] ?? 0, [shape.id])
  const execution = useValue('box execution', () => boxExecutionAtom.get()[shape.id], [shape.id])
  const workspace = useValue('agent project context', () => activeWorkspaceAtom.get(), [])
  const configuredModel = shape.props.model || (shape.props.provider === 'hermes' ? workspace?.hermesModel ?? '' : '')
  const contextUsage = execution && (execution.usingFallback || (execution.cliProvider === shape.props.provider && (execution.model ?? '') === configuredModel && (execution.reasoningEffort ?? '') === shape.props.reasoningEffort)) ? execution.contextUsage : undefined
  const projectLinked = Boolean(workspace?.projectDir)
  const isSettling = useValue('boxSettling', () => Boolean(settlingBoxesAtom.get()[shape.id]), [shape.id])
  const isChatOpen = useValue('boxChatOpen', () => openChatBoxIdsAtom.get().includes(shape.id), [shape.id])
  const widgetPreview = useValue('box widget preview', () => widgetsAtom.get().find(widget => widget.sourceBoxId === shape.id && widget.status === 'pending'), [shape.id])
  const childCount = useValue('child count', () => subagentsAtom.get().filter(task => task.parentBoxId === shape.id && editor.getShape(task.childBoxId as AgentCardShape['id'])).length, [editor, shape.id])
  const paneName = useValue('agent context pane', () => {
    const current = editor.getShape(shape.id)
    let parent = current ? editor.getShape(current.parentId) : undefined
    while (parent) {
      if (parent.type === 'frame') return parent.props.name || 'Sub-context'
      parent = editor.getShape(parent.parentId)
    }
    return null
  }, [editor, shape.id])

  const palette = getBoxPalette(shape.props.color)
  const previewText = replyPreview(livePreview ?? shape.props.lastPreview)
  const compact = shape.props.h < 300
  const workingOn = shape.props.status === 'working' ? liveActivity?.phase === 'finalizing' ? liveActivity.detail : liveActivity?.steps?.findLast(step => step.state === 'running')?.summary : undefined

  const configure = (props: Partial<AgentCardShape['props']>) => {
    if (editor.getIsReadonly()) return
    boxExecutionAtom.update(previous => {
      const next = { ...previous }
      delete next[shape.id]
      return next
    })
    editor.updateShape<AgentCardShape>({ id: shape.id, type: AGENT_CARD_TYPE, props })
  }

  return (
    <div
      data-testid="agent-box-card"
      data-status={liveActivity?.phase === 'needs_attention' ? 'needs_attention' : shape.props.status}
      style={{
        backgroundColor: palette.cardBg,
        borderColor: palette.border,
      }}
      className="agent-box-card pointer-events-auto flex h-full w-full select-none flex-col overflow-hidden rounded-xl border-2 bg-clip-padding shadow-sm transition-shadow hover:shadow-md"
    >
      {/* Header */}
      <div
        style={{ backgroundColor: palette.headerBg, color: palette.headerText, borderColor: palette.border }}
        className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            style={{ backgroundColor: palette.dot }}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white shadow-xs"
          >
            <span aria-hidden="true" className="agent-box-bot pointer-events-none inline-flex h-3.5 w-3.5">
              <Bot className="h-full w-full" />
            </span>
          </span>

          <button
            type="button"
            data-testid="rename-agent-button"
            aria-label={`Rename agent ${shape.props.title}`}
            aria-haspopup="dialog"
            title="Rename agent"
            disabled={readonly || shape.isLocked}
            onPointerDown={stopEventPropagation}
            onKeyDownCapture={e => { editor.markEventAsHandled(e); stopEventPropagation(e) }}
            onDoubleClick={stopEventPropagation}
            onClick={e => {
              stopEventPropagation(e)
              openAgentEditorAtom.set({ boxId: shape.id, field: 'title' })
            }}
            className="group flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs font-semibold tracking-tight hover:bg-white/60 disabled:cursor-default"
          >
            <span className="truncate">{shape.props.title}</span>
            <Pencil className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-indigo-600" />
          </button>
        </div>

        <AgentActivityBadge boxId={shape.id} status={shape.props.status} />
        {childCount > 0 && <span className="shrink-0 rounded-full bg-indigo-100 px-1.5 py-0.5 text-[9px] font-medium text-indigo-700">{childCount} sub-agents</span>}
        <AgentCardCollapseButton shape={shape} />
      </div>

      {/* Body */}
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${compact ? 'gap-1 p-2' : 'gap-2 p-3'}`}>
        <div data-testid="agent-card-content" className={`nowheel flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain ${compact ? 'gap-1' : 'gap-2'}`}>
          {widgetPreview && <button type="button" data-testid="agent-widget-preview" onPointerDown={stopEventPropagation} onClick={event => { stopEventPropagation(event); openWidgetIdAtom.set(widgetPreview.id) }} className="shrink-0 cursor-pointer truncate rounded-md bg-indigo-50 px-2 py-1 text-left text-[11px] font-medium text-indigo-700 hover:bg-indigo-100">{widgetPreview.icon} Review {widgetPreview.title}</button>}
          <button
            type="button"
            data-testid="agent-box-requirements"
            aria-label="Edit agent SOUL.md"
            aria-haspopup="dialog"
            disabled={readonly || shape.isLocked}
            onPointerDown={stopEventPropagation}
            onKeyDownCapture={e => { editor.markEventAsHandled(e); stopEventPropagation(e) }}
            onDoubleClick={stopEventPropagation}
            onClick={e => {
              stopEventPropagation(e)
              openAgentEditorAtom.set({ boxId: shape.id, field: 'requirements' })
            }}
            className="group flex min-h-14 min-w-0 flex-1 shrink-0 cursor-pointer flex-col gap-1 text-left outline-none disabled:cursor-default"
          >
            <span className="flex shrink-0 items-center justify-between gap-2 text-[10px] font-medium text-slate-500">
              SOUL.md
              <Pencil className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-indigo-600" />
            </span>
            <span className="min-h-8 w-full flex-1 overflow-hidden rounded-md border border-slate-200 bg-slate-50/60 px-2 py-1.5 text-xs leading-relaxed text-slate-700 group-hover:border-indigo-300 group-focus-visible:ring-2 group-focus-visible:ring-indigo-500">
              <span className={`line-clamp-3 whitespace-pre-wrap break-words ${shape.props.requirements ? '' : 'text-slate-400'}`}>
                {shape.props.requirements || 'Define this agent’s identity, behavior, and principles…'}
              </span>
            </span>
          </button>
          {workingOn && <p data-testid="agent-working-on" title={workingOn} className="line-clamp-2 max-h-8 min-w-0 shrink-0 break-words text-[10px] leading-4 text-indigo-700 [overflow-wrap:anywhere]">{workingOn}</p>}
          {previewText && shape.props.h >= 250 && (
            <p data-testid="agent-latest-reply" title={previewText} className="min-w-0 shrink-0 truncate text-[10px] leading-4 text-slate-500">Latest reply: {previewText}</p>
          )}
        </div>

        <AgentCardContextIndicator usage={contextUsage} />

        {/* Footer */}
        <div className="flex shrink-0 items-center gap-1"><button type="button" data-testid="agent-context-button" title="Inspect the context supplied to this agent" onPointerDown={stopEventPropagation} onClick={e => { stopEventPropagation(e); inspectContextBoxIdAtom.set(shape.id) }} className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 truncate rounded-md bg-indigo-50/70 px-2 py-1 text-left text-[10px] text-indigo-700 hover:bg-indigo-100"><FileText className="h-3 w-3 shrink-0" /><span className="truncate">{projectLinked ? 'Project Markdown' : 'CONTEXT.md'}{paneName ? ` + ${paneName}` : ' · Project only'}</span></button><button type="button" data-testid="agent-inbox-button" aria-label={`Connections and inbox for ${shape.props.title}${inboxCount ? `, ${inboxCount} pending` : ''}`} title="Connections and inbox" onPointerDown={stopEventPropagation} onKeyDownCapture={e=>{editor.markEventAsHandled(e);stopEventPropagation(e)}} onClick={e=>{stopEventPropagation(e);openCommunicationBoxIdAtom.set(shape.id)}} className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-1 text-[10px] text-indigo-700 hover:bg-indigo-100"><MessagesSquare className="h-3.5 w-3.5"/>{inboxCount>0&&<span>{inboxCount}</span>}</button></div>
        <div className={`flex shrink-0 items-center justify-between gap-2 border-t border-slate-100 ${compact ? 'pt-1' : 'pt-2'}`}>
          <div className="min-w-0 flex-1"><AgentExecutionPicker value={{ provider: shape.props.provider, model: shape.props.model, reasoningEffort: shape.props.reasoningEffort, hermesProfile: shape.props.hermesProfile ?? '' }} disabled={readonly || shape.isLocked || shape.props.status === 'working' || isSettling}
            fallback={{ provider: shape.props.fallbackProvider, model: shape.props.fallbackModel, reasoningEffort: shape.props.fallbackReasoningEffort, hermesProfile: shape.props.fallbackHermesProfile ?? '' }} active={execution}
            onChangeFallback={settings => configure({ fallbackProvider: settings.provider, fallbackModel: settings.model, fallbackReasoningEffort: settings.reasoningEffort, fallbackHermesProfile: settings.hermesProfile ?? '' })}
            onChange={configure} /></div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              title={isChatOpen ? 'Close agent chat' : 'Chat with this agent'}
              aria-label={`${isChatOpen ? 'Close chat with' : 'Open chat with'} ${shape.props.title}`}
              aria-pressed={isChatOpen}
              data-testid="agent-box-chat"
              onPointerDown={stopEventPropagation}
              onKeyDownCapture={e => { editor.markEventAsHandled(e); stopEventPropagation(e) }}
              onClick={(e) => {
                stopEventPropagation(e)
                toggleChatForBox(shape.id)
              }}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                isChatOpen
                  ? 'border-indigo-500 bg-indigo-600 text-white hover:bg-indigo-700'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800'
              }`}
            >
              <MessageSquare className="h-3 w-3" />
              Chat
            </button>
            <button
              type="button"
              disabled={readonly || isSettling}
              data-testid="agent-box-settle"
              title="Archive this conversation"
              onPointerDown={stopEventPropagation}
              onClick={(e) => {
                stopEventPropagation(e)
                triggerSettleFromShape({
                  boxId: shape.id,
                  sessionId: shape.props.sessionId,
                  title: shape.props.title,
                  color: shape.props.color,
                })
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              {isSettling ? 'Settling…' : 'Settle'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function AgentCardIcon({ shape }: { shape: AgentCardShape }) {
  const editor = useEditor()
  const activity = useValue('agent icon activity', () => boxActivityAtom.get()[shape.id], [shape.id])
  const status = activity?.phase === 'needs_attention' ? 'needs_attention' : shape.props.status
  const locked = useValue('agent icon editing locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  const palette = getBoxPalette(shape.props.color)
  return <div
    data-testid="agent-box-icon"
    data-status={status}
    role="button"
    tabIndex={0}
    aria-label={`${shape.props.title}, ${status.replaceAll('_', ' ')}. ${locked ? 'Double-click or press Enter to open chat.' : 'Double-click or press Enter to expand. Drag to move.'}`}
    title={`${shape.props.title} · ${locked ? 'Editing locked · Double-click to chat' : 'Drag to move · Double-click to expand'}`}
    onDoubleClick={event => {
      if (!editor.getIsReadonly()) return
      event.stopPropagation()
      openChatForBox(shape.id)
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      editor.markEventAsHandled(event)
      event.stopPropagation()
      event.preventDefault()
      if (editor.getIsReadonly()) { openChatForBox(shape.id); return }
      const current = editor.getShape<AgentCardShape>(shape.id)
      const change = current && toggleAgentCardDisplay(current)
      if (change) {
        editor.markHistoryStoppingPoint('expand agent')
        editor.updateShape<AgentCardShape>({ id: shape.id, type: AGENT_CARD_TYPE, ...change })
      }
    }}
    style={{ backgroundColor: palette.dot, borderColor: palette.border }}
    className="agent-box-card pointer-events-auto relative flex h-full w-full cursor-grab select-none items-center justify-center rounded-xl border-2 bg-clip-padding text-white shadow-sm hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 active:cursor-grabbing"
  >
    <span aria-hidden="true" className="agent-box-bot pointer-events-none inline-flex h-7 w-7">
      <Bot className="h-full w-full" />
    </span>
    <span aria-hidden="true" className={`agent-box-status-dot pointer-events-none absolute right-1 bottom-1 h-2.5 w-2.5 rounded-full ring-2 ring-white ${status === 'working' ? 'bg-amber-400' : status === 'needs_attention' ? 'bg-rose-500' : 'bg-emerald-400'}`} />
  </div>
}

export function AgentCardNode({ shape }: { shape: AgentCardShape }) {
  return (
    <div id={shape.id} style={{ width: '100%', height: '100%', pointerEvents: 'all' }}>
      {isAgentCardCollapsed(shape) ? <AgentCardIcon shape={shape} /> : shape.meta['subagentTaskId'] ? <SubagentCard shape={shape} /> : <AgentCard shape={shape} />}
    </div>
  )
}
