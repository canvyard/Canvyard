import { useId, useState } from 'react'
import { ListTodo, MessagesSquare, FolderOpen, Settings, LayoutDashboard, Ellipsis } from 'lucide-react'
import type { Workspace } from '@canvyard/shared'
import { useValue } from '../engine/index.ts'
import { projectChatWorkspaceAtom, saveStatusAtom } from '../../state/appState'
import { useDaemonConnection } from '../../api/useDaemonConnection'
import { ProjectPicker } from '../../features/workspace/ProjectPicker'

export interface TopBarProps {
  workspaces: Workspace[]
  activeWorkspace: Workspace
  onSelectWorkspace: (slug: string) => void
  onOpenNewWorkspace: () => void
  onRenameWorkspace: (name: string) => Promise<void>
  onDeleteWorkspace: () => void
  onOpenProjectSettings: () => void
  onOpenGeneralSettings: () => void
  onOpenProjectFiles: () => void
  onOpenTasks: () => void
  onOpenDashboard: () => void
}

export function TopBar({
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onOpenNewWorkspace,
  onRenameWorkspace,
  onDeleteWorkspace,
  onOpenProjectSettings,
  onOpenGeneralSettings,
  onOpenProjectFiles,
  onOpenTasks,
  onOpenDashboard,
}: TopBarProps) {
  const [controlsOpen, setControlsOpen] = useState(false)
  const controlsId = useId()

  const saveStatus = useValue('saveStatus', () => saveStatusAtom.get(), [])
  const socketState = useDaemonConnection()

  return (
    <div
      data-testid="workspace-toolbar"
      className="pointer-events-auto relative z-[400] flex w-full shrink-0 flex-col gap-2 whitespace-nowrap border-b border-slate-200/80 bg-slate-50 p-2 md:flex-row md:flex-wrap md:items-center md:justify-center md:gap-1.5 md:py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2 md:contents">
        {/* Workspace switcher + inline rename */}
        <button type="button" data-testid="open-dashboard" onClick={onOpenDashboard} className="md:order-1 flex min-h-11 min-w-11 justify-center md:min-h-0 md:min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"><LayoutDashboard className="h-4 w-4" /><span className="sr-only md:not-sr-only">Dashboard</span></button>
        <ProjectPicker
          className="min-w-0 flex-1 md:order-2 md:flex-none"
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={onSelectWorkspace}
          onOpenNewWorkspace={onOpenNewWorkspace}
          onRenameWorkspace={onRenameWorkspace}
          onDeleteWorkspace={onDeleteWorkspace}
        />
        <button type="button" aria-label="Project controls" aria-expanded={controlsOpen} aria-controls={controlsId} onClick={() => setControlsOpen(value => !value)} className={`flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border md:hidden ${controlsOpen ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'}`}><Ellipsis className="h-5 w-5" /></button>
      </div>

      <div className="grid grid-cols-[1.4fr_1fr] gap-2 md:contents [&>button]:min-h-11 [&>button]:justify-center md:[&>button]:min-h-0">
        <button type="button" data-testid="project-chat-btn" onClick={() => projectChatWorkspaceAtom.set(projectChatWorkspaceAtom.get() === activeWorkspace.id ? null : activeWorkspace.id)} className="md:order-7 flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"><MessagesSquare className="h-3.5 w-3.5" />Project Chat</button>

        <button type="button" data-testid="tasks-btn" onClick={onOpenTasks} className="md:order-6 flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><ListTodo className="h-3.5 w-3.5 text-indigo-600" />Tasks</button>
      </div>
      <div id={controlsId} className={`${controlsOpen ? 'grid' : 'hidden'} min-w-0 grid-cols-2 gap-2 border-t border-slate-200 pt-2 md:contents [&>button]:min-h-11 [&>button]:min-w-0 md:[&>button]:min-h-0`}>
        <button type="button" data-testid="project-folder-btn" onClick={onOpenProjectSettings}
          title="Project settings"
          aria-label="Project settings"
          className="md:order-4 flex max-w-[calc(100vw-1rem)] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50">
          <Settings className="h-3.5 w-3.5 shrink-0 text-indigo-600" /><span>Project settings</span>
        </button>
        <button type="button" data-testid="project-files-btn" onClick={onOpenProjectFiles} className="md:order-5 flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><FolderOpen className="h-3.5 w-3.5 text-indigo-600" />Files</button>

        <button type="button" data-testid="general-settings-btn" onClick={onOpenGeneralSettings} className="md:order-3 flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><Settings className="h-3.5 w-3.5 text-slate-500" />General settings</button>

      </div>
      {/* Sync & WebSocket status indicator */}
      <div
        data-testid="sync-status"
        role="status"
        title={socketState !== 'connected' ? 'Live updates are reconnecting. Agents may continue working in the daemon.' : undefined}
        className="md:order-8 flex items-center justify-end gap-1.5 px-1 text-[10px] text-slate-500 md:justify-start md:rounded-lg md:border md:border-slate-200/80 md:bg-white/90 md:px-2.5 md:py-1.5 md:text-[11px] md:shadow-xs md:backdrop-blur-sm"
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            socketState !== 'connected'
              ? 'bg-amber-500'
              : saveStatus === 'error'
                ? 'bg-rose-500'
                : saveStatus === 'saving'
                  ? 'bg-indigo-500 animate-pulse'
                  : 'bg-emerald-500'
          }`}
        />
        <span>
          {socketState !== 'connected'
            ? 'Live updates reconnecting…'
            : saveStatus === 'error'
              ? 'Save error'
              : saveStatus === 'saving'
                ? 'Saving…'
                : 'Saved'}
        </span>
      </div>
    </div>
  )
}
