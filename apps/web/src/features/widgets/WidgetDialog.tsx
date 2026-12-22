import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, ChevronLeft, ChevronRight, FolderOpen, Loader2, Maximize2, MessageSquare, Minimize2, X } from 'lucide-react'
import type { Widget, WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'
import { useWidgetArtifact } from './useWidgetArtifact'
import { WidgetFrame } from './WidgetFrame'
import { WidgetPinButton } from './WidgetPinButton'
import { WidgetHeader } from './WidgetHeader'

export function WidgetDialog({ workspace, id, onClose, onApprove, onBackToAgent, onUpdate, onOpenProject, canvasLocked = false, gallery, onReturnFocus }: {
  gallery?: { position: number; total: number; onPrevious: () => void; onNext: () => void }
  onReturnFocus?: () => void
  canvasLocked?: boolean
  workspace: { id: string; name: string }
  id: string
  onClose: () => void
  onApprove?: (widget: Widget) => Promise<void>
  onBackToAgent?: (boxId: string) => void
  onUpdate?: (widget: WidgetSummary) => void
  onOpenProject?: () => void
}) {
  const { widget, loading, error, setError, reload, updateSummary: mergeSummary } = useWidgetArtifact(workspace.id, id)
  const [busy, setBusy] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const alive = useRef(true)
  const dialog = useRef<HTMLDivElement>(null)
  const status = widget?.status
  const updateSummary = (updated: WidgetSummary) => {
    mergeSummary(updated)
    onUpdate?.(updated)
  }

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [workspace.id, id])

  const approve = async () => {
    if (busy || canvasLocked || status !== 'pending') return
    setBusy(true)
    setError(null)
    try {
      if (!widget || !onApprove) return
      await onApprove(widget)
      if (!alive.current) return
      onClose()
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to add widget') }
    finally { if (alive.current) setBusy(false) }
  }
  const dismiss = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await api.dismissWidget(workspace.id, id)
      if (!alive.current) return
      updateSummary(result.widget)
      onClose()
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to discard preview') }
    finally { if (alive.current) setBusy(false) }
  }
  const navigateGallery = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!gallery || gallery.total < 2 || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    // Handle keys only on the gallery surface or its navigation buttons.
    // Widget iframe events stay inside the iframe; settings and portaled
    // controls keep their own keyboard behavior, too.
    const target = event.target
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
    if (target !== event.currentTarget && !target.closest('[data-widget-gallery-navigation]')) return
    event.preventDefault()
    if (event.key === 'ArrowLeft') gallery.onPrevious()
    else gallery.onNext()
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[600] bg-slate-950/40 backdrop-blur-sm" />
      <Dialog.Content ref={dialog} data-testid="widget-dialog" onKeyDown={navigateGallery} onOpenAutoFocus={event => { if (gallery) { event.preventDefault(); dialog.current?.focus() } }} onCloseAutoFocus={event => { if (onReturnFocus) { event.preventDefault(); onReturnFocus() } }} onInteractOutside={event => event.preventDefault()} className={`fixed top-1/2 left-1/2 z-[610] flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl outline-none ${gallery || fullscreen ? 'h-dvh w-screen' : 'h-[90dvh] w-[90vw] rounded-2xl'}`}>
        <WidgetHeader key={`${workspace.id}/${id}`} widget={widget} onUpdate={updateSummary} title={
          <div className="min-w-0"><Dialog.Title title={widget?.title ?? 'Widget'} className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-900"><span aria-hidden="true" className="shrink-0">{widget?.icon ?? '✨'}</span><span className="min-w-0 truncate">{widget?.title ?? 'Widget'}</span>{status === 'pending' && <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">{widget?.targetWidgetId ? 'Update preview' : 'Preview'}</span>}</Dialog.Title><Dialog.Description className="sr-only">{gallery ? `Widget gallery · ${workspace.name}` : status === 'pending' ? widget?.targetWidgetId ? 'Review this update. Approval keeps the existing widget, saved state, dashboard pin, placement, and cover.' : 'Try the live widget. Approve it to add a separate box to your canvas.' : 'Live widget view'}</Dialog.Description></div>
        } actions={
          <div className="flex min-w-0 flex-wrap items-center gap-2 [&>button]:min-h-9">
            {status === 'published' && widget && <WidgetPinButton widget={widget} onUpdate={updateSummary} onError={setError} />}
            {onOpenProject && <button type="button" onClick={onOpenProject} className="flex min-h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg p-2 text-xs text-slate-500 hover:bg-slate-100"><FolderOpen className="h-4 w-4" />Open project</button>}
            {!gallery && <button type="button" aria-label={fullscreen ? 'Exit fullscreen widget' : 'Fullscreen widget'} onClick={() => setFullscreen(value => !value)} className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">{fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}</button>}
          </div>
        } windowControls={
          <Dialog.Close disabled={busy} aria-label={gallery ? 'Close widget gallery' : 'Close widget'} className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-50"><X className="h-4 w-4" /></Dialog.Close>
        } />
        <div className="relative min-h-0 flex-1 bg-slate-50">
          {loading ? <p role="status" className="flex h-full items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading widget…</p> : widget ? <WidgetFrame key={id} title={widget.title} html={widget.html} data={widget.data} fillWidth={Boolean(gallery)} managedRefresh={Boolean(widget.fetcherScript)} revision={widget.revision} previewState={widget.previewState} persistence={status === 'published' ? { workspaceId: workspace.id, id } : undefined} /> : null}
        </div>
        {error && <div role="alert" className="shrink-0 border-t border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">{error}{!widget && <button type="button" onClick={reload} className="ml-2 cursor-pointer font-semibold underline">Retry</button>}</div>}
        {gallery && <nav data-widget-gallery-navigation aria-label="Widget gallery" className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-3">
          <button type="button" aria-label="Previous widget" aria-keyshortcuts="ArrowLeft" disabled={gallery.total < 2} onClick={gallery.onPrevious} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-indigo-50 disabled:cursor-default disabled:opacity-40"><ChevronLeft className="h-4 w-4" />Previous</button>
          <div className="text-center text-xs text-slate-500"><p role="status" aria-live="polite" aria-atomic="true">{gallery.position} of {gallery.total}</p><p className="mt-0.5 hidden text-[10px] text-slate-400 sm:block">← / → to switch</p></div>
          <button type="button" aria-label="Next widget" aria-keyshortcuts="ArrowRight" disabled={gallery.total < 2} onClick={gallery.onNext} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-indigo-50 disabled:cursor-default disabled:opacity-40">Next<ChevronRight className="h-4 w-4" /></button>
        </nav>}
        {status === 'pending' && onApprove && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3">
          {onBackToAgent && <button type="button" disabled={busy || !widget} onClick={() => { onBackToAgent?.(widget!.sourceBoxId); onClose() }} className="mr-auto flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"><MessageSquare className="h-3.5 w-3.5" />Back to agent</button>}
          <button type="button" disabled={busy} onClick={() => void dismiss()} className="cursor-pointer rounded-lg px-3 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-50">Discard preview</button>
          <button type="button" data-testid="widget-approve" disabled={canvasLocked || busy || loading || !widget} title={canvasLocked ? 'Unlock canvas editing to approve this widget' : undefined} onClick={() => void approve()} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}{busy ? 'Saving…' : widget?.targetWidgetId ? 'Approve & update widget' : 'Approve & add to canvas'}</button>
        </div>}
        {(status === 'dismissed' || status === 'superseded') && <p role="status" className="shrink-0 border-t border-slate-200 px-4 py-3 text-xs text-slate-500">{widget?.appliedAt ? 'This update was applied to the existing widget.' : <>This preview was {status === 'superseded' ? 'replaced by a newer version' : 'discarded'}. Open the latest preview to continue.</>}</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
