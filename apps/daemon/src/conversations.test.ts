import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import { runMigrations } from './db/migrations'

describe('multiple conversations in one AgentBox', () => {
  let home: string, app: Awaited<ReturnType<typeof createApp>>, workspaceId: string
  const launches: RuntimeContext[] = []
  const sinks = new Map<string, RuntimeSink>()
  let stopRuntime: () => Promise<void>
  const options = { runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => {
    launches.push(ctx); sinks.set(ctx.session.id, sink)
    return { provider: ctx.session.cliProvider, send() {}, stop: async () => { await stopRuntime(); return { resumeId: `native:${ctx.session.id}` } } }
  } } }
  const input = () => ({ workspaceId, boxId: 'shape:agent', title: 'Developer', color: 'violet' })
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-conversations-'))
    launches.length = 0; sinks.clear(); stopRuntime = async () => {}
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), options)
    workspaceId = app.ctx.workspaces.create('Conversation test').id
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1', meta: {} },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Developer', color: 'violet', provider: 'codex' } },
    ], removed: [] })
  })
  afterEach(async () => { stopRuntime = async () => {}; await app.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('creates fresh histories and resumes the chosen conversation with its own native ID', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Plan the migration')
    sinks.get(first.id)!.message('First answer'); sinks.get(first.id)!.status('idle')
    const second = await app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    assert.notEqual(second.session.id, first.id)
    assert.deepEqual(second.messages, [])
    assert.equal(second.conversations.length, 2)
    assert.equal(second.conversations[0]!.conversationTitle, 'Plan the migration')
    assert.equal(launches.length, 1, 'creating a conversation does not start a CLI')
    app.ctx.sessions.send(second.session.id, 'Review the code')
    assert.equal(launches[1]!.resumeId, null)
    assert.deepEqual(launches[1]!.getHistory!().map(message => message.content), ['Review the code'])
    sinks.get(second.session.id)!.message('Second answer'); sinks.get(second.session.id)!.status('idle')
    const reopened = await app.ctx.sessions.openConversation({ ...input(), sessionId: first.id })
    assert.deepEqual(reopened.messages.map(message => message.content), ['Plan the migration', 'First answer'])
    app.ctx.sessions.send(first.id, 'Continue the plan')
    assert.equal(launches[2]!.resumeId, `native:${first.id}`)
    assert.equal(app.ctx.sessions.states(workspaceId).length, 1)
    assert.throws(() => app.ctx.sessions.send(second.session.id, 'Stale tab'), /Select this conversation/)
  })

  it('blocks switching and creating during work, and serializes asynchronous CLI teardown', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Work')
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /finish or stop/)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 1)
    sinks.get(first.id)!.status('idle')
    let finishStop!: () => void
    stopRuntime = () => new Promise(resolve => { finishStop = resolve })
    const switching = app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    assert.equal(app.ctx.sessions.boxBusy(workspaceId, input().boxId), true)
    assert.throws(() => app.ctx.sessions.send(first.id, 'Overlap'), /already working/)
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /finish or stop/)
    finishStop()
    const second = await switching
    assert.equal(second.conversations.length, 2)
    assert.equal(app.ctx.sessions.boxBusy(workspaceId, input().boxId), false)
  })

  it('retains the selection, transcripts and resume IDs after restarting the daemon', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'First topic'); sinks.get(first.id)!.status('idle')
    const second = await app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    await app.app.close()
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), options)
    assert.equal(app.ctx.sessions.open(input()).session.id, second.session.id)
    const restored = await app.ctx.sessions.openConversation({ ...input(), sessionId: first.id })
    assert.equal(restored.messages[0]!.content, 'First topic')
    assert.equal(app.ctx.sessionRepo.getResumeId(first.id), `native:${first.id}`)
  })

  it('keeps a failed CLI teardown attached to its original conversation until Stop succeeds', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'First topic'); sinks.get(first.id)!.status('idle')
    stopRuntime = async () => { throw new Error('CLI shutdown failed') }
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /CLI shutdown failed/)
    assert.equal(app.ctx.sessions.open(input()).session.id, first.id)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 1)
    assert.throws(() => app.ctx.sessions.send(first.id, 'Must not overlap'), /already working/)
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /finish or stop/)
    stopRuntime = async () => {}
    await app.ctx.sessions.stop(first.id)
    assert.equal((await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).conversations.length, 2)
  })

  it('keeps delegated tasks and their returning replies in the original conversation', async () => {
    const first = app.ctx.sessions.open(input()).session
    const child = app.ctx.subagents.delegate(first, 'request:delegate', { key: 'review', title: 'Reviewer', task: 'Review the code' })
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /delegated tasks and their replies/)
    await assert.rejects(app.ctx.sessions.openConversation({ workspaceId, boxId: child.childBoxId, title: 'Reviewer', color: 'violet', newConversation: true }), /assigned conversation/)
    await app.ctx.sessions.stop(first.id)
    assert.equal((await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).conversations.length, 2)
  })

  it('archives one conversation without removing the box, and restores it into that same box', async () => {
    const first = app.ctx.sessions.open(input()).session
    const second = await app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    const settled = await app.ctx.sessions.settle(second.session.id)
    assert.deepEqual(settled.removedRecordIds, [])
    assert.equal(app.ctx.sessions.open(input()).session.id, first.id)
    assert.ok(app.ctx.canvas.getRecord(workspaceId, input().boxId))
    const response = await app.app.inject({ method: 'POST', url: `/api/sessions/${second.session.id}/restore` })
    assert.equal(response.statusCode, 200)
    assert.equal(app.ctx.sessions.open(input()).session.id, second.session.id)
    await app.ctx.sessions.settle(first.id)
    const last = await app.ctx.sessions.settle(second.session.id)
    assert.ok(last.removedRecordIds.includes(input().boxId))
  })

  it('rejects conversations from another box or project without changing the selection', async () => {
    const first = app.ctx.sessions.open(input()).session
    const other = app.ctx.sessions.open({ ...input(), boxId: 'shape:other' }).session
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), sessionId: other.id }), /Conversation/)
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), sessionId: first.id, newConversation: true }), /existing conversation or create/)
    assert.equal(app.ctx.sessions.open(input()).session.id, first.id)
    const second = await app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    app.ctx.sessions.send(second.session.id, 'Busy')
    const response = await app.app.inject({ method: 'POST', url: `/api/sessions/${first.id}/settle` })
    assert.equal(response.statusCode, 409)
  })

  it('ignores callbacks from an idle conversation after restoring another one into its box', async () => {
    const first = app.ctx.sessions.open(input()).session
    const second = (await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).session
    await app.ctx.sessions.settle(second.id)
    app.ctx.sessions.send(first.id, 'Finish first'); sinks.get(first.id)!.status('idle')
    app.ctx.sessions.restore(second.id)
    app.ctx.sessions.send(second.id, 'Work in restored conversation')
    const firstMessages = app.ctx.sessions.history(first.id).messages.length
    sinks.get(first.id)!.message('Late output'); sinks.get(first.id)!.status('working')
    assert.equal(app.ctx.sessions.history(first.id).messages.length, firstMessages)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]!.status, 'working')
    sinks.get(second.id)!.status('idle')
    assert.equal(app.ctx.sessions.boxBusy(workspaceId, input().boxId), false)
  })

  it('migrates an existing single-session database without losing history or native identity', () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessionRepo.addMessage({ id: 'old-message', sessionId: first.id, role: 'user', content: 'Existing transcript', createdAt: 1 })
    app.ctx.sessionRepo.setResumeId(first.id, 'existing-native-id')
    app.ctx.db.exec(`
      DROP INDEX one_selected_session_per_box;
      DROP INDEX sessions_box;
      ALTER TABLE agent_sessions DROP COLUMN selected;
      ALTER TABLE agent_sessions DROP COLUMN conversation_title;
      CREATE UNIQUE INDEX one_active_session_per_box ON agent_sessions(workspace_id,box_id) WHERE status='active';
      PRAGMA user_version=27;
    `)
    runMigrations(app.ctx.db)
    assert.equal(app.ctx.sessions.open(input()).session.id, first.id)
    assert.equal(app.ctx.sessionRepo.getResumeId(first.id), 'existing-native-id')
    assert.equal(app.ctx.sessionRepo.listMessages(first.id)[0]!.content, 'Existing transcript')
  })

  it('keeps a custom name through messages, restarts and archival without changing other conversations', async () => {
    const first = app.ctx.sessions.open(input()).session
    const second = (await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).session
    const events: string[] = []
    app.ctx.bus.subscribe(event => { if (event.type === 'session.renamed') events.push(event.session.conversationTitle!) })
    const rename = await app.app.inject({ method: 'PATCH', url: `/api/sessions/${second.id}`, payload: { conversationTitle: '  Migration   plan  ' } })
    assert.equal(rename.statusCode, 200)
    assert.equal(rename.json().session.conversationTitle, 'Migration plan')
    assert.deepEqual(events, ['Migration plan'])
    assert.equal(app.ctx.sessions.open(input()).session.id, second.id)
    assert.equal(app.ctx.sessionRepo.get(first.id)!.conversationTitle, '')
    assert.equal(launches.length, 0)
    app.ctx.sessions.send(second.id, 'Different opening message')
    sinks.get(second.id)!.status('idle')
    assert.equal(app.ctx.sessionRepo.get(second.id)!.conversationTitle, 'Migration plan')
    await app.ctx.sessions.settle(second.id)
    assert.equal(app.ctx.sessionRepo.get(second.id)!.conversationTitle, 'Migration plan')
    await app.app.close()
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), options)
    app.ctx.sessions.restore(second.id)
    assert.equal(app.ctx.sessions.open(input()).session.conversationTitle, 'Migration plan')
    assert.equal(app.ctx.sessionRepo.getResumeId(second.id), `native:${second.id}`)
    assert.deepEqual(app.ctx.sessions.history(second.id).messages.map(message => message.content), ['Different opening message'])
  })

  it('rejects invalid names without changing stored names and permits renaming during a run', async () => {
    const session = app.ctx.sessions.open(input()).session
    const rename = (payload: Record<string, unknown>, id = session.id) => app.app.inject({ method: 'PATCH', url: `/api/sessions/${id}`, payload })
    await rename({ conversationTitle: 'Original' })
    for (const payload of [{}, { conversationTitle: '' }, { conversationTitle: '   ' }, { conversationTitle: 'x'.repeat(81) }, { conversationTitle: 123 }, { conversationTitle: 'Valid', title: 'Agent rename' }]) {
      assert.equal((await rename(payload)).statusCode, 400)
      assert.equal(app.ctx.sessionRepo.get(session.id)!.conversationTitle, 'Original')
    }
    assert.equal((await rename({ conversationTitle: 'Missing' }, 'missing')).statusCode, 404)
    app.ctx.sessions.send(session.id, 'Work')
    assert.equal((await rename({ conversationTitle: 'Current task' })).statusCode, 200)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]!.status, 'working')
    assert.equal(app.ctx.sessions.history(session.id).messages.length, 1)
    assert.equal(app.ctx.sessionRepo.get(session.id)!.title, 'Developer')
  })
})
