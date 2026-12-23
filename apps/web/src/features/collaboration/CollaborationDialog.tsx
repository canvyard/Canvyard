import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

export const fieldClass = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
export const buttonClass = 'cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40'
export const primaryClass = 'cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40'

export function CollaborationDialog({ title, description, onClose, children, testId, embedded = false }: { title: string; description: string; onClose: () => void; children: ReactNode; testId: string; embedded?: boolean }) {
  if (embedded) return <section data-testid={testId} className="flex h-full min-h-0 flex-col overflow-hidden">
    <header className="shrink-0 border-b border-slate-200 px-5 py-4"><h2 className="text-base font-semibold text-slate-900">{title}</h2><p className="mt-1 text-xs leading-relaxed text-slate-500">{description}</p></header>
    {children}
  </section>
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
    <Dialog.Content data-testid={testId} className="fixed left-1/2 top-1/2 z-[510] flex h-[88vh] w-[calc(100vw-1rem)] max-w-7xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4"><div><Dialog.Title className="text-base font-semibold text-slate-900">{title}</Dialog.Title><Dialog.Description className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-500">{description}</Dialog.Description></div><Dialog.Close aria-label={`Close ${title.toLowerCase()}`} className="cursor-pointer rounded-md p-1 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></Dialog.Close></header>
      {children}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
