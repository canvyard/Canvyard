import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'

describe('live activity synchronization and lifecycle', () => {
  let home: string, app: Awaited<ReturnType<typeof createApp>>, workspaceId: string, sessionId: string
  const sinks = new Map<string, RuntimeSink>()
  const options = { runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => {
    sinks.set(ctx.session.boxId, sink)
    return { provider: 'codex', send() {}, stop: async () => ({ resumeId: '12345678-1234-1234-1234-123456789abc' }) }
  } } }
  beforeEach(async () => {
    sinks.clear(); home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-activity-'))
    app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options)
    workspaceId = app.ctx.workspaces.list()[0]!.id
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:root', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { title: 'Root', provider: 'codex' } }], removed: [] })
    sessionId = app.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).session.id
    app.ctx.sessions.send(sessionId, 'Start')
  })
  afterEach(async () => { await app.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const activity = () => app.ctx.sessions.states(workspaceId).find(state => state.boxId === 'shape:root')!.activity
  it('broadcasts changes, includes current activity on reopen/sync, deduplicates heartbeats, and resets on success or stop', async () => {
    const events: unknown[] = []; app.ctx.bus.subscribe(event => { if (event.type === 'session.activity') events.push(event) })
    const sink = sinks.get('shape:root')!
    sink.activity!({ phase: 'thinking' }); sink.activity!({ phase: 'running_tools', tool: 'Read', toolCount: 2 })
    sink.activity!({ phase: 'running_tools', tool: 'Read', toolCount: 2 }); assert.equal(events.length, 2)
    assert.equal(app.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).activity.phase, 'running_tools')
    assert.equal(activity().toolCount, 2)
    sink.activity!({ phase: 'needs_attention', detail: 'Reply needed' }); assert.equal(activity().phase, 'needs_attention')
    sink.message('Done'); sink.status('idle'); assert.equal(activity().phase, 'idle')
    sink.activity!({ phase: 'running_tools', tool: 'Late event' }); assert.equal(activity().phase, 'idle')
    app.ctx.sessions.send(sessionId, 'Next'); sink.activity!({ phase: 'running_tools', tool: 'Shell' })
    await app.ctx.sessions.stop(sessionId); assert.equal(activity().phase, 'idle')
    sink.activity!({ phase: 'thinking' }); assert.equal(activity().phase, 'idle')
  })
  it('isolates native child activity from its parent and siblings and recovers without stale tool indicators after restart', async () => {
    const sink = sinks.get('shape:root')!, scope = '12345678-1234-1234-1234-123456789abc'
    sink.resumeId!(scope); sink.activity!({ phase: 'thinking' })
    for (const id of ['a', 'b']) sink.nativeSubagent!({ provider: 'codex', scope, id, status: 'running' })
    sink.nativeSubagent!({ provider: 'codex', scope, id: 'a', activity: { phase: 'running_tools', tool: 'Shell', toolCount: 1 } })
    const tasks = app.ctx.subagents.list(workspaceId).tasks, a = tasks.find(task => task.activity?.tool === 'Shell')!, b = tasks.find(task => task.id !== a.id)!
    assert.equal(activity().phase, 'thinking'); assert.equal(b.activity!.phase, 'working')
    const states = app.ctx.sessions.states(workspaceId)
    assert.equal(states.find(state => state.boxId === a.childBoxId)!.activity.phase, 'running_tools')
    const child = app.ctx.sessions.open({ workspaceId, boxId: a.childBoxId, title: 'A', color: 'violet' })
    assert.equal(child.activity.tool, 'Shell')
    sink.nativeSubagent!({ provider: 'codex', scope, id: 'b', status: 'completed' })
    assert.equal(app.ctx.subagents.forChild(workspaceId, a.childBoxId)!.activity!.phase, 'running_tools')
    await app.app.close(); app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options)
    assert.equal(app.ctx.subagents.forChild(workspaceId, a.childBoxId)!.activity!.phase, 'idle')
    assert.equal(app.ctx.subagents.forChild(workspaceId, a.childBoxId)!.status, 'unknown')
    assert.equal(app.ctx.subagents.forChild(workspaceId, a.childBoxId)!.error, null)
    assert.equal(app.ctx.subagents.forChild(workspaceId, b.childBoxId)!.activity!.phase, 'idle')
    assert.equal(activity().phase, 'idle')
  })

  it('retains the work log on Stop without leaving tool rows marked as running', async () => {
    const sink = sinks.get('shape:root')!
    sink.activity!({ phase: 'running_tools', tool: 'Shell', steps: [{ id: 'check', tool: 'Shell', summary: 'Running check-widget.mjs', state: 'running' }] })
    await app.ctx.sessions.stop(sessionId)
    assert.equal(activity().phase, 'idle')
    assert.equal(activity().steps![0]!.state, 'interrupted')
    assert.equal(app.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).activity.steps![0]!.state, 'interrupted')
    app.ctx.sessions.send(sessionId, 'Continue')
    assert.equal(activity().steps, undefined)
  })
})
