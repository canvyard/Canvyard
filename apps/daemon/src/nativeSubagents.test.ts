import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createApp } from './server'
import { loadConfig } from './config'
import { LocalCliRuntime } from './runtime/LocalCliRuntime'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import type { NativeSubagentEvent } from './runtime/nativeSubagents'

const scope = '12345678-1234-1234-1234-123456789abc'
describe('durable observed CLI children', () => {
  let home: string, created: Awaited<ReturnType<typeof createApp>>, workspaceId: string, sessionId: string, sink: RuntimeSink
  let launches = 0
  const options = () => ({ runtimeFactory: { create: (_ctx: RuntimeContext, s: RuntimeSink) => { launches++; sink = s; return { provider: 'codex', send() {}, stop: async () => ({ resumeId: scope }) } } } })
  const tasks = () => created.ctx.subagents.list(workspaceId).tasks
  const event = (data: Partial<NativeSubagentEvent> = {}) => sink.nativeSubagent!({ provider: 'codex', scope, id: 'child', status: 'running', ...data })
  const open = () => created.ctx.sessions.open({ workspaceId, boxId: 'shape:parent', title: 'Coordinator', color: 'violet' }).session
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-native-')); launches = 0
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    workspaceId = created.ctx.workspaces.list()[0]!.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:parent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 100, y: 120, props: { w: 320, h: 260, title: 'Coordinator', color: 'violet', provider: 'codex' } },
    ], removed: [] })
    sessionId = open().id
    created.ctx.sessions.send(sessionId, 'Delegate natively')
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  it('persists connected smaller boxes, aliases, streaming history and guarded read-only sessions without launching children', async () => {
    event({ aliases: ['tool1'], title: 'Research', prompt: 'Research activities', message: { id: 'prompt', role: 'user', content: 'Research activities' } })
    event({ id: 'tool1', delta: 'Looking up activities' })
    const task = tasks()[0]!
    assert.equal(task.nativeProvider, 'codex'); assert.equal(task.status, 'running')
    assert.equal(tasks().length, 1); assert.equal(launches, 1)
    assert.equal((created.ctx.db.prepare('SELECT COUNT(*) AS count FROM agent_deliveries').get() as { count: number }).count, 0)
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 4)
    const child = created.ctx.sessions.open({ workspaceId, boxId: task.childBoxId, title: task.title, color: 'violet', provider: 'claude' })
    assert.equal(child.status, 'working'); assert.equal(child.streamingText, 'Looking up activities')
    assert.equal(child.session.cliProvider, 'codex')
    assert.throws(() => created.ctx.sessions.send(child.session.id, 'Start another CLI'), /managed by its parent/)
    assert.throws(() => created.ctx.sessions.usePrimary(child.session.id), /managed by its parent/)
    await assert.rejects(created.ctx.sessions.stop(child.session.id), /managed by its parent/)
    await assert.rejects(created.ctx.sessions.settle(child.session.id), /Wait for the native/)
    assert.throws(() => created.ctx.communications.enqueue(workspaceId, 'shape:parent', { to: task.childBoxId, kind: 'message', message: 'run' }, 'user', 'test'), /parent CLI/)
    event({ status: 'completed', message: { id: 'reply', role: 'agent', content: 'Three task activities' } })
    event({ status: 'completed', message: { id: 'alternate-result', role: 'agent', content: 'Three task activities' } })
    assert.equal(tasks()[0]!.streamingText, '')
    assert.deepEqual(created.ctx.sessions.history(child.session.id).messages.map(m => m.content), ['Research activities', 'Three task activities'])
    assert.equal(created.ctx.sessions.history(sessionId).messages.length, 1)
    sink.message('Parent synthesis'); sink.status('idle')
    assert.equal(tasks()[0]!.status, 'completed')
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.equal(tasks()[0]!.childBoxId, task.childBoxId)
    assert.equal(created.ctx.sessions.history(child.session.id).messages.length, 2)
    created.ctx.sessions.send(sessionId, 'Resume native work')
    event({ id: 'tool2', aliases: ['child'], status: 'running' })
    assert.equal(tasks().length, 1)
    assert.equal(tasks()[0]!.status, 'running')
    event({ runId: '0002', status: 'running' }); event({ runId: '0001', status: 'completed' })
    assert.equal(tasks()[0]!.status, 'running')
  })
  it('preserves partial drafts and reports interruption after restart, successful parent exit with unknown child status, failure and stop', async () => {
    event({ delta: 'Partial research' })
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.equal(tasks()[0]!.status, 'unknown')
    assert.equal(tasks()[0]!.streamingText, 'Partial research')
    assert.equal(tasks()[0]!.error, null)
    created.ctx.sessions.send(sessionId, 'Continue')
    event();
    const child = created.ctx.sessionRepo.findActiveByBox(workspaceId, tasks()[0]!.childBoxId)!
    assert.match(created.ctx.sessions.history(child.id).messages.at(-1)!.content, /Partial research.*\n\n\[Previous native run interrupted\]/)
    assert.equal(tasks()[0]!.streamingText, '')
    sink.message('Parent done'); sink.status('idle')
    assert.equal(tasks()[0]!.status, 'unknown'); assert.equal(tasks()[0]!.error, null)
    created.ctx.sessions.send(sessionId, 'Continue'); event()
    await created.ctx.sessions.stop(sessionId)
    assert.equal(tasks()[0]!.status, 'cancelled')
    event({ id: 'late' }); assert.equal(tasks().length, 1)
  })
  it('supports nested native tasks, foreign-scope identities and durable dismissal without resurrecting deleted boxes', async () => {
    event({ id: 'outer', title: 'Outer' }); event({ id: 'inner', parentId: 'outer', title: 'Inner' })
    const outer = tasks().find(t => t.title === 'Outer')!, inner = tasks().find(t => t.title === 'Inner')!
    assert.equal(inner.parentBoxId, outer.childBoxId); assert.equal(inner.rootBoxId, 'shape:parent'); assert.equal(inner.depth, 2)
    event({ id: 'unrelated-shell', existingOnly: true }); assert.equal(tasks().length, 2)
    event({ scope: 'different-native-session', id: 'outer' }); assert.equal(tasks().length, 3)
    created.ctx.canvas.removeShapeWithBindings(workspaceId, outer.childBoxId)
    await created.ctx.subagents.canvasChanged(workspaceId)
    event({ id: 'outer' })
    assert.equal(tasks().some(t => t.childBoxId === outer.childBoxId), false)
    assert.equal(created.ctx.subagents.list(workspaceId).records.some(r => r.id === `shape:subagent-${inner.id}-link`), false)
  })

  it('auto-archives native cards, preserves history, and restores only a genuine later run', async () => {
    const wait = async (predicate: () => boolean) => { const deadline = Date.now() + 3000; while (!predicate()) { if (Date.now() > deadline) throw new Error('Native archive timed out'); await new Promise(resolve => setTimeout(resolve, 10)) } }
    event({ prompt: 'Research', message: { id: 'prompt', role: 'user', content: 'Research' } })
    const original = tasks()[0]!, child = created.ctx.sessionRepo.findActiveByBox(workspaceId, original.childBoxId)!
    event({ status: 'completed', message: { id: 'reply', role: 'agent', content: 'Result' } })
    await wait(() => tasks().length === 0)
    assert.equal(created.ctx.sessions.history(child.id).session.lifecycle, 'settled')
    assert.equal(created.ctx.sessions.history(child.id).session.isSubagent, true)
    assert.equal(created.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled')[0]?.isSubagent, true)
    assert.equal(created.ctx.sessions.history(child.id).messages.at(-1)!.content, 'Result')
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 0)
    event({ status: 'completed' }); event()
    assert.equal(tasks().length, 0, 'Same-turn replay must not resurrect the card')
    sink.message('Parent done'); sink.status('idle')
    created.ctx.sessions.send(sessionId, 'Resume that child')
    event({ message: { id: 'followup', role: 'user', content: 'More research' } })
    assert.equal(tasks().length, 1)
    assert.equal(tasks()[0]!.childBoxId, original.childBoxId)
    assert.equal(tasks()[0]!.status, 'running')
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 4, 'Restore the connected arrow and bindings too')
    assert.equal(created.ctx.sessions.history(child.id).session.lifecycle, 'active')
    event({ status: 'completed' })
    await created.ctx.sessions.settle(child.id)
    sink.message('Done'); sink.status('idle')
    created.ctx.sessions.send(sessionId, 'Replay after manual settlement')
    event()
    assert.equal(tasks().length, 0, 'Explicit user settlement remains a durable dismissal')
    await created.ctx.sessions.settle(sessionId)
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    const archived = created.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled')
    assert.equal(archived.find(session => session.id === child.id)?.isSubagent, true, 'Archived children remain identifiable after restart')
    assert.deepEqual(archived.filter(session => !session.isSubagent).map(session => session.id), [sessionId], 'The coordinator remains visible in the archive')
  })

  it('does not auto-archive a native coordinator while nested work is still visible', async () => {
    event({ id: 'outer' }); event({ id: 'inner', parentId: 'outer' })
    event({ id: 'outer', status: 'completed' })
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(tasks().length, 2)
    assert.equal(tasks().find(task => task.task === 'Native CLI delegated task. Showing the events exposed by its parent.' && task.depth === 2)?.status, 'running')
    event({ id: 'inner', status: 'completed' })
    const deadline = Date.now() + 3500
    while (tasks().length) { if (Date.now() > deadline) throw new Error('Nested children did not archive'); await new Promise(resolve => setTimeout(resolve, 10)) }
    assert.equal(created.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled').length, 2)
  })
})

// A real subprocess exercises stdout envelopes through LocalCliRuntime and SessionManager.
describe('native stream integration', () => {
  for (const provider of ['codex', 'claude'] as const) it(`${provider}: stores child text separately from parent output`, async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-native-stream-'))
    const events = provider === 'codex' ? [
      { type: 'thread.started', thread_id: scope },
      { type: 'item.completed', item: { id: 'spawn', type: 'collab_tool_call', tool: 'spawn_agent', sender_thread_id: scope, receiver_thread_ids: ['child'], prompt: 'Research', agents_states: { child: { status: 'running' } } } },
      { type: 'item.completed', item: { id: 'wait', type: 'collab_tool_call', tool: 'wait', sender_thread_id: scope, receiver_thread_ids: ['child'], agents_states: { child: { status: 'completed', message: 'Child result' } } } },
      { type: 'item.completed', item: { id: 'parent', type: 'agent_message', text: 'Parent result' } }, { type: 'turn.completed' },
    ] : [
      { type: 'system', subtype: 'init', session_id: scope },
      { type: 'assistant', message: { id: 'start', content: [{ type: 'tool_use', id: 'tool', name: 'Agent', input: { description: 'Research', prompt: 'Research' } }] } },
      { type: 'stream_event', parent_tool_use_id: 'tool', event: { delta: { type: 'text_delta', text: 'Child result' } } },
      { type: 'assistant', parent_tool_use_id: 'tool', session_id: 'CHILD-MUST-NOT-REPLACE-ROOT', message: { id: 'child-message', content: [{ type: 'text', text: 'Child result' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'Child result' }] } },
      { type: 'assistant', message: { id: 'parent', content: [{ type: 'text', text: 'Parent result' }] } }, { type: 'result', session_id: scope, result: 'Parent result' },
    ]
    const created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), { runtimeFactory: { create: (ctx, sink) => new LocalCliRuntime(ctx, sink, { provider, executable: process.execPath, spawn: (_command, _args, options) => spawn(process.execPath, ['--input-type=module', '-e', `for await (const chunk of process.stdin) {}\nfor (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));`], options) }) } })
    try {
      const workspaceId = created.ctx.workspaces.list()[0]!.id
      created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:root', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { provider, title: 'Root', color: 'violet' } }], removed: [] })
      const session = created.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).session
      const finished = () => new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { off(); reject(new Error('CLI did not finish')) }, 3000)
        const off = created.ctx.bus.subscribe(event => { if (event.type === 'session.status' && event.sessionId === session.id && event.status !== 'working') { clearTimeout(timer); off(); resolve() } })
      })
      let completion = finished()
      created.ctx.sessions.send(session.id, 'Delegate internally'); await completion
      const task = created.ctx.subagents.list(workspaceId).tasks[0]!
      assert.equal(task.status, 'completed'); assert.equal(task.nativeProvider, provider)
      const child = created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!
      assert.ok(created.ctx.sessions.history(child.id).messages.some(m => m.content === 'Child result'))
      assert.deepEqual(created.ctx.sessions.history(session.id).messages.map(m => m.content), ['Delegate internally', 'Parent result'])
      assert.equal(created.ctx.sessionRepo.getResumeId(session.id), scope)
      completion = finished()
      created.ctx.sessions.send(session.id, 'Delegate internally again'); await completion
      assert.equal(created.ctx.subagents.list(workspaceId).tasks.length, 1)
      assert.equal(created.ctx.sessions.history(child.id).messages.filter(m => m.role === 'user' && m.content === 'Research').length, 2, 'CLI item IDs can reset on resumed subprocesses; repeated prompts in different app turns remain in history')
    } finally { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) }
  })
})
