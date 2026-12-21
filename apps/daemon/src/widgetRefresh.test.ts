import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WidgetActionSchema, widgetDocument, type ServerMsg, type Widget, type WidgetActionResult } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'

const fetcher = `
const response = await fetch(process.env.API_URL, {headers:{Authorization:'Bearer '+process.env.API_TOKEN}});
if (!response.ok) throw new Error('HTTP '+response.status);
const data = await response.json();
console.log(JSON.stringify({...data,label:process.env.LABEL,cwd:process.cwd(),hostSecret:process.env.CANVAS_REFRESH_TEST_HOST_SECRET??null}));
`

describe('background widget refresh', { timeout: 30_000 }, () => {
  let home: string, project: string, otherProject: string, workspaceId: string, endpoint: string
  let created: Awaited<ReturnType<typeof createApp>>, server: Server
  let clock: number, version: number, httpStatus: number, requests: number, requestNumber: number
  let hold: ((response: ServerResponse) => void) | null
  const authorizations: string[] = [], events: ServerMsg[] = []
  const options = () => ({ widgetRefresh: { now: () => clock, pollMs: 60_000, timeoutMs: 1000, maxOutputBytes: 4096 } })
  const writeEnv = (token = 'fixture-token-one', label = 'First label') => fs.writeFileSync(path.join(project, '.env'), `API_URL=${endpoint}\nAPI_TOKEN=${token}\nLABEL="${label}"\nNODE_OPTIONS=--require=/does-not-exist\n`)
  const propose = (script = fetcher) => created.ctx.widgets.propose(workspaceId, 'shape:agent', `turn-${++requestNumber}`, {
    title: 'Live tasks', icon: '📚', html: '<main id="data">Live tasks</main>', fetcherScript: script, refreshIntervalSeconds: 30, sampleData: { version: 0 },
  })
  const approve = (widget: Widget) => created.ctx.widgets.approve(workspaceId, widget.id, {})
  const waitFor = (id: string, predicate: (widget: Widget) => boolean): Promise<Widget> => new Promise((resolve, reject) => {
    let off = () => {}
    const timer = setTimeout(() => { off(); reject(new Error('Widget did not reach expected refresh state')) }, 5000)
    const check = () => {
      const current = created.ctx.widgets.get(workspaceId, id)
      if (predicate(current)) { clearTimeout(timer); off(); resolve(current) }
    }
    off = created.ctx.bus.subscribe(event => { if (event.type === 'widget.updated' && event.widget.id === id) check() })
    check()
  })
  const ready = (id: string) => waitFor(id, widget => widget.refresh?.lastSuccessAt !== null && widget.refresh?.running === false)
  const refresh = (id: string) => created.ctx.widgetRefresh.refresh(workspaceId, id)
  const pause = (id: string) => created.ctx.widgetRefresh.setEnabled(workspaceId, id, false)

  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-refresh-')))
    project = path.join(home, 'project'); otherProject = path.join(home, 'other')
    fs.mkdirSync(project); fs.mkdirSync(otherProject)
    clock = Date.now() + 10_000; version = 1; httpStatus = 200; requests = 0; requestNumber = 0; hold = null
    authorizations.length = 0; events.length = 0
    server = createServer((request, response) => {
      requests++
      authorizations.push(request.headers.authorization ?? '')
      if (hold) { hold(response); return }
      response.writeHead(httpStatus, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ version, tasks: ['Review roadmap', 'Plan release'] }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks`
    writeEnv()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    workspaceId = created.ctx.workspaces.create('Live data', undefined, project).id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1', meta: {} },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { title: 'Planner', provider: 'codex', w: 320, h: 260 } },
    ], removed: [] })
    created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => {
    await created.app.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('fetches authenticated real HTTP data only after approval and rereads the project .env on every run', async () => {
    const previous = process.env['CANVAS_REFRESH_TEST_HOST_SECRET']
    process.env['CANVAS_REFRESH_TEST_HOST_SECRET'] = 'host-secret-not-in-project'
    try {
      const widget = propose()
      created.ctx.widgetRefresh.tick()
      assert.equal(requests, 0)
      assert.throws(() => refresh(widget.id), /Only published/)
      approve(widget)
      const first = await ready(widget.id)
      assert.equal(requests, 1)
      assert.deepEqual(first.data, { version: 1, tasks: ['Review roadmap', 'Plan release'], label: 'First label', cwd: project, hostSecret: null })
      assert.equal(authorizations[0], 'Bearer fixture-token-one')
      writeEnv('fixture-token-two', 'Updated label')
      version = 2
      await refresh(widget.id)
      assert.equal(authorizations[1], 'Bearer fixture-token-two')
      assert.equal((created.ctx.widgets.get(workspaceId, widget.id).data as { label: string }).label, 'Updated label')
      assert.doesNotMatch(JSON.stringify(created.ctx.widgets.list(workspaceId)), /fixture-token|API_TOKEN|Review roadmap/)
      assert.doesNotMatch(JSON.stringify(events), /fixture-token|host-secret-not-in-project/)
      assert.deepEqual(fs.readdirSync(path.join(home, 'data', 'widget-runners')), [])
    } finally {
      if (previous === undefined) delete process.env['CANVAS_REFRESH_TEST_HOST_SECRET']; else process.env['CANVAS_REFRESH_TEST_HOST_SECRET'] = previous
    }
  })

  it('runs on its durable interval without a browser and coalesces overlapping refresh requests', async () => {
    const widget = propose(); approve(widget); await ready(widget.id)
    clock += 29_999
    created.ctx.widgetRefresh.tick()
    assert.equal(requests, 1)
    version = 2; clock += 1
    const updated = waitFor(widget.id, current => (current.data as { version: number }).version === 2 && !current.refresh?.running)
    created.ctx.widgetRefresh.tick(); await updated
    assert.equal(requests, 2)
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"version":3}'); resolve() } })
    const first = refresh(widget.id), second = refresh(widget.id)
    assert.equal(first, second)
    await incoming
    assert.equal(requests, 3)
    release(); await Promise.all([first, second])
    assert.equal(requests, 3)
    approve(widget)
    created.ctx.widgetRefresh.tick()
    assert.equal(requests, 3)
  })

  for (const restartDaemon of [false, true]) {
    it(`preserves a published widget, automatic refresh and backend actions after permanently deleting its settled creator${restartDaemon ? ' and restarting the daemon' : ''}`, async () => {
      const { session } = created.ctx.sessions.open({ workspaceId, boxId: 'shape:agent', title: 'Planner', color: 'violet' })
      const widget = created.ctx.widgets.propose(workspaceId, session.boxId, 'delete-creator', {
        title: 'Live tasks', icon: '📚', html: '<main>Live tasks</main>',
        fetcherScript: fetcher, refreshIntervalSeconds: 30,
        actions: [{
          name: 'complete_task', title: 'Complete task', description: 'Saves a completed task in the project.',
          script: `
            import { writeFile } from 'node:fs/promises';
            await writeFile('completed-task.json', JSON.stringify(globalThis.widgetAction.input));
            console.log(JSON.stringify({saved:true,label:process.env.LABEL,requestId:globalThis.widgetAction.requestId}));
          `,
        }],
      })
      approve(widget)
      await ready(widget.id)
      created.ctx.widgets.setPinned(workspaceId, widget.id, true)
      const state = created.ctx.widgets.patchState(workspaceId, widget.id, { 'custom:note': 'Keep this note' })
      const published = created.ctx.widgets.get(workspaceId, widget.id)
      const card = created.ctx.canvas.getRecord(workspaceId, widget.boxId)
      assert.equal(published.refresh?.enabled, true)
      assert.equal(published.actionsEnabled, true)
      assert.equal(requests, 1)

      const settled = await created.app.inject({ method: 'POST', url: `/api/sessions/${session.id}/settle` })
      assert.equal(settled.statusCode, 200, settled.body)
      assert.equal(settled.json().session.lifecycle, 'settled')
      assert.equal(created.ctx.canvas.getRecord(workspaceId, session.boxId), null)
      const deleted = await created.app.inject({ method: 'DELETE', url: `/api/sessions/${session.id}` })
      assert.equal(deleted.statusCode, 204, deleted.body)
      if (restartDaemon) {
        await created.app.close()
        created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
      }
      assert.equal((await created.app.inject({ url: `/api/sessions/${session.id}/messages` })).statusCode, 404)
      assert.equal(created.ctx.canvas.getRecord(workspaceId, session.boxId), null)

      const artifact = await created.app.inject({ url: `/api/workspaces/${workspaceId}/widgets/${widget.id}` })
      assert.equal(artifact.statusCode, 200, artifact.body)
      assert.deepEqual(artifact.json<{ widget: Widget }>().widget, published)
      assert.deepEqual(created.ctx.canvas.getRecord(workspaceId, widget.boxId), card)
      assert.deepEqual(created.ctx.widgets.getState(workspaceId, widget.id), state)
      assert.equal(created.ctx.widgets.dashboard().widgets[0]?.id, widget.id)

      // Advance the persisted schedule; do not use the manual refresh endpoint.
      version = 2
      clock = published.refresh!.nextRefreshAt!
      const refreshed = waitFor(widget.id, current => (current.data as { version: number }).version === 2 && !current.refresh?.running)
      created.ctx.widgetRefresh.tick()
      const latest = await refreshed
      assert.equal(requests, 2)
      assert.deepEqual(authorizations, ['Bearer fixture-token-one', 'Bearer fixture-token-one'])
      assert.equal(latest.refresh?.lastSuccessAt, clock)
      assert.equal(latest.refresh?.nextRefreshAt, clock + 30_000)
      assert.equal(latest.refresh?.enabled, true)

      const result = await created.app.inject({
        method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/actions`,
        payload: { name: 'complete_task', input: { id: 'task-1', done: true }, requestId: 'after-creator-deletion' },
      })
      assert.equal(result.statusCode, 200, result.body)
      assert.equal(result.json<WidgetActionResult>().status, 'succeeded')
      assert.deepEqual(result.json<WidgetActionResult>().data, { saved: true, label: 'First label', requestId: 'after-creator-deletion' })
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, 'completed-task.json'), 'utf8')), { id: 'task-1', done: true })
      assert.deepEqual(created.ctx.widgets.getState(workspaceId, widget.id), state)
    })
  }

  it('manual refresh publishes one shared dataset and timestamp to project and dashboard readers', async () => {
    const widget = propose(); approve(widget); await ready(widget.id)
    pause(widget.id)
    const previousSuccess = created.ctx.widgets.get(workspaceId, widget.id).refresh!.lastSuccessAt!
    clock += 5000; version = 7
    const beforeRequests = requests
    const result = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/refresh` })
    assert.equal(result.statusCode, 200)
    assert.equal(requests, beforeRequests + 1)
    const read = async () => (await created.app.inject({ url: `/api/workspaces/${workspaceId}/widgets/${widget.id}` })).json<{ widget: Widget }>().widget
    const [projectView, dashboardView] = await Promise.all([read(), read()])
    assert.deepEqual(projectView.data, dashboardView.data)
    assert.equal((projectView.data as { version: number }).version, 7)
    assert.equal(projectView.refresh!.lastSuccessAt, clock)
    assert.equal(dashboardView.refresh!.lastSuccessAt, clock)
    assert.ok(clock > previousSuccess)
    assert.equal(projectView.refresh!.enabled, false)
    assert.equal(projectView.refresh!.nextRefreshAt, null)
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.id === widget.id && event.widget.refresh?.lastSuccessAt === clock))
    httpStatus = 503; clock += 5000
    await refresh(widget.id)
    const failed = await read()
    assert.deepEqual(failed.data, projectView.data)
    assert.equal(failed.refresh!.lastSuccessAt, projectView.refresh!.lastSuccessAt)
  })

  it('retains the last good data on failure and supports pause, manual refresh while paused, and resume', async () => {
    const widget = propose(); approve(widget); await ready(widget.id)
    const lastData = created.ctx.widgets.get(workspaceId, widget.id).data
    httpStatus = 503
    const failed = await refresh(widget.id)
    assert.match(failed.refresh!.error!, /Fetch script failed/)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).data, lastData)
    assert.equal(failed.refresh!.nextRefreshAt, clock + 30_000)
    pause(widget.id); clock += 60_000; created.ctx.widgetRefresh.tick()
    assert.equal(requests, 2)
    httpStatus = 200; version = 4
    const manual = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/refresh` })
    assert.equal(manual.statusCode, 200)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).refresh!.enabled, false)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).refresh!.nextRefreshAt, null)
    version = 5
    const resumed = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/refresh`, payload: { enabled: true } })
    assert.equal(resumed.statusCode, 200)
    await waitFor(widget.id, current => (current.data as { version: number }).version === 5 && !current.refresh!.running)
    assert.equal(created.ctx.widgets.get(workspaceId, widget.id).refresh!.error, null)
    assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/refresh`, payload: { enabled: 'yes' } })).statusCode, 400)
  })

  it('limits concurrent background processes and starts waiting widgets after a slot is released', async () => {
    const responses: ServerResponse[] = []
    const started = new Promise<void>(resolve => { hold = response => { responses.push(response); if (responses.length === 3) resolve() } })
    const widgets = Array.from({ length: 4 }, () => {
      const widget = propose()
      approve(widget)
      return widget
    })
    await started
    assert.equal(requests, 3)
    assert.equal(widgets.filter(widget => created.ctx.widgets.get(workspaceId, widget.id).refresh!.running).length, 3)
    hold = null
    for (const response of responses) response.end('{"version":1}')
    await Promise.all(widgets.map(widget => ready(widget.id)))
    assert.equal(requests, 4)
  })

  it('starts a new manual refresh after a just-paused process has finished cancelling', async () => {
    const widget = propose(); approve(widget); await ready(widget.id)
    let response!: ServerResponse
    const incoming = new Promise<void>(resolve => { hold = current => { response = current; resolve() } })
    const active = refresh(widget.id)
    await incoming
    pause(widget.id)
    hold = null; version = 9
    const manual = refresh(widget.id)
    response.end('{"version":99}')
    await Promise.all([active, manual])
    const current = created.ctx.widgets.get(workspaceId, widget.id)
    assert.equal((current.data as { version: number }).version, 9)
    assert.equal(current.refresh!.enabled, false)
    assert.equal(requests, 3)
  })

  it('bounds time/output, rejects invalid JSON and credential echoes, and never forwards stderr', async () => {
    for (const [script, expected] of [
      ['console.log("not json")', /valid JSON/],
      ['console.log(JSON.stringify("x".repeat(5000)))', /exceeded/],
      ['console.error(process.env.API_TOKEN);process.exit(1)', /Fetch script failed/],
      ['console.log(JSON.stringify({token:process.env.API_TOKEN}))', /credential value/],
      ['process.on("SIGTERM",()=>{});setInterval(()=>{},1000)', /timed out/],
    ] as const) {
      const widget = propose(script); approve(widget)
      const failed = await waitFor(widget.id, current => Boolean(current.refresh?.error) && !current.refresh?.running)
      assert.match(failed.refresh!.error!, expected)
      assert.deepEqual(failed.data, { version: 0 })
      pause(widget.id)
    }
    assert.doesNotMatch(JSON.stringify(events), /fixture-token-one/)
  })

  it('stops in-flight jobs on project changes and never uses the new project’s credentials without new approval', async () => {
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"version":99}'); resolve() } })
    const widget = propose(); approve(widget)
    const running = refresh(widget.id)
    await incoming
    fs.writeFileSync(path.join(otherProject, '.env'), `API_URL=${endpoint}\nAPI_TOKEN=fixture-other-project\n`)
    const changed = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}`, payload: { projectDir: otherProject } })
    assert.equal(changed.statusCode, 200)
    await running; release()
    const current = created.ctx.widgets.get(workspaceId, widget.id)
    assert.deepEqual(current.data, { version: 0 })
    assert.equal(current.refresh!.enabled, false)
    assert.match(current.refresh!.error!, /Project folder changed/)
    assert.equal((await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspaceId}/widgets/${widget.id}/refresh`, payload: { enabled: true } })).statusCode, 409)
    assert.ok(!authorizations.includes('Bearer fixture-other-project'))
    hold = null
    const next = propose(); approve(next); await ready(next.id)
    assert.equal(authorizations.at(-1), 'Bearer fixture-other-project')
  })

  it('keeps refresh workspace-scoped and stops removed widgets without resurrecting their cards', async () => {
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"version":99}'); resolve() } })
    const widget = propose(); approve(widget)
    const running = refresh(widget.id); await incoming
    const foreign = created.ctx.workspaces.create('Foreign')
    assert.equal((await created.app.inject({ method: 'POST', url: `/api/workspaces/${foreign.id}/widgets/${widget.id}/refresh` })).statusCode, 404)
    created.ctx.canvas.removeShapeWithBindings(workspaceId, widget.boxId)
    created.ctx.widgetRefresh.tick(); await running; release()
    clock += 60_000; created.ctx.widgetRefresh.tick()
    assert.equal(requests, 1)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, widget.id).data, { version: 0 })
    assert.equal(created.ctx.canvas.getRecord(workspaceId, widget.boxId), null)
  })

  it('persists schedules/data across daemon restarts and recovers interrupted refreshes', async () => {
    const widget = propose(); approve(widget); await ready(widget.id)
    let release!: () => void
    const incoming = new Promise<void>(resolve => { hold = response => { release = () => response.end('{"version":99}'); resolve() } })
    const running = refresh(widget.id); await incoming
    await created.app.close(); await running; release()
    hold = null; version = 7; clock += 60_000
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    const restored = await waitFor(widget.id, current => (current.data as { version: number }).version === 7 && !current.refresh!.running)
    assert.equal(restored.refresh!.enabled, true)
    assert.equal(restored.refresh!.error, null)
    assert.ok(created.ctx.canvas.getRecord(workspaceId, widget.boxId))
  })

  it('does not follow linked .env files and recovers when the project folder becomes available again', async () => {
    const outside = path.join(home, 'outside.env')
    fs.writeFileSync(outside, 'API_TOKEN=outside-secret')
    fs.unlinkSync(path.join(project, '.env')); fs.symlinkSync(outside, path.join(project, '.env'))
    const widget = propose(); approve(widget)
    const failed = await waitFor(widget.id, current => Boolean(current.refresh?.error) && !current.refresh!.running)
    assert.equal(requests, 0)
    assert.doesNotMatch(JSON.stringify(failed), /outside-secret/)
    fs.unlinkSync(path.join(project, '.env')); writeEnv()
    await refresh(widget.id)
    fs.renameSync(project, `${project}-moved`)
    assert.throws(() => refresh(widget.id), /unavailable/)
    assert.match(created.ctx.widgets.get(workspaceId, widget.id).refresh!.error!, /unavailable/)
    fs.renameSync(`${project}-moved`, project)
    version = 8; clock += 30_000; created.ctx.widgetRefresh.tick()
    await waitFor(widget.id, current => (current.data as { version: number }).version === 8 && !current.refresh!.running)
  })
})

describe('refresh protocol and data bridge', () => {
  it('validates intervals and scripts while supporting legacy static widgets', () => {
    const base = { requestId: 'turn', title: 'Widget', icon: '📚', html: '<main>Hello</main>' }
    assert.equal(WidgetActionSchema.safeParse(base).success, true)
    assert.equal(WidgetActionSchema.safeParse({ ...base, refreshIntervalSeconds: 60 }).success, false)
    assert.equal(WidgetActionSchema.safeParse({ ...base, fetcherScript: 'console.log(null)', refreshIntervalSeconds: 29 }).success, false)
    assert.equal(WidgetActionSchema.safeParse({ ...base, fetcherScript: 'console.log(null)', refreshIntervalSeconds: 30, sampleData: { value: 1 } }).success, true)
    assert.equal(WidgetActionSchema.safeParse({ ...base, fetcherScript: 'x'.repeat(100_001) }).success, false)
  })
  it('escapes fetched JSON before inline scripts and accepts live data only from the parent', () => {
    const hostile = '</script><script>parent.attack()</script>'
    const document = widgetDocument('<main>Safe data</main>', { hostile, unicode: '\u2028\u2029' })
    assert.doesNotMatch(document, /<script>parent.attack\(\)<\/script>/)
    assert.match(document, /\\u003c\/script\\u003e/)
    assert.match(document, /event.source!==parent/)
    assert.match(document, /CustomEvent\('widgetdata'/)
    assert.match(document, /connect-src 'none'/)
  })
})
