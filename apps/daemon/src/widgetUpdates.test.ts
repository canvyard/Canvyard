import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { WidgetActionSchema, mergeWidgetArtifactSummary, widgetSummary, type ServerMsg, type Widget, type WidgetProposal } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { parseWidgetActions } from './runtime/widgetActions'
import { cliPrompt } from './runtime/LocalCliRuntime'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'

const action = { name: 'save', title: 'Save task', description: 'Saves the selected task.', script: 'console.log(JSON.stringify({version:1,input:globalThis.widgetAction.input}))' }
const html = '<main><h1>Original</h1><input id="notes"><button id="complete">Complete</button></main>'
const base = { title: 'Tasks', icon: '✅', html, actions: [action], sampleData: { version: 1 } }
function cover(): Buffer {
  const chunk = (type: string, data = Buffer.alloc(0)) => {
    const bytes = Buffer.alloc(data.length + 12); bytes.writeUInt32BE(data.length); bytes.write(type, 4); data.copy(bytes, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4); return bytes
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 40, 100, 220, 255]))), chunk('IEND')])
}

describe('reviewed in-place widget updates', { timeout: 15_000 }, () => {
  let home: string, workspaceId: string, widget: Widget, turns: number
  let created: Awaited<ReturnType<typeof createApp>>
  const events: ServerMsg[] = []
  const config = () => loadConfig({ CANVYARD_HOME: path.join(home, 'data') })
  const options = () => ({ widgetRefresh: { pollMs: 60_000, timeoutMs: 1500 }, widgetActions: { timeoutMs: 1500 } })
  const update = (patch: Partial<WidgetProposal> = {}, source = 'shape:agent') => created.ctx.widgets.propose(workspaceId, source, `turn-${++turns}`, {
    title: 'Improved tasks', icon: '🗂️', html: html.replace('Original', 'Updated'), targetWidgetId: widget.id, baseRevision: created.ctx.widgets.get(workspaceId, widget.id).revision, ...patch,
  })
  const approve = (preview: Widget, workspace = workspaceId) => created.app.inject({ method: 'POST', url: `/api/workspaces/${workspace}/widgets/${preview.id}/approve`, payload: { schema: {} } })
  const invoke = (requestId: string, revision?: number) => created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/actions`, payload: { name: 'save', input: { id: 'one' }, requestId, ...(revision ? { revision } : {}) } })
  const waitFor = async (predicate: () => boolean) => { const end = Date.now() + 5000; while (!predicate()) { if (Date.now() > end) throw Error('Widget did not reach expected state'); await new Promise(resolve => setTimeout(resolve, 10)) } }
  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-widget-updates-'))); turns = 0
    created = await createApp(config(), options()); workspaceId = created.ctx.workspaces.list()[0]!.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      ...['agent', 'other-agent'].map((name, i) => ({ id: `shape:${name}`, typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: i * 400, y: 0, props: { w: 320, h: 260 } })),
    ], removed: [] })
    const preview = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'initial', base)
    widget = created.ctx.widgets.approve(workspaceId, preview.id, {}).widget
    created.ctx.widgets.setPinned(workspaceId, widget.id, true)
    created.ctx.widgets.setDashboardLayout(workspaceId, widget.id, { x: 120, y: 320, w: 720, h: 520 })
    created.ctx.widgets.patchState(workspaceId, widget.id, { 'custom:count': 7, 'control:input::notes': { value: 'Keep my note' }, 'custom:operationId': 'original-operation' })
    events.length = 0; created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('updates the original artifact/card atomically while preserving live state, pins, both layouts, cover, data and action receipts', async () => {
    const bytes = cover(); created.ctx.widgets.setCover(workspaceId, widget.id, bytes.toString('base64'))
    const initial = created.ctx.widgets.get(workspaceId, widget.id)
    const card = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ ...card, x: 900, y: 650, props: { ...(card['props'] as object), w: 640, h: 440 } }], removed: [] })
    const record = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!, dashboard = created.ctx.widgets.dashboard().widgets[0]!, state = created.ctx.widgets.getState(workspaceId, widget.id)
    const receipt = (await invoke('original-operation', 1)).json()
    const preview = update({ sampleData: { version: 'preview-only' } })
    assert.deepEqual(preview.previewState, state.values)
    assert.deepEqual(preview.actions, initial.actions)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id), initial)
    // User edits made while reviewing must win over the preview's snapshot.
    created.ctx.widgets.patchState(workspaceId, widget.id, { 'custom:count': 8 })
    const response = await approve(preview)
    assert.equal(response.statusCode, 200, response.body)
    const published = response.json<{ widget: Widget }>().widget
    assert.equal(published.id, widget.id); assert.equal(published.revision, 2); assert.equal(published.targetWidgetId, null)
    assert.match(published.html, /Updated/); assert.equal(published.title, 'Improved tasks')
    assert.deepEqual(published.cover, initial.cover); assert.deepEqual(created.ctx.widgets.getCover(workspaceId, widget.id).png, bytes)
    assert.deepEqual(published.data, initial.data); assert.equal(published.createdAt, initial.createdAt); assert.equal(published.publishedAt, initial.publishedAt)
    assert.deepEqual(created.ctx.widgets.getState(workspaceId, widget.id), { values: { ...state.values, 'custom:count': 8 }, revision: state.revision + 1 })
    assert.deepEqual(created.ctx.canvas.getRecord(workspaceId, widget.boxId), { ...record, props: { ...(record['props'] as object), title: 'Improved tasks', icon: '🗂️' } })
    const nextDashboard = created.ctx.widgets.dashboard().widgets[0]!
    assert.equal(nextDashboard.id, dashboard.id); assert.equal(nextDashboard.pinnedAt, dashboard.pinnedAt); assert.deepEqual(nextDashboard.layout, dashboard.layout); assert.equal(nextDashboard.layoutRevision, dashboard.layoutRevision)
    assert.equal(created.ctx.widgets.list(workspaceId).records.length, 1)
    // A summary received before the artifact response must leave the old frame on its old code revision.
    assert.equal(mergeWidgetArtifactSummary(initial, widgetSummary(published)), initial)
    assert.equal(mergeWidgetArtifactSummary(published, { ...widgetSummary(published), actionsEnabled: false }).actionsEnabled, false)
    assert.equal(mergeWidgetArtifactSummary(published, widgetSummary(initial)), published)
    assert.deepEqual((await invoke('original-operation', 1)).json(), receipt)
    assert.equal((await invoke('old-view', 1)).statusCode, 409)
    assert.equal((await invoke('new-view', 2)).json().status, 'succeeded')
    assert.equal(created.ctx.widgets.get(workspaceId, preview.id).appliedAt !== null, true)
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === widget.id && event.widget.revision === 2 && event.record?.id === widget.boxId))
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === preview.id && event.widget.appliedAt !== null))
    assert.doesNotMatch(JSON.stringify([events, created.ctx.widgets.list(workspaceId), created.ctx.widgets.dashboard(), widgetSummary(preview)]), /Keep my note|custom:count|previewState|console.log/)
  })

  it('makes approval retries idempotent and restores revisions, state and pins after restart', async () => {
    const preview = update()
    assert.equal((await approve(preview)).statusCode, 200)
    assert.equal((await approve(preview)).json().widget.revision, 2)
    await created.app.close(); created = await createApp(config(), options())
    assert.equal((await approve(preview)).json().widget.id, widget.id)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).revision, 2)
    assert.equal(created.ctx.widgets.getState(workspaceId, widget.id).values['custom:count'], 7)
    assert.equal(created.ctx.widgets.dashboard().widgets.length, 1)
    assert.equal(created.ctx.widgets.list(workspaceId).records.length, 1)
    created.ctx.canvas.removeShapeWithBindings(workspaceId, widget.boxId)
    assert.equal((await approve(preview)).statusCode, 409)
    assert.equal(created.ctx.canvas.getRecord(workspaceId, widget.boxId), null)
  })

  it('leaves the live widget untouched when a preview is discarded or superseded', async () => {
    const initial = created.ctx.widgets.get(workspaceId, widget.id), state = created.ctx.widgets.getState(workspaceId, widget.id)
    const old = update(), latest = update()
    assert.equal((await approve(old)).statusCode, 409)
    created.ctx.widgets.dismiss(workspaceId, latest.id)
    assert.equal((await approve(latest)).statusCode, 409)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id), initial)
    assert.deepEqual(created.ctx.widgets.getState(workspaceId, widget.id), state)
  })

  it('rejects concurrent stale revisions and permits any active agent in the same project to propose a reviewed update', async () => {
    const one = update(), two = update({ title: 'Other agent update' }, 'shape:other-agent')
    assert.equal((await approve(two)).statusCode, 200)
    assert.equal((await approve(one)).statusCode, 409)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).title, 'Other agent update')
    assert.throws(() => update({ baseRevision: 1 }), /newer revision/)
    const current = update()
    assert.equal((await approve(current)).statusCode, 200)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).revision, 3)
  })

  for (const restartDaemon of [false, true]) {
    it(`lets another canvyard update the same widget after its settled creator is permanently deleted${restartDaemon ? ' and the daemon is restarted' : ''}`, async () => {
      const { session: creator } = created.ctx.sessions.open({ workspaceId, boxId: widget.sourceBoxId, title: 'Creator', color: 'violet' })
      const state = created.ctx.widgets.getState(workspaceId, widget.id)
      const card = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!
      const dashboard = created.ctx.widgets.dashboard().widgets[0]!
      const settled = await created.app.inject({ method: 'POST', url: `/api/sessions/${creator.id}/settle` })
      assert.equal(settled.statusCode, 200, settled.body)
      assert.equal(settled.json().session.lifecycle, 'settled')
      const deleted = await created.app.inject({ method: 'DELETE', url: `/api/sessions/${creator.id}` })
      assert.equal(deleted.statusCode, 204, deleted.body)
      if (restartDaemon) {
        await created.app.close()
        created = await createApp(config(), options())
      }
      assert.equal((await created.app.inject({ url: `/api/sessions/${creator.id}/messages` })).statusCode, 404)
      assert.equal(created.ctx.canvas.getRecord(workspaceId, creator.boxId), null)

      const { session: editor } = created.ctx.sessions.open({ workspaceId, boxId: 'shape:other-agent', title: 'Editor', color: 'blue' })
      assert.equal(editor.lifecycle, 'active')
      assert.deepEqual(created.ctx.widgets.agentCatalog(workspaceId), [{ id: widget.id, title: 'Tasks', icon: '✅', revision: 1 }])
      const source = await created.app.inject({ url: `/api/workspaces/${workspaceId}/widgets/${widget.id}` })
      assert.equal(source.statusCode, 200, source.body)
      assert.equal(source.json<{ widget: Widget }>().widget.html, html)

      const preview = update({ title: 'Continued by another agent' }, editor.boxId)
      assert.equal(preview.sourceBoxId, editor.boxId)
      assert.equal(preview.targetWidgetId, widget.id)
      assert.equal(preview.baseRevision, 1)
      assert.deepEqual(preview.previewState, state.values)
      assert.equal(created.ctx.widgets.get(workspaceId, widget.id).html, html)
      assert.equal(created.ctx.widgets.get(workspaceId, widget.id).revision, 1)

      const response = await approve(preview)
      assert.equal(response.statusCode, 200, response.body)
      const published = response.json<{ widget: Widget }>().widget
      assert.equal(published.id, widget.id)
      assert.equal(published.boxId, widget.boxId)
      assert.equal(published.status, 'published')
      assert.equal(published.revision, 2)
      assert.equal(published.title, preview.title)
      assert.equal(published.html, preview.html)
      assert.deepEqual(created.ctx.widgets.getState(workspaceId, widget.id), state)
      assert.deepEqual(created.ctx.canvas.getRecord(workspaceId, widget.boxId), {
        ...card, props: { ...(card['props'] as object), title: preview.title, icon: preview.icon },
      })
      const nextDashboard = created.ctx.widgets.dashboard().widgets[0]!
      assert.equal(nextDashboard.id, dashboard.id)
      assert.equal(nextDashboard.pinnedAt, dashboard.pinnedAt)
      assert.deepEqual(nextDashboard.layout, dashboard.layout)
      assert.equal(nextDashboard.layoutRevision, dashboard.layoutRevision)
      assert.deepEqual(created.ctx.widgets.list(workspaceId).records.map(record => record.id), [widget.boxId])
    })
  }

  it('rejects foreign, missing, unpublished and deleted targets or missing proposal sources', async () => {
    const foreign = created.ctx.workspaces.create('Foreign').id
    assert.throws(() => created.ctx.widgets.propose(foreign, 'shape:agent', 'foreign', { ...base, targetWidgetId: widget.id, baseRevision: 1 }), /Source agent card/)
    created.ctx.canvas.applyChanges(foreign, { schema: {}, put: [{ id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: {} }], removed: [] })
    assert.throws(() => created.ctx.widgets.propose(foreign, 'shape:agent', 'foreign-target', { ...base, targetWidgetId: widget.id, baseRevision: 1 }), /not found/)
    const foreignPending = created.ctx.widgets.propose(workspaceId, 'shape:other-agent', 'unpublished', base)
    assert.throws(() => update({ targetWidgetId: foreignPending.id }), /no longer published/)
    assert.throws(() => update({ targetWidgetId: 'missing' }), /not found/)
    const preview = update()
    assert.equal((await approve(preview, foreign)).statusCode, 404)
    created.ctx.canvas.removeShapeWithBindings(workspaceId, widget.boxId)
    assert.equal((await approve(preview)).statusCode, 409)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).revision, 1)
    // An update proposal also requires its proposing agent to remain present.
    const otherWidget = created.ctx.widgets.approve(workspaceId, foreignPending.id, {}).widget
    const otherUpdate = update({ targetWidgetId: otherWidget.id })
    created.ctx.canvas.removeShapeWithBindings(workspaceId, 'shape:agent')
    assert.equal((await approve(otherUpdate)).statusCode, 409)
  })

  it('preserves paused scripts on HTML-only edits and explicitly reviews additions, replacement and removal', async () => {
    created.ctx.widgetActions.setEnabled(workspaceId, widget.id, false)
    const preview = update()
    assert.equal((await approve(preview)).statusCode, 200)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).actions, [action])
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).actionsEnabled, false)
    const changed = update({ actions: [{ ...action, script: 'console.log(JSON.stringify({version:2}))' }] })
    assert.equal((await approve(changed)).statusCode, 200)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).actionsEnabled, false)
    created.ctx.widgetActions.setEnabled(workspaceId, widget.id, true)
    assert.deepEqual((await invoke('new-action')).json().data, { version: 2 })
    assert.equal((await approve(update({ actions: [] }))).statusCode, 200)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).actions, [])
    assert.equal((await invoke('removed-action')).statusCode, 409)
  })

  it('waits for in-flight external actions before swapping scripts, preserving the original receipt', async () => {
    const marker = path.join(home, 'action-started')
    const replacement = update({ actions: [{ ...action, script: `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'started');await new Promise(r=>setTimeout(r,150));console.log(JSON.stringify({done:true}))` }] })
    assert.equal((await approve(replacement)).statusCode, 200)
    const next = update(), running = invoke('in-flight', 2)
    await waitFor(() => fs.existsSync(marker))
    assert.equal((await approve(next)).statusCode, 409)
    assert.equal((await running).json().status, 'succeeded')
    assert.equal((await approve(next)).statusCode, 200)
    assert.deepEqual((await invoke('in-flight', 2)).json().data, { done: true })
  })

  it('preserves fetch data and paused schedules, and never starts a queued old fetcher after an update', async () => {
    const withFetcher = update({ fetcherScript: 'console.log(JSON.stringify({version:2}))', refreshIntervalSeconds: 30 })
    assert.equal((await approve(withFetcher)).statusCode, 200)
    await waitFor(() => created.ctx.widgets.get(workspaceId, widget.id).refresh?.lastSuccessAt !== null && created.ctx.widgets.get(workspaceId, widget.id).refresh?.running === false)
    created.ctx.widgetRefresh.setEnabled(workspaceId, widget.id, false)
    const before = created.ctx.widgets.get(workspaceId, widget.id)
    assert.equal((await approve(update())).statusCode, 200)
    const after = created.ctx.widgets.get(workspaceId, widget.id)
    assert.equal(after.fetcherScript, before.fetcherScript); assert.deepEqual(after.refresh, before.refresh); assert.deepEqual(after.data, { version: 2 })
    // refresh() queues its subprocess in a microtask. Approve synchronously before that microtask starts.
    const pending = update({ fetcherScript: 'console.log(JSON.stringify({version:3}))' })
    const queued = created.ctx.widgetRefresh.refresh(workspaceId, widget.id)
    created.ctx.widgets.approve(workspaceId, pending.id, {})
    await queued
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).data, { version: 2 })
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).refresh!.enabled, false)
    await created.ctx.widgetRefresh.refresh(workspaceId, widget.id)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).data, { version: 3 })
    assert.equal((await approve(update({ fetcherScript: null }))).statusCode, 200)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).refresh, null)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).data, { version: 3 })
  })

  it('rejects approval while a fetcher is executing and applies after it finishes', async () => {
    const marker = path.join(home, 'fetch-started')
    const first = update({ fetcherScript: `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'started');await new Promise(r=>setTimeout(r,150));console.log(JSON.stringify({version:2}))` })
    await approve(first); await waitFor(() => fs.existsSync(marker))
    const pending = update()
    assert.equal((await approve(pending)).statusCode, 409)
    await waitFor(() => created.ctx.widgets.get(workspaceId, widget.id).refresh?.running === false)
    assert.equal((await approve(pending)).statusCode, 200)
  })

  it('prevents stale canvas autosaves from restoring old labels while retaining current geometry', async () => {
    const oldRecord = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!
    await approve(update())
    const response = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/canvas/changes`, payload: { schema: {}, put: [{ ...oldRecord, x: 1234, y: 5678 }], removed: [] } })
    assert.equal(response.statusCode, 200)
    const current = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!
    assert.equal(current['x'], 1234); assert.equal(current['y'], 5678)
    assert.equal((current['props'] as { title: string }).title, 'Improved tasks')
  })

  it('exposes a metadata-only catalog and teaches normal agent turns to target existing revisions', () => {
    assert.deepEqual(created.ctx.widgets.agentCatalog(workspaceId), [{ id: widget.id, title: 'Tasks', icon: '✅', revision: 1 }])
    assert.doesNotMatch(JSON.stringify(created.ctx.widgets.agentCatalog(workspaceId)), /Keep my note|custom:|console.log|input/)
  })
})

describe('widget update protocol', () => {
  it('requires an explicit target/revision pair and allows inheriting scripts or removing them explicitly', () => {
    const base = { requestId: 'turn', title: 'Updated', html: '<main>Updated</main>' }
    for (const patch of [{ targetWidgetId: 'id' }, { baseRevision: 1 }, { targetWidgetId: 'id', baseRevision: 0 }]) assert.equal(WidgetActionSchema.safeParse({ ...base, ...patch }).success, false)
    const value = { ...base, targetWidgetId: 'id', baseRevision: 1, refreshIntervalSeconds: 60 }
    assert.equal(WidgetActionSchema.safeParse(value).success, true)
    assert.equal(WidgetActionSchema.safeParse({ ...value, fetcherScript: null }).success, false)
    assert.equal(WidgetActionSchema.safeParse({ ...base, targetWidgetId: 'id', baseRevision: 1, fetcherScript: null, actions: [] }).success, true)
    const parsed = parseWidgetActions('```agentcanvas-widget\n' + JSON.stringify(value) + '\n```', 'turn')
    assert.equal(parsed.proposal!.targetWidgetId, 'id'); assert.equal(parsed.proposal!.baseRevision, 1)
    assert.equal('actions' in parsed.proposal!, false)
  })

  it('includes the current widget catalog and update protocol in the actual agent prompt', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-update-prompt-'))
    let prompt = ''
    const created = await createApp(loadConfig({ CANVYARD_HOME: home }), { runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => ({ provider: 'codex', send: (text, context) => { prompt = cliPrompt(ctx, context, text, false); sink.status('idle') }, stop: async () => ({ resumeId: null }) }) } })
    try {
      const workspaceId = created.ctx.workspaces.list()[0]!.id
      created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: {} }], removed: [] })
      const widget = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'initial', base)
      created.ctx.widgets.approve(workspaceId, widget.id, {})
      created.ctx.widgets.patchState(workspaceId, widget.id, { 'custom:note': 'PRIVATE_SAVED_NOTE' })
      const session = created.ctx.sessions.open({ workspaceId, boxId: 'shape:agent', title: 'Builder', color: 'violet' }).session
      created.ctx.sessions.send(session.id, 'Update my Tasks widget')
      assert.match(prompt, /targetWidgetId/); assert.match(prompt, /baseRevision/); assert.ok(prompt.includes(widget.id)); assert.match(prompt, /"revision":1/)
      assert.doesNotMatch(prompt, /PRIVATE_SAVED_NOTE/)
    } finally { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) }
  })
})
