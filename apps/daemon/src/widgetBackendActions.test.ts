import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WidgetActionSchema, widgetDocument, type Widget, type WidgetActionResult, type ServerMsg } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { parseWidgetActions } from './runtime/widgetActions'
import { receiveWidgetAction, type WidgetActionBackend } from '../../web/src/features/widgets/widgetActionHost'

const script = `
const {input,requestId}=globalThis.widgetAction;
if(typeof input?.id!=='string'||!/^[a-z0-9-]+$/.test(input.id))throw Error('Invalid task');
const response=await fetch(process.env.SERVICE_URL,{method:'POST',headers:{Authorization:'Bearer '+process.env.SERVICE_TOKEN,'Content-Type':'application/json','Idempotency-Key':requestId},body:JSON.stringify({id:input.id,done:true})});
if(!response.ok)throw Error('Update failed');
console.log(JSON.stringify({...(await response.json()),label:process.env.LABEL,cwd:process.cwd(),hostSecret:process.env.CANVAS_ACTION_HOST_SECRET??null}));
`
const action = (source = script) => ({ name: 'complete_task', title: 'Complete task', description: 'Marks the selected task complete in the configured external service.', script: source.trim() })

function bridge(backend?: WidgetActionBackend) {
  const listeners: ((event: unknown) => void)[] = [], sent: any[] = []
  const parent = { postMessage: (message: unknown) => { sent.push(message); void receiveWidgetAction({ source: frame, data: message }, frame, backend) } }
  const frame = { postMessage: (message: unknown) => { for (const listener of listeners) listener({ source: parent, data: message }) } }
  const context: Record<string, any> = { parent, crypto: { randomUUID }, TextEncoder, document: { addEventListener() {}, querySelectorAll: () => [] }, CustomEvent, setTimeout, clearTimeout, queueMicrotask }
  context.window = context
  context.addEventListener = (name: string, listener: (event: unknown) => void) => { if (name === 'message') listeners.push(listener) }
  context.dispatchEvent = () => {}
  vm.runInNewContext(widgetDocument('<main>Actions</main>').match(/<script>([\s\S]*?)<\/script>/)![1]!, context)
  return { context, listeners, sent, parent, frame }
}

describe('approved widget backend actions', { timeout: 20_000 }, () => {
  let home: string, project: string, otherProject: string, workspaceId: string, endpoint: string
  let created: Awaited<ReturnType<typeof createApp>>, server: Server, turns: number
  let hold: ((response: ServerResponse) => void) | null
  const updates: { authorization: string; key: string; body: unknown }[] = [], events: ServerMsg[] = []
  const config = () => loadConfig({ CANVYARD_HOME: path.join(home, 'data') })
  const options = () => ({ widgetActions: { timeoutMs: 1500, maxOutputBytes: 4096, maxConcurrent: 2 } })
  const writeEnv = (token = 'fixture-action-secret', label = 'First') => fs.writeFileSync(path.join(project, '.env'), `SERVICE_URL=${endpoint}\nSERVICE_TOKEN=${token}\nLABEL=${label}\nNODE_OPTIONS=--require=/missing\nNODE_PATH=/missing\n`)
  const propose = (source = script) => created.ctx.widgets.propose(workspaceId, 'shape:agent', `turn-${++turns}`, { title: 'Tasks', icon: '✅', html: '<button>Complete task</button>', actions: [action(source)] })
  const publish = (source = script) => { const widget = propose(source); return created.ctx.widgets.approve(workspaceId, widget.id, {}).widget }
  const invoke = (widget: Widget, requestId: string = randomUUID(), input: unknown = { id: 'task-1' }, workspace = workspaceId, name = 'complete_task') => created.app.inject({ method: 'POST', url: `/api/workspaces/${workspace}/widgets/${widget.id}/actions`, payload: { name, input, requestId } })
  const get = (widget: Widget, requestId: string, workspace = workspaceId) => created.app.inject({ url: `/api/workspaces/${workspace}/widgets/${widget.id}/actions/${requestId}` })
  const toggle = (widget: Widget, enabled: boolean) => created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/actions`, payload: { enabled } })
  const backend = (widget: Widget): WidgetActionBackend => ({
    run: async body => { const response = await invoke(widget, body.requestId, body.input, workspaceId, body.name); if (response.statusCode !== 200) throw Error(response.json().error); return response.json() },
    get: async requestId => (await get(widget, requestId)).json(),
  })

  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-actions-')))
    project = path.join(home, 'project'); otherProject = path.join(home, 'other')
    fs.mkdirSync(project); fs.mkdirSync(otherProject)
    turns = 0; hold = null; updates.length = 0; events.length = 0
    server = createServer(async (request, response) => {
      let raw = ''; for await (const chunk of request) raw += chunk
      updates.push({ authorization: request.headers.authorization ?? '', key: String(request.headers['idempotency-key'] ?? ''), body: JSON.parse(raw) })
      if (hold) { hold(response); return }
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ updated: true, count: updates.length }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks`
    writeEnv()
    created = await createApp(config(), options())
    workspaceId = created.ctx.workspaces.create('Tasks', undefined, project).id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { w: 320, h: 260 } },
    ], removed: [] })
    created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => {
    await created.app.close(); server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('executes a sandbox bridge call through REST and Node to a real authenticated HTTP update, using fresh project credentials', async () => {
    const widget = propose()
    assert.equal((await invoke(widget)).statusCode, 409)
    assert.equal(updates.length, 0)
    created.ctx.widgets.approve(workspaceId, widget.id, {})
    created.ctx.widgets.setPinned(workspaceId, widget.id, true)
    const previous = process.env['CANVAS_ACTION_HOST_SECRET']
    process.env['CANVAS_ACTION_HOST_SECRET'] = 'host-secret-not-in-project'
    try {
      const { context } = bridge(backend(widget))
      const result = await context.runWidgetAction('complete_task', { id: 'task-1' }, { requestId: 'click-1' })
      assert.deepEqual(result, { updated: true, count: 1, label: 'First', cwd: project, hostSecret: null })
      assert.deepEqual(updates[0], { authorization: 'Bearer fixture-action-secret', key: 'click-1', body: { id: 'task-1', done: true } })
      writeEnv('fixture-action-next', 'Next')
      assert.equal(((await invoke(widget, 'click-2')).json<WidgetActionResult>().data as {label: string}).label, 'Next')
      assert.equal(updates[1]!.authorization, 'Bearer fixture-action-next')
      assert.equal(created.ctx.widgets.get(workspaceId, widget.id).data, null)
      assert.doesNotMatch(JSON.stringify([events, created.ctx.widgets.dashboard(), created.ctx.widgets.list(workspaceId), created.ctx.canvas.getSnapshot(workspaceId)]), /globalThis.widgetAction|fixture-action-secret|task-1/)
    } finally { if (previous === undefined) delete process.env['CANVAS_ACTION_HOST_SECRET']; else process.env['CANVAS_ACTION_HOST_SECRET'] = previous }
  })

  it('deduplicates concurrent and completed requests across restart without replaying writes', async () => {
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"updated":true}'); resolve() } })
    const widget = publish(), first = invoke(widget, 'same-request')
    await incoming
    const duplicate = invoke(widget, 'same-request')
    assert.equal((await get(widget, 'same-request')).json().status, 'running')
    assert.equal((await invoke(widget, 'another-request')).statusCode, 409)
    release()
    assert.deepEqual((await duplicate).json(), (await first).json())
    assert.equal(updates.length, 1)
    assert.equal((await invoke(widget, 'same-request', { id: 'different' })).statusCode, 409)
    assert.equal((await invoke(widget, 'same-request', { id: 'task-1' }, workspaceId, 'other_action')).statusCode, 409)
    await created.app.close(); created = await createApp(config(), options())
    assert.equal((await invoke(widget, 'same-request')).json().status, 'succeeded')
    assert.equal(updates.length, 1)
  })

  it('canonicalizes input object keys while keeping different payloads distinct', async () => {
    const widget = publish('console.log(JSON.stringify(globalThis.widgetAction.input))')
    await invoke(widget, 'ordered', { a: 1, nested: { z: 2, b: 3 } })
    assert.equal((await invoke(widget, 'ordered', { nested: { b: 3, z: 2 }, a: 1 })).statusCode, 200)
    assert.equal((await invoke(widget, 'ordered', { nested: { b: 4, z: 2 }, a: 1 })).statusCode, 409)
  })

  it('rejects unknown actions, code injection, foreign workspaces, removed cards and oversized input', async () => {
    const widget = publish(), foreign = created.ctx.workspaces.create('Foreign').id
    assert.equal((await invoke(widget, 'bad-name', null, workspaceId, 'unapproved')).statusCode, 404)
    assert.equal((await invoke(widget, 'foreign', null, foreign)).statusCode, 404)
    assert.equal((await get(widget, 'foreign', foreign)).statusCode, 404)
    const injected = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/actions`, payload: { name: 'complete_task', input: {}, requestId: 'injection', script: 'console.log(null)' } })
    assert.equal(injected.statusCode, 400)
    assert.equal((await invoke(widget, 'large', '🙂'.repeat(20_000))).statusCode, 413)
    assert.equal((await invoke(widget, '../bad')).statusCode, 400)
    const blockedOrigin = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/actions`, headers: { origin: 'null' }, payload: { name: 'complete_task', input: {}, requestId: 'opaque-origin' } })
    assert.equal(blockedOrigin.statusCode, 403)
    created.ctx.canvas.removeShapeWithBindings(workspaceId, widget.boxId)
    assert.equal((await invoke(widget)).statusCode, 409)
    assert.equal(updates.length, 0)
  })

  it('pauses actions, cancels in-flight work and requires new approval after a project change', async () => {
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"updated":true}'); resolve() } })
    const widget = publish(), running = invoke(widget, 'interrupted')
    await incoming
    assert.equal((await toggle(widget, false)).statusCode, 200)
    assert.equal((await running).json().status, 'unknown')
    release(); hold = null
    assert.equal((await invoke(widget)).statusCode, 409)
    assert.equal((await toggle(widget, true)).statusCode, 200)
    assert.equal((await invoke(widget, 'interrupted')).json().status, 'unknown')
    assert.equal(updates.length, 1)
    const changed = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}`, payload: { projectDir: otherProject } })
    assert.equal(changed.statusCode, 200)
    assert.equal((await toggle(widget, true)).statusCode, 409)
    assert.equal((await invoke(widget)).statusCode, 409)
    // Returning to the original folder must not silently restore a revoked action grant.
    await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}`, payload: { projectDir: project } })
    assert.equal((await toggle(widget, true)).statusCode, 409)
    const next = publish()
    assert.equal((await invoke(next)).json().status, 'succeeded')
  })

  it('cancels running actions on card deletion and daemon shutdown without replay after restart', async () => {
    let release!: () => void
    let incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"updated":true}'); resolve() } })
    const widget = publish(), running = invoke(widget, 'removed')
    await incoming
    const card = created.ctx.canvas.getRecord(workspaceId, widget.boxId)!
    await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/canvas/changes`, payload: { schema: {}, put: [], removed: [widget.boxId] } })
    assert.equal((await running).json().status, 'unknown'); release()
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [card], removed: [] })
    incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"updated":true}'); resolve() } })
    const stopping = invoke(widget, 'shutdown')
    await incoming
    const closing = created.app.close()
    assert.equal((await stopping).json().status, 'unknown'); release()
    await closing; created = await createApp(config(), options())
    assert.equal((await invoke(widget, 'shutdown')).json().status, 'unknown')
    assert.equal(updates.length, 2)
    // Simulate an abrupt daemon loss that left only the initial durable receipt.
    created.ctx.db.prepare("UPDATE widget_action_runs SET status='running' WHERE widget_id=? AND request_id='shutdown'").run(widget.id)
    await created.app.close(); created = await createApp(config(), options())
    assert.equal((await get(widget, 'shutdown')).json().status, 'unknown')
    assert.equal((await invoke(widget, 'shutdown')).json().status, 'unknown')
    assert.equal(updates.length, 2)
  })

  it('limits global concurrency and keeps runs in different widgets independent', async () => {
    let accepted = 0, release!: () => void
    const responses: ServerResponse[] = []
    const incoming = new Promise<void>(resolve => { hold = response => { responses.push(response); if (++accepted === 2) { release = () => responses.forEach(value => value.end('{"updated":true}')); resolve() } } })
    const one = publish(), two = publish(), three = publish()
    const first = invoke(one, 'one'), second = invoke(two, 'two')
    await incoming
    assert.equal((await invoke(three, 'three')).statusCode, 409)
    release(); await Promise.all([first, second])
    assert.equal(updates.length, 2)
  })

  it('bounds execution/output, hides secrets and errors, and stores failures without automatic retries', async () => {
    for (const [source, expected] of [
      ['setInterval(()=>{},1000)', /timed out/],
      ["console.log('x'.repeat(5000))", /exceeded/],
      ["console.log('not json')", /one JSON/],
      ['console.log(JSON.stringify({token:process.env.SERVICE_TOKEN}))', /credential/],
      ["console.error(process.env.SERVICE_TOKEN);throw Error(process.env.SERVICE_TOKEN)", /failed/],
    ] as const) {
      const widget = publish(source), result = (await invoke(widget, 'failure')).json<WidgetActionResult>()
      assert.equal(result.status, 'failed'); assert.equal(result.data, null); assert.match(result.error!, expected)
      assert.doesNotMatch(JSON.stringify(result), /fixture-action-secret/)
      assert.deepEqual((await invoke(widget, 'failure')).json(), result)
    }
    assert.equal(updates.length, 0)
    assert.deepEqual(fs.readdirSync(path.join(home, 'data', 'widget-runners')), [])
  })

  it('rejects unavailable/linked project environments without exposing file contents', async () => {
    const widget = publish()
    const outside = path.join(home, 'outside.env'); fs.writeFileSync(outside, 'SERVICE_TOKEN=outside-secret')
    fs.unlinkSync(path.join(project, '.env')); fs.symlinkSync(outside, path.join(project, '.env'))
    const result = (await invoke(widget, 'linked')).json()
    assert.equal(result.status, 'failed'); assert.doesNotMatch(JSON.stringify(result), /outside-secret/)
    fs.unlinkSync(path.join(project, '.env')); writeEnv()
    fs.renameSync(project, `${project}-moved`)
    assert.equal((await invoke(widget)).statusCode, 409)
    fs.renameSync(`${project}-moved`, project)
    assert.equal((await invoke(widget)).json().status, 'succeeded')
  })
})

describe('widget action protocol and frame boundary', () => {
  it('validates action definitions and preserves them through the turn-scoped proposal protocol', () => {
    const base = { requestId: 'turn', title: 'Tasks', html: '<main>Tasks</main>', actions: [action()] }
    const parsed = parseWidgetActions('```agentcanvas-widget\n' + JSON.stringify(base) + '\n```', 'turn')
    assert.deepEqual(parsed.proposal!.actions, base.actions)
    for (const actions of [[action(), action()], [{ ...action(), name: '../bad' }], [{ ...action(), script: 'x'.repeat(100_001) }], Array.from({ length: 17 }, (_, index) => ({ ...action(), name: `action${index}` }))]) {
      assert.equal(WidgetActionSchema.safeParse({ ...base, actions }).success, false)
    }
  })

  it('blocks preview execution and binds calls to the exact frame and host-selected widget', async () => {
    const preview = bridge()
    await assert.rejects(preview.context.runWidgetAction('complete_task', {}, { requestId: 'preview' }), /disabled in previews/)
    let calls = 0
    const result: WidgetActionResult = { requestId: 'click', name: 'complete_task', status: 'succeeded', data: { updated: true }, error: null }
    const active = bridge({ run: async body => { calls++; assert.equal(body.requestId, 'click'); assert.ok(!('widgetId' in body)); return result }, get: async () => result })
    await receiveWidgetAction({ source: {}, data: { type: 'agentcanvas:widget-action', callId: 'forged', kind: 'run', requestId: 'click', name: 'complete_task', input: {} } }, active.frame, { run: async () => { calls++; return result }, get: async () => result })
    assert.equal(calls, 0)
    assert.deepEqual(await active.context.runWidgetAction('complete_task', {}, { requestId: 'click' }), { updated: true })
    assert.equal(calls, 1)
    assert.deepEqual(await active.context.getWidgetActionResult('click'), result)
  })

  it('ignores forged results and exposes request identity on errors without automatically retrying', async () => {
    let finish!: (value: WidgetActionResult) => void
    const pending = new Promise<WidgetActionResult>(resolve => { finish = resolve })
    let calls = 0
    const active = bridge({ run: () => { calls++; return pending }, get: async () => { throw Error('Not available') } })
    const promise = active.context.runWidgetAction('complete_task', {}, { requestId: 'keep-this-id' })
    const callId = active.sent[0].callId
    for (const listener of active.listeners) listener({ source: {}, data: { type: 'agentcanvas:widget-action-result', callId, result: { status: 'succeeded', data: 'forged' } } })
    finish({ requestId: 'keep-this-id', name: 'complete_task', status: 'unknown', data: null, error: 'Check the external service' })
    await assert.rejects(promise, (error: any) => error.requestId === 'keep-this-id' && error.status === 'unknown')
    assert.equal(calls, 1)
    await assert.rejects(active.context.runWidgetAction('complete_task', '🙂'.repeat(20_000)), /exceeds 64 KiB/)
    assert.equal(calls, 1)
  })
})
