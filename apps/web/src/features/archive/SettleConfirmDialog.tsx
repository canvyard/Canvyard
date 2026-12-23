import * as Dialog from '@radix-ui/react-dialog'
import { CheckCircle2, X } from 'lucide-react'

export interface PendingSettleTarget {
  boxId: string
  sessionId: string
  title: string
  color: string
}

export interface SettleConfirmDialogProps {
  target: PendingSettleTarget | null
  settling: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function SettleConfirmDialog({
  target,
  settling,
  onConfirm,
  onCancel,
}: SettleConfirmDialogProps) {
  return (
    <Dialog.Root open={target !== null} onOpenChange={(open) => !open && !settling && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[520] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="settle-confirm-dialog"
          className="fixed top-1/2 left-1/2 z-[530] w-full max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/80">
                <CheckCircle2 className="h-4 w-4" />
              </span>
              <Dialog.Title className="text-sm font-semibold text-slate-900">
                Settle conversation?
              </Dialog.Title>
            </div>
            <Dialog.Close
              disabled={settling}
              className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 text-xs leading-relaxed text-slate-600">
            Archive the current conversation of <strong className="font-semibold text-slate-900">{target?.title ?? 'this agent'}</strong>?
            {' '}Find it under <strong className="font-medium text-slate-800">Settled agents</strong> → this agent → <strong className="font-medium text-slate-800">Settled sessions</strong>.
            {' '}The AgentBox stays on the canvas while it has other active conversations. Settling its last active conversation removes the card from the canvas. Restoring this conversation brings the card back if needed.
          </Dialog.Description>

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              data-testid="settle-cancel-btn"
              disabled={settling}
              onClick={onCancel}
              className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              data-testid="settle-confirm-btn"
              disabled={settling}
              onClick={onConfirm}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {settling ? 'Settling…' : 'Settle conversation'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
