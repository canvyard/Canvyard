import { WidgetStateValuesSchema } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { WidgetStateStore, type WidgetStateCache } from './WidgetStateStore'

const stores = new Map<string, WidgetStateStore>()
const keyFor = (workspaceId: string, id: string) => `agentcanvas:widget-state:v1:${workspaceId}:${id}`

export function widgetStateStore(workspaceId: string, id: string) {
  const key = keyFor(workspaceId, id)
  let store = stores.get(key)
  if (!store) {
    store = new WidgetStateStore({
      load: () => api.getWidgetState(workspaceId, id),
      save: patch => api.patchWidgetState(workspaceId, id, patch),
      readCache: () => {
        const text = localStorage.getItem(key)
        if (!text) return null
        const cached = JSON.parse(text) as WidgetStateCache
        if (!WidgetStateValuesSchema.safeParse(cached.values).success || !WidgetStateValuesSchema.safeParse(cached.pending).success || !Number.isSafeInteger(cached.revision) || cached.revision < 0) return null
        return cached
      },
      writeCache: cached => localStorage.setItem(key, JSON.stringify(cached)),
    })
    stores.set(key, store)
  }
  return store
}

// Reconcile other tabs and daemon restarts without broadcasting note contents in WebSocket events.
daemonSocket.subscribe(event => {
  if (event.type === 'hello') { for (const store of stores.values()) void store.load() }
  if (event.type === 'widget.state.updated') {
    const store = stores.get(keyFor(event.workspaceId, event.widgetId))
    if (store && event.revision > store.getSnapshot().revision) void store.load()
  }
})
