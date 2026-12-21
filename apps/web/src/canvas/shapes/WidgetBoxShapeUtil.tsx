import { stopEventPropagation, useEditor, useValue } from '../engine/index.ts'
import type { TLShape } from '../engine/index.ts'
import { Expand, GripHorizontal } from 'lucide-react'
import { openWidgetIdAtom, widgetsAtom } from '../../state/appState'
import { InlineWidget } from '../../features/widgets/InlineWidget'
import { WidgetCoverImage } from '../../features/widgets/WidgetCoverImage'

export const WIDGET_BOX_TYPE = 'widget-box' as const
export type WidgetBoxShape = TLShape<typeof WIDGET_BOX_TYPE>

function showsInline(shape: WidgetBoxShape) { return shape.props.w >= 480 && shape.props.h >= 320 }

function WidgetCard({ shape }: { shape: WidgetBoxShape }) {
  const editor = useEditor()
  const widget = useValue('widget card summary', () => widgetsAtom.get().find(widget => widget.id === shape.props.widgetId), [shape.props.widgetId])
  const refresh = widget?.refresh
  const open = () => openWidgetIdAtom.set(shape.props.widgetId)
  const inline = showsInline(shape)
  const interactive = useValue('widget canvas interaction', () => editor.isIn('select') && !editor.inputs.isDragging && !editor.inputs.isPanning, [editor])
  if (inline) return <div data-testid="widget-box-inline" className="pointer-events-auto flex h-full w-full flex-col overflow-hidden rounded-2xl border border-indigo-200 bg-white shadow-sm">
    <div className="flex shrink-0 cursor-move items-center gap-2 border-b border-indigo-100 bg-indigo-50/60 px-4 py-2">
      <GripHorizontal aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-300" /><span aria-hidden="true">{shape.props.icon}</span><p className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{shape.props.title}</p>
      <button type="button" aria-label={`Expand ${shape.props.title} widget`} onPointerDown={stopEventPropagation} onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }} onClick={event => { event.stopPropagation(); open() }} className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-100"><Expand className="h-3.5 w-3.5" />Expand</button>
    </div>
    <div className="flex min-h-0 flex-1 flex-col" style={{ pointerEvents: interactive ? 'auto' : 'none' }} onPointerDown={stopEventPropagation} onPointerUp={stopEventPropagation} onClick={stopEventPropagation} onDoubleClick={stopEventPropagation} onWheel={stopEventPropagation} onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }}>
      {widget?.cover && <WidgetCoverImage widget={widget} className="pointer-events-none h-16 w-full shrink-0 border-b border-slate-100 bg-slate-50 object-cover" />}
      {widget ? <InlineWidget key={`${widget.workspaceId}/${widget.id}`} workspaceId={widget.workspaceId} id={widget.id} /> : <p role="status" className="p-4 text-xs text-slate-500">Loading widget…</p>}
    </div>
  </div>
  return (
    <div
      data-testid="widget-box-card"
      role="button"
      tabIndex={0}
      aria-label={`Open ${shape.props.title} widget`}
      onClick={event => { if (event.detail === 0) open() }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          editor.markEventAsHandled(event)
          event.stopPropagation()
          event.preventDefault()
          open()
        }
      }}
      className="pointer-events-auto flex h-full w-full cursor-pointer select-none flex-col overflow-hidden rounded-2xl border border-indigo-200 bg-white shadow-sm transition-shadow hover:shadow-lg focus-visible:outline-2 focus-visible:outline-indigo-500"
    >
      <div className="flex items-center justify-between border-b border-indigo-100 bg-indigo-50/60 px-4 py-2 text-[10px] font-semibold uppercase tracking-wider text-indigo-600"><span>Widget</span><GripHorizontal className="h-4 w-4 text-indigo-300" /></div>
      <div className="relative flex min-h-0 flex-1 items-center gap-3 p-4">
        {widget?.cover && <><WidgetCoverImage widget={widget} className="pointer-events-none absolute inset-0 h-full w-full object-cover" /><span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-slate-950/60" /></>}
        <span aria-hidden="true" className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-2xl ${widget?.cover ? 'bg-white/20' : 'bg-indigo-50'}`}>{shape.props.icon}</span>
        <div className="relative min-w-0"><p className={`line-clamp-2 text-sm font-semibold ${widget?.cover ? 'text-white' : 'text-slate-900'}`}>{shape.props.title}</p><p className={`mt-1 text-xs ${widget?.cover ? 'text-white/80' : 'text-slate-500'}`}>Click to open live view</p></div>
      </div>
      {refresh && <p role="status" className={`truncate px-4 pb-1 text-[10px] ${refresh.error ? 'text-amber-700' : 'text-slate-500'}`}>{refresh.running ? 'Refreshing…' : refresh.error ? 'Refresh failed · open for details' : !refresh.enabled ? 'Auto refresh paused' : refresh.lastSuccessAt ? `Updated ${new Date(refresh.lastSuccessAt).toLocaleTimeString()}` : 'Waiting for first refresh'}</p>}
      <div className="flex items-center gap-1.5 px-4 pb-3 text-[11px] font-medium text-indigo-600"><Expand className="h-3.5 w-3.5" />Enlarge for inline preview · Click to expand</div>
    </div>
  )
}

export function WidgetBoxNode({ shape }: { shape: WidgetBoxShape }) {
  return (
    <div id={shape.id} style={{ width: '100%', height: '100%', pointerEvents: 'all' }}>
      <WidgetCard shape={shape} />
    </div>
  )
}
