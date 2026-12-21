import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Trash2 } from 'lucide-react'
import type { Workspace } from '@canvyard/shared'

export function DeleteWorkspaceDialog({ workspace, onClose, onDelete }: {
  workspace: Workspace
  onClose: () => void
  onDelete: () => Promise<void>
}) {
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)

  const submit = async () => {
    setDeleting(true)
    setError(null)
    try { await onDelete(); onClose() }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to delete project') }
    finally { setDeleting(false) }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !deleting) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus() }} className="fixed top-1/2 left-1/2 z-[510] w-[calc(100vw-1rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
        <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Trash2 className="h-4 w-4 text-rose-600" />Delete {workspace.name}?</Dialog.Title>
        <Dialog.Description className="mt-3 text-xs leading-relaxed text-slate-600">Permanently delete this project’s canvas, agent chats, and widgets from Canvyard. Files in your project folder are kept. This cannot be undone.</Dialog.Description>
        <p className="mt-2 text-xs text-slate-500">Stop any running agents before deleting this project.</p>
        {error && <p role="alert" className="mt-3 text-xs text-rose-600">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Dialog.Close ref={cancelButton} disabled={deleting} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 disabled:opacity-50">Cancel</Dialog.Close>
          <button type="button" data-testid="confirm-delete-workspace" disabled={deleting} onClick={() => void submit()} className="cursor-pointer rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{deleting ? 'Deleting…' : 'Delete project'}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
