import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2, Pause, Play, RefreshCw } from 'lucide-react'
import type { WidgetRefreshInfo, WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'

export function refreshIntervalLabel(seconds: number): string {
  return seconds % 3600 === 0 ? `${seconds / 3600}h` : seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
}

export function WidgetRefreshControls({ workspaceId, id, refresh, onUpdate, leadingControls }: {
  workspaceId: string; id: string; refresh: WidgetRefreshInfo; onUpdate: (widget: WidgetSummary) => void
  leadingControls?: ReactNode
}) {
  const [refreshRequested, setRefreshRequested] = useState(false)
  const [toggleRequested, setToggleRequested] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const refreshNow = async () => {
    setRefreshRequested(true)
    setError(null)
    try { const result = await api.refreshWidget(workspaceId, id); if (alive.current) onUpdate(result.widget) }
    catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to refresh widget') }
    finally { if (alive.current) setRefreshRequested(false) }
  }
  const toggle = async () => {
    setToggleRequested(true)
    setError(null)
    try { const result = await api.setWidgetRefresh(workspaceId, id, !refresh.enabled); if (alive.current) onUpdate(result.widget) }
    catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to update refresh settings') }
    finally { if (alive.current) setToggleRequested(false) }
  }
  return <div className={leadingControls ? 'min-w-0 w-full @3xl:w-auto' : '@container shrink-0 border-b border-slate-200 bg-slate-50 px-4 py-2'}>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {leadingControls}
      <p role="status" className={leadingControls ? 'w-full text-slate-500 @3xl:ml-auto @3xl:w-auto' : 'min-w-0 flex-1 basis-full text-slate-500 @sm:basis-auto'}>
        {refresh.running ? 'Refreshing…' : refresh.lastSuccessAt ? `Updated ${new Date(refresh.lastSuccessAt).toLocaleTimeString()}` : 'No successful refresh yet'}
        <span className="mx-1.5">·</span>{refresh.enabled ? `Every ${refreshIntervalLabel(refresh.intervalSeconds)}` : 'Auto refresh paused'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="widget-refresh-now" disabled={refreshRequested || refresh.running} onClick={() => void refreshNow()} className="flex min-h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">{refresh.running || refreshRequested ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Refresh now</button>
        <button type="button" data-testid="widget-refresh-toggle" disabled={toggleRequested} onClick={() => void toggle()} className="flex min-h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">{refresh.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{refresh.enabled ? 'Pause' : 'Resume'}</button>
      </div>
    </div>
    {(error || refresh.error) && <p role="alert" className="mt-2 text-xs text-amber-700">{error || refresh.error}{refresh.lastSuccessAt ? ' Showing the last successful data.' : ''}</p>}
  </div>
}
