import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Send } from 'lucide-react'
import type { AgentConnection, AgentDelivery } from '@canvyard/shared'
import { api } from '../../api/rest'

export function AgentConversationComposer({ workspaceId, agents, allowedSenders, flush, onQueued }: {
  workspaceId: string
  agents: [AgentConnection, AgentConnection]
  allowedSenders: string[]
  flush: () => Promise<void>
  onQueued: (delivery: AgentDelivery) => void
}) {
  const [senderId, setSenderId] = useState(() => allowedSenders.includes(agents[0].boxId) ? agents[0].boxId : allowedSenders[0] ?? agents[0].boxId)
  const [kind, setKind] = useState<'message' | 'handoff'>('message')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const request = useRef(0)
  const sending = useRef(false)
  const submission = useRef<{ key: string; id: string } | null>(null)
  useEffect(() => () => { request.current++ }, [])

  const sender = agents.find(agent => agent.boxId === senderId) ?? agents[0]
  const recipient = agents.find(agent => agent.boxId !== senderId) ?? agents[1]
  const permitted = allowedSenders.includes(senderId)
  const send = async () => {
    if (sending.current || !permitted || !text.trim()) return
    sending.current = true
    const attempt = ++request.current
    setBusy(true); setError(null); setNotice('')
    const action = { to: recipient.boxId, kind, message: text.trim() }
    const key = JSON.stringify([senderId, action])
    // Keep the request ID after a failed/lost response, so Retry cannot queue twice.
    if (submission.current?.key !== key) submission.current = { key, id: crypto.randomUUID() }
    const requestId = submission.current.id
    try {
      await flush()
      if (attempt !== request.current) return
      const { delivery } = await api.sendToAgent(workspaceId, senderId, action, requestId)
      if (attempt !== request.current) return
      setText(''); submission.current = null
      const state = delivery.status === 'delivered' ? 'completed' : delivery.status
      setNotice(`${delivery.kind === 'handoff' ? 'Handoff' : 'Message'} from ${sender.title} to ${recipient.title}: ${state}.`)
      onQueued(delivery)
    } catch (err) {
      if (attempt === request.current) setError(err instanceof Error ? err.message : 'Unable to send. Your draft is preserved.')
    } finally {
      if (attempt === request.current) { sending.current = false; setBusy(false) }
    }
  }
  const edit = () => { setError(null); setNotice('') }

  return <form data-testid="conversation-composer" className="max-h-[48vh] shrink-0 space-y-2 overflow-y-auto border-t border-slate-200 bg-white p-3" onSubmit={event => { event.preventDefault(); void send() }}>
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 text-[10px] font-medium text-slate-500">Send as
        <AppSelect aria-label="Conversation sender" value={senderId} disabled={busy} onValueChange={value => { setSenderId(value); edit() }} className="mt-1 w-full" options={agents.map(agent => ({ value: agent.boxId, label: `${agent.title}${allowedSenders.includes(agent.boxId) ? '' : ' (no outgoing arrow)'}`, disabled: !allowedSenders.includes(agent.boxId) }))} />
      </label>
      <label className="max-w-full text-[10px] font-medium text-slate-500">Type
        <AppSelect aria-label="Conversation delivery type" value={kind} disabled={busy} onValueChange={value => { setKind(value as typeof kind); edit() }} className="mt-1 max-w-full" options={[{ value: 'message', label: 'Message' }, { value: 'handoff', label: 'Hand off work' }]} />
      </label>
    </div>
    <p className="flex min-w-0 items-center gap-1 text-[10px] text-slate-500"><ArrowRight className="h-3 w-3 shrink-0"/><span className="truncate">To {recipient.title}</span></p>
    <textarea aria-label="Message for this connection" value={text} disabled={busy} maxLength={20_000} rows={2} placeholder={kind === 'handoff' ? 'Describe the work to hand off…' : 'Write a message to the other agent…'} onChange={event => { setText(event.target.value); edit() }}
      onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }}
      className="block max-h-28 w-full resize-y rounded-xl border border-slate-200 px-3 py-2 text-xs leading-relaxed outline-none focus:border-indigo-400 disabled:opacity-50"/>
    <details className="rounded-lg bg-slate-50 px-2 py-1.5"><summary className="cursor-pointer text-[10px] text-indigo-700">What will be shared?</summary><p className="mt-1 text-[10px] leading-relaxed text-slate-500">{kind==='handoff'?'Handoff':'Message'} from {sender.title} to {recipient.title}. This text, sender identity, and delivery metadata are shared. Sender pane rules, SOUL.md, and full chat are not automatically attached.</p><pre data-testid="handoff-sharing-preview" className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words text-[11px] text-slate-700 [overflow-wrap:anywhere]">{text.trim()||'Enter a message to preview the exact shared text.'}</pre></details>
    {!permitted&&<p role="status" className="text-[11px] text-amber-700">An arrow from {sender.title} to {recipient.title} is required to send in this direction.</p>}
    {error&&<p role="alert" className="break-words text-[11px] text-rose-600">{error}</p>}
    {notice&&<p role="status" className="break-words text-[11px] text-emerald-700">{notice}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0 flex-1 text-[10px] leading-relaxed text-slate-400">The recipient uses its own context and SOUL.md. Busy or paused inboxes queue work.</p>
      <button type="submit" disabled={busy || !permitted || !text.trim()} className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-default disabled:opacity-40"><Send className="h-3 w-3"/>{busy ? 'Sending…' : kind === 'handoff' ? 'Hand off work' : 'Send message'}</button>
    </div>
  </form>
}
