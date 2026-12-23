import { dropdownControlClassName, dropdownHeadingClassName, dropdownItemClassName, dropdownSelectedItemClassName, dropdownUnselectedItemClassName, dropdownTriggerClassName } from '../../ui/dropdownStyles'
import { useEffect, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DropdownPopover } from '../../ui/DropdownPopover'
import { Check, ChevronDown, Layers, Pencil, Plus, Trash2 } from 'lucide-react'
import type { Workspace } from '@canvyard/shared'
import { ProjectAttentionIndicator } from './ProjectAttention'

export function ProjectPicker({ className = '', workspaces, activeWorkspace, onSelectWorkspace, onOpenNewWorkspace, onRenameWorkspace, onDeleteWorkspace, onOpen }: {
  className?: string
  workspaces: Workspace[]
  activeWorkspace?: Workspace
  onSelectWorkspace: (slug: string) => void
  onOpenNewWorkspace: () => void
  onRenameWorkspace?: (name: string) => Promise<void>
  onDeleteWorkspace?: () => void
  onOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState(activeWorkspace?.name ?? '')
  const skipFocusRestore = useRef(false)
  const canRename = Boolean(activeWorkspace && onRenameWorkspace)

  useEffect(() => {
    setDraftName(activeWorkspace?.name ?? '')
    setRenaming(false)
    setOpen(false)
  }, [activeWorkspace?.id, activeWorkspace?.name])

  const commitRename = async () => {
    setRenaming(false)
    const trimmed = draftName.trim()
    if (!trimmed || trimmed === activeWorkspace?.name) {
      setDraftName(activeWorkspace?.name ?? '')
      return
    }
    await onRenameWorkspace?.(trimmed)
  }

  return <Popover.Root open={open} onOpenChange={next => { if (next) { skipFocusRestore.current = false; onOpen?.() } setOpen(next) }}>
    <div className={`relative flex min-w-0 max-w-full items-center md:max-w-72 ${dropdownControlClassName} ${className}`}>
      {renaming ? <input
        autoFocus
        aria-label="Project name"
        value={draftName}
        onChange={event => setDraftName(event.target.value)}
        onBlur={() => void commitRename()}
        onKeyDown={event => {
          if (event.key === 'Enter') void commitRename()
          if (event.key === 'Escape') {
            setDraftName(activeWorkspace?.name ?? '')
            setRenaming(false)
          }
        }}
        className="w-44 max-w-[calc(100vw-6rem)] rounded-l-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 outline-none ring-2 ring-indigo-500"
      /> : <Popover.Trigger asChild><button
        type="button"
        data-testid="workspace-switcher"
        aria-label={activeWorkspace ? `Switch project: ${activeWorkspace.name}` : 'Open project'}
        className={`${dropdownTriggerClassName} flex-1 ${canRename ? 'rounded-l-lg' : 'rounded-lg'}`}
      >
        <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
        <span className="min-w-0 flex-1 truncate text-left">{activeWorkspace?.name ?? 'Open a project…'}</span>
        {activeWorkspace && <ProjectAttentionIndicator workspaceId={activeWorkspace.id} />}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button></Popover.Trigger>}

      {canRename && <button
        type="button"
        title="Rename project"
        onClick={() => {
          skipFocusRestore.current = true
          setOpen(false)
          setDraftName(activeWorkspace?.name ?? '')
          setRenaming(true)
        }}
        className="flex min-h-11 min-w-8 cursor-pointer items-center justify-center self-stretch rounded-r-lg border-l border-slate-200/80 px-2 py-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800 md:min-h-0"
      ><Pencil className="h-3 w-3" /></button>}

    </div>

    <DropdownPopover role="group" aria-label="Projects" align="start" className="flex w-[max(15rem,var(--radix-popover-trigger-width))] flex-col"
      onCanvasPointerDownOutside={() => setOpen(false)}
      onCloseAutoFocus={event => { if (skipFocusRestore.current) event.preventDefault() }}
    >
      <div className={`${dropdownHeadingClassName} shrink-0`}>Projects</div>
      <div className="min-h-0 max-h-60 overflow-y-auto">
        {workspaces.map(workspace => {
          const isCurrent = workspace.id === activeWorkspace?.id
          return <button
            key={workspace.id}
            type="button"
            aria-current={isCurrent ? 'page' : undefined}
            onClick={() => {
              setOpen(false)
              if (!isCurrent) onSelectWorkspace(workspace.slug)
            }}
            className={`${dropdownItemClassName} ${isCurrent ? dropdownSelectedItemClassName : dropdownUnselectedItemClassName}`}
          >
            <div className="min-w-0"><div className="flex items-center gap-1.5"><span className="truncate">{workspace.name}</span><ProjectAttentionIndicator workspaceId={workspace.id} /></div><div className="truncate font-mono text-[10px] text-slate-400">/{workspace.slug}</div></div>
            {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" />}
          </button>
        })}
      </div>
      <div className="mt-1 shrink-0 border-t border-slate-100 pt-1">
        <button type="button" data-testid="new-workspace-btn" onClick={() => { skipFocusRestore.current = true; setOpen(false); onOpenNewWorkspace() }} className="app-dropdown-item flex w-full cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50/70"><Plus className="h-3.5 w-3.5" />New project…</button>
        {activeWorkspace && onDeleteWorkspace && <button type="button" data-testid="delete-workspace-btn" onClick={() => { skipFocusRestore.current = true; setOpen(false); onDeleteWorkspace() }} className="app-dropdown-item flex w-full cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" />Delete project…</button>}
      </div>
    </DropdownPopover>
  </Popover.Root>
}
