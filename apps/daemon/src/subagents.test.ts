import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { directedAgentLinks, type EffectiveContext, type SubagentTask } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import { cliPrompt } from './runtime/LocalCliRuntime'
import { parseDelegations } from './runtime/delegationActions'
import { visibleAgentStream } from './runtime/agentActions'

const block = (requestId: string, key = 'research', task = 'Research independent task ideas') => '```agentcanvas-delegate\n' + JSON.stringify({ requestId, key, title: `Child ${key}`, task }) + '\n```'
const requestId = (context: RuntimeContext) => JSON.parse(context.getDelegationInstructions!().match(/delegation requestId is ("[^"]+")/)![1]!) as string

describe('delegation output protocol', () => {
  it('accepts complete turn-scoped tasks, hides streaming blocks, and rejects stale, duplicate, or excessive actions', () => {
    const text = block('current')
    assert.deepEqual(parseDelegations(`Delegating research.\n${text}`, 'current'), { text: 'Delegating research.', tasks: [{ key: 'research', title: 'Child research', task: 'Research independent task ideas' }], errors: [] })
    assert.equal(parseDelegations(text.replaceAll('\n', '\r\n'), 'current').tasks.length, 1)
    for (const invalid of [text, text.slice(0, -3), `${text}\n${text}`, ['a', 'b', 'c', 'd'].map(key => block('current', key)).join('\n')]) {
      assert.equal(parseDelegations(invalid, invalid === text ? 'stale' : 'current').tasks.length, 0)
    }
    assert.equal(visibleAgentStream(`Thinking…\n${text.slice(0, -5)}`), 'Thinking…')
    assert.equal(parseDelegations(block('current', 'bad key'), 'current').tasks.length, 0)
    assert.equal(parseDelegations(block('current', 'large', 'x'.repeat(20_001)), 'current').tasks.length, 0)
  })
})

describe('automatic delegated child sessions', { timeout: 15_000 }, () => {
  let home: string, workspaceId: string, parentId: string
  let created: Awaited<ReturnType<typeof createApp>>
  let handler: (context: RuntimeContext, sink: RuntimeSink, text: string) => void
  const sinks = new Map<string, RuntimeSink>(), stopped: string[] = []
  const calls: { context: RuntimeContext; effective: EffectiveContext; text: string; prompt: string }[] = []
  const options = () => ({
    quotas: { list: async (provider: any) => ({ provider, status: 'unavailable' as const, groups: [], checkedAt: Date.now() }) },
    runtimeFactory: { create: (context: RuntimeContext, sink: RuntimeSink) => ({ provider: context.session.cliProvider,
      send: (text: string, effective: EffectiveContext) => { sinks.set(context.session.boxId, sink); calls.push({ context, effective, text, prompt: cliPrompt(context, effective, text, false) }); handler(context, sink, text) },
      stop: async () => { stopped.push(context.session.boxId); return { resumeId: null } },
    }) },
  })
  const tasks = () => created.ctx.subagents.list(workspaceId).tasks
  const wait = (predicate: () => boolean) => new Promise<void>((resolve, reject) => {
    const started = Date.now()
    const poll = () => { if (predicate()) resolve(); else if (Date.now() - started > 3000) reject(new Error('Sub-agent did not reach expected state')); else setTimeout(poll, 10) }
    poll()
  })
  const send = (text = 'Delegate research') => created.ctx.sessions.send(parentId, text)
  const complete = (task: SubagentTask, reply = 'Independent research result') => { sinks.get(task.childBoxId)!.message(reply); sinks.get(task.childBoxId)!.status('idle') }

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-subagents-'))
    calls.length = 0; stopped.length = 0; sinks.clear()
    handler = (context, sink, text) => {
      if (context.session.boxId !== 'shape:parent') return // Hold children working until the test completes them.
      sink.message(text.startsWith('Delegate') ? 'Research will run separately.\n' + block(requestId(context)) : `Parent synthesis: ${text}`)
      sink.status('idle')
    }
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    workspaceId = created.ctx.workspaces.list()[0]!.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:parent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 100, y: 120, props: { w: 320, h: 260, title: 'Coordinator', color: 'violet', provider: 'codex', requirements: 'Shared parent requirements', model: 'test-model', reasoningEffort: 'high', fallbackProvider: '', fallbackModel: '', fallbackReasoningEffort: '' } },
    ], removed: [] })
    parentId = created.ctx.sessions.open({ workspaceId, boxId: 'shape:parent', title: 'Coordinator', color: 'violet' }).session.id
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('creates a smaller connected real session with scoped context and returns its task result once', async () => {
    send('PRIVATE_PARENT_CHAT')
    const original = send()
    const task = tasks()[0]!
    assert.equal(task.status, 'queued')
    const records = created.ctx.subagents.list(workspaceId).records
    const child = records.find(record => record.id === task.childBoxId)!
    const props = child['props'] as Record<string, unknown>
    assert.equal(props['w'], 260); assert.equal(props['h'], 180)
    assert.equal(props['model'], 'test-model'); assert.equal(props['reasoningEffort'], 'high')
    assert.match(String(props['requirements']), /Shared parent requirements/)
    assert.equal(directedAgentLinks(created.ctx.canvas.getSnapshot(workspaceId).records).length, 2)
    const childSession = created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
    assert.notEqual(childSession.id, parentId)
    assert.equal(props['sessionId'], childSession.id)
    assert.equal(created.ctx.subagents.delegate(created.ctx.sessions.history(parentId).session, original.id, { key: 'research', title: 'Duplicate', task: 'Must not create a duplicate' }).id, task.id)
    assert.equal(tasks().length, 1)
    await wait(() => tasks()[0]?.status === 'running')
    const childCall = calls.find(call => call.context.session.boxId === task.childBoxId)!
    assert.equal(childCall.text, task.task)
    assert.match(childCall.prompt, /Shared parent requirements/)
    assert.doesNotMatch(childCall.prompt, /PRIVATE_PARENT_CHAT/)
    assert.match(childCall.prompt, /app-managed CHILD/)
    complete(task)
    await wait(() => Boolean(tasks()[0]?.resultDeliveryId && created.ctx.communications.get(tasks()[0]!.resultDeliveryId!)?.status === 'delivered'))
    assert.equal(tasks()[0]!.status, 'completed')
    const parentMessages = created.ctx.sessions.history(parentId).messages
    assert.equal(parentMessages.filter(message => message.peer?.fromBoxId === task.childBoxId).length, 1)
    assert.match(parentMessages.at(-1)!.content, /Independent research result/)
    assert.doesNotMatch(JSON.stringify(parentMessages), /```agentcanvas-delegate/)
    const parentCount = parentMessages.length
    handler = (_context, sink) => { sink.message('Private child follow-up'); sink.status('idle') }
    created.ctx.sessions.send(childSession.id, 'Follow up just with this child')
    assert.equal(created.ctx.sessions.history(parentId).messages.length, parentCount)
    assert.equal(created.ctx.sessions.history(childSession.id).messages.at(-1)!.content, 'Private child follow-up')
  })

  it('runs independent children concurrently and retains connections, transcripts, and interrupted status across restart', async () => {
    handler = (context, sink) => {
      if (context.session.boxId !== 'shape:parent') return
      sink.message(['a', 'b'].map(key => block(requestId(context), key)).join('\n')); sink.status('idle')
    }
    send()
    await wait(() => tasks().length === 2 && tasks().every(task => task.status === 'running'))
    const [first, second] = tasks()
    assert.notEqual(first!.childBoxId, second!.childBoxId)
    const before = created.ctx.subagents.list(workspaceId).records.map(record => record.id)
    await created.app.close()
    calls.length = 0
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.deepEqual(created.ctx.subagents.list(workspaceId).records.map(record => record.id), before)
    assert.ok(tasks().every(task => task.status === 'needs_attention'))
    assert.equal(calls.length, 0)
    const child = created.ctx.sessionRepo.findActiveByBox(workspaceId, first!.childBoxId)!
    assert.equal(created.ctx.sessions.history(child.id).messages[0]!.content, first!.task)
  })

  it('automatically removes completed cards only after the parent receives their results, preserving archived history', async () => {
    const archivedChildren: string[] = []
    created.ctx.bus.subscribe(event => {
      if (event.type === 'session.settled' && event.session.isSubagent) archivedChildren.push(event.session.id)
    })
    send(); await wait(() => tasks()[0]?.status === 'running')
    const task = tasks()[0]!, child = created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
    handler = () => {} // Hold the coordinator's result/synthesis turn open.
    complete(task, 'Keep this completed result in history')
    await wait(() => Boolean(tasks()[0]?.resultDeliveryId && created.ctx.communications.get(tasks()[0]!.resultDeliveryId!)?.status === 'running'))
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(tasks().length, 1)
    assert.ok(created.ctx.canvas.getRecord(workspaceId, task.childBoxId))
    sinks.get('shape:parent')!.message('Reviewed the child result'); sinks.get('shape:parent')!.status('idle')
    await wait(() => tasks().length === 0)
    assert.equal(created.ctx.sessions.history(child.id).session.lifecycle, 'settled')
    assert.equal(created.ctx.sessions.history(child.id).session.isSubagent, true)
    assert.deepEqual(archivedChildren, [child.id], 'Live archive events identify subagents')
    const archived = (await created.app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/sessions?status=settled` })).json()
    assert.equal(archived.sessions.find((session: { id: string }) => session.id === child.id)?.isSubagent, true)
    assert.equal(created.ctx.sessions.history(child.id).messages.at(-1)!.content, 'Keep this completed result in history')
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 0)
    assert.match(created.ctx.sessions.history(parentId).messages.map(message => message.content).join('\n'), /Keep this completed result in history/)
  })

  it('discards failed, stopped, stale, and deleted-parent turn actions', async () => {
    handler = (context, sink) => { sink.message(block(requestId(context))); sink.status('needs_attention') }
    send(); assert.equal(tasks().length, 0)
    handler = (context, sink) => { sink.message(block(requestId(context))) }
    send(); await created.ctx.sessions.stop(parentId); assert.equal(tasks().length, 0)
    handler = (_context, sink) => { sink.message(block('stale-request')); sink.status('idle') }
    send(); assert.equal(tasks().length, 0)
    handler = (context, sink) => { sink.message(block(requestId(context))) }
    send()
    created.ctx.canvas.removeShapeWithBindings(workspaceId, 'shape:parent')
    sinks.get('shape:parent')!.status('idle')
    assert.equal(tasks().length, 0)
  })

  it('stops unfinished children with their parent and supports independent child follow-up after stopping', async () => {
    send(); await wait(() => tasks()[0]?.status === 'running')
    const task = tasks()[0]!
    await created.ctx.sessions.stop(parentId)
    assert.ok(stopped.includes(task.childBoxId))
    assert.equal(tasks()[0]!.status, 'cancelled')
    assert.equal(created.ctx.communications.get(task.deliveryId!)!.status, 'cancelled')
    const child = created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
    handler = (_context, sink) => { sink.message('Ready for a new instruction'); sink.status('idle') }
    created.ctx.sessions.send(child.id, 'Continue independently')
    assert.match(created.ctx.sessions.history(child.id).messages.at(-1)!.content, /new instruction/)
  })

  it('stops removed children without resurrecting them and keeps completed children when their parent settles', async () => {
    const request = send(); await wait(() => tasks()[0]?.status === 'running')
    const first = tasks()[0]!
    const removed = created.ctx.canvas.removeShapeWithBindings(workspaceId, first.childBoxId)
    await created.ctx.subagents.canvasChanged(workspaceId)
    assert.equal(tasks().length, 0); assert.ok(stopped.includes(first.childBoxId))
    const response = await created.app.inject({ url: `/api/workspaces/${workspaceId}/subagents` })
    assert.equal(response.statusCode, 200); assert.equal(response.json().records.length, 0)
    assert.equal(created.ctx.subagents.delegate(created.ctx.sessions.history(parentId).session, request.id, { key: 'research', title: 'Retry duplicate', task: 'Do not recreate the deleted box' }).id, first.id)
    assert.equal(tasks().length, 0)
    assert.ok(removed.length >= 2)
    send(); await wait(() => tasks()[0]?.status === 'running')
    const second = tasks()[0]!
    complete(second)
    await wait(() => Boolean(tasks()[0]?.resultDeliveryId && created.ctx.communications.get(tasks()[0]!.resultDeliveryId!)?.status === 'delivered'))
    await created.ctx.sessions.settle(parentId)
    assert.equal(tasks()[0]!.status, 'completed')
    assert.equal(created.ctx.canvas.getRecord(workspaceId, second.childBoxId)?.['type'], 'agent-box')
    assert.equal(created.ctx.subagents.list(workspaceId).records.some(record => record['type'] === 'arrow'), false)
  })

  it('preserves pane context, excludes foreign workspaces, and rejects nested app-managed delegation', async () => {
    const source = created.ctx.canvas.getRecord(workspaceId, 'shape:parent')!
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'shape:pane', typeName: 'shape', type: 'frame', parentId: 'page:main', x: 0, y: 0, props: { w: 1000, h: 700, name: 'Tasks' } },
      { ...source, parentId: 'shape:pane' },
    ], removed: [] })
    send(); await wait(() => tasks()[0]?.status === 'running')
    const task = tasks()[0]!, call = calls.find(call => call.context.session.boxId === task.childBoxId)!
    assert.equal(call.effective.frameId, 'shape:pane')
    assert.equal(created.ctx.canvas.getRecord(workspaceId, task.childBoxId)!['parentId'], 'shape:pane')
    const foreign = created.ctx.workspaces.create('Foreign').id
    assert.equal((await created.app.inject({ url: `/api/workspaces/${foreign}/subagents` })).json().tasks.length, 0)
    assert.equal((await created.app.inject({ url: '/api/workspaces/missing/subagents' })).statusCode, 404)
    sinks.get(task.childBoxId)!.message(block(requestId(call.context), 'nested'))
    sinks.get(task.childBoxId)!.status('idle')
    await wait(() => tasks()[0]?.status === 'completed')
    assert.equal(tasks().length, 1)
    const child = created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
    assert.match(created.ctx.sessions.history(child.id).messages.map(message => message.content).join('\n'), /cannot delegate another level/)
  })

  it('marks failed child tasks for attention and can retry the original delivery', async () => {
    send(); await wait(() => tasks()[0]?.status === 'running')
    const task = tasks()[0]!
    sinks.get(task.childBoxId)!.error?.('Child needs attention')
    sinks.get(task.childBoxId)!.status('needs_attention')
    assert.equal(tasks()[0]!.status, 'needs_attention')
    assert.equal(tasks()[0]!.resultDeliveryId, null)
    assert.match(created.ctx.sessions.history(parentId).messages.at(-1)!.content, /needs attention/)
    handler = (context, sink) => { sink.message(context.session.boxId === 'shape:parent' ? 'Synthesis complete' : 'Recovered child result'); sink.status('idle') }
    created.ctx.communications.retry(workspaceId, task.childBoxId, task.deliveryId!)
    await wait(() => tasks()[0]?.status === 'completed')
    assert.ok(tasks()[0]!.resultDeliveryId)
  })

  it('bounds tasks per turn and visible children per parent without partially creating rejected tasks', () => {
    const parent = created.ctx.sessions.history(parentId).session
    for (let i = 0; i < 12; i++) created.ctx.subagents.delegate(parent, `turn-${Math.floor(i / 3)}`, { key: `task-${i}`, title: `Child ${i}`, task: 'An independent bounded task' })
    assert.equal(tasks().length, 12)
    const before = created.ctx.canvas.getSnapshot(workspaceId).records.length
    assert.throws(() => created.ctx.subagents.delegate(parent, 'extra', { key: 'extra', title: 'Extra', task: 'Must not create a thirteenth visible child' }), /twelve child boxes/)
    assert.equal(created.ctx.canvas.getSnapshot(workspaceId).records.length, before)
  })
  it('synchronizes app-managed child activity independently and clears it when its parent stops', async () => {
    send()
    await wait(() => tasks()[0]?.status === 'running')
    const child = tasks()[0]!, sink = sinks.get(child.childBoxId)!
    sink.activity!({ phase: 'thinking' })
    sink.activity!({ phase: 'running_tools', tool: 'Read', toolCount: 1 })
    const states = created.ctx.sessions.states(workspaceId)
    assert.equal(states.find(state => state.boxId === child.childBoxId)!.activity.phase, 'running_tools')
    assert.equal(states.find(state => state.boxId === 'shape:parent')!.activity.phase, 'idle')
    await created.ctx.sessions.stop(parentId)
    assert.equal(created.ctx.sessions.states(workspaceId).find(state => state.boxId === child.childBoxId)!.activity.phase, 'idle')
    sink.activity!({ phase: 'running_tools', tool: 'Late event' })
    assert.equal(created.ctx.sessions.states(workspaceId).find(state => state.boxId === child.childBoxId)!.activity.phase, 'idle')
  })

})
