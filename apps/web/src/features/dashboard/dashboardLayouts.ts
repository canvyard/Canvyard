import type { DashboardWidget } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { DashboardLayoutRegistry } from './DashboardLayoutRegistry'

const registry = new DashboardLayoutRegistry({
  save: (widget, layout) => api.setDashboardLayout(widget.workspaceId, widget.id, layout, widget.dashboardId),
  readCache: key => JSON.parse(localStorage.getItem(key) ?? 'null'),
  writeCache: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
  removeCache: key => localStorage.removeItem(key),
})
export const dashboardLayoutStore = (widget: DashboardWidget) => registry.get(widget)

daemonSocket.subscribe(event => {
  if (event.type === 'hello') registry.flush()
  if (event.type === 'dashboard.layout.updated') registry.receive(event)
  if (event.type === 'dashboard.deleted') registry.deleteDashboard(event.dashboardId)
})
