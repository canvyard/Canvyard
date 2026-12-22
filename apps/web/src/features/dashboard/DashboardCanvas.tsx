import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { ArrowDownRight, ArrowUpRight, Check, Expand, FolderOpen, GripHorizontal, LayoutGrid, Loader2, Minimize2 } from 'lucide-react'
import { arrangeDashboardLayouts, changeDashboardLayout, dashboardWidgetBounds, toggleDashboardWidget, type DashboardLayout, type DashboardWidget, type WidgetSummary } from '@canvyard/shared'
import { InlineWidget } from '../widgets/InlineWidget'
import { WidgetPinButton } from '../widgets/WidgetPinButton'
import { WidgetCoverImage } from '../widgets/WidgetCoverImage'
import { dashboardLayoutStore } from './dashboardLayouts'

interface Props {
  widgets: DashboardWidget[]
  filter: string
  locked: boolean
  controlsContainer: HTMLElement | null
  onExpand: (widget: DashboardWidget) => void
  onOpenWorkspace: (slug: string) => void
  onSummary: (widget: WidgetSummary) => void
  onError: (message: string) => void
}
export function DashboardCanvas({ widgets, filter, locked, controlsContainer, ...actions }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)')
    const update = () => setMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const [width, setWidth] = useState(1000)
  const [bounds, setBounds] = useState<Record<string, DashboardLayout>>({})
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(Math.max(320, element.clientWidth - 48)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const reportBounds = useCallback((id: string, layout: DashboardLayout) => setBounds(previous => ({ ...previous, [id]: layout })), [])
  const filtered = filter === 'all' ? widgets : widgets.filter(widget => widget.workspaceId === filter)
  // Read the desktop canvas top-to-bottom on phones without saving new positions.
  const visible = mobile ? [...filtered].sort((a, b) => {
    const first = bounds[a.id] ?? dashboardLayoutStore(a).getSnapshot().layout
    const second = bounds[b.id] ?? dashboardLayoutStore(b).getSnapshot().layout
    return first.y - second.y || first.x - second.x
  }) : filtered
  const layouts = visible.map(widget => dashboardWidgetBounds(bounds[widget.id] ?? dashboardLayoutStore(widget).getSnapshot().layout))
  const canvasWidth = Math.max(width, ...layouts.map(layout => layout.x + layout.w))
  const canvasHeight = Math.max(480, ...layouts.map(layout => layout.y + layout.h + 80))
  const arrange = () => {
    if (locked || mobile) return
    const stores = widgets.map(dashboardLayoutStore)
    const arranged = arrangeDashboardLayouts(stores.map(store => store.getSnapshot().layout), width)
    stores.forEach((store, index) => store.set(arranged[index]!))
    viewport.current?.scrollTo({ left: 0, top: 0, behavior: 'smooth' })
  }
  return <section className="flex min-h-0 flex-none flex-col md:flex-1" aria-label="Dashboard canvas">
    <p id="dashboard-layout-help" className="sr-only">{mobile ? 'Widgets fit your screen · Open on desktop to move or resize' : locked ? 'Editing locked · Unlock to move, resize, arrange, or pin widgets' : 'Drag a header to move · Drag a corner to resize · Arrow keys work on either handle'}</p>
    {controlsContainer && createPortal(
      <button type="button" disabled={locked || mobile || active !== null} onClick={arrange} aria-describedby="dashboard-layout-help" title={mobile ? 'Open on desktop to arrange widgets' : locked ? 'Unlock dashboard editing to arrange widgets' : 'Arrange all widgets to fit the dashboard width'} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-indigo-50 disabled:opacity-50"><LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />Arrange all</button>,
      controlsContainer,
    )}
    <div ref={viewport} data-testid="dashboard-scroll" className="min-h-0 flex-none md:flex-1 md:overflow-auto md:overscroll-contain" style={{ backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)', backgroundSize: '24px 24px' }}>
      <div data-testid="dashboard-canvas" className="relative m-3 flex flex-col gap-4 md:m-6 md:block" style={mobile ? undefined : { width: canvasWidth, height: canvasHeight }}>
        {visible.map(widget => <DashboardTile key={`${widget.workspaceId}/${widget.id}`} widget={widget} locked={locked} mobile={mobile} viewport={viewport} reportBounds={reportBounds} onActive={setActive} active={active === widget.id} {...actions} />)}
      </div>
    </div>
    {active && <div aria-hidden="true" className="fixed inset-0 z-50 cursor-grabbing" />}
  </section>
}

function DashboardTile({ widget, locked, mobile, viewport, reportBounds, onActive, active, onExpand, onOpenWorkspace, onSummary, onError }: Omit<Props, 'widgets' | 'filter' | 'controlsContainer'> & {
  widget: DashboardWidget
  mobile: boolean
  viewport: RefObject<HTMLDivElement | null>
  reportBounds: (id: string, layout: DashboardLayout) => void
  onActive: (id: string | null) => void
  active: boolean
}) {
  const [store] = useState(() => dashboardLayoutStore(widget))
  const saved = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [draft, setDraft] = useState<DashboardLayout | null>(null)
  const gesture = useRef<{ pointerId: number; mode: 'move' | 'resize'; x: number; y: number; scrollX: number; scrollY: number; base: DashboardLayout; current: DashboardLayout } | null>(null)
  const layout = draft ?? saved.layout
  useEffect(() => { store.receive({ layout: widget.layout, revision: widget.layoutRevision }); void store.flush() }, [store, widget.layout, widget.layoutRevision])
  useEffect(() => { reportBounds(widget.id, layout) }, [widget.id, layout, reportBounds])
  useEffect(() => () => { if (gesture.current) onActive(null) }, [onActive])
  useLayoutEffect(() => {
    if (!locked && !mobile) return
    gesture.current = null
    setDraft(null)
    onActive(null)
  }, [locked, mobile, onActive])
  const start = (event: PointerEvent<HTMLButtonElement>, mode: 'move' | 'resize') => {
    if (locked || mobile || event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { pointerId: event.pointerId, mode, x: event.clientX, y: event.clientY, scrollX: viewport.current?.scrollLeft ?? 0, scrollY: viewport.current?.scrollTop ?? 0, base: layout, current: layout }
    onActive(widget.id)
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = gesture.current, scroll = viewport.current
    if (locked || mobile || !current || current.pointerId !== event.pointerId || !scroll) return
    const box = scroll.getBoundingClientRect()
    scroll.scrollBy(event.clientX > box.right - 32 ? 16 : event.clientX < box.left + 32 ? -16 : 0, event.clientY > box.bottom - 32 ? 16 : event.clientY < box.top + 32 ? -16 : 0)
    current.current = changeDashboardLayout(current.base, current.mode, event.clientX - current.x + scroll.scrollLeft - current.scrollX, event.clientY - current.y + scroll.scrollTop - current.scrollY)
    setDraft(current.current)
  }
  const finish = (commit: boolean) => {
    const current = gesture.current
    if (!current) return
    gesture.current = null
    if (!locked && !mobile && commit && JSON.stringify(current.current) !== JSON.stringify(current.base)) store.set(current.current)
    setDraft(null); onActive(null)
  }
  const key = (event: KeyboardEvent<HTMLButtonElement>, mode: 'move' | 'resize') => {
    if (locked || mobile) return
    if (event.key === 'Escape') { finish(false); return }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!direction) return
    event.preventDefault()
    const step = event.shiftKey ? 8 : 24
    store.set(changeDashboardLayout(saved.layout, mode, direction[0]! * step, direction[1]! * step))
  }
  const pointerHandlers = { onPointerMove: move, onPointerUp: () => finish(true), onPointerCancel: () => finish(false), onLostPointerCapture: () => finish(false) }
  const toggle = () => {
    if (locked || gesture.current) return
    store.set(toggleDashboardWidget(store.getSnapshot().layout))
  }
  if (layout.collapsed) {
    const bounds = dashboardWidgetBounds(layout)
    return <article data-testid="dashboard-widget" data-widget-id={widget.id} data-collapsed="true"
      style={{ width: bounds.w, height: bounds.h, ...(mobile ? { alignSelf: 'flex-start' } : { left: layout.x, top: layout.y, zIndex: active ? 20 : 1 }) }}
      className={`relative shrink-0 overflow-hidden rounded-xl border-2 bg-indigo-50 shadow-sm md:absolute ${active ? 'border-indigo-400 shadow-xl ring-2 ring-indigo-200' : 'border-indigo-300'}`}>
      <button type="button" data-testid="dashboard-widget-icon"
        aria-label={`${widget.title} from ${widget.workspace.name}. ${locked ? 'Double-click or press Enter to open widget.' : 'Double-click or press Enter to restore size. Drag to move.'}`}
        title={`${widget.title} · ${locked ? 'Editing locked · Double-click to open' : 'Double-click to restore size · Drag to move'}`}
        onPointerDown={event => start(event, 'move')} {...pointerHandlers}
        onDoubleClick={() => { if (locked) onExpand(widget); else toggle() }}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (locked) onExpand(widget); else toggle() }
          else key(event, 'move')
        }}
        onClick={event => { if (event.detail === 0) { if (locked) onExpand(widget); else toggle() } }}
        className="flex h-full w-full cursor-grab touch-pan-y select-none items-center justify-center text-2xl outline-none hover:bg-indigo-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 active:cursor-grabbing md:touch-none"
      ><span aria-hidden="true" className="pointer-events-none">{widget.icon || '✨'}</span></button>
      {saved.error ? <button type="button" aria-label={`Retry saving layout for ${widget.title}`} title={saved.error} onClick={() => void store.flush()} className="absolute right-0 bottom-0 rounded bg-amber-100 px-1 text-xs text-amber-800">!</button>
        : saved.saving && <span role="status" aria-label="Saving layout" className="pointer-events-none absolute right-0 bottom-0 text-indigo-600"><Loader2 className="h-3 w-3 animate-spin" /></span>}
    </article>
  }
  return <article data-testid="dashboard-widget" data-widget-id={widget.id} style={mobile ? { height: Math.min(layout.h, 720) } : { left: layout.x, top: layout.y, width: layout.w, height: layout.h, zIndex: active ? 20 : 1 }} className={`relative flex min-w-0 shrink-0 flex-col md:absolute overflow-hidden rounded-2xl border bg-white shadow-sm ${active ? 'border-indigo-400 shadow-xl ring-2 ring-indigo-200' : 'border-slate-200'}`}>
    <header className="flex shrink-0 items-center gap-1 border-b border-indigo-100 bg-indigo-50/60 pr-2">
      <button type="button" disabled={locked || mobile} aria-label={`Move ${widget.title} from ${widget.workspace.name}`} aria-describedby="dashboard-layout-help" title={`Position ${layout.x}, ${layout.y}${locked ? ' · Editing locked' : ' · Drag or use arrow keys to move'}`} onPointerDown={event => start(event, 'move')} onKeyDown={event => key(event, 'move')} {...pointerHandlers} className="flex min-w-0 flex-1 touch-pan-y md:touch-none cursor-grab select-none items-center gap-2 px-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 active:cursor-grabbing disabled:cursor-default"><GripHorizontal className="hidden h-4 w-4 shrink-0 text-indigo-300 md:block" /><span aria-hidden="true">{widget.icon}</span><span className="truncate text-sm font-semibold text-slate-900">{widget.title}</span></button>
      <button type="button" aria-label={`Expand ${widget.title} from ${widget.workspace.name}`} onClick={() => onExpand(widget)} className="cursor-pointer rounded-lg p-2 text-indigo-600 hover:bg-indigo-100"><Expand className="h-4 w-4" /></button>
      <button type="button" data-testid="collapse-dashboard-widget-button" disabled={locked} aria-label={`Collapse ${widget.title} to icon`} title="Collapse to icon · double-click the icon to restore size" onClick={toggle} className="cursor-pointer rounded-lg p-2 text-slate-500 hover:bg-indigo-100 hover:text-indigo-600 disabled:cursor-default disabled:opacity-40"><Minimize2 className="h-4 w-4" /></button>
    </header>
    {widget.cover && <WidgetCoverImage widget={widget} className="pointer-events-none h-20 w-full shrink-0 border-b border-slate-100 bg-slate-50 object-cover" />}
    <div className="flex min-h-0 flex-1 flex-col"><InlineWidget workspaceId={widget.workspaceId} id={widget.id} fillWidth /></div>
    <footer className="relative flex shrink-0 items-center gap-2 border-t border-slate-100 py-1.5 pr-3 pl-3 md:pr-11">
      <button type="button" aria-label={`Open project ${widget.workspace.name}`} onClick={() => onOpenWorkspace(widget.workspace.slug)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-xs text-slate-500 hover:text-indigo-600"><FolderOpen className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{widget.workspace.name}</span><ArrowUpRight className="h-3 w-3 shrink-0" /></button>
      <span role={saved.error ? 'alert' : 'status'} className={`flex shrink-0 items-center gap-1 text-[10px] ${saved.error ? 'text-amber-700' : 'text-slate-400'}`}>{saved.error ? <button type="button" title={saved.error} onClick={() => void store.flush()} className="cursor-pointer underline">Layout not saved · Retry</button> : saved.saving ? <><Loader2 className="h-3 w-3 animate-spin" />Saving…</> : <><Check className="h-3 w-3" />Saved</>}</span>
      <WidgetPinButton widget={widget} currentDashboardId={widget.dashboardId} compact onUpdate={onSummary} onError={onError} />
      <button type="button" disabled={locked || mobile} aria-label={`Resize ${widget.title} from ${widget.workspace.name}`} aria-describedby="dashboard-layout-help" title={`${layout.w} × ${layout.h} · Drag or use arrow keys to resize`} onPointerDown={event => start(event, 'resize')} onKeyDown={event => key(event, 'resize')} {...pointerHandlers} className="absolute right-0 bottom-0 hidden h-10 md:flex w-10 touch-none cursor-nwse-resize items-center justify-center rounded-tl-lg rounded-br-2xl text-slate-400 outline-none hover:bg-indigo-50 hover:text-indigo-600 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 disabled:cursor-default disabled:opacity-30"><ArrowDownRight className="h-4 w-4" /></button>
    </footer>
  </article>
}
