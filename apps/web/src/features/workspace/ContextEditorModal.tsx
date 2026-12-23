import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, FileText, X } from 'lucide-react'
import type { MarkdownContextFile, Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'

export interface ContextEditorModalProps {
  onBusyChange?: (busy: boolean) => void
  embedded?: boolean
  workspace: Workspace
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ContextEditorModal({ workspace, open, onOpenChange, embedded = false, onBusyChange }: ContextEditorModalProps) {
  const [content, setContent] = useState('')
  const [filePath, setFilePath] = useState('')
  const [sources, setSources] = useState<MarkdownContextFile[]>([])
  const [selectedFile, setSelectedFile] = useState('CONTEXT.md')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  useEffect(() => { onBusyChange?.(saving); return () => onBusyChange?.(false) }, [saving, onBusyChange])
  const [savedToast, setSavedToast] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setFilePath('')
    setError(null)
    setSavedToast(false)
    api
      .getContext(workspace.id)
      .then((res) => {
        if (cancelled) return
        setContent(res.content)
        setFilePath(res.path)
        setSources(res.projectSources ?? [])
        setSelectedFile(res.projectSources?.some(file => file.name === 'CONTEXT.md') === false ? res.projectSources[0]?.name ?? 'CONTEXT.md' : 'CONTEXT.md')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load CONTEXT.md')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, workspace.id, workspace.projectDir])

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await api.putContext(workspace.id, { content })
      setFilePath(res.path)
      setSources(res.projectSources ?? [])
      setSavedToast(true)
      window.setTimeout(() => setSavedToast(false), 1600)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save CONTEXT.md')
    } finally {
      setSaving(false)
    }
  }

  const Title = embedded ? 'h2' : Dialog.Title
  const Description = embedded ? 'p' : Dialog.Description
  const body = <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Title className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <FileText className="h-4 w-4 text-indigo-600" />
                {workspace.name} — {workspace.projectDir ? 'Project context' : 'CONTEXT.md'}
              </Title>
              <Description className="mt-0.5 break-all font-mono text-[11px] text-slate-500">
                {selectedFile === 'CONTEXT.md' ? filePath || 'CONTEXT.md' : sources.find(file => file.name === selectedFile)?.path}
              </Description>
            </div>
            {!embedded && <Dialog.Close className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4 w-4" />
            </Dialog.Close>}
          </div>

          {workspace.projectDir && <label className="mt-3 flex items-center gap-2 text-xs text-slate-600">Context file<AppSelect aria-label="Context file" value={selectedFile} onValueChange={setSelectedFile} className="flex-1" options={[...sources.map(file => file.name).filter(name => name !== 'CONTEXT.md'), 'CONTEXT.md'].map(name => ({ value: name, label: name }))} /></label>}
          <div className="my-3 min-h-0 flex-1 overflow-hidden">
            {loading ? (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                Loading CONTEXT.md…
              </div>
            ) : (
              <textarea
                data-testid="context-editor-textarea"
                readOnly={selectedFile !== 'CONTEXT.md'}
                aria-label="Project context Markdown"
                value={selectedFile === 'CONTEXT.md' ? content : sources.find(file => file.name === selectedFile)?.content ?? ''}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                className="h-full w-full resize-none rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 font-mono text-xs leading-relaxed text-slate-800 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
              />
            )}
          </div>

          {error && <p className="mb-2 text-xs text-rose-600">{error}</p>}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="max-w-sm text-[11px] text-slate-400">
              {workspace.projectDir ? 'Project Markdown is read fresh on every turn. Edit CONTEXT.md here; other files are read-only.' : 'Shared project context injected into agent sessions in this project.'}
            </span>
            <div className="flex items-center gap-2">
              {savedToast && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                  <Check className="h-3.5 w-3.5" />
                  Saved
                </span>
              )}
              {!embedded && <Dialog.Close
                type="button"
                className="cursor-pointer rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Close
              </Dialog.Close>}
              <button
                type="button"
                data-testid="context-save-btn"
                disabled={loading || saving || selectedFile !== 'CONTEXT.md' || !filePath}
                onClick={() => void handleSave()}
                className="cursor-pointer rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save CONTEXT.md'}
              </button>
            </div>
          </div>
  </>
  if (embedded) return <section className="flex h-full min-h-0 flex-col p-5">{body}</section>
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-[510] flex h-[80vh] w-[calc(100vw-1rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
          {body}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
