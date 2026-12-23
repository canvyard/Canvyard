import { useId, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import type { AgentSession } from '@canvyard/shared'

export function ConversationPicker({ session, conversations, disabled, renameDisabled, deleteDisabled, onSelect, onNew, onRename, onDelete }: {
  session: AgentSession | null
  conversations: AgentSession[]
  disabled: boolean
  renameDisabled: boolean
  deleteDisabled: boolean
  onSelect: (sessionId: string) => Promise<void>
  onNew: () => Promise<void>
  onRename: (sessionId: string, title: string) => Promise<void>
  onDelete: (sessionId: string) => Promise<void>
}) {
  const id = useId()
  const [name, setName] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const buttonClass = 'inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-indigo-50 disabled:opacity-50'
  const save = async () => {
    if (!session || !name?.trim() || saving || renameDisabled) return
    setSaving(true); setError(null)
    try { await onRename(session.id, name.trim()); setName(null) }
    catch (error) { setError(error instanceof Error ? error.message : 'Unable to rename conversation') }
    finally { setSaving(false) }
  }
  const remove = async () => {
    if (!session || deleteDisabled || deleting) return
    setDeleting(true); setDeleteError(null)
    try { await onDelete(session.id); setConfirming(false) }
    catch (error) { setDeleteError(error instanceof Error ? error.message : 'Unable to delete conversation') }
    finally { setDeleting(false) }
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
      <button type="button" data-testid="chat-delete-conversation" aria-label="Delete conversation"
        title={deleteDisabled ? 'Wait for the agent to finish or stop it first' : 'Delete conversation permanently'}
        disabled={!session || deleteDisabled} onClick={() => { setConfirming(true); setDeleteError(null) }}
        className={`${buttonClass} text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600`}>
        <Trash2 className="h-3.5 w-3.5" />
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
    <Dialog.Root open={confirming} onOpenChange={open => { if (!deleting) setConfirming(open) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[520] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content data-testid="conversation-delete-dialog" onKeyDown={event => event.stopPropagation()}
          className="fixed top-1/2 left-1/2 z-[530] w-[calc(100vw-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
          <Dialog.Title className="text-sm font-semibold text-slate-900">Delete conversation?</Dialog.Title>
          <Dialog.Description className="mt-3 text-xs leading-relaxed text-slate-600">
            Permanently delete <strong>{session?.conversationTitle || `Conversation ${Math.max(1, conversations.findIndex(item => item.id === session?.id) + 1)}`}</strong> and its messages? This cannot be undone.
            {' '}The agent card stays on the canvas. {conversations.length > 1 ? 'Another conversation will open.' : 'A new empty conversation will open.'}
          </Dialog.Description>
          {deleteError && <p role="alert" className="mt-3 text-xs text-rose-700">{deleteError}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" autoFocus disabled={deleting} onClick={() => setConfirming(false)}
              className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
            <button type="button" disabled={deleting || deleteDisabled} data-testid="conversation-confirm-delete" onClick={() => void remove()}
              className="cursor-pointer rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{deleting ? 'Deleting…' : 'Delete permanently'}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>
}
