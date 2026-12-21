import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Loader2, Trash2 } from 'lucide-react'
import type { WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'
import { prepareWidgetCover } from './prepareWidgetCover'
import { WidgetCoverImage } from './WidgetCoverImage'

export function WidgetCoverEditor({ widget, onUpdate }: { widget: WidgetSummary; onUpdate: (widget: WidgetSummary) => void }) {
  const input = useRef<HTMLInputElement>(null), alive = useRef(true), working = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const change = async (file: File | null) => {
    if (working.current) return
    working.current = true; setBusy(true); setError(null); setNotice(null)
    try {
      const png = file ? await prepareWidgetCover(file) : null
      if (!alive.current) return
      const result = png === null ? await api.removeWidgetCover(widget.workspaceId, widget.id) : await api.setWidgetCover(widget.workspaceId, widget.id, png)
      if (!alive.current) return
      onUpdate(result.widget)
      setNotice(file ? 'Cover saved on the project canvas and dashboard.' : 'Cover removed.')
    } catch (error) { if (alive.current) setError(error instanceof Error ? error.message : 'Unable to save widget cover.') }
    finally { working.current = false; if (alive.current) setBusy(false) }
  }
  return <div data-testid="widget-cover-editor" className="bg-white px-4 py-2 text-xs text-slate-600">
    <div className="flex flex-wrap items-center gap-3">
      {widget.cover ? <WidgetCoverImage widget={widget} className="h-12 w-24 rounded-lg border border-slate-200 bg-slate-50 object-cover" /> : <span aria-hidden="true" className="flex h-12 w-16 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-slate-400"><ImagePlus className="h-5 w-5" /></span>}
      <p className="min-w-0 flex-1 text-[11px] text-slate-400">PNG, JPEG or WebP · Up to 5 MiB · Cropped to fit each box</p>
      <input ref={input} data-testid="widget-cover-input" type="file" aria-label="Choose widget cover image" accept="image/png,image/jpeg,image/webp" className="hidden" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void change(file) }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-indigo-50 disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}{busy ? 'Saving cover…' : widget.cover ? 'Change cover' : 'Add cover'}</button>
      {widget.cover && <button type="button" aria-label="Remove cover image" disabled={busy} onClick={() => void change(null)} className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-2 text-xs text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" />Remove</button>}
    </div>
    {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
    {notice && <p role="status" className="mt-2 text-xs text-emerald-700">{notice}</p>}
  </div>
}
