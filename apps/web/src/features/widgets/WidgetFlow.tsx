import { useEffect, useRef, useState } from 'react'
import { Eye } from 'lucide-react'
import { useValue, type Editor, type TLRecord, type TLShapeId } from '../../canvas/engine/index.ts'
import { type CanvasRecord, type WidgetSummary, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { openChatForBox, openWidgetIdAtom, widgetsAtom } from '../../state/appState'
import { WidgetDialog } from './WidgetDialog'
import { useEditingLock } from '../../state/useEditingLock'

function receiveSummary(widget: WidgetSummary) {
  widgetsAtom.update(previous => {
    const updated = previous.map(item => widget.status === 'pending' && item.status === 'pending' && item.sourceBoxId === widget.sourceBoxId && item.id !== widget.id
      ? { ...item, status: 'superseded' as const } : item)
    return [...updated.filter(item => item.id !== widget.id), widget]
  })
}

function receiveRecord(editor: Editor, record: CanvasRecord) {
  // Server publication is already durable. Do not echo it into the autosave queue
  // or replace a local position/resize edit with an older server copy.
  const existing = editor.getShape(record.id as TLShapeId)
  if (!existing) editor.store.mergeRemoteChanges(() => editor.store.put([record as unknown as TLRecord]))
  else if (existing.type === 'widget-box' && record['type'] === 'widget-box') {
    const props = record['props'] as { title: string; icon: string }
    editor.store.mergeRemoteChanges(() => editor.store.put([{ ...existing, props: { ...existing.props, title: props.title, icon: props.icon } }]))
  }
}

export function WidgetFlow({ workspace, editor, flush }: { workspace: Workspace; editor: Editor | null; flush: () => Promise<void> }) {
  const [locked] = useEditingLock('canvas', workspace.id)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [syncError, setSyncError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const openId = useValue('open widget', () => openWidgetIdAtom.get(), [])
  const pending = useValue('pending widgets', () => widgetsAtom.get().filter(widget => widget.status === 'pending'), [])

  useEffect(() => {
    if (!editor) return
    let active = true, generation = 0
    widgetsAtom.set([])
    openWidgetIdAtom.set(null)
    const refresh = async (openPending = false) => {
      const current = ++generation
      try {
        await flush()
        const result = await api.listWidgets(workspace.id)
        if (!active || current !== generation) return
        widgetsAtom.set(result.widgets)
        for (const record of result.records) receiveRecord(editor, record)
        setSyncError(null)
        const query=new URLSearchParams(window.location.search)
        if(query.get('canvyardCapture')==='1'){
          const target=query.get('captureWidget')
          if(target && result.widgets.some(widget=>widget.id===target))openWidgetIdAtom.set(target)
        }else if (openPending && !openWidgetIdAtom.get()) openWidgetIdAtom.set(result.widgets.filter(widget => widget.status === 'pending').at(-1)?.id ?? null)
      } catch (error) {
        if (active && current === generation) setSyncError(error instanceof Error ? error.message : 'Unable to load widgets')
      }
    }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello') { void refresh(); return }
      if (event.type !== 'widget.updated' || event.widget.workspaceId !== workspace.id) return
      generation++
      const previous = widgetsAtom.get()
      const current = previous.find(widget => widget.id === openWidgetIdAtom.get())
      receiveSummary(event.widget)
      if (event.record) receiveRecord(editor, event.record)
      if (event.widget.status === 'pending' && (!openWidgetIdAtom.get() || (current?.status === 'pending' && current.sourceBoxId === event.widget.sourceBoxId))) openWidgetIdAtom.set(event.widget.id)
      void refresh()
    })
    void refresh(true)
    return () => { active = false; off(); widgetsAtom.set([]); openWidgetIdAtom.set(null) }
  }, [workspace.id, editor, flush, retry])

  return <>
    {(pending.length > 0 || syncError) && <div className="pointer-events-auto absolute top-3 left-1/2 z-[360] flex max-w-[calc(100%-5rem)] -translate-x-1/2 flex-wrap justify-center gap-2">
      {pending.map(widget => <button key={widget.id} type="button" data-testid="pending-widget-preview" onClick={() => openWidgetIdAtom.set(widget.id)} className="flex max-w-full cursor-pointer items-center gap-2 rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-medium text-indigo-700 shadow-md hover:bg-indigo-50"><Eye className="h-3.5 w-3.5 shrink-0" /><span className="truncate">Review {widget.title}</span></button>)}
      {syncError && <div role="alert" className="rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs text-rose-700">{syncError} <button type="button" onClick={() => setRetry(value => value + 1)} className="cursor-pointer font-semibold underline">Retry</button></div>}
    </div>}
    {openId && editor && <WidgetDialog
      key={`${workspace.id}:${openId}`}
      workspace={workspace}
      id={openId}
      onClose={() => openWidgetIdAtom.set(null)}
      onUpdate={receiveSummary}
      onBackToAgent={boxId => openChatForBox(boxId)}
      canvasLocked={locked}
      onApprove={async widget => {
        if (editor.getIsReadonly()) throw new Error('Unlock canvas editing to approve a widget.')
        await flush()
        if (editor.getIsReadonly()) throw new Error('Unlock canvas editing to approve a widget.')
        if (!mounted.current) return
        const result = await api.approveWidget(workspace.id, widget.id, editor.store.schema.serialize() as unknown as Record<string, unknown>)
        if (!mounted.current) return
        receiveSummary(result.widget)
        receiveRecord(editor, result.record)
        editor.setCurrentPage(result.record['parentId'] as Parameters<Editor['setCurrentPage']>[0])
        editor.select(result.record.id as TLShapeId)
        const bounds = editor.getShapePageBounds(result.record.id as TLShapeId)
        if (bounds) editor.zoomToBounds(bounds, { targetZoom: Math.min(editor.getZoomLevel(), 1), animation: { duration: 250 } })
      }}
    />}
  </>
}

