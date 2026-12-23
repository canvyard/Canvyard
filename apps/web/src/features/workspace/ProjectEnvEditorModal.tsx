import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Settings2, X } from 'lucide-react'
import type { Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'

/** Mounted only while open, so secret values are discarded when the editor closes. */
export function ProjectEnvEditorModal({ workspace, onClose, embedded = false, onBusyChange }: { workspace: Workspace; onClose: () => void; embedded?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState<string | null>(null)
  const [filePath, setFilePath] = useState('')
  const [exists, setExists] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  useEffect(() => { onBusyChange?.(saving); return () => onBusyChange?.(false) }, [saving, onBusyChange])
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void api.getEnv(workspace.id).then(result => {
      if (cancelled) return
      setContent(result.content)
      setSavedContent(result.content)
      setFilePath(result.path)
      setExists(result.exists)
    }).catch((err: unknown) => {
      if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load .env')
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [workspace.id])

  const save = async () => {
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      const result = await api.putEnv(workspace.id, { content })
      setFilePath(result.path)
      setSavedContent(result.content)
      setExists(true)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save .env')
    } finally { setSaving(false) }
  }

  const Title = embedded ? 'h2' : Dialog.Title
  const Description = embedded ? 'p' : Dialog.Description
  const body = <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Title className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Settings2 className="h-4 w-4 text-indigo-600" />
                {workspace.name} — Project .env
              </Title>
              <Description className="mt-1 text-xs leading-relaxed text-slate-500">
                Save variables as NAME=value, one per line. Approved widget fetch scripts load them on every run.
              </Description>
            </div>
            {!embedded && <Dialog.Close disabled={saving} aria-label="Close environment editor" className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50">
              <X className="h-4 w-4" />
            </Dialog.Close>}
          </div>

          {filePath && <p className="mt-3 break-all font-mono text-[11px] text-slate-500">{filePath}</p>}
          {!loading && savedContent !== null && !exists && <p className="mt-2 text-xs text-slate-500">No .env file yet. Saving will create it.</p>}
          <div className="my-3 min-h-0 flex-1">
            {loading ? <p role="status" className="flex h-full items-center justify-center text-xs text-slate-400">Loading .env…</p> : (
              <textarea
                data-testid="project-env-textarea"
                aria-label="Project environment file"
                disabled={saving || savedContent === null}
                value={content}
                onChange={event => { setContent(event.target.value); setSaved(false) }}
                placeholder={'API_URL=https://example.com\nAPI_TOKEN='}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                className="h-full w-full resize-none rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 font-mono text-xs leading-relaxed text-slate-800 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-50"
              />
            )}
          </div>
          {error && <p role="alert" className="mb-2 text-xs text-rose-600">{error}</p>}
          <p className="mb-3 text-[11px] leading-relaxed text-slate-500">Stored as a local plaintext file. Values stay out of chat context and are available to approved background fetch scripts. Keep .env out of version control.</p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {saved && <span role="status" className="mr-auto text-xs font-medium text-emerald-600">Saved .env</span>}
            {!embedded && <Dialog.Close disabled={saving} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Close</Dialog.Close>}
            <button
              type="button"
              data-testid="project-env-save"
              disabled={loading || saving || savedContent === null || (exists && content === savedContent)}
              onClick={() => void save()}
              className="cursor-pointer rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >{saving ? 'Saving…' : 'Save .env'}</button>
          </div>
  </>
  if (embedded) return <section className="flex h-full min-h-0 flex-col p-5">{body}</section>
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !saving) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content
          onInteractOutside={event => event.preventDefault()}
          className="fixed top-1/2 left-1/2 z-[510] flex h-[min(80vh,42rem)] w-[calc(100vw-1rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none"
        >
          {body}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
