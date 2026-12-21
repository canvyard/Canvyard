import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { widgetDocument, type ServerMsg, type WidgetStateSnapshot } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { WidgetStateStore, type WidgetStateCache } from '../../web/src/features/widgets/WidgetStateStore'

describe('persistent widget state', () => {
  let home: string, workspaceId: string, id: string
  let created: Awaited<ReturnType<typeof createApp>>
  const events: ServerMsg[] = []
  const endpoint = (workspace = workspaceId, widget = id) => `/api/workspaces/${workspace}/widgets/${widget}/state`
  const patch = (values: Record<string, unknown>, workspace = workspaceId, widget = id) => created.app.inject({ method: 'PATCH', url: endpoint(workspace, widget), payload: { patch: values } })
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-widget-state-'))
    created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    workspaceId = created.ctx.workspaces.list()[0]!.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { w: 320, h: 260 } },
    ], removed: [] })
    id = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'test', { title: 'Stateful widget', icon: '📚', html: '<main>Widget</main>', sampleData: { task: 'Review' } }).id
    created.ctx.widgets.approve(workspaceId, id, {})
    events.length = 0
    created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('merges independent controls, keeps state separate from fetched data, and survives restart and card removal/undo', async () => {
    assert.deepEqual((await created.app.inject({ url: endpoint() })).json(), { values: {}, revision: 0 })
    assert.equal((await patch({ 'custom:completed': 2, 'control:textarea::notes': { value: 'Remember fractions' } })).statusCode, 200)
    const updated = (await patch({ 'custom:filter': 'today' })).json<WidgetStateSnapshot>()
    assert.deepEqual(updated, { values: { 'custom:completed': 2, 'control:textarea::notes': { value: 'Remember fractions' }, 'custom:filter': 'today' }, revision: 2 })
    assert.deepEqual(created.ctx.widgets.get(workspaceId, id).data, { task: 'Review' })
    const card = created.ctx.canvas.getRecord(workspaceId, `shape:widget-${id}`)!
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [card.id] })
    assert.deepEqual(created.ctx.widgets.getState(workspaceId, id), updated)
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [card], removed: [] })
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    const response = await created.app.inject({ url: endpoint() })
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.deepEqual(response.json(), updated)
  })

  it('keeps state out of artifact, dashboard, canvas, and WebSocket summaries', async () => {
    await patch({ 'custom:note': 'private note content' })
    assert.ok(events.some(event => event.type === 'widget.state.updated' && event.widgetId === id && event.revision === 1))
    created.ctx.widgets.setPinned(workspaceId, id, true)
    const artifacts = [created.ctx.widgets.get(workspaceId, id), created.ctx.widgets.list(workspaceId), created.ctx.widgets.dashboard(), created.ctx.canvas.getSnapshot(workspaceId), events]
    assert.doesNotMatch(JSON.stringify(artifacts), /private note content/)
  })

  it('rejects cross-project, pending, malformed, and oversized writes without changing saved values', async () => {
    const other = created.ctx.workspaces.create('Other').id
    assert.equal((await patch({ note: 'wrong project' }, other)).statusCode, 404)
    assert.equal((await created.app.inject({ url: endpoint(other) })).statusCode, 404)
    const pending = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'pending', { title: 'Pending', icon: '✨', html: '<p>Pending</p>' })
    assert.equal((await patch({ note: 'preview' }, workspaceId, pending.id)).statusCode, 409)
    assert.equal((await created.app.inject({ method: 'PATCH', url: endpoint(), payload: { patch: [] } })).statusCode, 400)
    await patch({ note: 'keep' })
    assert.equal((await patch({ oversized: '🙂'.repeat(20_000) })).statusCode, 413)
    assert.equal((await patch(Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`key:${i}`, i])))).statusCode, 413)
    assert.deepEqual(created.ctx.widgets.getState(workspaceId, id), { values: { note: 'keep' }, revision: 1 })
  })
})

describe('widget state client synchronization', () => {
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

  it('preserves new edits made while an older save is in flight and notifies both views', async () => {
    let cached: WidgetStateCache | null = null, calls = 0, notifications = 0
    const first = deferred<WidgetStateSnapshot>(), second = deferred<WidgetStateSnapshot>()
    const store = new WidgetStateStore({ load: async () => ({ values: {}, revision: 0 }), save: () => (++calls === 1 ? first.promise : second.promise), readCache: () => cached, writeCache: value => { cached = structuredClone(value) } })
    const offInline = store.subscribe(() => notifications++), offDialog = store.subscribe(() => notifications++)
    await store.load()
    store.patch({ note: 'first' }); store.patch({ note: 'second', filter: 'today' })
    assert.deepEqual(store.getSnapshot().values, { note: 'second', filter: 'today' })
    assert.deepEqual(cached!.pending, { note: 'second', filter: 'today' })
    first.resolve({ values: { note: 'first' }, revision: 1 }); await tick()
    assert.equal(store.getSnapshot().values.note, 'second')
    second.resolve({ values: { note: 'second', filter: 'today' }, revision: 2 }); await tick()
    assert.deepEqual(cached!.pending, {})
    assert.ok(notifications >= 8)
    offInline(); offDialog()
  })

  it('recovers unsent browser edits on reload and ignores older server responses', async () => {
    let cached: WidgetStateCache | null = { values: { note: 'saved on browser' }, pending: { note: 'saved on browser' }, revision: 1 }
    const save = deferred<WidgetStateSnapshot>()
    let remote: WidgetStateSnapshot = { values: { note: 'older', filter: 'today' }, revision: 2 }
    const store = new WidgetStateStore({ load: async () => remote, save: () => save.promise, readCache: () => cached, writeCache: value => { cached = structuredClone(value) } })
    await store.load()
    assert.equal(store.getSnapshot().values.note, 'saved on browser')
    // Another client updates the same key after this client's PATCH committed.
    remote = { values: { note: 'newer from other view', filter: 'all' }, revision: 4 }
    await store.load()
    save.resolve({ values: { note: 'saved on browser', filter: 'today' }, revision: 3 }); await tick()
    assert.deepEqual(store.getSnapshot().values, remote.values)
    assert.equal(store.getSnapshot().revision, 4)
  })

  it('retains edits after a failed save and retries them without requiring a mounted frame', async () => {
    let cached: WidgetStateCache | null = null, fail = true
    const store = new WidgetStateStore({ load: async () => ({ values: {}, revision: 0 }), save: async values => { if (fail) throw new Error('Offline'); return { values, revision: 1 } }, readCache: () => cached, writeCache: value => { cached = structuredClone(value) } })
    await store.load(); store.patch({ note: 'offline note' }); await tick()
    assert.match(store.getSnapshot().error!, /Retrying/)
    assert.deepEqual(cached!.pending, { note: 'offline note' })
    fail = false; await store.flush()
    assert.equal(store.getSnapshot().error, null)
    assert.deepEqual(cached!.pending, {})
  })

  it('reports invalid or oversized changes without overwriting the last valid state', async () => {
    let saves = 0
    const store = new WidgetStateStore({ load: async () => ({ values: { note: 'keep' }, revision: 1 }), save: async values => { saves++; return { values, revision: 2 } }, readCache: () => null, writeCache: () => {} })
    await store.load()
    store.patch({ note: '🙂'.repeat(20_000) })
    assert.match(store.getSnapshot().error!, /could not be saved/)
    assert.deepEqual(store.getSnapshot().values, { note: 'keep' })
    store.patch(['bad patch'])
    assert.match(store.getSnapshot().error!, /invalid/)
    assert.equal(saves, 0)
  })
})

describe('sandbox widget state API', () => {
  it('escapes initial state, merges custom keys, and accepts synchronization only from its parent', () => {
    const hostile = '</script><img src=x onerror=alert(1)>'
    const html = widgetDocument('<main>Safe widget</main>', null, { 'custom:note': hostile, 'custom:count': 2 })
    assert.ok(!html.includes(hostile))
    const listeners = new Map<string, ((event: unknown) => void)[]>(), sent: unknown[] = []
    const parent = { postMessage: (message: unknown) => sent.push(message) }
    const context: Record<string, any> = { parent, document: { addEventListener() {}, querySelectorAll: () => [] }, CustomEvent, setTimeout, queueMicrotask }
    context.window = context
    context.addEventListener = (name: string, listener: (event: unknown) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener])
    context.dispatchEvent = () => {}
    vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)![1]!, context)
    context.setWidgetState({ count: context.widgetState.count + 1 })
    context.setWidgetState({ count: context.widgetState.count })
    assert.equal(context.widgetState.count, 3)
    assert.equal(context.widgetState.note, hostile)
    assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: 'agentcanvas:widget-state-patch', patch: { 'custom:count': 3 } }])
    for (const listener of listeners.get('message')!) listener({ source: {}, data: { type: 'agentcanvas:widget-state', values: { 'custom:count': 99 } } })
    assert.equal(context.widgetState.count, 3)
    for (const listener of listeners.get('message')!) listener({ source: parent, data: { type: 'agentcanvas:widget-state', values: { 'custom:count': 4 } } })
    assert.equal(context.widgetState.count, 4)
  })
})
