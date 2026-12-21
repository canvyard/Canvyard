import { useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { ProjectFolderField } from './ProjectFolderField'

export interface NewWorkspaceDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string, projectDir: string | null) => Promise<void>
}

export function NewWorkspaceDialog({ open, onOpenChange, onCreate }: NewWorkspaceDialogProps) {
  const [name, setName] = useState('')
  const [projectDir, setProjectDir] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    setSubmitting(true)
    setError(null)
    try {
      await onCreate(trimmed, projectDir.trim() || null)
      setName('')
      setProjectDir('')
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-[510] max-h-[90vh] w-[calc(100vw-1rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-slate-900">
              Create project
            </Dialog.Title>
            <Dialog.Close className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-xs text-slate-500">
            Create a canvas for an existing local project, or start with a managed project folder.
          </Dialog.Description>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Project name
              </label>
              <input
                autoFocus
                data-testid="new-workspace-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Payments Refactor"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <ProjectFolderField value={projectDir} onChange={setProjectDir} disabled={submitting} />
            {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}

            <div className="flex justify-end gap-2 pt-1">
              <Dialog.Close
                type="button"
                className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </Dialog.Close>
              <button
                type="submit"
                data-testid="create-workspace-submit"
                disabled={submitting || !name.trim()}
                className="cursor-pointer rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Creating…' : 'Create project'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
