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

const scope = '12345678-1234-1234-1234-123456789abc'
const fixture = `
import fs from 'node:fs';
let input = ''; for await (const chunk of process.stdin) input += chunk;
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
emit({event:'init', conversation_id:'${scope}'});
const subagents = Array.from({length:4}, (_, i) => ({conversation_id:'native-greeter-' + i, role:'Greeter ' + (i + 1), type_name:'general', log_uri:'file:///must-not-be-read', workspace_uris:[]}));
const step = {conversation_id:'${scope}', step_index:3, step_type:'tool', subagent_info:{subagents}};
emit({event:'step_update', step_update:{...step, state:'ACTIVE'}});
emit({event:'step_update', step_update:{...step, state:'ACTIVE'}});
while (!fs.existsSync('release')) await new Promise(resolve => setTimeout(resolve, 10));
emit({event:'step_update', step_update:{...step, state:'DONE'}});
if (!input.includes('without-status')) emit({event:'step_update',step_update:{conversation_id:'${scope}',step_index:5,state:'DONE',step_type:'tool',tool_name:'manage_subagents',tool_info:{name:'manage_subagents',parameters:{Action:'list'},output:'You have 4 active subagent(s):\\n'+JSON.stringify(subagents.map((s,i)=>({conversationId:s.conversation_id,state:input.includes('mixed-failure')&&i===0?'error':'idle',error:input.includes('mixed-failure')&&i===0?'Actual child failure':undefined})))}}});
emit({event:'result', result:{conversation_id:'${scope}', status:'SUCCESS', response:'All four greeters said hi.'}});
`

describe('Antigravity native canvas observations', { timeout: 10_000 }, () => {
  let home: string, created: Awaited<ReturnType<typeof createApp>>, workspaceId: string, sessionId: string
  let launches: number
  const options = () => ({
    runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => {
      launches++
      return new LocalCliRuntime(ctx, sink, { provider: 'agy', executable: process.execPath,
        spawn: (_command, args, config) => spawn(process.execPath, [path.join(home, 'agy-fixture.mjs'), ...args], { ...config, cwd: home }),
      })
    } },
  })
  const tasks = () => created.ctx.subagents.list(workspaceId).tasks
  const wait = async (predicate: () => boolean) => {
    const deadline = Date.now() + 3000
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Antigravity observation did not reach expected state')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-agy-')); launches = 0
    fs.writeFileSync(path.join(home, 'agy-fixture.mjs'), fixture)
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    const workspace = created.ctx.workspaces.create('Antigravity observation test')
    workspaceId = workspace.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:parent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 100, y: 120, props: { w: 320, h: 260, title: 'Coordinator', color: 'violet', provider: 'agy' } },
    ], removed: [] })
    sessionId = created.ctx.sessions.open({ workspaceId, boxId: 'shape:parent', title: 'Coordinator', color: 'violet' }).session.id
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('creates four live cards, automatically archives completed cards and links, and retains history across restart', async () => {
    const addedRecords: string[] = []
    const off = created.ctx.bus.subscribe(event => { if (event.type === 'subagent.updated' && event.records) addedRecords.push(...event.records.map(record => record.id)) })
    created.ctx.sessions.send(sessionId, 'Spawn four native greeters')
    await wait(() => tasks().length === 4)
    off()
    assert.ok(tasks().every(task => task.nativeProvider === 'agy' && task.status === 'running'))
    assert.equal(launches, 1, 'Observing children must not launch additional CLI processes')
    assert.equal(new Set(addedRecords).size, 16, 'Each child publishes a card, arrow and two bindings to the browser')
    const response = await created.app.inject({ url: `/api/workspaces/${workspaceId}/subagents` })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().records.length, 16)
    const staleRecords = response.json().records
    assert.equal(created.ctx.communications.state(workspaceId, 'shape:parent').outgoing.length, 0)
    const task = tasks()[0]!
    const child = created.ctx.sessions.open({ workspaceId, boxId: task.childBoxId, title: task.title, color: 'violet' })
    assert.equal(child.session.cliProvider, 'agy')
    assert.equal(child.status, 'working')
    assert.equal(created.ctx.subagents.nativeTarget(workspaceId, task.childBoxId).target.provider, 'agy')
    const capabilities = created.ctx.sessions.nativeControls(workspaceId, task.childBoxId)
    assert.equal(capabilities.sendMode, null); assert.equal(capabilities.canStop, false)
    assert.match(capabilities.reason!, /Antigravity.*parent chat/)
    assert.throws(() => created.ctx.sessions.send(child.session.id, 'Start separate child'), /managed by its parent/)
    fs.writeFileSync(path.join(home, 'release'), '')
    await wait(() => tasks().length === 4 && tasks().every(task => task.status === 'completed'))
    assert.ok(tasks().every(task => task.error === null))
    // Child completion and the parent's final response are separate CLI events.
    await wait(() => created.ctx.sessions.history(sessionId).messages.at(-1)?.content === 'All four greeters said hi.')
    assert.equal(created.ctx.sessions.history(sessionId).messages.at(-1)!.content, 'All four greeters said hi.')
    const ids = tasks().map(task => task.childBoxId)
    await wait(() => tasks().length === 0)
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 0)
    assert.equal(created.ctx.sessions.history(child.session.id).session.lifecycle, 'settled')
    assert.deepEqual(created.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled').map(s => s.boxId).sort(), ids.sort())
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: staleRecords, removed: [] })
    await created.ctx.subagents.canvasChanged(workspaceId)
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 0, 'A stale tab save cannot resurrect automatically archived cards or arrows')
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.equal(tasks().length, 0)
    assert.equal(created.ctx.subagents.list(workspaceId).records.length, 0)
    assert.equal(launches, 1)
  })

  it('keeps unavailable status neutral and never mistakes parent success for child completion', async () => {
    created.ctx.sessions.send(sessionId, 'Spawn four without-status')
    await wait(() => tasks().length === 4)
    fs.writeFileSync(path.join(home, 'release'), '')
    await wait(() => tasks().every(task => task.status === 'unknown'))
    assert.ok(tasks().every(task => task.error === null && task.activity?.phase === 'idle'))
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.equal(tasks().length, 4, 'Unconfirmed tasks must not be silently treated as completed')
    // Upgrade the four legacy fake failures without masking a real provider error.
    created.ctx.db.prepare("UPDATE subagent_tasks SET status='needs_attention',native_status_unknown=0,error='The CLI ended before a final native task status was observed.'").run()
    created.ctx.db.prepare("UPDATE subagent_tasks SET error='Actual provider failure' WHERE id=?").run(tasks()[0]!.id)
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.equal(tasks().filter(task => task.status === 'unknown' && task.error === null).length, 3)
    assert.equal(tasks().filter(task => task.status === 'needs_attention' && task.error === 'Actual provider failure').length, 1)
  })

  it('retains real child failures while successful siblings disappear', async () => {
    created.ctx.sessions.send(sessionId, 'Spawn four mixed-failure')
    await wait(() => tasks().length === 4)
    fs.writeFileSync(path.join(home, 'release'), '')
    await wait(() => tasks().length === 1)
    assert.equal(tasks()[0]!.status, 'needs_attention')
    assert.equal(tasks()[0]!.error, 'Actual child failure')
    assert.equal(created.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled').length, 3)
  })

  it('stops observations with the parent and does not recreate a dismissed card', async () => {
    created.ctx.sessions.send(sessionId, 'Spawn four native greeters')
    await wait(() => tasks().length === 4)
    const removed = tasks()[0]!
    created.ctx.canvas.removeShapeWithBindings(workspaceId, removed.childBoxId)
    await created.ctx.subagents.canvasChanged(workspaceId)
    assert.equal(tasks().length, 3)
    await created.ctx.sessions.stop(sessionId)
    assert.ok(tasks().every(task => task.status === 'cancelled'))
    fs.writeFileSync(path.join(home, 'release'), '')
    created.ctx.sessions.send(sessionId, 'Resume coordinator')
    await wait(() => created.ctx.sessions.history(sessionId).messages.at(-1)?.content === 'All four greeters said hi.')
    assert.equal(tasks().length, 3)
    assert.equal(created.ctx.canvas.getRecord(workspaceId, removed.childBoxId), null)
  })
})
