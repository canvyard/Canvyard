import { useEffect, useId, useState, type ComponentType, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronDown, Settings, X } from 'lucide-react'

export interface SettingsSection {
  id: string
  label: string
  group: string
  icon: ComponentType<{ className?: string }>
}

export function SettingsDialog({ title, description, open, onOpenChange, sections, selected, onSelect, busy = false, children }: {
  title: string
  description: string
  open: boolean
  onOpenChange: (open: boolean) => void
  sections: SettingsSection[]
  selected: string
  onSelect: (id: string) => void
  busy?: boolean
  children: ReactNode
}) {
  const editorId = useId()
  const [collapsed, setCollapsed] = useState<string[]>([])
  useEffect(() => { if (open) setCollapsed([]) }, [open])
  const groups = [...new Set(sections.map(section => section.group))]
  return <Dialog.Root open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content data-testid="settings-dialog" className="fixed left-1/2 top-1/2 z-[510] flex h-[min(88dvh,52rem)] w-[calc(100vw-1rem)] max-w-6xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0"><Dialog.Title className="flex items-center gap-2 text-base font-semibold text-slate-900"><Settings className="h-5 w-5 shrink-0 text-indigo-600" />{title}</Dialog.Title><Dialog.Description className="mt-1 truncate text-xs text-slate-500">{description}</Dialog.Description></div>
          <Dialog.Close disabled={busy} aria-label={`Close ${title.toLowerCase()}`} className="cursor-pointer rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50"><X className="h-5 w-5" /></Dialog.Close>
        </header>
        <div className="flex min-h-0 flex-1">
          <nav aria-label={`${title} sections`} className="w-36 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50/80 p-2 sm:w-56 sm:p-3">
            {groups.map(group => <div key={group} className="mb-5">
              <button type="button" aria-expanded={!collapsed.includes(group)} onClick={() => setCollapsed(previous => previous.includes(group) ? previous.filter(item => item !== group) : [...previous, group])} className="mb-1 flex w-full cursor-pointer items-center gap-1 rounded px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500 hover:bg-slate-100"><ChevronDown className={`h-3 w-3 transition-transform ${collapsed.includes(group) ? '-rotate-90' : ''}`} />{group}</button>
              <div hidden={collapsed.includes(group)} className="ml-2 space-y-1 border-l border-slate-200 pl-1.5">{sections.filter(section => section.group === group).map(section => {
                const Icon = section.icon
                return <button key={section.id} type="button" disabled={busy} aria-current={selected === section.id ? 'page' : undefined} aria-controls={editorId} onClick={() => onSelect(section.id)} className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium disabled:opacity-50 sm:px-3 ${selected === section.id ? 'bg-indigo-100 text-indigo-800' : 'text-slate-600 hover:bg-slate-100'}`}><Icon className="h-4 w-4 shrink-0" /><span className="break-words">{section.label}</span></button>
              })}</div>
            </div>)}
          </nav>
          <div id={editorId} role="region" aria-label={sections.find(section => section.id === selected)?.label} className="min-h-0 min-w-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
