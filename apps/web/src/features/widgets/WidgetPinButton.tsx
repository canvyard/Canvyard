import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Loader2, Pin } from 'lucide-react'
import type { NamedDashboard, WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { DropdownPopover } from '../../ui/DropdownPopover'
import { editingLocks } from '../../state/editingLocks'
import { subscribeEditingLocks } from '../../state/useEditingLock'

export function WidgetPinButton({ widget, compact = false, currentDashboardId, onUpdate, onError }: {
  widget: Pick<WidgetSummary, 'id' | 'workspaceId' | 'title' | 'pinnedAt'>
  compact?: boolean
  currentDashboardId?: string
  onUpdate: (widget: WidgetSummary) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [dashboards, setDashboards] = useState<NamedDashboard[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const alive = useRef(true)
  const generation = useRef(0)
  const writing = useRef(false)
  const lockedDashboards = useSyncExternalStore(subscribeEditingLocks, () => JSON.stringify(dashboards.filter(dashboard => editingLocks.get('dashboard', dashboard.id)).map(dashboard => dashboard.id)))
  const lockedIds = new Set<string>(JSON.parse(lockedDashboards))
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++ } }, [])
  useEffect(() => {
    if (!open) return
    let active = true
    const load = async () => {
      const current = ++generation.current
      setLoading(true)
      try {
        const [catalog, membership] = await Promise.all([api.dashboards(), api.widgetDashboards(widget.workspaceId, widget.id)])
        if (!active || current !== generation.current) return
        setDashboards(catalog.dashboards); setSelected(membership.dashboardIds); setError(null)
      } catch (err) { if (active && current === generation.current) setError(err instanceof Error ? err.message : 'Unable to load dashboards') }
      finally { if (active && current === generation.current) setLoading(false) }
    }
    const off = daemonSocket.subscribe(event => {
      if (writing.current) return
      if (event.type === 'hello' || event.type === 'dashboard.changed' || event.type === 'dashboard.deleted') void load()
    })
    void load()
    return () => { active = false; generation.current++; off() }
  }, [open, widget.workspaceId, widget.id, retry])

  const toggle = async (dashboardId: string, pinned: boolean) => {
    if (writing.current || editingLocks.get('dashboard', dashboardId)) return
    const previous = selected
    writing.current = true; generation.current++
    setSelected(current => pinned ? [...current.filter(id => id !== dashboardId), dashboardId] : current.filter(id => id !== dashboardId))
    setBusy(true); setLoading(false); setError(null)
    try {
      const result = await api.setWidgetPinned(widget.workspaceId, widget.id, pinned, dashboardId)
      if (alive.current) { setSelected(result.dashboardIds); onUpdate(result.widget) }
    } catch (err) {
      if (alive.current) {
        const message = err instanceof Error ? err.message : 'Unable to update dashboard pin'
        setSelected(previous); setError(message); onError(message)
      }
    } finally { writing.current = false; if (alive.current) { setBusy(false); setRetry(value => value + 1) } }
  }
  const pinned = widget.pinnedAt !== null
  return <Popover.Root open={open} onOpenChange={value => { if (!writing.current) setOpen(value) }}>
    <Popover.Trigger asChild>
      <button type="button" data-testid="widget-pin-toggle" aria-label={`Pin ${widget.title} to dashboards`} title="Pin to…" className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${pinned ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pin className={`h-3.5 w-3.5 ${pinned ? 'fill-indigo-200' : ''}`} />}
        {!compact && <span>Pin to…</span>}
      </button>
    </Popover.Trigger>
    <DropdownPopover align={compact ? 'end' : 'start'} onCanvasPointerDownOutside={() => setOpen(false)} aria-label={`Dashboards for ${widget.title}`} className="w-64 p-2">
      <p className="px-2 py-1 text-xs font-semibold text-slate-900">Pin to…</p>
      <p className="px-2 pb-2 text-xs text-slate-500">Choose one or more dashboards.</p>
      {loading && <p role="status" className="px-2 py-2 text-xs text-slate-500">Loading dashboards…</p>}
      {dashboards.map(dashboard => <label key={dashboard.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-xs text-slate-700 hover:bg-indigo-50">
        <input type="checkbox" checked={selected.includes(dashboard.id)} disabled={busy || loading || lockedIds.has(dashboard.id)} onChange={event => void toggle(dashboard.id, event.target.checked)} className="h-4 w-4 shrink-0 accent-indigo-600" />
        <span className="min-w-0 flex-1 break-words">{dashboard.name}</span>
        {dashboard.id === currentDashboardId && <span className="shrink-0 text-[10px] text-slate-400">Current</span>}
        {lockedIds.has(dashboard.id) && <span className="shrink-0 text-[10px] text-amber-700">Locked</span>}
      </label>)}
      {error && <div role="alert" className="px-2 py-2 text-xs text-rose-700">{error}<button type="button" disabled={busy} onClick={() => setRetry(value => value + 1)} className="ml-2 cursor-pointer underline">Retry</button></div>}
      {busy && <p role="status" className="px-2 py-1 text-xs text-slate-500">Saving…</p>}
    </DropdownPopover>
  </Popover.Root>
}
