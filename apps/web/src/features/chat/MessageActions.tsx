import { useState } from 'react'
import { Copy, GitBranch } from 'lucide-react'

/** Actions remain visible and keyboard accessible, including on touch screens. */
export function MessageActions({ text, createdAt, onFork, forkDisabled = false }: {
  text: string; createdAt: number; onFork?: (() => Promise<void>) | undefined; forkDisabled?: boolean
}) {
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const timestamp = new Date(createdAt).toISOString()
  const copy = async () => {
    setError(''); setNotice('')
    try { await navigator.clipboard.writeText(text); setNotice('Text copied') }
    catch { setError('Unable to copy. Select the text and use your browser’s Copy command.') }
  }
  const fork = async () => {
    if (!onFork || busy || forkDisabled) return
    setBusy(true); setError(''); setNotice('')
    try { await onFork() }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to create a new session.') }
    finally { setBusy(false) }
  }
  const button = 'inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-1 hover:bg-slate-400/20 focus-visible:outline-2 focus-visible:outline-indigo-400 disabled:cursor-default disabled:opacity-40'
  return <div data-testid="message-actions" className="mt-1.5 text-[10px] leading-4">
    <div className="flex flex-wrap items-center gap-x-1 opacity-80">
      <time dateTime={timestamp} title={timestamp} className="px-1.5 py-1">{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(createdAt)}</time>
      <button type="button" title="Copy message text" aria-label="Copy message text" onClick={() => void copy()} className={button}><Copy aria-hidden="true" className="h-3 w-3" />Copy</button>
      {onFork && <button type="button" title="Create a new session with the history up to and including this message" disabled={busy || forkDisabled} onClick={() => void fork()} className={button}><GitBranch aria-hidden="true" className="h-3 w-3" />{busy ? 'Creating…' : 'New session from here'}</button>}
    </div>
    {notice && <p role="status" className="px-1.5">{notice}</p>}
    {error && <p role="alert" className="px-1.5">{error}</p>}
  </div>
}
