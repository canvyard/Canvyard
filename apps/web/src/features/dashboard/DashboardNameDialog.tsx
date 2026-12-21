import { useId, useRef, useEffect, useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { api } from '../../api/rest'
import type { NamedDashboard } from '@canvyard/shared'

export function DashboardNameDialog({ dashboard, onClose, onSaved }: {
  dashboard?: NamedDashboard | undefined
  onClose: () => void
  onSaved: (dashboard: NamedDashboard) => void
}) {
  const [name, setName] = useState(dashboard?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !name.trim()) return
    setBusy(true); setError(null)
    try {
      const result = dashboard ? await api.renameDashboard(dashboard.id, name.trim()) : await api.createDashboard(name.trim())
      if (alive.current) onSaved(result.dashboard)
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to save dashboard') }
    finally { if (alive.current) setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content className="fixed top-1/2 left-1/2 z-[510] w-[calc(100vw-1rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
        <div className="flex items-center justify-between gap-3">
          <Dialog.Title className="text-sm font-semibold text-slate-900">{dashboard ? 'Rename dashboard' : 'New dashboard'}</Dialog.Title>
          <Dialog.Close disabled={busy} aria-label="Close dashboard editor" className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></Dialog.Close>
        </div>
        <Dialog.Description className="mt-1 text-xs text-slate-500">Keep the widgets you want to monitor together.</Dialog.Description>
        <form onSubmit={event => void submit(event)} className="mt-4 space-y-4">
          <div>
            <label htmlFor={inputId} className="mb-1 block text-xs font-medium text-slate-700">Dashboard name</label>
            <input id={inputId} autoFocus value={name} onChange={event => setName(event.target.value)} maxLength={80} required disabled={busy} placeholder="e.g. Financials or Team operations" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
          </div>
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <Dialog.Close type="button" disabled={busy} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50">Cancel</Dialog.Close>
            <button type="submit" disabled={busy || !name.trim()} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Saving…' : dashboard ? 'Save name' : 'Create dashboard'}</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
