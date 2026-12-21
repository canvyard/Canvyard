import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import type { BackgroundStyle, Workspace } from '@canvyard/shared'
import { api } from './api/rest'
import { daemonSocket } from './api/socket'
import { CanvasView } from './canvas/CanvasView'
import { TopBar } from './canvas/ui/TopBar'
import { ContextEditorModal } from './features/workspace/ContextEditorModal'
import { NewWorkspaceDialog } from './features/workspace/NewWorkspaceDialog'
import { DeleteWorkspaceDialog } from './features/workspace/DeleteWorkspaceDialog'
import { WorkspaceProjectDialog } from './features/workspace/WorkspaceProjectDialog'
import { ProjectEnvEditorModal } from './features/workspace/ProjectEnvEditorModal'
import { ProjectFilesDialog } from './features/workspace/ProjectFilesDialog'
import { RoleLibraryDialog } from './features/collaboration/RoleLibraryDialog'
import { TaskBoardDialog } from './features/collaboration/TaskBoardDialog'
import { Dashboard } from './features/dashboard/Dashboard'
import { useWorkspaceRoute } from './lib/router'
import { activeBackgroundAtom, activeWorkspaceAtom, localAgentsAtom } from './state/appState'
import { useDesktopNotifications } from './features/notifications/useDesktopNotifications'
import type { NotificationTarget } from './features/notifications/desktopNotifications'

export function App() {
  const { slug, isDashboard, navigate, navigateDashboard } = useWorkspaceRoute()
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [newWsOpen, setNewWsOpen] = useState(false)
  const [deletingWorkspace, setDeletingWorkspace] = useState<Workspace | null>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const [rolesOpen, setRolesOpen] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [envOpen, setEnvOpen] = useState(false)
  const [notificationChat, setNotificationChat] = useState<(NotificationTarget & { requestId: string }) | null>(null)
  const [notificationError, setNotificationError] = useState<string | null>(null)
  const notificationNavigation = useRef(0)
  const handleNotificationOpen = useCallback((target: NotificationTarget) => {
    const request = ++notificationNavigation.current
    setNotificationError(null)
    void api.listWorkspaces().then(result => {
      if (request !== notificationNavigation.current) return
      setWorkspaces(result.workspaces)
      const workspace = result.workspaces.find(w => w.id === target.workspaceId)
      if (!workspace) { setNotificationError('This notification’s project is no longer available.'); return }
      setContextOpen(false); setProjectOpen(false); setEnvOpen(false); setRolesOpen(false); setTasksOpen(false); setNewWsOpen(false); setDeletingWorkspace(null)
      setNotificationChat({ ...target, requestId: crypto.randomUUID() })
      navigate(workspace.slug)
    }).catch(() => { if (request === notificationNavigation.current) setNotificationError('Unable to open the agent’s project. Check the daemon connection and try again.') })
  }, [navigate])
  const notifications = useDesktopNotifications(workspaces, handleNotificationOpen)
  const handleNotificationChat = useCallback((requestId: string, found: boolean) => {
    setNotificationChat(previous => previous?.requestId === requestId ? null : previous)
    if (!found) setNotificationError('This agent card is no longer on the canvas. Its task may have been settled or removed.')
  }, [])

  useEffect(() => daemonSocket.subscribe(message => {
    if (message.type === 'workspace.updated') setWorkspaces(previous => previous.some(workspace => workspace.id === message.workspace.id) ? previous.map(workspace => workspace.id === message.workspace.id ? message.workspace : workspace) : [...previous,message.workspace])
    if (message.type === 'workspace.deleted') {
      setWorkspaces(previous => previous.filter(workspace => workspace.id !== message.workspaceId))
      setDeletingWorkspace(previous => previous?.id === message.workspaceId ? null : previous)
      setContextOpen(false)
      setProjectOpen(false)
      setEnvOpen(false)
    }
  }), [])

  useEffect(() => {
    let cancelled = false
    void api.listAgents().then(result => { if (!cancelled) localAgentsAtom.set(result.agents) })
      .catch(() => { if (!cancelled) localAgentsAtom.set([]) })
    return () => { cancelled = true }
  }, [])

  // Load workspace list
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api
      .listWorkspaces()
      .then((res) => {
        if (cancelled) return
        setWorkspaces(res.workspaces)
        setError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Unable to reach local Canvyard daemon')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const activeWorkspace = useMemo<Workspace | null>(() => {
    if (workspaces.length === 0) return null
    if (slug) {
      const found = workspaces.find((w) => w.slug === slug)
      if (found) return found
    }
    return workspaces[0] ?? null
  }, [workspaces, slug])

  useEffect(() => { setRolesOpen(false); setTasksOpen(false); setFilesOpen(false) }, [activeWorkspace?.id, isDashboard])

  // Canonicalize URL to `/w/:slug` and record `lastOpenedAt`
  useEffect(() => {
    if (isDashboard || !activeWorkspace) {
      activeWorkspaceAtom.set(null)
      setContextOpen(false)
      setProjectOpen(false)
      setEnvOpen(false)
      if (!isDashboard && !loading && !error) navigateDashboard()
      return
    }
    if (slug !== activeWorkspace.slug) {
      navigate(activeWorkspace.slug, true)
    }
    activeWorkspaceAtom.set(activeWorkspace)
    activeBackgroundAtom.set(activeWorkspace.background)
    void api.updateWorkspace(activeWorkspace.id, { touchOpened: true }).catch(() => {})
  }, [activeWorkspace, slug, isDashboard, navigate, navigateDashboard, loading, error])

  const handleCreateWorkspace = useCallback(
    async (name: string, projectDir: string | null) => {
      const { workspace } = await api.createWorkspace({ name, projectDir })
      setWorkspaces((prev) => [workspace, ...prev])
      navigate(workspace.slug)
    },
    [navigate],
  )

  const handleRenameWorkspace = useCallback(
    async (name: string) => {
      if (!activeWorkspace) return
      const { workspace } = await api.updateWorkspace(activeWorkspace.id, { name })
      setWorkspaces((prev) => prev.map((w) => (w.id === workspace.id ? workspace : w)))
    },
    [activeWorkspace],
  )

  const handleOpenDashboardWorkspace = useCallback((nextSlug: string) => {
    if (workspaces.some(workspace => workspace.slug === nextSlug)) { navigate(nextSlug); return }
    // A pin can arrive from a project created in another browser tab after this
    // app loaded. Load its full workspace before resolving the canvas route.
    void api.listWorkspaces().then(result => {
      setWorkspaces(result.workspaces)
      if (result.workspaces.some(workspace => workspace.slug === nextSlug)) navigate(nextSlug)
      else setError('This project is no longer available.')
    }).catch(err => setError(err instanceof Error ? err.message : 'Unable to open project'))
  }, [workspaces, navigate])

  const handleChangeBackground = useCallback(
    async (background: BackgroundStyle) => {
      if (!activeWorkspace) return
      // Optimistic update for instant feedback
      activeBackgroundAtom.set(background)
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === activeWorkspace.id ? { ...w, background } : w)),
      )
      const { workspace } = await api.updateWorkspace(activeWorkspace.id, { background })
      setWorkspaces((prev) => prev.map((w) => (w.id === workspace.id ? workspace : w)))
    },
    [activeWorkspace],
  )

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center gap-2.5 bg-slate-50 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
        Connecting to Canvyard daemon…
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-slate-50 px-6 text-center">
        <AlertCircle className="h-7 w-7 text-rose-500" />
        <div className="text-sm font-semibold text-slate-800">Daemon unavailable</div>
        <p className="max-w-md text-xs text-slate-500">
          {error ?? 'No project available.'} Make sure the local daemon is running on port 4317 (
          <code className="rounded bg-slate-200/70 px-1 py-0.5 font-mono">pnpm dev</code>).
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="cursor-pointer rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {notificationError && <div role="alert" className="flex shrink-0 items-center justify-between gap-3 bg-amber-50 px-4 py-2 text-xs text-amber-900">{notificationError}<button type="button" onClick={() => setNotificationError(null)} className="cursor-pointer underline">Dismiss</button></div>}
      {isDashboard || !activeWorkspace ? <Dashboard notifications={notifications} workspaces={workspaces} onOpenWorkspace={handleOpenDashboardWorkspace} onNewWorkspace={() => setNewWsOpen(true)} /> : <>
      <TopBar
        notifications={notifications}
        workspaces={workspaces}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={(nextSlug) => navigate(nextSlug)}
        onOpenNewWorkspace={() => setNewWsOpen(true)}
        onRenameWorkspace={handleRenameWorkspace}
        onDeleteWorkspace={() => setDeletingWorkspace(activeWorkspace)}
        onChangeBackground={handleChangeBackground}
        onOpenContextEditor={() => setContextOpen(true)}
        onOpenProjectSettings={() => setProjectOpen(true)}
        onOpenProjectFiles={() => setFilesOpen(true)}
        onOpenEnvEditor={() => setEnvOpen(true)}
        onOpenRoles={() => setRolesOpen(true)}
        onOpenTasks={() => setTasksOpen(true)}
        onOpenDashboard={() => {
          setContextOpen(false)
          setProjectOpen(false)
          setEnvOpen(false)
          navigateDashboard()
        }}
      />

      <div className="relative min-h-0 flex-1">
        <CanvasView key={activeWorkspace.id} workspace={activeWorkspace} notificationChat={notificationChat?.workspaceId === activeWorkspace.id ? notificationChat : null} onNotificationChat={handleNotificationChat} />
      </div>
      </>}

      <NewWorkspaceDialog
        open={newWsOpen}
        onOpenChange={setNewWsOpen}
        onCreate={handleCreateWorkspace}
      />

      {deletingWorkspace && <DeleteWorkspaceDialog key={deletingWorkspace.id} workspace={deletingWorkspace} onClose={() => setDeletingWorkspace(null)} onDelete={async () => {
        await api.deleteWorkspace(deletingWorkspace.id)
        setWorkspaces(previous => previous.filter(workspace => workspace.id !== deletingWorkspace.id))
      }} />}

      {activeWorkspace && <>
      {!isDashboard && filesOpen && <ProjectFilesDialog key={`${activeWorkspace.id}:${activeWorkspace.projectDir ?? ''}`} workspace={activeWorkspace} onClose={() => setFilesOpen(false)} />}
      {!isDashboard && rolesOpen && <RoleLibraryDialog key={activeWorkspace.id} workspaceId={activeWorkspace.id} onClose={() => setRolesOpen(false)} />}
      {!isDashboard && tasksOpen && <TaskBoardDialog key={activeWorkspace.id} workspaceId={activeWorkspace.id} onClose={() => setTasksOpen(false)} />}
      <ContextEditorModal
        workspace={activeWorkspace}
        open={contextOpen}
        onOpenChange={setContextOpen}
      />
      <WorkspaceProjectDialog workspace={activeWorkspace} open={projectOpen} onOpenChange={setProjectOpen} onSave={async (projectDir, hermesModel, hermesProfile) => {
        const { workspace } = await api.updateWorkspace(activeWorkspace.id, { projectDir, hermesModel, hermesProfile })
        setWorkspaces(previous => previous.map(item => item.id === workspace.id ? workspace : item))
      }} />
      {envOpen && <ProjectEnvEditorModal
        key={`${activeWorkspace.id}:${activeWorkspace.projectDir ?? ''}`}
        workspace={activeWorkspace}
        onClose={() => setEnvOpen(false)}
      />}
      </>}
    </div>
  )
}
