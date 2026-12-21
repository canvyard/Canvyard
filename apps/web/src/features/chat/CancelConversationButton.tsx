import { useEffect, useRef, useState } from 'react'
import { Loader2, Square } from 'lucide-react'

export function CancelConversationButton({ onCancel, disabled = false, conversationKey }: {
  onCancel: () => Promise<void>; disabled?: boolean; conversationKey: string
}) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setNotice(null); setError(null) }, [conversationKey])
  const cancel = async () => {
    if (pending.current) return
    pending.current = true; setBusy(true); setNotice(null); setError(null)
    try {
      await onCancel()
      if (mounted.current) setNotice('Conversation cancelled. Participating inboxes are paused.')
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Unable to cancel conversation. Try again.')
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return <div className="shrink-0 space-y-1.5 border-b border-slate-100 bg-white px-4 py-2">
    <button type="button" disabled={disabled || busy} onClick={() => void cancel()} title="Stop all participating agents and cancel queued messages, including follow-up handoffs. Their inboxes stay paused until resumed." className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:cursor-default disabled:opacity-50">
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Square className="h-3 w-3" />}
      {busy ? 'Cancelling conversation…' : 'Cancel entire conversation'}
    </button>
    {notice && <p role="status" className="text-[11px] text-slate-600">{notice}</p>}
    {error && <p role="alert" className="text-[11px] text-rose-600">{error}</p>}
  </div>
}
