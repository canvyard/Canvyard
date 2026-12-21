import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { FileText, Pencil, X } from 'lucide-react'
import { useValue, type Editor, type TLShapeId } from '../../canvas/engine/index.ts'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import { RoleAssignment } from '../collaboration/RoleAssignment'
import { openAgentEditorAtom } from '../../state/appState'
import { api } from '../../api/rest'

export function AgentDetailsDialog({ editor, workspaceId, flush }: { editor: Editor | null; workspaceId: string; flush: () => Promise<void> }) {
  const target = useValue('editing agent details', () => openAgentEditorAtom.get(), [])
  const shape = useValue('agent being edited', () => {
    const current = target ? editor?.getShape<AgentCardShape>(target.boxId as TLShapeId) : null
    return current?.type === 'agent-box' ? current : null
  }, [editor, target])

  if (!editor || !shape || !target || shape.isLocked) return null
  return <AgentDetailsEditor key={`${shape.id}:${target.field}`} editor={editor} shape={shape} field={target.field} workspaceId={workspaceId} flush={flush} />
}

function AgentDetailsEditor({ editor, shape, field, workspaceId, flush }: { editor: Editor; shape: AgentCardShape; field: 'title' | 'requirements'; workspaceId: string; flush: () => Promise<void> }) {
  const [draft, setDraft] = useState(shape.props[field])
  const [returnFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const isSoul = field === 'requirements'
  const [loading, setLoading] = useState(isSoul)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [soulPath, setSoulPath] = useState('')
  const close = () => openAgentEditorAtom.set(null)

  useEffect(() => {
    if (!isSoul) return
    let cancelled = false
    const load = async () => {
      try {
        await flush()
        const soul = await api.getAgentSoul(workspaceId, shape.id)
        if (!cancelled) { setDraft(soul.content); setSoulPath(soul.path) }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Unable to load SOUL.md')
      } finally { if (!cancelled) setLoading(false) }
    }
    void load()
    return () => { cancelled = true }
  }, [workspaceId, shape.id, isSoul, flush])

  const save = async () => {
    if (loading || saving || (isSoul && !soulPath)) return
    const current = editor.getShape<AgentCardShape>(shape.id)
    if (!current || current.isLocked) return
    const value = isSoul ? draft : draft.trim()
    if (!isSoul && !value) return
    setSaving(true)
    setError(null)
    try {
      await flush()
      if (isSoul) await api.putAgentSoul(workspaceId, shape.id, value)
      if (value !== current.props[field]) {
        editor.markHistoryStoppingPoint(isSoul ? 'edit agent SOUL.md' : 'rename agent')
        editor.updateShape<AgentCardShape>({ id: shape.id, type: 'agent-box', props: { [field]: value } })
      }
      await flush()
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save changes')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !saving) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="agent-details-dialog"
          onOpenAutoFocus={event => {
            event.preventDefault()
            inputRef.current?.focus()
            if (!isSoul) inputRef.current?.select()
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (returnFocus?.isConnected) returnFocus.focus()
          }}
          className={`fixed top-1/2 left-1/2 z-[510] flex max-h-[90vh] w-[calc(100vw-1rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none ${isSoul ? 'h-[80vh] max-w-3xl' : 'max-w-md'}`}
        >
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={event => { event.preventDefault(); void save() }}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  {isSoul ? <FileText className="h-4 w-4 shrink-0 text-indigo-600" /> : <Pencil className="h-4 w-4 shrink-0 text-indigo-600" />}
                  {isSoul ? 'SOUL.md' : 'Rename agent'}
                </Dialog.Title>
                <Dialog.Description className="mt-1 break-words text-xs text-slate-500">
                  {isSoul ? `Define ${shape.props.title}’s identity, behavior, and working principles in Markdown. This SOUL.md belongs only to this agent and applies from its next message.` : 'Give this agent a name that describes its role.'}
                </Dialog.Description>
              </div>
              <Dialog.Close type="button" disabled={saving} aria-label="Close editor" className="shrink-0 cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            {isSoul && <RoleAssignment workspaceId={workspaceId} boxId={shape.id} flush={flush} />}
            {isSoul && soulPath && <p className="mt-3 break-all font-mono text-[10px] text-slate-400">{soulPath}</p>}
            {isSoul ? <textarea
              ref={element => { inputRef.current = element }}
              data-testid="agent-requirements-input"
              aria-label="Agent SOUL.md"
              disabled={loading || saving || !soulPath}
              value={draft}
              onChange={event => setDraft(event.target.value)}
              placeholder={loading ? 'Loading SOUL.md…' : '# Identity\nWho is this agent?\n\n## Behavior\nHow should it communicate and work?\n\n## Principles\nWhat should guide its decisions?'}
              spellCheck={false}
              className="my-4 min-h-0 w-full flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 font-mono text-xs leading-relaxed text-slate-800 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
            /> : <label className="my-4 text-xs font-medium text-slate-600">
              Agent name
              <input
                ref={element => { inputRef.current = element }}
                data-testid="agent-name-input"
                maxLength={120}
                disabled={saving}
                value={draft}
                onChange={event => setDraft(event.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>}

            {error && <p role="alert" className="mb-3 text-xs text-rose-600">{error}</p>}
            <div className="flex shrink-0 items-center justify-end gap-2">
              <Dialog.Close type="button" disabled={saving} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">Cancel</Dialog.Close>
              <button type="submit" data-testid="save-agent-details" disabled={loading || saving || (isSoul ? !soulPath : !draft.trim())} className="cursor-pointer rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">{saving ? 'Saving…' : isSoul ? 'Save SOUL.md' : 'Save changes'}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
