import { useEffect, useRef, useState } from 'react'
import { Archive, ChevronRight, Eye, RotateCcw, Trash2 } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import type { AgentSession } from '@canvyard/shared'
import { CanvasListButton } from '../../canvas/ui/CanvasListButton'
import { getBoxPalette } from '../../lib/palette'
import { groupSettledAgents } from './settledAgents'

export interface SettledStackProps {
  locked?: boolean
  sessions: AgentSession[]
  onInspect: (session: AgentSession) => void
  onDelete: (sessionId: string) => Promise<void>
  onRestore: (sessionId: string) => Promise<void>
}

export function SettledStack({ sessions: allSessions, onInspect, onDelete, onRestore, locked = false }: SettledStackProps) {
  const agents = groupSettledAgents(allSessions)
  const sessions = agents.flatMap(agent => agent.sessions)
  const [expanded, setExpanded] = useState(false)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const confirmingSession = sessions.find(session => session.id === confirmingId)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!expanded || confirmingId) return
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setExpanded(false)
        setConfirmingId(null)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [expanded, confirmingId])

  const handleConfirmDelete = async (sessionId: string) => {
    setDeletingId(sessionId)
    setDeleteError(null)
    try {
      await onDelete(sessionId)
      setConfirmingId(null)
    } catch {
      setDeleteError('Could not delete the session. Please try again.')
    } finally {
      setDeletingId(null)
    }
  }

  const handleRestore = async (sessionId: string) => {
    setRestoringId(sessionId)
    setRestoreError(null)
    try {
      await onRestore(sessionId)
      setExpanded(false)
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : 'Could not restore the session. Please try again.')
    } finally {
      setRestoringId(null)
    }
  }

  return (
    <div
      ref={rootRef}
      data-testid="settled-stack"
      className="pointer-events-auto relative"
    >
      {expanded && (
        <div
          data-testid="settled-stack-list"
          className="absolute bottom-full left-0 z-20 mb-2 max-h-[calc(100vh-240px)] w-96 max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
            <span className="text-xs font-semibold text-slate-800">
              Settled agents ({agents.length})
            </span>
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
              Archive
            </span>
          </div>

          {sessions.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-400">
              No settled agents yet. Click <strong>Settle</strong> on an Agent card or in Chat to
              archive its current conversation. Settled sessions are grouped under their agent.
            </div>
          ) : (
            <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
              {agents.map(agent => (
                <details key={agent.key} data-testid="settled-agent-item" className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3.5 py-3 hover:bg-slate-50/80 [&::-webkit-details-marker]:hidden">
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
                    <span style={{ backgroundColor: getBoxPalette(agent.color).dot }} className="h-2.5 w-2.5 shrink-0 rounded-full" />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-800">{agent.title}</span>
                    <span className="shrink-0 text-[11px] text-slate-500">{agent.sessions.length} {agent.sessions.length === 1 ? 'session' : 'sessions'}</span>
                  </summary>
                  <div className="border-t border-slate-100 bg-slate-50/50">
                    <div className="px-4 pt-2.5 pb-1 text-[11px] font-semibold text-slate-500">Settled sessions ({agent.sessions.length})</div>
                    {agent.sessions.map((s) => {
                      const isDeleting = deletingId === s.id

                      return (
                        <div
                          key={s.id}
                          data-testid="settled-session-item"
                          className="flex items-center justify-between gap-2 px-3.5 py-2.5 hover:bg-slate-50/80"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-slate-800">
                                {s.conversationTitle || 'Untitled session'}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {s.messageCount} {s.messageCount === 1 ? 'msg' : 'msgs'}
                                {s.settledAt ? ` · ${formatTime(s.settledAt)}` : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              data-testid="settled-restore-btn"
                              title="Restore session"
                              aria-label={`Restore session ${s.conversationTitle || s.title}`}
                              disabled={locked || Boolean(restoringId || deletingId)}
                              onClick={() => { void handleRestore(s.id) }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:cursor-wait disabled:opacity-50"
                            >
                              <RotateCcw className={`h-3 w-3 ${restoringId === s.id ? 'animate-spin' : ''}`} />
                              {restoringId === s.id ? 'Restoring…' : 'Restore'}
                            </button>
                            <button
                              type="button"
                              data-testid="settled-inspect-btn"
                              title="Inspect transcript"
                              onClick={() => onInspect(s)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3 w-3" />
                              Inspect
                            </button>
                            <button
                              type="button"
                              data-testid="settled-delete-btn"
                              title="Delete permanently"
                              aria-label={`Delete settled session ${s.conversationTitle || s.title}`}
                              disabled={isDeleting || Boolean(restoringId)}
                              onClick={() => { setConfirmingId(s.id); setDeleteError(null) }}
                              className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </details>
              ))}
            </div>
          )}
          {restoreError && <p role="alert" className="border-t border-slate-100 px-3.5 py-2.5 text-xs text-rose-700">{restoreError}</p>}
        </div>
      )}

      <Dialog.Root open={Boolean(confirmingSession)} onOpenChange={open => { if (!open && !deletingId) setConfirmingId(null) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[520] bg-slate-900/35 backdrop-blur-xs" />
          <Dialog.Content data-testid="settled-delete-dialog" onKeyDown={event => event.stopPropagation()}
            className="fixed top-1/2 left-1/2 z-[530] w-[calc(100vw-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
            <Dialog.Title className="text-sm font-semibold text-slate-900">Delete settled session?</Dialog.Title>
            <Dialog.Description className="mt-3 text-xs leading-relaxed text-slate-600">
              Permanently delete the session <strong>{confirmingSession?.conversationTitle || confirmingSession?.title}</strong> and its transcript ({confirmingSession?.messageCount ?? 0} messages)? Other conversations are kept. This cannot be undone.
            </Dialog.Description>
            {deleteError && <p role="alert" className="mt-3 text-xs text-rose-700">{deleteError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" autoFocus disabled={Boolean(deletingId)} onClick={() => setConfirmingId(null)}
                className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
              <button type="button" disabled={Boolean(deletingId)} data-testid="settled-confirm-delete-btn" onClick={() => { if (confirmingSession) void handleConfirmDelete(confirmingSession.id) }}
                className="cursor-pointer rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{deletingId ? 'Deleting…' : 'Delete permanently'}</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <CanvasListButton
        data-testid="settled-stack-trigger"
        label="Settled agents"
        count={agents.length}
        countTestId="settled-stack-count"
        open={expanded}
        icon={<Archive aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-600" />}
        onClick={() => {
          setExpanded(value => !value)
          setConfirmingId(null)
        }}
      />
    </div>
  )
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
