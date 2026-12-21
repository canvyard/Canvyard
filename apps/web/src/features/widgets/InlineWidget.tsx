import { Loader2 } from 'lucide-react'
import { useWidgetArtifact } from './useWidgetArtifact'
import { WidgetFrame } from './WidgetFrame'
import { WidgetRefreshControls } from './WidgetRefreshControls'

export function InlineWidget({ workspaceId, id, fillWidth = false }: { workspaceId: string; id: string; fillWidth?: boolean }) {
  const { widget, loading, error, reload, updateSummary } = useWidgetArtifact(workspaceId, id)
  return <>
    {widget?.refresh && <WidgetRefreshControls workspaceId={workspaceId} id={id} refresh={widget.refresh} onUpdate={updateSummary} />}
    <div className="relative min-h-0 flex-1 bg-slate-50">
      {loading ? <p role="status" className="flex h-full items-center justify-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading widget…</p> : widget?.status === 'published' ? <WidgetFrame key={id} title={widget.title} fillWidth={fillWidth} html={widget.html} data={widget.data} managedRefresh={Boolean(widget.fetcherScript)} revision={widget.revision} persistence={{ workspaceId, id }} /> : !error ? <p role="status" className="p-4 text-xs text-slate-500">This widget is no longer available.</p> : null}
    </div>
    {error && <p role="alert" className="shrink-0 bg-rose-50 px-4 py-2 text-xs text-rose-700">{error}<button type="button" onClick={reload} className="ml-2 cursor-pointer font-semibold underline">Retry</button></p>}
  </>
}
