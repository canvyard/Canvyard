import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WidgetActionSchema, widgetDocument, type CanvasRecord, type ServerMsg, type Widget, type WidgetListResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import { cliPrompt } from './runtime/LocalCliRuntime'
import { parseWidgetActions } from './runtime/widgetActions'
import { visibleAgentStream } from './runtime/agentActions'

const html = '<main><h1>Today’s tasks</h1><button onclick="this.textContent=\'Done\'">Mark done</button></main>'
const proposal = { title: 'Today’s tasks', icon: '📚', html }
const block = (requestId: string, value = proposal) => '```agentcanvas-widget\n' + JSON.stringify({ requestId, ...value }) + '\n```'

describe('widget protocol and renderer policy', () => {
  it('accepts one complete preview for this turn and keeps it out of visible chat streams', () => {
    const action = block('current')
    assert.deepEqual(parseWidgetActions(`Here is your task plan.\n${action}`, 'current'), { text: 'Here is your task plan.', proposal, errors: [] })
    assert.deepEqual(parseWidgetActions(action.replaceAll('\n', '\r\n'), 'current'), { text: '', proposal, errors: [] })
    assert.equal(parseWidgetActions(action, 'old').proposal, null)
    assert.equal(parseWidgetActions(action, '').proposal, null)
    assert.equal(parseWidgetActions(action.slice(0, -3), 'current').proposal, null)
    assert.equal(parseWidgetActions(`${action}\n${action}`, 'current').proposal, null)
    assert.equal(parseWidgetActions('```agentcanvas-widget\n{"html":"bad"}\n```', 'current').errors.length, 1)
    assert.equal(visibleAgentStream(`Ready\n${action}`), 'Ready')
    assert.equal(visibleAgentStream(`Ready\n${action.slice(0, -10)}`), 'Ready')
    assert.equal(WidgetActionSchema.safeParse({ requestId: 'current', ...proposal, html: 'x'.repeat(500_001) }).success, false)
  })

  it('places restrictive CSP before all generated HTML while preserving interactive content', () => {
    const document = widgetDocument('<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>' + html + '</body></html>')
    assert.ok(document.indexOf("default-src 'none'") < document.indexOf('default-src *'))
    assert.match(document, /script-src 'unsafe-inline'/)
    assert.match(document, /connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'/)
    assert.match(document, /Mark done/)
    assert.doesNotMatch(document, /script-src[^;]*https:/)
  })
})

describe('reviewed widget lifecycle', { timeout: 10_000 }, () => {
  let home: string, workspaceId: string
  let created: Awaited<ReturnType<typeof createApp>>
  let handler: (context: RuntimeContext, sink: RuntimeSink) => void
  let lastSink: RuntimeSink | null
  let prompt: string
  const events: ServerMsg[] = []
  const options = () => ({ runtimeFactory: { create: (context: RuntimeContext, sink: RuntimeSink) => ({
    provider: 'codex',
    send: (text: string, effective: Parameters<typeof cliPrompt>[1]) => {
      prompt = cliPrompt(context, effective, text, false)
      lastSink = sink
      handler(context, sink)
    },
    stop: async () => ({ resumeId: null }),
  }) } })
  const requestId = (context: RuntimeContext) => JSON.parse(context.getWidgetInstructions!().match(/widget requestId is ("[^"]+")/)![1]!) as string
  const list = () => created.ctx.widgets.list(workspaceId)
  const propose = (request = 'request-1', title = proposal.title) => created.ctx.widgets.propose(workspaceId, 'shape:agent', request, { ...proposal, title })
  const approve = (id: string, workspace = workspaceId) => created.app.inject({ method: 'POST', url: `/api/workspaces/${workspace}/widgets/${id}/approve`, payload: { schema: {} } })
  const open = () => created.ctx.sessions.open({ workspaceId, boxId: 'shape:agent', title: 'Planner', color: 'violet' }).session
  const widgetRecords = () => created.ctx.canvas.getSnapshot(workspaceId).records.filter(record => record['type'] === 'widget-box')

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-widgets-'))
    created = await createApp(loadConfig({ CANVYARD_HOME: home }), options())
    workspaceId = created.ctx.workspaces.list()[0]!.id
    events.length = 0
    lastSink = null
    prompt = ''
    created.ctx.bus.subscribe(event => events.push(event))
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 100, y: 120, props: { title: 'Planner', provider: 'codex', w: 320, h: 260 } },
    ], removed: [] })
    handler = (context, sink) => {
      const output = 'Try this task plan.\n' + block(requestId(context))
      sink.delta?.(output)
      sink.message(output)
      sink.status('idle')
    }
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('stages real runtime output and publishes a separate shape only after explicit approval', async () => {
    const session = open()
    created.ctx.sessions.send(session.id, 'Prepare a task plan widget.')
    assert.match(prompt, /agentcanvas-widget/)
    assert.match(prompt, /USER must click Approve/)
    const preview = list().widgets[0]!
    assert.equal(preview.status, 'pending')
    assert.equal(widgetRecords().length, 0)
    assert.equal(created.ctx.widgets.get(workspaceId, preview.id).html, html)
    assert.doesNotMatch(JSON.stringify(created.ctx.sessions.history(session.id).messages), /agentcanvas-widget|onclick/)
    const update = events.find(event => event.type === 'widget.updated')!
    assert.doesNotMatch(JSON.stringify(update), /onclick|Mark done/)
    const stream = events.find(event => event.type === 'chat.stream')!
    assert.doesNotMatch(JSON.stringify(stream), /onclick|agentcanvas-widget/)
    const response = await approve(preview.id)
    assert.equal(response.statusCode, 200)
    assert.equal(response.json<{ widget: Widget }>().widget.status, 'published')
    assert.equal(widgetRecords().length, 1)
    const record = widgetRecords()[0]!
    assert.notEqual(record.id, session.boxId)
    assert.deepEqual(record['props'], { w: 320, h: 180, widgetId: preview.id, title: proposal.title, icon: proposal.icon })
    assert.equal(record['parentId'], 'page:main')
    assert.equal(record['x'], 460)
    assert.ok(created.ctx.canvas.getRecord(workspaceId, session.boxId))
    assert.equal(created.ctx.sessions.history(session.id).session.lifecycle, 'active')
    assert.ok(events.some(event => event.type === 'widget.updated' && event.record?.id === record.id))
  })

  it('submits the saved artifact in the original successful turn without copying its HTML into chat', () => {
    handler = (context, sink) => {
      fs.writeFileSync(path.join(context.workspaceDir, 'weather-widget.json'), JSON.stringify({ ...proposal, sampleData: { temperatures: [1, 2, 3] } }))
      const output = 'The checked widget is ready for review.\n```agentcanvas-widget-file\n' + JSON.stringify({ requestId: requestId(context), path: 'weather-widget.json' }) + '\n```'
      sink.delta?.(output, { phase: 'final' })
      sink.message(output, { phase: 'final' })
      sink.status('idle')
    }
    const session = open()
    created.ctx.sessions.send(session.id, 'Build a weather widget')
    const preview = list().widgets[0]!
    assert.ok(preview, 'A complete file submission must stage its preview in this turn')
    assert.equal(preview.status, 'pending')
    assert.equal(created.ctx.widgets.get(workspaceId, preview.id).html, html)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, preview.id).data, { temperatures: [1, 2, 3] })
    assert.equal(widgetRecords().length, 0)
    assert.doesNotMatch(JSON.stringify(created.ctx.sessions.history(session.id).messages), /agentcanvas-widget-file|onclick/)
    assert.ok(events.some(event => event.type === 'agent.task.completed'))
    assert.match(prompt, /Once the required checks pass/)
    assert.match(prompt, /agentcanvas-widget-file/)
    assert.match(prompt, /Do not generate any refresh\/reload button/)
    assert.match(prompt, /native control satisfies that requirement/)
  })

  it('rejects file submissions outside the project, linked files, invalid JSON and stale envelopes', () => {
    const directory = created.ctx.workspaces.dirFor(created.ctx.workspaces.require(workspaceId))
    const valid = path.join(directory, 'widget.json')
    const outside = path.join(home, 'outside.json')
    fs.writeFileSync(valid, JSON.stringify(proposal))
    fs.writeFileSync(outside, JSON.stringify(proposal))
    fs.symlinkSync(outside, path.join(directory, 'linked.json'))
    fs.writeFileSync(path.join(directory, 'broken.json'), '{')
    fs.writeFileSync(path.join(directory, 'oversized.json'), ' '.repeat(2_000_001))
    fs.mkdirSync(path.join(directory, 'directory.json'))
    const envelope = (file: string, token = 'current') => '```agentcanvas-widget-file\n' + JSON.stringify({ requestId: token, path: file }) + '\n```'
    for (const [file, token] of [['../outside.json', 'current'], [outside, 'current'], ['linked.json', 'current'], ['broken.json', 'current'], ['oversized.json', 'current'], ['directory.json', 'current'], ['widget.json', 'stale']]) {
      const parsed = parseWidgetActions(envelope(file!, token), 'current', directory)
      assert.equal(parsed.proposal, null)
      assert.ok(parsed.errors.length)
      assert.equal(parsed.text, '')
    }
    const mixed = parseWidgetActions(envelope('widget.json') + '\n' + block('current'), 'current', directory)
    assert.equal(mixed.proposal, null)
    assert.ok(mixed.errors.length)
  })

  it('keeps final prose private until the widget preview is staged, including reconnects', () => {
    handler = (_context, sink) => {
      sink.message('Checking weather data.', { phase: 'commentary' })
      sink.delta?.('Built the widget. Click Approve.', { phase: 'final' })
      sink.message('Built the widget. Click Approve.', { phase: 'final' })
    }
    const session = open()
    created.ctx.sessions.send(session.id, 'Build a weather widget')
    assert.deepEqual(created.ctx.sessions.history(session.id).messages.filter(message => message.role === 'agent').map(message => message.content), ['Checking weather data.'])
    assert.equal(created.ctx.sessions.open({ workspaceId, boxId: session.boxId, title: session.title, color: session.color }).streamingText, '')
    assert.ok(!events.some(event => event.type === 'chat.stream' && event.text.includes('Built the widget')))
    lastSink!.message(block(created.ctx.sessions.history(session.id).messages.find(message => message.role === 'user')!.id), { phase: 'final' })
    assert.equal(list().widgets.length, 0)
    lastSink!.status('idle')
    const previewIndex = events.findIndex(event => event.type === 'widget.updated' && event.widget.status === 'pending')
    const replyIndex = events.findIndex(event => event.type === 'chat.message' && event.message.content === 'Built the widget. Click Approve.')
    const completedIndex = events.findIndex(event => event.type === 'agent.task.completed')
    assert.ok(previewIndex >= 0 && replyIndex > previewIndex && completedIndex > replyIndex)
  })

  it('does not announce success when staging the widget fails', () => {
    handler = (_context, sink) => { sink.message('The widget is ready.', { phase: 'final' }) }
    const session = open()
    created.ctx.sessions.send(session.id, 'Build a widget')
    lastSink!.message(block('wrong-turn'), { phase: 'final' })
    lastSink!.status('idle')
    assert.equal(list().widgets.length, 0)
    assert.ok(!events.some(event => event.type === 'agent.task.completed'))
    assert.ok(!created.ctx.sessions.history(session.id).messages.some(message => message.content === 'The widget is ready.'))
    assert.equal(created.ctx.sessions.states(workspaceId)[0]!.status, 'needs_attention')
    assert.match(created.ctx.sessions.history(session.id).messages.at(-1)!.content, /Widget preview rejected/)
  })

  it('does not leave a pending preview when a later widget item invalidates the submission', () => {
    handler = (context, sink) => {
      sink.message(block(requestId(context)), { phase: 'final' })
      sink.message(block('wrong-turn'), { phase: 'final' })
      sink.status('idle')
    }
    created.ctx.sessions.send(open().id, 'Build a widget')
    assert.equal(list().widgets.length, 0)
    assert.ok(!events.some(event => event.type === 'widget.updated' || event.type === 'agent.task.completed'))
    assert.equal(created.ctx.sessions.states(workspaceId)[0]!.status, 'needs_attention')
  })

  it('rejects stale approvals, supports discarding, and makes repeated approval idempotent', async () => {
    const first = propose()
    assert.equal(propose().id, first.id)
    const latest = propose('request-2', 'Revised task plan')
    assert.equal(created.ctx.widgets.get(workspaceId, first.id).status, 'superseded')
    assert.equal((await approve(first.id)).statusCode, 409)
    assert.equal(widgetRecords().length, 0)
    assert.equal((await approve(latest.id)).statusCode, 200)
    assert.equal((await approve(latest.id)).statusCode, 200)
    assert.equal(widgetRecords().length, 1)
    const discarded = propose('request-3')
    const response = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${discarded.id}/dismiss` })
    assert.equal(response.statusCode, 200)
    assert.equal((await approve(discarded.id)).statusCode, 409)
    assert.equal((await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${latest.id}/dismiss` })).statusCode, 409)
    assert.equal(widgetRecords().length, 1)
    const listResponse = (await created.app.inject({ url: `/api/workspaces/${workspaceId}/widgets` })).json<WidgetListResponse>()
    assert.equal(listResponse.widgets.filter(widget => widget.status === 'pending').length, 0)
    assert.equal(listResponse.records.length, 1)
  })

  it('does not publish previews from failed, stopped, stale, or deleted-source runs', async () => {
    handler = (context, sink) => { sink.message(block(requestId(context))); sink.status('needs_attention') }
    let session = open()
    created.ctx.sessions.send(session.id, 'Failure')
    assert.equal(list().widgets.length, 0)
    handler = (context, sink) => { sink.message(block(requestId(context))) }
    session = open()
    created.ctx.sessions.send(session.id, 'Stop')
    await created.ctx.sessions.stop(session.id)
    lastSink?.status('idle')
    assert.equal(list().widgets.length, 0)
    handler = (_context, sink) => { sink.message(block('stale')); sink.status('idle') }
    session = open()
    created.ctx.sessions.send(session.id, 'Stale')
    assert.equal(list().widgets.length, 0)
    const preview = propose('deleted-source')
    created.ctx.canvas.removeShapeWithBindings(workspaceId, 'shape:agent')
    assert.equal((await approve(preview.id)).statusCode, 409)
    assert.equal(list().widgets.length, 0)
    assert.equal(widgetRecords().length, 0)
  })

  it('keeps widgets workspace-scoped and preserves pending and published content across restart', async () => {
    const published = propose()
    assert.equal((await approve(published.id)).statusCode, 200)
    const pending = propose('request-2', 'Still reviewing')
    const other = created.ctx.workspaces.create('Other')
    assert.equal((await approve(pending.id, other.id)).statusCode, 404)
    assert.equal((await created.app.inject({ url: `/api/workspaces/${other.id}/widgets/${pending.id}` })).statusCode, 404)
    assert.equal(created.ctx.widgets.list(other.id).widgets.length, 0)
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: home }), options())
    assert.equal(list().widgets.length, 2)
    assert.equal(created.ctx.widgets.get(workspaceId, pending.id).status, 'pending')
    assert.equal(created.ctx.widgets.get(workspaceId, published.id).html, html)
    assert.equal(widgetRecords().length, 1)
    assert.equal((await approve(pending.id)).statusCode, 200)
    assert.equal(widgetRecords().length, 2)
    assert.notEqual(widgetRecords()[0]!['y'], widgetRecords()[1]!['y'])
  })

  it('keeps a published widget after its agent is settled and does not resurrect a removed widget', async () => {
    const session = open()
    const preview = propose()
    assert.equal((await approve(preview.id)).statusCode, 200)
    await created.ctx.sessions.settle(session.id)
    assert.equal(widgetRecords().length, 1)
    assert.equal(created.ctx.widgets.get(workspaceId, preview.id).status, 'published')
    created.ctx.canvas.removeShapeWithBindings(workspaceId, preview.boxId)
    assert.equal((await approve(preview.id)).statusCode, 409)
    assert.equal(list().records.length, 0)
  })

  it('positions page-level widgets beside agents inside rotated groups and validates API input', async () => {
    const source = created.ctx.canvas.getRecord(workspaceId, 'shape:agent')!
    const parent: CanvasRecord = { id: 'shape:group', typeName: 'shape', type: 'group', parentId: 'page:main', x: 200, y: 300, rotation: Math.PI / 2, props: {} }
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [parent, { ...source, parentId: parent.id, x: 10, y: 20 }], removed: [] })
    const preview = propose()
    const invalid = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/widgets/${preview.id}/approve`, payload: {} })
    assert.equal(invalid.statusCode, 400)
    const approved = await approve(preview.id)
    assert.equal(approved.statusCode, 200)
    const record = widgetRecords()[0]!
    assert.equal(record['parentId'], 'page:main')
    assert.ok(Math.abs((record['x'] as number) - 540) < .001)
    assert.ok(Math.abs((record['y'] as number) - 310) < .001)
    assert.equal((await created.app.inject({ url: '/api/workspaces/missing/widgets' })).statusCode, 404)
  })
})
