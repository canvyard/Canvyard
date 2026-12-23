import { MessageActions } from '../chat/MessageActions'
import { chatMessageText } from '@canvyard/shared'
import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Archive, Bot, Loader2, User, X } from 'lucide-react'
import type { AgentSession, ChatMessage } from '@canvyard/shared'
import { api } from '../../api/rest'
import { getBoxPalette } from '../../lib/palette'

export interface HistoryModalProps {
  session: AgentSession | null
  onClose: () => void
}

export function HistoryModal({ session, onClose }: HistoryModalProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!session) return
    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .getSessionMessages(session.id)
      .then((res) => {
        if (!cancelled) setMessages(res.messages)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load history')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [session])

  const palette = getBoxPalette(session?.color ?? 'violet')

  return (
    <Dialog.Root open={session !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="history-modal"
          className="fixed top-1/2 left-1/2 z-[510] flex h-[68vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none"
        >
          <div
            style={{ backgroundColor: palette.headerBg, borderColor: palette.border }}
            className="flex items-center justify-between border-b px-4 py-3"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                style={{ backgroundColor: palette.dot }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white"
              >
                <Archive className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <Dialog.Title
                  style={{ color: palette.headerText }}
                  className="truncate text-sm font-semibold"
                >
                  {session?.conversationTitle || session?.title || 'Settled session'}
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-slate-600">
                  Settled{' '}
                  {session?.settledAt ? new Date(session.settledAt).toLocaleString() : ''} ·{' '}
                  Read-only transcript
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close className="cursor-pointer rounded-lg p-1 text-slate-600 hover:bg-black/5 hover:text-slate-900">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-4">
            {loading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading transcript…
              </div>
            ) : error ? (
              <p className="text-center text-xs text-rose-600">{error}</p>
            ) : messages.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                No messages were exchanged before this session was settled.
              </div>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user'
                return (
                  <div
                    key={msg.id}
                    className={`flex gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
                  >
                    <div
                      className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${
                        isUser ? 'bg-slate-800' : 'bg-indigo-600'
                      }`}
                    >
                      {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
                    </div>
                    <div
                      className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed shadow-2xs ${
                        isUser
                          ? 'rounded-tr-sm bg-slate-900 text-white'
                          : 'rounded-tl-sm border border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      <p className="whitespace-pre-wrap break-words">{chatMessageText(msg)}</p><MessageActions text={chatMessageText(msg)} createdAt={msg.createdAt} />
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
