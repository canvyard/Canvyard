import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { arrangeDashboardLayouts, changeDashboardLayout, dashboardWidgetBounds, toggleDashboardWidget, nextDashboardLayout, type NamedDashboard, type CanvasRecord, type DashboardLayout, type DashboardPlacement, type DashboardWidgetsResponse, type ServerMsg, type Widget } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { isDashboardPath, parseWorkspaceSlug, workspacePath } from '../../web/src/lib/paths'
import { DashboardLayoutStore } from '../../web/src/features/dashboard/DashboardLayoutStore'
import { runMigrations } from './db/migrations'

describe('cross-project widget dashboard', { timeout: 10_000 }, () => {
  let home: string, a: string, b: string
  let created: Awaited<ReturnType<typeof createApp>>
  let request = 0
  const events: ServerMsg[] = []
  const seed = (workspaceId: string) => created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
    { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1', meta: {} },
    { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { title: 'Planner', provider: 'codex', w: 320, h: 260 } },
  ], removed: [] })
  const propose = (workspaceId: string, title = 'Tasks', script?: string) => created.ctx.widgets.propose(workspaceId, 'shape:agent', `turn-${++request}`, {
    title, icon: '📚', html: '<main>HTML stays out of dashboard summaries</main>', sampleData: { private: 'Display data stays in artifact API' },
    ...(script ? { fetcherScript: script, refreshIntervalSeconds: 30 } : {}),
  })
  const publish = (workspaceId: string, title = 'Tasks', script?: string) => {
    const widget = propose(workspaceId, title, script)
    created.ctx.widgets.approve(workspaceId, widget.id, {})
    return created.ctx.widgets.get(workspaceId, widget.id)
  }
  const pin = (workspaceId: string, id: string, pinned = true) => created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}/widgets/${id}/pin`, payload: { pinned } })
  const list = async () => (await created.app.inject({ url: '/api/dashboard/widgets' })).json<DashboardWidgetsResponse>().widgets
  const place = (workspaceId: string, id: string, layout: unknown) => created.app.inject({ method: 'PUT', url: `/api/workspaces/${workspaceId}/widgets/${id}/dashboard-layout`, payload: { layout } })
  const ready = (workspaceId: string, id: string): Promise<Widget> => new Promise((resolve, reject) => {
    let off = () => {}
    const timer = setTimeout(() => { off(); reject(new Error('Refresh did not complete')) }, 3000)
    const check = () => {
      const current = created.ctx.widgets.get(workspaceId, id)
      if (current.refresh?.lastSuccessAt && !current.refresh.running) { clearTimeout(timer); off(); resolve(current) }
    }
    off = created.ctx.bus.subscribe(event => { if (event.type === 'widget.updated' && event.widget.id === id) check() })
    check()
  })
  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-dashboard-')))
    events.length = 0; request = 0
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    const first = path.join(home, 'Operations'), second = path.join(home, 'News')
    fs.mkdirSync(first); fs.mkdirSync(second)
    fs.writeFileSync(path.join(first, '.env'), 'PROJECT_LABEL=Operations\nAPI_TOKEN=dashboard-fixture-private\n')
    fs.writeFileSync(path.join(second, '.env'), 'PROJECT_LABEL=News\nAPI_TOKEN=another-fixture-private\n')
    a = created.ctx.workspaces.create('Operations', undefined, first).id
    b = created.ctx.workspaces.create('News', undefined, second).id
    seed(a); seed(b)
    created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('collects pinned published widgets across projects, with source metadata and no artifact contents', async () => {
    const operations = publish(a, 'Today’s tasks'), news = publish(b, 'Latest headlines')
    assert.deepEqual(await list(), [])
    assert.equal((await pin(a, operations.id)).statusCode, 200)
    assert.equal((await pin(b, news.id)).statusCode, 200)
    const response = await created.app.inject({ url: '/api/dashboard/widgets' })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['cache-control'], 'no-store')
    const widgets = response.json<DashboardWidgetsResponse>().widgets
    assert.equal(widgets.length, 2)
    assert.deepEqual(new Set(widgets.map(widget => widget.workspaceId)), new Set([a, b]))
    assert.deepEqual(widgets.find(widget => widget.id === operations.id)!.workspace, { id: a, name: 'Operations', slug: created.ctx.workspaces.require(a).slug })
    assert.equal(widgets.find(widget => widget.id === news.id)!.boxId, news.boxId)
    assert.doesNotMatch(response.body, /HTML stays|Display data|fixture-private|fetcherScript|data_json|projectDir/)
  })

  it('makes pinning idempotent and unpins without deleting or duplicating the original widget', async () => {
    const widget = publish(a)
    const before = created.ctx.canvas.getSnapshot(a)
    const first = created.ctx.widgets.setPinned(a, widget.id, true, 100)
    const again = created.ctx.widgets.setPinned(a, widget.id, true, 200)
    assert.equal(first.pinnedAt, 100)
    assert.equal(again.pinnedAt, 100)
    assert.equal((await list()).length, 1)
    const removed = await pin(a, widget.id, false)
    assert.equal(removed.statusCode, 200)
    assert.equal(removed.json<{ widget: Widget }>().widget.pinnedAt, null)
    assert.deepEqual(await list(), [])
    assert.deepEqual(created.ctx.canvas.getSnapshot(a), before)
    assert.equal(created.ctx.widgets.get(a, widget.id).status, 'published')
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === widget.id && event.widget.pinnedAt === 100))
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === widget.id && event.widget.pinnedAt === null))
  })

  it('enforces publication, ownership, existing cards, and boolean input', async () => {
    const pending = propose(a)
    assert.equal((await pin(a, pending.id)).statusCode, 409)
    const widget = publish(a)
    assert.equal((await pin(b, widget.id)).statusCode, 404)
    assert.equal((await pin(a, 'missing')).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${a}/widgets/${widget.id}/pin`, payload: { pinned: 'yes' } })).statusCode, 400)
    created.ctx.canvas.removeShapeWithBindings(a, widget.boxId)
    assert.equal((await pin(a, widget.id)).statusCode, 409)
    assert.deepEqual(await list(), [])
  })

  it('preserves pins and ordering across a daemon restart and uses current project names', async () => {
    const operations = publish(a), news = publish(b)
    created.ctx.widgets.setPinned(a, operations.id, true, 100)
    created.ctx.widgets.setPinned(b, news.id, true, 200)
    assert.deepEqual((await list()).map(widget => widget.id), [news.id, operations.id])
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    assert.deepEqual((await list()).map(widget => widget.id), [news.id, operations.id])
    const renamed = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${a}`, payload: { name: 'Operations overview' } })
    assert.equal(renamed.statusCode, 200)
    assert.equal((await list()).find(widget => widget.id === operations.id)!.workspace.name, 'Operations overview')
  })

  it('removes deleted widgets from the dashboard, restores pins on undo, and only emits membership changes', async () => {
    const widget = publish(a); await pin(a, widget.id)
    const original = created.ctx.canvas.getRecord(a, widget.boxId)!
    events.length = 0
    await created.app.inject({ method: 'POST', url: `/api/workspaces/${a}/canvas/changes`, payload: { schema: {}, put: [{ ...original, x: 900 }], removed: [] } })
    assert.ok(!events.some(event => event.type === 'dashboard.changed'))
    await created.app.inject({ method: 'POST', url: `/api/workspaces/${a}/canvas/changes`, payload: { schema: {}, put: [], removed: [widget.boxId] } })
    assert.deepEqual(await list(), [])
    assert.ok(events.some(event => event.type === 'dashboard.changed'))
    events.length = 0
    await created.app.inject({ method: 'POST', url: `/api/workspaces/${a}/canvas/changes`, payload: { schema: {}, put: [original], removed: [] } })
    assert.equal((await list())[0]!.id, widget.id)
    assert.ok(events.some(event => event.type === 'dashboard.changed'))
    const forged: CanvasRecord = { ...original, props: { ...(original['props'] as Record<string, unknown>), widgetId: 'different-artifact' } }
    created.ctx.canvas.applyChanges(a, { schema: {}, put: [forged], removed: [] })
    assert.deepEqual(await list(), [])
  })

  it('keeps pins after the source agent is settled', async () => {
    const session = created.ctx.sessions.open({ workspaceId: a, boxId: 'shape:agent', title: 'Planner', color: 'violet' }).session
    const widget = publish(a); await pin(a, widget.id)
    await created.ctx.sessions.settle(session.id)
    assert.equal((await list())[0]!.id, widget.id)
    assert.equal(created.ctx.widgets.get(a, widget.id).status, 'published')
  })

  it('refreshes pinned widgets in their original projects and leaves schedules intact when unpinned', async () => {
    const script = 'console.log(JSON.stringify({project:process.env.PROJECT_LABEL,cwd:process.cwd()}))'
    const operations = publish(a, 'Live operations', script), news = publish(b, 'Live news', script)
    await Promise.all([ready(a, operations.id), ready(b, news.id)])
    await pin(a, operations.id); await pin(b, news.id)
    const before = created.ctx.widgets.get(a, operations.id)
    await pin(a, operations.id, false)
    assert.deepEqual(created.ctx.widgets.get(a, operations.id).refresh, before.refresh)
    const response = await created.app.inject({ method: 'POST', url: `/api/workspaces/${b}/widgets/${news.id}/refresh` })
    assert.equal(response.statusCode, 200)
    const operationsData = created.ctx.widgets.get(a, operations.id).data as { project: string; cwd: string }
    const newsData = created.ctx.widgets.get(b, news.id).data as { project: string; cwd: string }
    assert.equal(operationsData.project, 'Operations'); assert.equal(newsData.project, 'News')
    assert.notEqual(operationsData.cwd, newsData.cwd)
    assert.equal((await list())[0]!.id, news.id)
  })

  it('saves independent dashboard geometry across restart, unpin/repin, and source deletion/undo', async () => {
    const widget = publish(a)
    await pin(a, widget.id)
    const source = created.ctx.canvas.getRecord(a, widget.boxId)!
    const layout = { x: 208, y: 112, w: 720, h: 560 }
    created.ctx.widgets.patchState(a, widget.id, { 'custom:note': 'Keep this note' })
    const response = await place(a, widget.id, layout)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { layout, revision: 1 })
    assert.equal((await place(a, widget.id, layout)).json<DashboardPlacement>().revision, 1)
    assert.deepEqual(created.ctx.canvas.getRecord(a, widget.boxId), source)
    assert.equal(created.ctx.widgets.getState(a, widget.id).values['custom:note'], 'Keep this note')
    assert.ok(events.some(event => event.type === 'dashboard.layout.updated' && event.widgetId === widget.id && event.layout.w === 720))
    await pin(a, widget.id, false); await pin(a, widget.id)
    assert.deepEqual((await list())[0]!.layout, layout)
    created.ctx.canvas.removeShapeWithBindings(a, widget.boxId)
    assert.deepEqual(await list(), [])
    created.ctx.canvas.applyChanges(a, { schema: {}, put: [source], removed: [] })
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    assert.deepEqual((await list())[0]!.layout, layout)
    assert.equal((await list())[0]!.layoutRevision, 1)
  })

  it('persists dashboard icon state and its original size independently from other boards and the source card', async () => {
    const widget = publish(a)
    const other = created.ctx.widgets.createDashboard('Other board')
    created.ctx.widgets.setPinned(a, widget.id, true)
    created.ctx.widgets.setPinned(a, widget.id, true, Date.now(), other.id)
    const source = created.ctx.canvas.getRecord(a, widget.boxId)
    created.ctx.widgets.patchState(a, widget.id, { 'custom:note': 'Keep this note' })
    const original = { x: 208, y: 112, w: 760, h: 560 }
    const collapsed = toggleDashboardWidget(original)
    const response = await place(a, widget.id, collapsed)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json<DashboardPlacement>().layout, collapsed)
    assert.ok(events.some(event => event.type === 'dashboard.layout.updated' && event.layout.collapsed))
    assert.equal(created.ctx.widgets.dashboard(other.id).widgets[0]!.layout.collapsed, undefined)
    assert.deepEqual(created.ctx.canvas.getRecord(a, widget.boxId), source)
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    const restored = (await list())[0]!
    assert.deepEqual(restored.layout, collapsed)
    const moved = changeDashboardLayout(restored.layout, 'move', 80, 48)
    await place(a, widget.id, moved)
    await pin(a, widget.id, false); await pin(a, widget.id)
    assert.deepEqual((await list())[0]!.layout, moved)
    const expanded = toggleDashboardWidget(moved)
    await place(a, widget.id, expanded)
    assert.deepEqual((await list())[0]!.layout, { ...original, x: 288, y: 160 })
    assert.equal(created.ctx.widgets.getState(a, widget.id).values['custom:note'], 'Keep this note')
    assert.deepEqual(created.ctx.canvas.getRecord(a, widget.boxId), source)
    assert.equal((await place(a, widget.id, { ...original, collapsed: 'true' })).statusCode, 400)
    assert.equal((await place(a, widget.id, { ...collapsed, w: 56, h: 56 })).statusCode, 400)
  })

  it('places new pins in free space and rejects layout writes to unavailable or foreign widgets', async () => {
    const first = publish(a), second = publish(b)
    assert.equal((await place(a, first.id, { x: 0, y: 0, w: 480, h: 420 })).statusCode, 409)
    await pin(a, first.id)
    await place(a, first.id, { x: 0, y: 0, w: 1200, h: 800 })
    await pin(b, second.id)
    const secondLayout = (await list()).find(widget => widget.id === second.id)!.layout
    assert.ok(secondLayout.y >= 824)
    assert.equal((await place(a, second.id, secondLayout)).statusCode, 404)
    for (const invalid of [{ ...secondLayout, x: -1 }, { ...secondLayout, w: 100 }, { ...secondLayout, h: 2000 }, { ...secondLayout, x: 1.5 }, { ...secondLayout, y: 20_001 }]) {
      assert.equal((await place(b, second.id, invalid)).statusCode, 400)
    }
    created.ctx.canvas.removeShapeWithBindings(b, second.boxId)
    assert.equal((await place(b, second.id, secondLayout)).statusCode, 409)
    const pending = propose(a)
    assert.equal((await place(a, pending.id, secondLayout)).statusCode, 409)
  })

  it('creates and renames named dashboards, validating names and retaining the default', async () => {
    const catalog = async () => (await created.app.inject({ url: '/api/dashboards' })).json<{ dashboards: NamedDashboard[] }>().dashboards
    assert.deepEqual((await catalog()).map(({ id, name }) => ({ id, name })), [{ id: 'default', name: 'Default' }])
    const response = await created.app.inject({ method: 'POST', url: '/api/dashboards', payload: { name: '  Financials  ' } })
    assert.equal(response.statusCode, 201)
    const dashboard = response.json<{ dashboard: NamedDashboard }>().dashboard
    assert.equal(dashboard.name, 'Financials')
    assert.notEqual(dashboard.id, 'default')
    assert.deepEqual(created.ctx.widgets.dashboard(dashboard.id).widgets, [])
    const renamed = await created.app.inject({ method: 'PATCH', url: `/api/dashboards/${dashboard.id}`, payload: { name: 'Family finances' } })
    assert.equal(renamed.json<{ dashboard: NamedDashboard }>().dashboard.name, 'Family finances')
    assert.equal((await catalog()).length, 2)
    for (const name of ['', '   ', 'x'.repeat(81), 123, null]) {
      assert.equal((await created.app.inject({ method: 'POST', url: '/api/dashboards', payload: { name } })).statusCode, 400)
      assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/dashboards/${dashboard.id}`, payload: { name } })).statusCode, 400)
    }
    assert.equal((await created.app.inject({ method: 'PATCH', url: '/api/dashboards/missing', payload: { name: 'Operations' } })).statusCode, 404)
    assert.ok(events.some(event => event.type === 'dashboard.changed'))
  })

  it('deletes only the dashboard and placements, preserving widgets, saved state and other boards', async () => {
    const shared = publish(a, 'Shared tasks', 'console.log(JSON.stringify({tasks:3}))')
    await ready(a, shared.id)
    created.ctx.widgetRefresh.setEnabled(a, shared.id, false)
    const exclusive = publish(b, 'Only on this board'), remembered = publish(a, 'Remembered layout')
    const board = created.ctx.widgets.createDashboard('To delete'), other = created.ctx.widgets.createDashboard('Keep')
    created.ctx.widgets.setPinned(a, shared.id, true, 100)
    created.ctx.widgets.setPinned(a, shared.id, true, 200, board.id)
    created.ctx.widgets.setPinned(a, shared.id, true, 300, other.id)
    created.ctx.widgets.setPinned(b, exclusive.id, true, 200, board.id)
    created.ctx.widgets.setPinned(a, remembered.id, true, 200, board.id)
    created.ctx.widgets.setPinned(a, remembered.id, false, 200, board.id)
    created.ctx.widgets.setDashboardLayout(a, shared.id, { x: 208, y: 112, w: 720, h: 560 }, other.id)
    created.ctx.widgets.patchState(b, exclusive.id, { 'custom:note': 'Keep my note' })
    const defaultBefore = created.ctx.widgets.dashboard(), otherBefore = created.ctx.widgets.dashboard(other.id)
    const sourceA = created.ctx.canvas.getSnapshot(a), sourceB = created.ctx.canvas.getSnapshot(b)
    const sharedBefore = created.ctx.widgets.get(a, shared.id), exclusiveBefore = created.ctx.widgets.get(b, exclusive.id)
    const stateBefore = created.ctx.widgets.getState(b, exclusive.id)
    events.length = 0
    const response = await created.app.inject({ method: 'DELETE', url: `/api/dashboards/${board.id}` })
    assert.equal(response.statusCode, 204)
    assert.equal(response.body, '')
    assert.equal((await created.app.inject({ url: `/api/dashboard/widgets?dashboardId=${board.id}` })).statusCode, 404)
    assert.equal(created.ctx.widgets.dashboards().dashboards.some(dashboard => dashboard.id === board.id), false)
    assert.deepEqual(created.ctx.widgets.get(a, shared.id), sharedBefore)
    assert.deepEqual(created.ctx.widgets.get(b, exclusive.id), { ...exclusiveBefore, pinnedAt: null })
    assert.equal(created.ctx.widgets.get(a, remembered.id).status, 'published')
    assert.deepEqual(created.ctx.widgets.getState(b, exclusive.id), stateBefore)
    assert.deepEqual(created.ctx.canvas.getSnapshot(a), sourceA)
    assert.deepEqual(created.ctx.canvas.getSnapshot(b), sourceB)
    assert.deepEqual(created.ctx.widgets.dashboard(), defaultBefore)
    assert.deepEqual(created.ctx.widgets.dashboard(other.id), otherBefore)
    assert.deepEqual(new Set(created.ctx.widgets.widgetDashboards(a, shared.id).dashboardIds), new Set(['default', other.id]))
    assert.deepEqual(created.ctx.widgets.widgetDashboards(b, exclusive.id).dashboardIds, [])
    assert.equal(created.ctx.db.prepare<[string], { count: number }>('SELECT COUNT(*) AS count FROM dashboard_widgets WHERE dashboard_id=?').get(board.id)!.count, 0)
    assert.ok(events.some(event => event.type === 'dashboard.deleted' && event.dashboardId === board.id))
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === exclusive.id && event.widget.pinnedAt === null))
    // Delayed saves cannot recreate a deleted board or its placements.
    assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${a}/widgets/${shared.id}/pin`, payload: { pinned: true, dashboardId: board.id } })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PUT', url: `/api/workspaces/${a}/widgets/${shared.id}/dashboard-layout`, payload: { dashboardId: board.id, layout: { x: 0, y: 0, w: 480, h: 420 } } })).statusCode, 404)
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    assert.equal(created.ctx.widgets.dashboards().dashboards.some(dashboard => dashboard.id === board.id), false)
    assert.deepEqual(created.ctx.widgets.get(b, exclusive.id), { ...exclusiveBefore, pinnedAt: null })
    assert.deepEqual(created.ctx.widgets.dashboard(other.id), otherBefore)
    assert.deepEqual(created.ctx.widgets.getState(b, exclusive.id), stateBefore)
  })

  it('deletes empty dashboards and protects Default even after it is renamed', async () => {
    const board = created.ctx.widgets.createDashboard('Empty')
    assert.equal((await created.app.inject({ method: 'DELETE', url: `/api/dashboards/${board.id}` })).statusCode, 204)
    created.ctx.widgets.renameDashboard('default', 'Home')
    const before = created.ctx.widgets.dashboards()
    events.length = 0
    assert.equal((await created.app.inject({ method: 'DELETE', url: '/api/dashboards/default' })).statusCode, 409)
    assert.equal((await created.app.inject({ method: 'DELETE', url: '/api/dashboards/missing' })).statusCode, 404)
    assert.deepEqual(created.ctx.widgets.dashboards(), before)
    assert.deepEqual(events, [])
  })

  it('pins the same live widget to multiple boards with independent layouts, revisions, and removals', async () => {
    const widget = publish(a)
    const operations = created.ctx.widgets.createDashboard('Team operations')
    const original = created.ctx.canvas.getSnapshot(a)
    const namedPin = (pinned: boolean) => created.app.inject({ method: 'PATCH', url: `/api/workspaces/${a}/widgets/${widget.id}/pin`, payload: { pinned, dashboardId: operations.id } })
    await pin(a, widget.id)
    assert.equal((await namedPin(true)).statusCode, 200)
    await namedPin(true)
    assert.equal(created.ctx.widgets.dashboard(operations.id).widgets.length, 1)
    assert.deepEqual(new Set(created.ctx.widgets.widgetDashboards(a, widget.id).dashboardIds), new Set(['default', operations.id]))
    const defaultLayout = { x: 208, y: 112, w: 720, h: 560 }, operationsLayout = { x: 800, y: 48, w: 400, h: 320 }
    await place(a, widget.id, defaultLayout)
    const response = await created.app.inject({ method: 'PUT', url: `/api/workspaces/${a}/widgets/${widget.id}/dashboard-layout`, payload: { layout: operationsLayout, dashboardId: operations.id } })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { layout: operationsLayout, revision: 1 })
    assert.equal(created.ctx.widgets.dashboard(operations.id).widgets[0]!.dashboardId, operations.id)
    assert.deepEqual((await list())[0]!.layout, defaultLayout)
    assert.deepEqual(created.ctx.widgets.dashboard(operations.id).widgets[0]!.layout, operationsLayout)
    assert.ok(events.some(event => event.type === 'dashboard.layout.updated' && event.dashboardId === operations.id && event.revision === 1))
    const namedResponse = await created.app.inject({ url: `/api/dashboard/widgets?dashboardId=${operations.id}` })
    assert.equal(namedResponse.headers['cache-control'], 'no-store')
    assert.doesNotMatch(namedResponse.body, /HTML stays|Display data|fixture-private|fetcherScript|projectDir/)
    // Removing Default does not affect the other board or the shared widget.
    const removed = await pin(a, widget.id, false)
    assert.notEqual(removed.json<{ widget: Widget }>().widget.pinnedAt, null)
    assert.deepEqual(await list(), [])
    assert.equal((await place(a, widget.id, defaultLayout)).statusCode, 409)
    assert.deepEqual(created.ctx.widgets.dashboard(operations.id).widgets[0]!.layout, operationsLayout)
    await pin(a, widget.id)
    assert.deepEqual((await list())[0]!.layout, defaultLayout)
    await namedPin(false)
    assert.equal(created.ctx.widgets.dashboard(operations.id).widgets.length, 0)
    assert.equal((await list()).length, 1)
    await namedPin(true)
    assert.deepEqual(created.ctx.widgets.dashboard(operations.id).widgets[0]!.layout, operationsLayout)
    assert.deepEqual(created.ctx.canvas.getSnapshot(a), original)
    const membership = await created.app.inject({ url: `/api/workspaces/${a}/widgets/${widget.id}/dashboards` })
    assert.deepEqual(new Set(membership.json<{ dashboardIds: string[] }>().dashboardIds), new Set(['default', operations.id]))
    // One source deletion hides all placements; undo restores both.
    created.ctx.canvas.removeShapeWithBindings(a, widget.boxId)
    assert.equal(created.ctx.widgets.dashboard(operations.id).widgets.length, 0)
    assert.deepEqual(await list(), [])
    created.ctx.canvas.applyChanges(a, { schema: {}, put: [original.records.find(record => record.id === widget.boxId)!], removed: [] })
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    assert.equal(created.ctx.widgets.dashboards().dashboards.find(board => board.id === operations.id)!.name, 'Team operations')
    assert.deepEqual((await list())[0]!.layout, defaultLayout)
    assert.deepEqual(created.ctx.widgets.dashboard(operations.id).widgets[0]!.layout, operationsLayout)
    assert.equal(created.ctx.widgets.dashboard(operations.id).widgets[0]!.layoutRevision, 1)
  })

  it('rejects unknown dashboards, foreign widgets, and layouts for widgets only pinned elsewhere', async () => {
    const widget = publish(a), board = created.ctx.widgets.createDashboard('Operations')
    await pin(a, widget.id)
    const url = `/api/workspaces/${a}/widgets/${widget.id}`
    assert.equal((await created.app.inject({ url: '/api/dashboard/widgets?dashboardId=missing' })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PATCH', url: `${url}/pin`, payload: { pinned: true, dashboardId: 'missing' } })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PUT', url: `${url}/dashboard-layout`, payload: { layout: { x: 0, y: 0, w: 480, h: 420 }, dashboardId: board.id } })).statusCode, 409)
    assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${b}/widgets/${widget.id}/pin`, payload: { pinned: true, dashboardId: board.id } })).statusCode, 404)
    assert.equal((await created.app.inject({ url: `/api/workspaces/${b}/widgets/${widget.id}/dashboards` })).statusCode, 404)
    for (const dashboardId of ['', 123, null, 'x'.repeat(81)]) {
      assert.equal((await created.app.inject({ method: 'PATCH', url: `${url}/pin`, payload: { pinned: true, dashboardId } })).statusCode, 400)
    }
    assert.equal(created.ctx.widgets.widgetDashboards(a, widget.id).dashboardIds.length, 1)
  })

  it('upgrades legacy pins and remembered layouts into Default without losing state or geometry', async () => {
    const first = publish(a), second = publish(b)
    const firstLayout = { x: 208, y: 112, w: 720, h: 560 }, secondLayout = { x: 0, y: 800, w: 400, h: 320 }
    const source = created.ctx.canvas.getSnapshot(a)
    created.ctx.widgets.patchState(a, first.id, { 'custom:note': 'Keep this note' })
    const version = runMigrations(created.ctx.db)
    // Reconstruct the shipped v23 representation, including an unpinned remembered placement.
    created.ctx.db.exec('DROP INDEX role_presets_workspace; ALTER TABLE role_presets DROP COLUMN workspace_id;')
    created.ctx.db.exec("DROP INDEX one_selected_session_per_box; DROP INDEX sessions_box; ALTER TABLE agent_sessions DROP COLUMN selected; ALTER TABLE agent_sessions DROP COLUMN conversation_title; CREATE UNIQUE INDEX one_active_session_per_box ON agent_sessions(workspace_id,box_id) WHERE status='active';")
    created.ctx.db.exec('ALTER TABLE workspaces DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile_key; ALTER TABLE agent_sessions DROP COLUMN hermes_history_after; ALTER TABLE agent_context_captures DROP COLUMN hermes_profile; ALTER TABLE workspaces DROP COLUMN hermes_model; DROP TABLE bridge_receipts; DROP TABLE dashboard_widgets; DROP TABLE dashboards; PRAGMA user_version=23;')
    created.ctx.db.prepare('UPDATE widgets SET pinned_at=?,dashboard_layout_json=?,dashboard_layout_revision=? WHERE id=?').run(123, JSON.stringify(firstLayout), 7, first.id)
    created.ctx.db.prepare('UPDATE widgets SET pinned_at=NULL,dashboard_layout_json=?,dashboard_layout_revision=? WHERE id=?').run(JSON.stringify(secondLayout), 3, second.id)
    assert.equal(runMigrations(created.ctx.db), version)
    assert.equal(runMigrations(created.ctx.db), version)
    const migrated = (await list())[0]!
    assert.equal(migrated.dashboardId, 'default')
    assert.equal(migrated.pinnedAt, 123)
    assert.deepEqual(migrated.layout, firstLayout)
    assert.equal(migrated.layoutRevision, 7)
    await pin(b, second.id)
    assert.deepEqual((await list()).find(widget => widget.id === second.id)!.layout, secondLayout)
    assert.equal((await list()).find(widget => widget.id === second.id)!.layoutRevision, 3)
    assert.deepEqual(created.ctx.canvas.getSnapshot(a), source)
    assert.equal(created.ctx.widgets.getState(a, first.id).values['custom:note'], 'Keep this note')
  })

  it('migrates existing pins into stable positions without changing widget state or source geometry', async () => {
    const first = publish(a), second = publish(b)
    await pin(a, first.id); await pin(b, second.id)
    created.ctx.widgets.patchState(a, first.id, { 'custom:completed': 3 })
    const source = created.ctx.canvas.getSnapshot(a)
    const latestVersion = runMigrations(created.ctx.db)
    created.ctx.db.exec("DROP INDEX one_selected_session_per_box; DROP INDEX sessions_box; ALTER TABLE agent_sessions DROP COLUMN selected; ALTER TABLE agent_sessions DROP COLUMN conversation_title; CREATE UNIQUE INDEX one_active_session_per_box ON agent_sessions(workspace_id,box_id) WHERE status='active';")
    created.ctx.db.exec('ALTER TABLE workspaces DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile_key; ALTER TABLE agent_sessions DROP COLUMN hermes_history_after; ALTER TABLE agent_context_captures DROP COLUMN hermes_profile; ALTER TABLE workspaces DROP COLUMN hermes_model; DROP TABLE bridge_receipts; DROP TABLE dashboard_widgets; DROP TABLE dashboards;')
    created.ctx.db.exec('DROP TABLE task_action_receipts; DROP TABLE project_tasks; DROP TABLE agent_roles; DROP TABLE role_presets;')
    created.ctx.db.exec('ALTER TABLE messages DROP COLUMN prompt_receipt_json;')
    created.ctx.db.exec('DROP TABLE project_chat_replies; DROP INDEX project_chat_deliveries; ALTER TABLE agent_deliveries DROP COLUMN project_chat_id; DROP TABLE project_chat_messages;')
    created.ctx.db.exec('DROP TABLE native_controls; DROP TABLE widget_action_runs; ALTER TABLE agent_sessions DROP COLUMN context_usage_json; ALTER TABLE widgets DROP COLUMN revision; ALTER TABLE widgets DROP COLUMN target_widget_id; ALTER TABLE widgets DROP COLUMN base_revision; ALTER TABLE widgets DROP COLUMN applied_at; ALTER TABLE widgets DROP COLUMN actions_json; ALTER TABLE widgets DROP COLUMN actions_enabled; ALTER TABLE widgets DROP COLUMN actions_project_dir; DROP TABLE subagent_tasks; DROP TABLE widget_covers; ALTER TABLE widgets DROP COLUMN cover_version; ALTER TABLE widgets DROP COLUMN cover_width; ALTER TABLE widgets DROP COLUMN cover_height; ALTER TABLE widgets DROP COLUMN dashboard_layout_json; ALTER TABLE widgets DROP COLUMN dashboard_layout_revision; PRAGMA user_version=11;')
    assert.equal(runMigrations(created.ctx.db), latestVersion)
    const migrated = await list()
    assert.deepEqual(migrated.map(widget => widget.layout), [{ x: 0, y: 0, w: 480, h: 420 }, { x: 504, y: 0, w: 480, h: 420 }])
    assert.deepEqual(created.ctx.canvas.getSnapshot(a), source)
    assert.equal(created.ctx.widgets.getState(a, first.id).values['custom:completed'], 3)
  })
})

describe('dashboard layout interaction and save ordering', () => {
  const base: DashboardLayout = { x: 0, y: 0, w: 480, h: 420 }
  const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
  const tick = () => new Promise(resolve => setImmediate(resolve))

  it('uses icon bounds for packing while preserving the original dimensions through moving and arranging', () => {
    const original = { ...base, w: 760, h: 560 }
    const icon = toggleDashboardWidget(original)
    assert.deepEqual(dashboardWidgetBounds(icon), { ...icon, w: 56, h: 56 })
    assert.deepEqual(changeDashboardLayout(icon, 'resize', 100, 100), icon)
    assert.deepEqual(toggleDashboardWidget(changeDashboardLayout(icon, 'move', 80, 48)), { ...original, x: 80, y: 48 })
    const arranged = arrangeDashboardLayouts([icon, icon, base], 375)
    assert.deepEqual(arranged.map(layout => [layout.x, layout.y, layout.w, layout.h]), [[0, 0, 760, 560], [80, 0, 760, 560], [0, 80, 368, 420]])
    assert.deepEqual(toggleDashboardWidget(arranged[1]!), { ...original, x: 80, y: 0 })
  })

  it('serializes collapse then restore during an in-flight save and recovers a failed collapsed placement', async () => {
    const first = deferred<DashboardPlacement>(), second = deferred<DashboardPlacement>()
    let calls = 0, cached: { layout: DashboardLayout; pending: boolean } | null = null
    const options = { save: () => (++calls === 1 ? first.promise : second.promise), readCache: () => cached, writeCache: (value: { layout: DashboardLayout; pending: boolean }) => { cached = structuredClone(value) } }
    const store = new DashboardLayoutStore({ layout: base, revision: 0 }, options)
    const icon = toggleDashboardWidget(base)
    store.set(icon); store.set(base)
    first.resolve({ layout: icon, revision: 1 }); await tick()
    assert.deepEqual(store.getSnapshot().layout, base)
    second.resolve({ layout: base, revision: 2 }); await tick()
    assert.deepEqual(store.getSnapshot().layout, base)
    const failed = new DashboardLayoutStore({ layout: base, revision: 0 }, { ...options, save: async () => { throw Error('Offline') } })
    failed.set(icon); await tick()
    const reloaded = new DashboardLayoutStore({ layout: base, revision: 0 }, options)
    assert.deepEqual(reloaded.getSnapshot().layout, icon)
    assert.deepEqual(toggleDashboardWidget(reloaded.getSnapshot().layout), base)
  })

  it('bounds movement and resizing and arranges varied widgets without overlap on narrow screens', () => {
    assert.deepEqual(changeDashboardLayout(base, 'move', -100, 25), { ...base, y: 24 })
    assert.deepEqual(changeDashboardLayout(base, 'resize', -1000, -1000), { ...base, w: 320, h: 320 })
    assert.deepEqual(changeDashboardLayout(base, 'resize', 5000, 5000), { ...base, w: 1920, h: 1600 })
    assert.deepEqual(changeDashboardLayout(base, 'resize', 24, 0), { ...base, w: 504 })
    const arranged = arrangeDashboardLayouts([base, { ...base, h: 600 }, base], 375)
    assert.deepEqual(arranged.map(layout => [layout.x, layout.y, layout.w]), [[0, 0, 368], [0, 444, 368], [0, 1068, 368]])
    assert.ok(nextDashboardLayout([{ ...base, w: 1200, h: 800 }]).y >= 824)
  })

  it('keeps the newest drop during an in-flight save, ignores stale events, and recovers pending browser placement', async () => {
    let cached: { layout: DashboardLayout; pending: boolean } | null = null, calls = 0
    const first = deferred<DashboardPlacement>(), second = deferred<DashboardPlacement>()
    const options = { save: () => (++calls === 1 ? first.promise : second.promise), readCache: () => cached, writeCache: (value: { layout: DashboardLayout; pending: boolean }) => { cached = structuredClone(value) } }
    const store = new DashboardLayoutStore({ layout: base, revision: 0 }, options)
    const moved = { ...base, x: 200 }, resized = { ...moved, w: 800 }
    store.set(moved); store.set(resized)
    assert.deepEqual(cached, { layout: resized, pending: true })
    const restored = new DashboardLayoutStore({ layout: base, revision: 0 }, options)
    assert.deepEqual(restored.getSnapshot().layout, resized)
    first.resolve({ layout: moved, revision: 1 }); await tick()
    assert.deepEqual(store.getSnapshot().layout, resized)
    second.resolve({ layout: resized, revision: 2 }); await tick()
    store.receive({ layout: base, revision: 0 })
    assert.deepEqual(store.getSnapshot().layout, resized)
    assert.equal((cached as { layout: DashboardLayout; pending: boolean } | null)?.pending, false)
  })

  it('retains failed layout saves for retry without discarding the local arrangement', async () => {
    let fail = true
    const moved = { ...base, x: 240 }
    const store = new DashboardLayoutStore({ layout: base, revision: 0 }, { save: async layout => { if (fail) throw new Error('Offline'); return { layout, revision: 1 } }, readCache: () => null, writeCache: () => {} })
    store.set(moved); await tick()
    assert.match(store.getSnapshot().error!, /not saved/)
    assert.deepEqual(store.getSnapshot().layout, moved)
    fail = false; await store.flush()
    assert.equal(store.getSnapshot().error, null)
    assert.equal(store.getSnapshot().revision, 1)
  })
})

describe('dashboard and project routing', () => {
  it('recognizes dashboard entry paths and preserves encoded project routes', () => {
    for (const pathname of ['/', '/dashboard', '/dashboard/']) assert.equal(isDashboardPath(pathname), true)
    assert.equal(isDashboardPath('/w/operations'), false)
    assert.equal(isDashboardPath('/dashboard/other'), false)
    assert.equal(parseWorkspaceSlug(workspacePath('operations & home')), 'operations & home')
    assert.equal(parseWorkspaceSlug('/dashboard'), null)
    assert.equal(parseWorkspaceSlug('/w/%invalid'), null)
  })
})
