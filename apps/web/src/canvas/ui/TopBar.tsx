import { dropdownControlClassName, dropdownHeadingClassName, dropdownTriggerClassName } from '../../ui/dropdownStyles'
import { useId, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DropdownPopover } from '../../ui/DropdownPopover'
import { useValue } from '../engine/index.ts'
import {
  Users,
  ListTodo,
  MessagesSquare,
  FileText,
  FolderOpen,
  Settings,
  Grid3X3,
  Grip,
  Square,
  Settings2,
  LayoutDashboard,
  Ellipsis,
} from 'lucide-react'
import type { BackgroundPattern, BackgroundStyle, Workspace } from '@canvyard/shared'
import { projectChatWorkspaceAtom, saveStatusAtom } from '../../state/appState'
import { useDaemonConnection } from '../../api/useDaemonConnection'
import { ProjectPicker } from '../../features/workspace/ProjectPicker'
import { NotificationSettings } from '../../features/notifications/NotificationSettings'
import type { DesktopNotificationSettings } from '../../features/notifications/useDesktopNotifications'
import { useEditingLock } from '../../state/useEditingLock'
import { EditingLockButton } from '../../ui/EditingLockButton'
import { VersionControl } from '../../features/updates/UpdateProvider'

const BG_SWATCHES = [
  { label: 'Paper', color: '#f8f9fa' },
  { label: 'Warm', color: '#faf7f2' },
  { label: 'Mist', color: '#f1f5f9' },
  { label: 'Pure', color: '#ffffff' },
  { label: 'Slate', color: '#0f172a' },
] as const

const PATTERNS: { id: BackgroundPattern; label: string; icon: typeof Grip }[] = [
  { id: 'dots', label: 'Dots', icon: Grip },
  { id: 'lines', label: 'Grid', icon: Grid3X3 },
  { id: 'blank', label: 'Blank', icon: Square },
]

export interface TopBarProps {
  notifications: DesktopNotificationSettings
  workspaces: Workspace[]
  activeWorkspace: Workspace
  onSelectWorkspace: (slug: string) => void
  onOpenNewWorkspace: () => void
  onRenameWorkspace: (name: string) => Promise<void>
  onDeleteWorkspace: () => void
  onChangeBackground: (bg: BackgroundStyle) => Promise<void>
  onOpenContextEditor: () => void
  onOpenProjectSettings: () => void
  onOpenProjectFiles: () => void
  onOpenEnvEditor: () => void
  onOpenRoles: () => void
  onOpenTasks: () => void
  onOpenDashboard: () => void
}

export function TopBar({
  notifications,
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onOpenNewWorkspace,
  onRenameWorkspace,
  onDeleteWorkspace,
  onChangeBackground,
  onOpenContextEditor,
  onOpenProjectSettings,
  onOpenProjectFiles,
  onOpenEnvEditor,
  onOpenRoles,
  onOpenTasks,
  onOpenDashboard,
}: TopBarProps) {
  const [bgOpen, setBgOpen] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(false)
  const controlsId = useId()
  const [locked, setLocked] = useEditingLock('canvas', activeWorkspace.id)

  const saveStatus = useValue('saveStatus', () => saveStatusAtom.get(), [])
  const socketState = useDaemonConnection()

  return (
    <div
      data-testid="workspace-toolbar"
      className="pointer-events-auto relative z-[400] flex w-full shrink-0 flex-col gap-2 whitespace-nowrap border-b border-slate-200/80 bg-slate-50 p-2 md:flex-row md:flex-wrap md:items-center md:justify-center md:gap-1.5 md:py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2 md:contents">
        {/* Workspace switcher + inline rename */}
        <button type="button" data-testid="open-dashboard" onClick={onOpenDashboard} className="flex min-h-11 min-w-11 justify-center md:min-h-0 md:min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"><LayoutDashboard className="h-4 w-4" /><span className="sr-only md:not-sr-only">Dashboard</span></button>
        <ProjectPicker
          className="min-w-0 flex-1 md:flex-none"
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={onSelectWorkspace}
          onOpenNewWorkspace={onOpenNewWorkspace}
          onRenameWorkspace={onRenameWorkspace}
          onDeleteWorkspace={onDeleteWorkspace}
          onOpen={() => setBgOpen(false)}
        />
        <button type="button" aria-label="Project controls" aria-expanded={controlsOpen} aria-controls={controlsId} onClick={() => { setBgOpen(false); setControlsOpen(value => !value) }} className={`flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border md:hidden ${controlsOpen ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'}`}><Ellipsis className="h-5 w-5" /></button>
      </div>

      <div className="grid grid-cols-[1.4fr_1fr_1fr] gap-2 md:contents [&>button]:min-h-11 [&>button]:justify-center md:[&>button]:min-h-0">
        <button type="button" data-testid="project-chat-btn" onClick={() => projectChatWorkspaceAtom.set(projectChatWorkspaceAtom.get() === activeWorkspace.id ? null : activeWorkspace.id)} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"><MessagesSquare className="h-3.5 w-3.5" />Project Chat</button>
        <button type="button" data-testid="roles-btn" onClick={onOpenRoles} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><Users className="h-3.5 w-3.5 text-indigo-600" />Roles</button>
        <button type="button" data-testid="tasks-btn" onClick={onOpenTasks} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><ListTodo className="h-3.5 w-3.5 text-indigo-600" />Tasks</button>
      </div>
      <div id={controlsId} className={`${controlsOpen ? 'grid' : 'hidden'} min-w-0 grid-cols-2 gap-2 border-t border-slate-200 pt-2 md:contents [&>button]:min-h-11 [&>button]:min-w-0 md:[&>button]:min-h-0`}>
        <button type="button" data-testid="project-folder-btn" onClick={onOpenProjectSettings}
          title="Project settings"
          aria-label="Project settings"
          className="flex max-w-[calc(100vw-1rem)] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50">
          <Settings className="h-3.5 w-3.5 shrink-0 text-indigo-600" /><span>Project settings</span>
        </button>
        <button type="button" data-testid="project-files-btn" onClick={onOpenProjectFiles} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><FolderOpen className="h-3.5 w-3.5 text-indigo-600" />Files</button>

        {/* Workspace / project context editor button */}
        <button
          type="button"
          data-testid="context-editor-btn"
          onClick={onOpenContextEditor}
          className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white/95 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-sm hover:bg-slate-50"
        >
          <FileText className="h-3.5 w-3.5 text-slate-500" />
          {activeWorkspace.projectDir ? 'Project context' : 'CONTEXT.md'}
        </button>

        <button
          type="button"
          data-testid="project-env-btn"
          onClick={onOpenEnvEditor}
          title="Edit the .env file in this project's folder"
          className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50"
        >
          <Settings2 className="h-3.5 w-3.5 text-slate-500" />
          .env
        </button>

        {/* Canvas background switcher */}
        <EditingLockButton surface="canvas" locked={locked} onChange={value => { setBgOpen(false); setLocked(value) }} />
        <NotificationSettings settings={notifications} />
        <Popover.Root open={bgOpen && !locked} onOpenChange={setBgOpen}>
          <Popover.Trigger asChild><button
            type="button"
            data-testid="background-picker-btn"
            disabled={locked}
            className={`${dropdownControlClassName} ${dropdownTriggerClassName}`}
          >
            <span
              style={{ backgroundColor: activeWorkspace.background.color }}
              className="h-3 w-3 rounded-full border border-slate-300"
            />
            <span className="capitalize">{activeWorkspace.background.pattern}</span>
          </button></Popover.Trigger>

          <DropdownPopover aria-label="Canvas background" data-testid="background-picker-menu" align="end" className="w-52" onCanvasPointerDownOutside={() => setBgOpen(false)}>
            <div className={dropdownHeadingClassName}>
              Pattern
            </div>
            <div className="grid grid-cols-3 gap-1 px-3">
              {PATTERNS.map((p) => {
                const Icon = p.icon
                const active = activeWorkspace.background.pattern === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`bg-pattern-${p.id}`}
                    onClick={() =>
                      void onChangeBackground({
                        pattern: p.id,
                        color: activeWorkspace.background.color,
                      })
                    }
                    className={`flex cursor-pointer flex-col items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                      active
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {p.label}
                  </button>
                )
              })}
            </div>

            <div className={`${dropdownHeadingClassName} mt-2.5`}>
              Surface Color
            </div>
            <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
              {BG_SWATCHES.map((swatch) => {
                const active =
                  activeWorkspace.background.color.toLowerCase() === swatch.color.toLowerCase()
                return (
                  <button
                    key={swatch.color}
                    type="button"
                    title={swatch.label}
                    onClick={() =>
                      void onChangeBackground({
                        pattern: activeWorkspace.background.pattern,
                        color: swatch.color,
                      })
                    }
                    style={{ backgroundColor: swatch.color }}
                    className={`h-6 w-6 cursor-pointer rounded-full border transition-transform ${
                      active ? 'scale-110 border-indigo-600 ring-2 ring-indigo-300' : 'border-slate-300'
                    }`}
                  />
                )
              })}
            </div>
          </DropdownPopover>
        </Popover.Root>

      </div>
      {/* Sync & WebSocket status indicator */}
      <VersionControl />
      <div
        data-testid="sync-status"
        role="status"
        title={socketState !== 'connected' ? 'Live updates are reconnecting. Agents may continue working in the daemon.' : undefined}
        className="flex items-center justify-end gap-1.5 px-1 text-[10px] text-slate-500 md:justify-start md:rounded-lg md:border md:border-slate-200/80 md:bg-white/90 md:px-2.5 md:py-1.5 md:text-[11px] md:shadow-xs md:backdrop-blur-sm"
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
