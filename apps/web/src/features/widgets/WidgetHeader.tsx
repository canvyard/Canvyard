import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Widget, WidgetSummary } from '@canvyard/shared'
import { WidgetCoverEditor } from './WidgetCoverEditor'
import { WidgetActionControls } from './WidgetActionControls'
import { WidgetRefreshControls, refreshIntervalLabel } from './WidgetRefreshControls'

export function WidgetHeader({ widget, onUpdate, title, actions, windowControls }: {
  widget: Widget | null
  onUpdate: (widget: WidgetSummary) => void
  title: ReactNode
  actions: ReactNode
  windowControls: ReactNode
}) {
  const [coverOpen, setCoverOpen] = useState(false)
  const [scriptsOpen, setScriptsOpen] = useState(false)
  const controlsId = useId()
  const hasCover = widget?.status === 'published'
  const hasScripts = Boolean(widget && (widget.actions.length > 0 || widget.fetcherScript))

  const settingsToggles = <div className="flex min-w-0 flex-wrap items-center">
    {hasCover && <button type="button" aria-expanded={coverOpen} aria-controls={`${controlsId}-cover`} onClick={() => setCoverOpen(value => !value)} className="flex cursor-pointer items-center gap-1.5 px-2 py-2 font-medium hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500">
      <ChevronRight aria-hidden="true" className={`h-3 w-3 shrink-0 ${coverOpen ? 'rotate-90' : ''}`} />Cover image
    </button>}
    {hasScripts && <button type="button" aria-expanded={scriptsOpen} aria-controls={`${controlsId}-scripts`} onClick={() => setScriptsOpen(value => !value)} className="flex cursor-pointer items-center gap-1.5 px-2 py-2 font-medium hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500">
      <ChevronRight aria-hidden="true" className={`h-3 w-3 shrink-0 ${scriptsOpen ? 'rotate-90' : ''}`} />Actions &amp; scripts
    </button>}
  </div>

  return <>
    <div data-testid="widget-header" className="relative shrink-0 border-b border-slate-200 bg-white py-1.5 pr-14 pl-3 text-xs text-slate-600">
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-40">{title}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {widget?.status === 'published' && widget.refresh
            ? <WidgetRefreshControls workspaceId={widget.workspaceId} id={widget.id} refresh={widget.refresh} onUpdate={onUpdate} leadingControls={settingsToggles} trailingControls={actions} compact />
            : <>{settingsToggles}{actions}</>}
        </div>
      </div>
      <div className="absolute top-1.5 right-3 flex items-center gap-1">{windowControls}</div>
    </div>
    <div className={`max-h-60 shrink-0 overflow-y-auto text-xs text-slate-600 ${(hasCover && coverOpen) || (hasScripts && scriptsOpen) ? 'border-b border-slate-200' : ''}`}>
      {hasCover && widget && <div id={`${controlsId}-cover`} hidden={!coverOpen}>
        <WidgetCoverEditor widget={widget} onUpdate={onUpdate} />
      </div>}
      {hasScripts && widget && <div id={`${controlsId}-scripts`} hidden={!scriptsOpen} className="bg-slate-50">
        <WidgetActionControls widget={widget} onUpdate={onUpdate} />
        {widget.fetcherScript && <details className="px-4 py-2">
          <summary className="cursor-pointer font-medium">Background fetch script · Every {refreshIntervalLabel(widget.refresh?.intervalSeconds ?? 300)}{widget.status === 'pending' ? ' · Starts after approval' : ''}</summary>
          <p className="mt-2 leading-relaxed">Starts after approval and runs locally in this project with its .env variables and your user permissions. Returns JSON to the live view.</p>
          <pre data-testid="widget-fetcher-source" className="mt-2 overflow-auto rounded-lg border border-slate-200 bg-white p-3 font-mono text-[11px] whitespace-pre-wrap break-words">{widget.fetcherScript}</pre>
        </details>}
      </div>}
    </div>
  </>
}
