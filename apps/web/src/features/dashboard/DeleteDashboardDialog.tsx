import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Trash2 } from 'lucide-react'
import type { NamedDashboard } from '@canvyard/shared'
import { api } from '../../api/rest'

export function DeleteDashboardDialog({ dashboard, onClose, onDeleted }: {
  dashboard: NamedDashboard
  onClose: () => void
  onDeleted: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const submit = async () => {
    if (busy) return
    setBusy(true); setError(null)
    try {
      await api.deleteDashboard(dashboard.id)
      if (alive.current) onDeleted()
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to delete dashboard') }
    finally { if (alive.current) setBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus() }} className="fixed top-1/2 left-1/2 z-[510] w-[calc(100vw-1rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
        <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Trash2 className="h-4 w-4 shrink-0 text-rose-600" /><span className="min-w-0 break-words">Delete {dashboard.name}?</span></Dialog.Title>
        <Dialog.Description className="mt-3 text-xs leading-relaxed text-slate-600">This permanently removes the dashboard and its saved layouts. Your widgets, their data, and pins on other dashboards will be kept.</Dialog.Description>
        {error && <p role="alert" className="mt-3 text-xs text-rose-600">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Dialog.Close ref={cancelButton} disabled={busy} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</Dialog.Close>
          <button type="button" disabled={busy} onClick={() => void submit()} className="cursor-pointer rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{busy ? 'Deleting…' : 'Delete dashboard'}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
