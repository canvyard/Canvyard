import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useEditor } from '../engine/index.ts'
import { installCanvasDeletion, type CanvasDeletionPlan } from '../canvasDeletion'

export function CanvasDeletionDialog() {
  const editor = useEditor()
  const [plan, setPlan] = useState<CanvasDeletionPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controller = useRef<ReturnType<typeof installCanvasDeletion> | null>(null)
  useEffect(() => {
    const instance = installCanvasDeletion(editor, next => { setPlan(next); setError(null) })
    controller.current = instance
    return () => { instance.dispose(); controller.current = null }
  }, [editor])
  return <Dialog.Root open={plan !== null} onOpenChange={open => { if (!open && !busy) controller.current?.cancel() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[520] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content data-testid="canvas-delete-dialog" onKeyDown={event => {
        event.stopPropagation()
        if (event.altKey || event.ctrlKey || event.metaKey) return
        const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
        if (!direction) return
        event.preventDefault()
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        if (!buttons.length) return
        const index = buttons.findIndex(button => button === event.currentTarget.ownerDocument.activeElement)
        const nextIndex = index < 0 ? (direction > 0 ? 0 : buttons.length - 1)
          : (index + direction + buttons.length) % buttons.length
        buttons[nextIndex]?.focus()
      }}
        className="fixed top-1/2 left-1/2 z-[530] w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
        <Dialog.Title className="text-sm font-semibold text-slate-900">{plan?.cut ? 'Cut' : 'Delete'} {plan?.items.length} canvas {plan?.items.length === 1 ? 'item' : 'items'}?</Dialog.Title>
        <Dialog.Description className="mt-2 text-xs leading-relaxed text-slate-600">
          {plan?.cut ? 'These items will be copied and removed from the canvas.' : 'These items will be removed from the canvas.'} You can undo this change.
        </Dialog.Description>
        <ul className="mt-3 max-h-60 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-3 text-xs text-slate-800">
          {plan?.items.map(item => <li key={item.id} className="break-words">{item.label}</li>)}
        </ul>
        {plan && plan.preservedCount > 0 && <p className="mt-3 text-xs text-slate-600">{plan.preservedCount} {plan.preservedCount === 1 ? 'item will stay' : 'items will stay'} on the canvas after removing the context {plan.items.filter(item => item.label.startsWith('Context Pane')).length === 1 ? 'pane' : 'panes'}. Pane skills and rules will no longer apply to them.</p>}
        {error && <p role="alert" className="mt-3 text-xs text-rose-700">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" autoFocus disabled={busy} data-testid="canvas-delete-cancel" onClick={() => controller.current?.cancel()}
            className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="button" disabled={busy} data-testid="canvas-delete-confirm" onClick={() => {
            setBusy(true)
            void controller.current?.confirm().catch(() => setError('Could not complete the deletion. Please try again.')).finally(() => setBusy(false))
          }} className="cursor-pointer rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{busy ? 'Working…' : plan?.cut ? 'Cut items' : 'Delete items'}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
