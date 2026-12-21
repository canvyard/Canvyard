import { useState } from 'react'
import { Hand, MessageCircleQuestion } from 'lucide-react'
import { CLI_PROVIDER_LABELS, type AgentPrompt, type PromptResponse } from '@canvyard/shared'
import { AgentPromptDetails, approvalScope } from './AgentPromptDetails'

export function AgentPromptCard({ prompt, connected, respond }: { prompt: AgentPrompt; connected: boolean; respond: (id: string, response: PromptResponse) => Promise<void> }) {
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const [custom, setCustom] = useState<Record<string, boolean>>({})
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choices = (id: string) => Array.isArray(selected[id]) ? selected[id]! : []
  const text = (id: string) => typeof other[id] === 'string' ? other[id]! : ''
  const answers = Object.fromEntries(prompt.questions.map(q => [q.id, custom[q.id] === true || !q.options.length ? (text(q.id).trim() ? [text(q.id)] : []) : choices(q.id)]))
  const valid = prompt.questions.every(q => answers[q.id]!.length > 0)
  const submit = async (response: PromptResponse) => {
    if (sending || !connected) return
    setSending(true); setError(null)
    try { await respond(prompt.id, response) }
    catch (error) { setError(error instanceof Error ? error.message : 'Unable to send response.') }
    finally { setSending(false) }
  }
  const Icon = prompt.kind === 'question' ? MessageCircleQuestion : Hand
  return <section data-testid="agent-prompt" aria-label={prompt.title} className="space-y-3 rounded-xl border border-amber-300 bg-white p-3 shadow-sm">
    <div className="flex items-start gap-2 text-amber-900"><Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><div><h3 className="text-xs font-semibold">{prompt.title}</h3><p className="mt-1 text-[11px] text-slate-500">Waiting for your response · {CLI_PROVIDER_LABELS[prompt.provider]}</p></div></div>
    {prompt.kind === 'permission' && prompt.approveLabel && <p className="rounded-lg bg-indigo-50 px-2.5 py-2 text-[11px] font-medium text-indigo-800">Approval scope: {approvalScope(prompt.approveLabel)}</p>}
    <AgentPromptDetails details={prompt.details} />
    <fieldset disabled={sending || !connected} className="space-y-3 disabled:opacity-60">
      <legend className="sr-only">Respond to agent request</legend>
      {prompt.questions.map(q => <fieldset key={q.id} className="space-y-2">
        <legend className="mb-2 text-xs font-medium text-slate-800">{q.header && <span className="mb-1 block text-[10px] font-semibold text-slate-500">{q.header}</span>}{q.question}</legend>
        {q.options.map((option, index) => <label key={index} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-2 text-xs has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
          <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${prompt.id}-${q.id}`} checked={custom[q.id] !== true && choices(q.id).includes(option.label)} onChange={() => { setCustom(previous => ({ ...previous, [q.id]: false })); setSelected(previous => { const values = Array.isArray(previous[q.id]) ? previous[q.id]! : []; return { ...previous, [q.id]: q.multiSelect ? values.includes(option.label) ? values.filter(value => value !== option.label) : [...values, option.label] : [option.label] } }) }} className="mt-0.5" />
          <span><span className="font-medium text-slate-800">{option.label}</span>{option.description && <span className="mt-0.5 block text-[11px] text-slate-500">{option.description}</span>}</span>
        </label>)}
        {q.allowOther && q.options.length > 0 && <label className="flex items-center gap-2 text-xs text-slate-600"><input type="radio" name={`${prompt.id}-${q.id}${q.multiSelect ? '-other' : ''}`} checked={custom[q.id] === true} onChange={() => setCustom(previous => ({ ...previous, [q.id]: true }))} />Write a different answer</label>}
        {(custom[q.id] === true || !q.options.length) && <label className="block text-xs text-slate-600">Your answer<input aria-label={`Your answer: ${q.question}`} type={q.secret ? 'password' : 'text'} autoComplete="off" maxLength={20_000} value={text(q.id)} onChange={event => setOther(previous => ({ ...previous, [q.id]: event.target.value }))} className="mt-1 block w-full rounded-lg border border-slate-300 p-2 text-slate-900 outline-indigo-500" /></label>}
      </fieldset>)}
      {prompt.kind === 'permission' && !prompt.canApprove && <p className="text-[11px] text-amber-800">The CLI request cannot be approved safely from this panel. You can reject it and ask the agent to retry with more detail.</p>}
      <div className="flex flex-wrap gap-2">
        {prompt.kind === 'permission' ? <button data-testid="agent-prompt-approve" type="button" disabled={!prompt.canApprove} onClick={() => void submit({ action: 'approve' })} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">{sending ? 'Sending…' : prompt.approveLabel}</button> : <button data-testid="agent-prompt-reply" type="button" disabled={!valid} onClick={() => void submit({ action: 'reply', answers })} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">{sending ? 'Sending…' : 'Send reply'}</button>}
        <button data-testid="agent-prompt-reject" type="button" onClick={() => void submit({ action: 'reject' })} className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700">Reject</button>
      </div>
    </fieldset>
    {!connected && <p role="status" className="text-[11px] text-amber-800">Reconnecting. Responses will be available when the agent reconnects.</p>}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </section>
}
