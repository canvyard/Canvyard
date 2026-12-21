import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { widgetDocument, type WidgetData, type WidgetStateValues } from '@canvyard/shared'
import { widgetStateStore } from './widgetState'
import { api } from '../../api/rest'
import { receiveWidgetAction } from './widgetActionHost'

interface FrameProps { title: string; html: string; data: WidgetData; managedRefresh?: boolean; fillWidth?: boolean; revision?: number; previewState?: WidgetStateValues | undefined; persistence?: { workspaceId: string; id: string } | undefined }
const emptyState: WidgetStateValues = {}

export function WidgetFrame(props: FrameProps) {
  return props.persistence ? <PersistentFrame key={`${props.persistence.workspaceId}/${props.persistence.id}`} {...props} persistence={props.persistence} /> : <Renderer key={props.revision ?? 1} {...props} values={props.previewState ?? emptyState} />
}

function PersistentFrame(props: FrameProps & { persistence: { workspaceId: string; id: string } }) {
  const [store] = useState(() => widgetStateStore(props.persistence.workspaceId, props.persistence.id))
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  useEffect(() => { void store.load() }, [store])
  return <div className="flex h-full w-full flex-col">
    <div className="min-h-0 flex-1">{state.ready ? <Renderer key={props.revision ?? 1} {...props} values={state.values} onPatch={patch => store.patch(patch)} /> : <p role="status" className="p-4 text-xs text-slate-500">Restoring widget state…</p>}</div>
    {state.error && <p role="alert" className="shrink-0 bg-amber-50 px-3 py-2 text-xs text-amber-800">{state.error}<button type="button" onClick={() => void store.load()} className="ml-2 cursor-pointer underline">Retry</button></p>}
  </div>
}

/** Push fresh data into the existing frame without resetting its interactive state. */
function Renderer({ title, html, data, managedRefresh, fillWidth, values, onPatch, persistence, revision }: FrameProps & { values: WidgetStateValues; onPatch?: (patch: unknown) => void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [document] = useState(() => widgetDocument(html, data, values, managedRefresh, fillWidth))
  const patchHandler = useRef(onPatch)
  patchHandler.current = onPatch
  const sendData = () => {
    frame.current?.contentWindow?.postMessage({ type: 'agentcanvas:widget-data', data }, '*')
    frame.current?.contentWindow?.postMessage({ type: 'agentcanvas:widget-state', values }, '*')
  }
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      void receiveWidgetAction(event, frame.current?.contentWindow ?? null, persistence ? {
        run: body => api.runWidgetAction(persistence.workspaceId, persistence.id, { ...body, revision: revision ?? 1 }),
        get: requestId => api.getWidgetActionResult(persistence.workspaceId, persistence.id, requestId),
      } : undefined)
      // Sandboxed documents have an opaque origin: bind messages to this exact frame window.
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'agentcanvas:widget-state-patch') return
      patchHandler.current?.(event.data.patch)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [])
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'agentcanvas:widget-data', data }, '*')
  }, [data])
  useEffect(() => { frame.current?.contentWindow?.postMessage({ type: 'agentcanvas:widget-state', values }, '*') }, [values])
  return <iframe
    ref={frame}
    data-testid="widget-frame"
    title={`${title} live widget`}
    sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
    referrerPolicy="no-referrer"
    allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
    srcDoc={document}
    onLoad={sendData}
    className="h-full w-full border-0 bg-white"
  />
}
