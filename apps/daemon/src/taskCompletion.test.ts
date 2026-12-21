import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerMsg } from '@canvyard/shared'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import { createApp } from './server'
import { loadConfig } from './config'

describe('desktop notification completion events', () => {
  let home: string, app: Awaited<ReturnType<typeof createApp>>, workspaceId: string, sessionId: string
  const sinks = new Map<string, RuntimeSink>(), events: Extract<ServerMsg, { type: 'agent.task.completed' }>[] = []
  beforeEach(async () => {
    sinks.clear(); events.length = 0; home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-completion-'))
    app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), { runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => {
      sinks.set(ctx.session.boxId, sink); return { provider: 'codex', nativePersistent: true, nativeConnected: true, send() {}, stop: async () => ({ resumeId: 'root' }) }
    } } })
    workspaceId = app.ctx.workspaces.list()[0]!.id
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:root', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { title: 'Coordinator', provider: 'codex' } }], removed: [] })
    sessionId = app.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Coordinator', color: 'violet' }).session.id
    app.ctx.bus.subscribe(event => { if (event.type === 'agent.task.completed') events.push(event) })
    app.ctx.sessions.send(sessionId, 'Start')
  })
  afterEach(async () => { await app.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  it('publishes one completion per successful real turn with no transcript, and never for stopped, failed or repeated idle events', async () => {
    const sink = sinks.get('shape:root')!
    sink.message('PRIVATE RESULT'); sink.status('idle'); sink.status('idle')
    assert.equal(events.length, 1); assert.equal(events[0]!.boxId, 'shape:root'); assert.equal(events[0]!.title, 'Coordinator')
    assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
    app.ctx.sessions.send(sessionId, 'Next'); sink.status('needs_attention'); assert.equal(events.length, 1)
    app.ctx.sessions.send(sessionId, 'Stop me'); await app.ctx.sessions.stop(sessionId); sink.status('idle'); assert.equal(events.length, 1)
    app.ctx.sessions.send(sessionId, 'Complete again'); sinks.get('shape:root')!.status('idle')
    assert.equal(events.length, 2); assert.notEqual(events[0]!.id, events[1]!.id)
  })
  it('reports app-managed children once, even though their delivery status also becomes completed', () => {
    const parent = app.ctx.sessionRepo.get(sessionId)!
    const task = app.ctx.subagents.delegate(parent, 'delegation', { key: 'child', title: 'Writer', task: 'Write a plan' })
    const child = app.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
    app.ctx.sessions.send(child.id, 'Write a plan')
    const sink = sinks.get(task.childBoxId)!; sink.message('Ready'); sink.status('idle'); sink.status('idle')
    assert.equal(events.filter(event => event.boxId === task.childBoxId).length, 1)
    assert.equal(events[0]!.sessionId, child.id)
  })
  it('reports native child completion once per run and ignores duplicate snapshots, cancellation, recovery and dismissed boxes', async () => {
    const sink = sinks.get('shape:root')!; sink.resumeId!('root')
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'running' })
    const child = app.ctx.subagents.list(workspaceId).tasks[0]!
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'completed' })
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'completed' })
    assert.equal(events.length, 1); assert.equal(events[0]!.boxId, child.childBoxId)
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'running' })
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'cancelled' }); assert.equal(events.length, 1)
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'completed' }); assert.equal(events.length, 1)
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'running' })
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'completed' }); assert.equal(events.length, 2)
    assert.notEqual(events[0]!.id, events[1]!.id)
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [child.childBoxId] })
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'running' })
    sink.nativeSubagent!({ provider: 'codex', scope: 'root', id: 'child', status: 'completed' }); assert.equal(events.length, 2)
    await app.ctx.sessions.stop(sessionId); assert.equal(events.length, 2)
  })
})
