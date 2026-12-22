import { it } from 'node:test'
import assert from 'node:assert/strict'
import { toggleDashboardWidget, type DashboardLayout, type DashboardWidget } from '@canvyard/shared'
import { DashboardLayoutRegistry } from '../../web/src/features/dashboard/DashboardLayoutRegistry'

it('separates pending saves, cached layouts and remote events for one widget on multiple dashboards', async () => {
  const cache = new Map<string, { layout: DashboardLayout; pending: boolean }>()
  const calls: string[] = []
  const options = {
    save: async (widget: DashboardWidget, layout: DashboardLayout) => { calls.push(widget.dashboardId); return { layout, revision: 1 } },
    removeCache: (key: string) => { cache.delete(key) },
    readCache: (key: string) => cache.get(key) ?? null,
    writeCache: (key: string, value: { layout: DashboardLayout; pending: boolean }) => { cache.set(key, structuredClone(value)) },
  }
  const registry = new DashboardLayoutRegistry(options)
  // Only the fields consumed by the layout registry are relevant to this test.
  const base = { workspaceId: 'project', id: 'shared-widget', layout: { x: 0, y: 0, w: 480, h: 420 }, layoutRevision: 0 }
  const financeWidget = { ...base, dashboardId: 'financials' } as DashboardWidget
  const operationsWidget = { ...base, dashboardId: 'operations' } as DashboardWidget
  const finances = registry.get(financeWidget), operations = registry.get(operationsWidget)
  assert.notEqual(finances, operations)
  assert.equal(registry.get(financeWidget), finances)
  const moved = { ...base.layout, x: 240 }, resized = { ...base.layout, w: 800 }
  finances.set(moved); operations.set(resized)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(finances.getSnapshot().layout, moved)
  assert.deepEqual(operations.getSnapshot().layout, resized)
  assert.deepEqual(calls, ['financials', 'operations'])
  assert.equal(cache.size, 2)
  assert.deepEqual(cache.get('agentcanvas:dashboard-layout:v2:financials/project/shared-widget'), { layout: moved, pending: false })
  assert.deepEqual(cache.get('agentcanvas:dashboard-layout:v2:operations/project/shared-widget'), { layout: resized, pending: false })
  registry.receive({ dashboardId: 'operations', workspaceId: 'project', widgetId: 'shared-widget', layout: { ...resized, y: 400 }, revision: 2 })
  assert.equal(operations.getSnapshot().layout.y, 400)
  assert.deepEqual(finances.getSnapshot().layout, moved)
  // Recovered outboxes remain scoped to their original board after a reload.
  cache.set('agentcanvas:dashboard-layout:v2:operations/project/shared-widget', { layout: { ...resized, x: 800 }, pending: true })
  const restored = new DashboardLayoutRegistry(options)
  assert.equal(restored.get(operationsWidget).getSnapshot().layout.x, 800)
  assert.deepEqual(restored.get(financeWidget).getSnapshot().layout, base.layout)
  // Pending placements from the single-dashboard app migrate only into Default.
  cache.set('agentcanvas:dashboard-layout:v1:project/shared-widget', { layout: { ...base.layout, y: 1200 }, pending: true })
  const upgraded = new DashboardLayoutRegistry(options)
  assert.equal(upgraded.get({ ...financeWidget, dashboardId: 'default' }).getSnapshot().layout.y, 1200)
  assert.equal(upgraded.get({ ...financeWidget, dashboardId: 'new-board' }).getSnapshot().layout.y, 0)
})

it('keeps collapsed state and remembered size scoped to one dashboard across caches and remote updates', async () => {
  const cache = new Map<string, { layout: DashboardLayout; pending: boolean }>()
  const registry = new DashboardLayoutRegistry({ save: async (_widget, layout) => ({ layout, revision: 1 }), readCache: key => cache.get(key) ?? null, writeCache: (key, value) => { cache.set(key, structuredClone(value)) }, removeCache: key => { cache.delete(key) } })
  const base = { workspaceId: 'project', id: 'widget', layout: { x: 0, y: 0, w: 760, h: 560 }, layoutRevision: 0 }
  const first = registry.get({ ...base, dashboardId: 'first' } as DashboardWidget)
  const second = registry.get({ ...base, dashboardId: 'second' } as DashboardWidget)
  first.set(toggleDashboardWidget(base.layout))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(first.getSnapshot().layout.collapsed, true)
  assert.deepEqual(second.getSnapshot().layout, base.layout)
  registry.receive({ dashboardId: 'first', workspaceId: 'project', widgetId: 'widget', layout: { ...base.layout, collapsed: true, x: 160 }, revision: 2 })
  assert.deepEqual(toggleDashboardWidget(first.getSnapshot().layout), { ...base.layout, x: 160 })
  assert.deepEqual(second.getSnapshot().layout, base.layout)
})

it('discards queued layout saves and cache entries for a deleted dashboard without affecting other boards', async () => {
  const cache = new Map<string, { layout: DashboardLayout; pending: boolean }>()
  const calls: string[] = []
  let reject!: (reason: Error) => void
  const pending = new Promise<never>((_resolve, fail) => { reject = fail })
  const registry = new DashboardLayoutRegistry({
    save: async (widget, layout) => {
      calls.push(widget.dashboardId)
      if (widget.dashboardId === 'deleted') return pending
      return { layout, revision: 1 }
    },
    readCache: key => cache.get(key) ?? null,
    writeCache: (key, value) => { cache.set(key, structuredClone(value)) },
    removeCache: key => { cache.delete(key) },
  })
  const base = { workspaceId: 'project', id: 'widget', layout: { x: 0, y: 0, w: 480, h: 420 }, layoutRevision: 0 }
  const deleted = registry.get({ ...base, dashboardId: 'deleted' } as DashboardWidget)
  const kept = registry.get({ ...base, dashboardId: 'kept' } as DashboardWidget)
  deleted.set({ ...base.layout, x: 200 })
  deleted.set({ ...base.layout, x: 400 })
  kept.set({ ...base.layout, y: 600 })
  registry.deleteDashboard('deleted')
  reject(new Error('Dashboard no longer exists'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.has('agentcanvas:dashboard-layout:v2:deleted/project/widget'), false)
  assert.deepEqual(cache.get('agentcanvas:dashboard-layout:v2:kept/project/widget'), { layout: { ...base.layout, y: 600 }, pending: false })
  assert.equal(kept.getSnapshot().layout.y, 600)
  registry.flush()
  await deleted.flush()
  deleted.set({ ...base.layout, x: 800 })
  assert.deepEqual(calls, ['deleted', 'kept'])
})
