import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, ChevronRight, FolderOpen, GalleryHorizontalEnd, Loader2, Pencil, Pin, Plus, Settings, Trash2 } from 'lucide-react'
import { DEFAULT_DASHBOARD_ID, type NamedDashboard, type DashboardWidget, type WidgetSummary, type Workspace } from '@canvyard/shared'
import { api, ApiClientError } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { WidgetDialog } from '../widgets/WidgetDialog'
import { DeleteDashboardDialog } from './DeleteDashboardDialog'
import { DashboardNameDialog } from './DashboardNameDialog'
import { DashboardCanvas } from './DashboardCanvas'
import { WidgetGallery } from './WidgetGallery'
import { ProjectPicker } from '../workspace/ProjectPicker'
import { ProjectAttentionIndicator } from '../workspace/ProjectAttention'
import { useEditingLock } from '../../state/useEditingLock'
import { EditingLockButton } from '../../ui/EditingLockButton'

export function Dashboard({ workspaces, onOpenWorkspace, onNewWorkspace, onOpenGeneralSettings }: {
  onOpenGeneralSettings: () => void
  workspaces: Workspace[]
  onOpenWorkspace: (slug: string) => void
  onNewWorkspace: () => void
}) {
  const [dashboards, setDashboards] = useState<NamedDashboard[]>([])
  const [dashboardId, setDashboardId] = useState(DEFAULT_DASHBOARD_ID)
  const [locked, setLocked] = useEditingLock('dashboard', dashboardId)
  const [deleting, setDeleting] = useState<NamedDashboard | null>(null)
  const [editing, setEditing] = useState<'new' | 'rename' | null>(null)
  const [widgets, setWidgets] = useState<DashboardWidget[]>([])
  const [expanded, setExpanded] = useState<DashboardWidget | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(() => {
    try { return localStorage.getItem('dashboard-controls-collapsed:v1') === 'false' } catch { return false }
  })
  const controlsId = useId()
  const [layoutControlsContainer, setLayoutControlsContainer] = useState<HTMLDivElement | null>(null)
  const toggleControls = () => {
    const next = !controlsOpen
    setControlsOpen(next)
    try { localStorage.setItem('dashboard-controls-collapsed:v1', String(!next)) } catch { /* Keep the toggle usable when storage is unavailable. */ }
  }
  const galleryButton = useRef<HTMLButtonElement>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [projectFilter, setProjectFilter] = useState('all')
  const alive = useRef(true)
  useEffect(() => { if (locked) { setEditing(null); setDeleting(null) } }, [locked])

  const receiveSummary = (summary: WidgetSummary) => {
    setWidgets(previous => previous.map(widget => widget.id === summary.id ? { ...widget, ...summary } : widget).filter(widget => widget.pinnedAt !== null))
    setExpanded(previous => previous?.id === summary.id ? { ...previous, ...summary } : previous)
  }

  useEffect(() => {
    alive.current = true
    let active = true, generation = 0, timer: ReturnType<typeof setTimeout> | null = null
    const load = async () => {
      const current = ++generation
      try {
        const [catalog, result] = await Promise.all([api.dashboards(), api.dashboardWidgets(dashboardId)])
        if (!active || current !== generation) return
        setDashboards(catalog.dashboards)
        setWidgets(result.widgets)
        setExpanded(previous => {
          if (!previous) return null
          const current = result.widgets.find(widget => widget.id === previous.id)
          return current ?? (previous.pinnedAt === null ? previous : null)
        })
        setError(null)
      } catch (err) {
        if (!active || current !== generation) return
        if (err instanceof ApiClientError && err.status === 404 && dashboardId !== DEFAULT_DASHBOARD_ID) {
          generation++
          switchDashboard(DEFAULT_DASHBOARD_ID); setDeleting(null); setEditing(null)
        } else setError(err instanceof Error ? err.message : 'Unable to load dashboard')
      }
      finally { if (active && current === generation) setLoading(false) }
    }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'dashboard.deleted' && event.dashboardId === dashboardId) {
        generation++
        switchDashboard(DEFAULT_DASHBOARD_ID); setDeleting(null); setEditing(null)
        return
      }
      if (event.type === 'widget.updated') receiveSummary(event.widget)
      if (event.type === 'dashboard.layout.updated') setWidgets(previous => previous.map(widget => widget.dashboardId === event.dashboardId && widget.id === event.widgetId && widget.workspaceId === event.workspaceId && event.revision >= widget.layoutRevision ? { ...widget, layout: event.layout, layoutRevision: event.revision } : widget))
      if (!['hello', 'widget.updated', 'workspace.updated', 'dashboard.changed'].includes(event.type)) return
      generation++
      if (!timer) timer = setTimeout(() => { timer = null; void load() }, 50)
    })
    void load()
    return () => { active = false; alive.current = false; off(); if (timer) clearTimeout(timer) }
  }, [retry, dashboardId])

  const currentDashboard = dashboards.find(dashboard => dashboard.id === dashboardId)
  const switchDashboard = (id: string) => {
    if (id === dashboardId) return
    setDashboardId(id); setWidgets([]); setExpanded(null); setGalleryOpen(false); setLoading(true); setError(null); setProjectFilter('all')
  }
  const savedDashboard = (dashboard: NamedDashboard) => {
    setDashboards(previous => [...previous.filter(item => item.id !== dashboard.id), dashboard])
    switchDashboard(dashboard.id); setEditing(null); setRetry(value => value + 1)
  }

  const projects = [...new Map(widgets.map(widget => [widget.workspace.id, widget.workspace])).values()]
  const filter = projects.some(project => project.id === projectFilter) ? projectFilter : 'all'
  const galleryWidgets = filter === 'all' ? widgets : widgets.filter(widget => widget.workspaceId === filter)

  return <div data-testid="dashboard" className="flex h-dvh min-h-0 flex-col overflow-x-hidden overflow-y-auto bg-slate-50 text-slate-900 md:h-full md:overflow-hidden">
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 py-3 sm:px-8 sm:py-4">
      <div className="flex items-center gap-3"><img src="/brand/canvyard-logo-96.png?v=canvyard-1" alt="" width={36} height={36} className="h-9 w-9 shrink-0" /><div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Canvyard</p><h1 className="text-base font-semibold">Dashboards</h1></div></div>
      <div className="grid w-full grid-cols-2 items-center gap-2 sm:flex sm:w-auto [&>button]:min-h-11 [&>button]:justify-center sm:[&>button]:min-h-0">
        <button type="button" data-testid="general-settings-btn" onClick={onOpenGeneralSettings} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"><Settings className="h-3.5 w-3.5" />General settings</button>
        <ProjectPicker className="order-first col-span-2 w-full sm:order-none sm:w-auto" workspaces={workspaces} onSelectWorkspace={onOpenWorkspace} onOpenNewWorkspace={onNewWorkspace} />
        <button type="button" onClick={onNewWorkspace} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"><Plus className="h-3.5 w-3.5" />New project</button>
      </div>
    </header>
    <main className="flex min-h-0 flex-none flex-col md:flex-1">
      <div className="shrink-0 border-b border-slate-200 px-3 py-3 sm:px-8">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          {!controlsOpen && <h2 className="min-w-0 flex-1 break-words text-base font-semibold tracking-tight lg:flex-none">{currentDashboard?.name ?? 'Dashboard'}</h2>}
          <div id={`${controlsId}-controls`} hidden={!controlsOpen} className={controlsOpen ? 'order-2 flex min-w-0 basis-full flex-col gap-3 lg:order-none lg:flex-1 lg:basis-auto lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-2 [&_button]:min-h-11 lg:[&_button]:min-h-9' : 'hidden'}>
            <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
              <div className="grid min-w-0 grid-cols-2 items-center gap-2 lg:flex">
                <AppSelect aria-label="Switch dashboard" value={dashboardId} onValueChange={switchDashboard} disabled={dashboards.length === 0} className="min-h-9 w-full lg:max-w-56" options={dashboards.map(dashboard => ({ value: dashboard.id, label: dashboard.name }))} />
                <button type="button" onClick={() => setEditing('new')} className="flex min-h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-indigo-50"><Plus className="h-3.5 w-3.5" />New dashboard</button>
              </div>
              <div className="flex items-center gap-2">
                <EditingLockButton surface="dashboard" locked={locked} onChange={value => { setEditing(null); setDeleting(null); setLocked(value) }} />
                <button type="button" disabled={!currentDashboard || locked} onClick={() => setEditing('rename')} aria-label="Rename dashboard" title="Rename dashboard" className="cursor-pointer rounded-lg p-2 text-slate-500 hover:bg-indigo-50 disabled:opacity-50"><Pencil className="h-3.5 w-3.5" /></button>
                <button type="button" disabled={!currentDashboard || locked || dashboardId === DEFAULT_DASHBOARD_ID} onClick={() => { if (currentDashboard && !locked) setDeleting(currentDashboard) }} aria-label="Delete dashboard" title={dashboardId === DEFAULT_DASHBOARD_ID ? 'Default is kept as your home dashboard' : locked ? 'Unlock dashboard editing to delete' : 'Delete dashboard'} className="cursor-pointer rounded-lg p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-default disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-2 lg:ml-auto lg:flex-row lg:flex-wrap lg:items-center">
              <div className="grid min-w-0 grid-cols-2 items-center gap-2 lg:flex">
                {widgets.length > 0 && <><span className="whitespace-nowrap text-xs text-slate-400">{widgets.length} {widgets.length === 1 ? 'widget' : 'widgets'} · {projects.length} {projects.length === 1 ? 'project' : 'projects'}</span><AppSelect aria-label="Filter by project" value={filter} onValueChange={setProjectFilter} className="min-h-9 w-full lg:max-w-56" options={[{ value: 'all', label: 'All projects' }, ...projects.map(project => ({ value: project.id, label: project.name }))]} /></>}
              </div>
              <div className="grid grid-cols-2 items-center gap-2 lg:flex [&_button]:justify-center [&_button]:whitespace-nowrap">
                <button ref={galleryButton} type="button" disabled={loading || galleryWidgets.length === 0} onClick={() => setGalleryOpen(true)} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs font-medium text-indigo-600 hover:bg-indigo-50 disabled:cursor-default disabled:opacity-40"><GalleryHorizontalEnd className="h-4 w-4" />Widget gallery</button>
                <div ref={setLayoutControlsContainer} className="[&>button]:w-full" />
              </div>
            </div>
          </div>
          <button type="button" aria-expanded={controlsOpen} aria-controls={`${controlsId}-controls`} onClick={toggleControls} className="ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-500 hover:bg-indigo-50 hover:text-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500">
            <ChevronRight aria-hidden="true" className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${controlsOpen ? '-rotate-90' : 'rotate-90'}`} />{controlsOpen ? 'Collapse controls' : 'Expand controls'}
          </button>
        </div>
        {error && <div role="alert" className="my-5 flex flex-wrap items-center gap-3 rounded-xl border border-rose-200 bg-white px-4 py-3 text-xs text-rose-700">{error}<button type="button" onClick={() => setRetry(value => value + 1)} className="cursor-pointer font-semibold underline">Retry</button></div>}
      </div>
      {loading ? <p role="status" className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading pinned widgets…</p> : widgets.length === 0 ? (
          <section className="mx-5 mb-6 overflow-auto rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center sm:mx-8"><div className="flex flex-col items-center">
            <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500"><Pin className="h-6 w-6" /></span>
            <h3 className="text-base font-semibold">Bring your widgets together</h3>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-500">Open a widget in any project and choose <strong className="font-medium text-slate-700">Pin to…</strong>, then select this dashboard. A widget can appear on several dashboards, each with its own layout.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">{workspaces.slice(0, 4).map(workspace => <button key={workspace.id} type="button" onClick={() => onOpenWorkspace(workspace.slug)} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:border-indigo-200 hover:bg-indigo-50"><FolderOpen className="h-3.5 w-3.5" />{workspace.name}<ProjectAttentionIndicator workspaceId={workspace.id} /><ArrowUpRight className="h-3.5 w-3.5 text-slate-400" /></button>)}</div>
          </div></section>
        ) : <DashboardCanvas key={dashboardId} widgets={widgets} filter={filter} locked={locked} controlsContainer={layoutControlsContainer} onExpand={setExpanded} onOpenWorkspace={onOpenWorkspace} onSummary={receiveSummary} onError={message => { if (alive.current) setError(message) }} />}
    </main>
    {deleting && !locked && <DeleteDashboardDialog dashboard={deleting} onClose={() => setDeleting(null)} onDeleted={() => {
      setDashboards(previous => previous.filter(dashboard => dashboard.id !== deleting.id))
      setDeleting(null); switchDashboard(DEFAULT_DASHBOARD_ID)
    }} />}
    {editing && <DashboardNameDialog dashboard={editing === 'rename' ? currentDashboard : undefined} onClose={() => setEditing(null)} onSaved={savedDashboard} />}
    {expanded && <WidgetDialog
      key={`${expanded.workspaceId}:${expanded.id}`}
      workspace={expanded.workspace}
      id={expanded.id}
      onClose={() => setExpanded(null)}
      onUpdate={receiveSummary}
      onOpenProject={() => onOpenWorkspace(expanded.workspace.slug)}
    />}
    {galleryOpen && <WidgetGallery widgets={galleryWidgets} onClose={() => setGalleryOpen(false)} onSummary={receiveSummary} onOpenWorkspace={onOpenWorkspace} onReturnFocus={() => galleryButton.current?.focus()} />}
  </div>
}
