import { useState } from 'react'
import type { Widget, WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'

export function WidgetActionControls({ widget, onUpdate }: { widget: Widget; onUpdate: (widget: WidgetSummary) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!widget.actions.length) return null
  const toggle = async () => {
    setBusy(true); setError(null)
    try { onUpdate((await api.setWidgetActions(widget.workspaceId, widget.id, !widget.actionsEnabled)).widget) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to update widget actions.') }
    finally { setBusy(false) }
  }
  return <section className="max-h-60 shrink-0 overflow-y-auto border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
    <div className="flex items-center justify-between gap-3">
      <span className="font-medium">{widget.actions.length} backend {widget.actions.length === 1 ? 'action' : 'actions'} · {widget.status === 'pending' ? 'Disabled in preview' : widget.actionsEnabled ? 'Enabled' : 'Paused'}</span>
      {widget.status === 'published' && <button type="button" disabled={busy} onClick={() => void toggle()} className="cursor-pointer rounded border border-slate-200 bg-white px-2 py-1 font-medium disabled:opacity-50">{busy ? 'Saving…' : widget.actionsEnabled ? 'Pause actions' : 'Enable actions'}</button>}
    </div>
    <p className="mt-1 leading-relaxed">{widget.status === 'pending' ? 'Approval lets this widget run these actions without further prompts. ' : ''}Actions run locally with this project’s .env and your user permissions. They can change external services. Pausing stops running scripts; completed external changes cannot be undone here.</p>
    {widget.actions.map(action => <details key={action.name} className="mt-2">
      <summary className="cursor-pointer font-medium">{action.title}</summary>
      <p className="mt-1">{action.description}</p>
      <pre data-testid="widget-action-source" className="mt-2 overflow-auto rounded-lg border border-slate-200 bg-white p-3 font-mono text-[11px] whitespace-pre-wrap break-words">{action.script}</pre>
    </details>)}
    {error && <p role="alert" className="mt-2 text-rose-700">{error}</p>}
  </section>
}
