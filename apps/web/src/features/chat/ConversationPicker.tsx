import { useId, useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import type { AgentSession } from '@canvyard/shared'

export function ConversationPicker({ session, conversations, disabled, renameDisabled, onSelect, onNew, onRename }: {
  session: AgentSession | null
  conversations: AgentSession[]
  disabled: boolean
  renameDisabled: boolean
  onSelect: (sessionId: string) => Promise<void>
  onNew: () => Promise<void>
  onRename: (sessionId: string, title: string) => Promise<void>
}) {
  const id = useId()
  const [name, setName] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const buttonClass = 'inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-indigo-50 disabled:opacity-50'
  const save = async () => {
    if (!session || !name?.trim() || saving || renameDisabled) return
    setSaving(true); setError(null)
    try { await onRename(session.id, name.trim()); setName(null) }
    catch (error) { setError(error instanceof Error ? error.message : 'Unable to rename conversation') }
    finally { setSaving(false) }
  }

  return <div className="shrink-0 border-b border-slate-100 px-4 py-2">
    {name === null ? <div className="flex items-center gap-2">
      <label className="text-[11px] font-medium text-slate-500" htmlFor={id}>Conversation</label>
      <select id={id} data-testid="chat-conversation-select" aria-label="Conversation"
        value={session?.id ?? ''} disabled={disabled} onChange={event => void onSelect(event.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 disabled:opacity-50">
        {!session && <option value="">Connecting…</option>}
        {conversations.map((conversation, index) => <option key={conversation.id} value={conversation.id}>{conversation.conversationTitle || `Conversation ${index + 1}`}</option>)}
      </select>
      <button type="button" data-testid="chat-rename-conversation" aria-label="Rename conversation" title="Rename conversation"
        disabled={!session || renameDisabled} onClick={() => { setName(session?.conversationTitle ?? ''); setError(null) }} className={buttonClass}>
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <button type="button" data-testid="chat-new-conversation" aria-label="New conversation" title={disabled ? 'Wait for the agent to finish or stop it first' : 'Start a new conversation with this agent'}
        disabled={disabled} onClick={() => void onNew()} className={buttonClass}><Plus className="h-3.5 w-3.5" />New</button>
    </div> : <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); void save() }}
      onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); if (!saving) { setName(null); setError(null) } } }}>
      <input autoFocus aria-label="Conversation name" data-testid="chat-conversation-name" maxLength={80} required
        value={name} disabled={saving || renameDisabled} onChange={event => setName(event.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-indigo-300 bg-white px-2 py-1 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-100" />
      <button type="submit" disabled={saving || renameDisabled || !name.trim()} className={buttonClass}>{saving ? 'Saving…' : 'Save'}</button>
      <button type="button" disabled={saving} onClick={() => { setName(null); setError(null) }} className={buttonClass}>Cancel</button>
    </form>}
    {error && <p role="alert" className="mt-1 text-xs text-rose-600">{error}</p>}
  </div>
}
