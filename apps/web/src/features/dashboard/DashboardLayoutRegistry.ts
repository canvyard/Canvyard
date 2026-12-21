import { DEFAULT_DASHBOARD_ID, type DashboardLayout, type DashboardPlacement, type DashboardWidget } from '@canvyard/shared'
import { DashboardLayoutStore } from './DashboardLayoutStore'

type Cache = { layout: DashboardLayout; pending: boolean }
interface Options {
  save: (widget: DashboardWidget, layout: DashboardLayout) => Promise<DashboardPlacement>
  readCache: (key: string) => Cache | null
  writeCache: (key: string, value: Cache) => void
  removeCache: (key: string) => void
}
const identity = (dashboardId: string, workspaceId: string, id: string) => `${dashboardId}/${workspaceId}/${id}`

/** A widget's pending saves and remote events belong to exactly one dashboard. */
export class DashboardLayoutRegistry {
  private stores = new Map<string, DashboardLayoutStore>()
  constructor(private readonly options: Options) {}
  get(widget: DashboardWidget) {
    const key = identity(widget.dashboardId, widget.workspaceId, widget.id)
    let store = this.stores.get(key)
    if (!store) {
      const cacheKey = `agentcanvas:dashboard-layout:v2:${key}`
      store = new DashboardLayoutStore({ layout: widget.layout, revision: widget.layoutRevision }, {
        save: layout => this.options.save(widget, layout),
        readCache: () => this.options.readCache(cacheKey) ?? (widget.dashboardId === DEFAULT_DASHBOARD_ID
          ? this.options.readCache(`agentcanvas:dashboard-layout:v1:${widget.workspaceId}/${widget.id}`) : null),
        writeCache: value => this.options.writeCache(cacheKey, value),
      })
      this.stores.set(key, store)
    }
    return store
  }
  receive(event: DashboardPlacement & { dashboardId: string; workspaceId: string; widgetId: string }) {
    this.stores.get(identity(event.dashboardId, event.workspaceId, event.widgetId))?.receive(event)
  }
  deleteDashboard(dashboardId: string) {
    for (const [key, store] of this.stores) {
      if (!key.startsWith(`${dashboardId}/`)) continue
      store.dispose()
      this.stores.delete(key)
      try { this.options.removeCache(`agentcanvas:dashboard-layout:v2:${key}`) } catch { /* Browser storage can be disabled. */ }
    }
  }
  flush() { for (const store of this.stores.values()) void store.flush() }
}
