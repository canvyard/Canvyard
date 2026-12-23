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
  const remove = (sessionId: string, project = workspaceId, boxId = input().boxId) => app.app.inject({
    method: 'DELETE', url: `/api/workspaces/${project}/boxes/${boxId}/conversations/${sessionId}`,
  })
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

  it('branches through the selected message with independent IDs and native context', async () => {
    const source = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(source.id, 'Plan a synthetic migration')
    sinks.get(source.id)!.message('First answer'); sinks.get(source.id)!.status('idle')
    app.ctx.sessions.send(source.id, 'Later question')
    sinks.get(source.id)!.message('Later answer'); sinks.get(source.id)!.status('idle')
    const original = app.ctx.sessions.history(source.id).messages
    const result = await app.app.inject({ method: 'POST', url: `/api/sessions/${source.id}/fork`, payload: { messageId: original[1]!.id } })
    assert.equal(result.statusCode, 200, result.body)
    const fork = result.json()
    assert.notEqual(fork.session.id, source.id)
    assert.deepEqual(fork.messages.map((m: { content: string }) => m.content), original.slice(0, 2).map(m => m.content))
    assert.deepEqual(fork.messages.map((m: { createdAt: number }) => m.createdAt), original.slice(0, 2).map(m => m.createdAt))
    assert.ok(fork.messages.every((m: { id: string; sessionId: string }) => m.sessionId === fork.session.id && !original.some(old => old.id === m.id)))
    assert.deepEqual(app.ctx.sessions.history(source.id).messages, original)
    assert.equal(app.ctx.sessionRepo.getResumeId(fork.session.id), null)
    assert.equal(launches.length, 1, 'branching does not launch a CLI')
    app.ctx.sessions.send(fork.session.id, 'Continue this branch')
    assert.equal(launches.at(-1)!.resumeId, null)
    assert.deepEqual(launches.at(-1)!.getHistory!().map(m => m.content), ['Plan a synthetic migration', 'First answer', 'Continue this branch'])
  })

  it('rejects invalid branch points and branching during work without creating conversations', async () => {
    const source = app.ctx.sessions.open(input()).session
    const fork = (messageId: string) => app.app.inject({ method: 'POST', url: `/api/sessions/${source.id}/fork`, payload: { messageId } })
    assert.equal((await fork('missing')).statusCode, 404)
    app.ctx.sessions.send(source.id, 'Still working')
    const message = app.ctx.sessions.history(source.id).messages[0]!
    assert.equal((await fork(message.id)).statusCode, 409)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 1)
    sinks.get(source.id)!.status('idle')
    const other = await app.ctx.sessions.openConversation({ ...input(), newConversation: true })
    assert.equal((await fork(message.id)).statusCode, 409)
    assert.equal(app.ctx.sessionRepo.findActiveByBox(workspaceId, input().boxId)!.id, other.session.id)
  })

  it('preserves profile history boundaries and detaches delivery ownership in a branch', async () => {
    const source = app.ctx.sessions.open(input()).session
    app.ctx.sessionRepo.addMessage({ id: 'old-profile', sessionId: source.id, role: 'user', content: 'Earlier profile context', createdAt: 1 })
    app.ctx.sessionRepo.bindHermesProfile(source.id, 'synthetic', 'synthetic-key', true)
    app.ctx.sessionRepo.addMessage({ id: 'new-profile', sessionId: source.id, role: 'agent', content: 'Current profile context', createdAt: 2, deliveryId: 'old-delivery' })
    // Retain the same profile boundary in the new native conversation.
    const target = app.ctx.sessions.open({ ...input(), newConversation: true }).session
    app.ctx.sessionRepo.bindHermesProfile(target.id, 'synthetic', 'synthetic-key', false)
    app.ctx.sessionRepo.copyHistory(source.id, target.id, 'new-profile')
    assert.deepEqual(app.ctx.sessionRepo.listMessages(target.id).map(m => m.content), ['Earlier profile context', 'Current profile context'])
    assert.deepEqual(app.ctx.sessionRepo.runtimeHistory(target.id).map(m => m.content), ['Current profile context'])
    assert.equal(app.ctx.sessionRepo.listMessages(target.id).at(-1)!.deliveryId, undefined)
    const otherProfile = app.ctx.sessions.open({ ...input(), newConversation: true }).session
    app.ctx.sessionRepo.copyHistory(source.id, otherProfile.id, 'new-profile')
    assert.deepEqual(app.ctx.sessionRepo.runtimeHistory(otherProfile.id), [], 'another profile never receives copied native context')
  })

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

  it('deletes the selected conversation and opens another history without archiving or removing the agent', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Keep this history'); sinks.get(first.id)!.status('idle')
    const second = (await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).session
    app.ctx.sessions.send(second.id, 'Delete this history'); sinks.get(second.id)!.status('idle')
    const canvas = app.ctx.canvas.getRecord(workspaceId, input().boxId)
    const events: string[] = []
    app.ctx.bus.subscribe(event => events.push(event.type))
    const response = await remove(second.id)
    assert.equal(response.statusCode, 200)
    const result = response.json()
    assert.equal(result.session.id, first.id)
    assert.deepEqual(result.conversations.map((session: { id: string }) => session.id), [first.id])
    assert.deepEqual(result.messages.map((message: { content: string }) => message.content), ['Keep this history'])
    assert.equal(app.ctx.sessionRepo.get(second.id), null)
    assert.deepEqual(app.ctx.sessionRepo.listMessages(second.id), [])
    assert.deepEqual(app.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled'), [])
    assert.deepEqual(app.ctx.canvas.getRecord(workspaceId, input().boxId), canvas)
    assert.deepEqual(events, ['session.deleted', 'session.opened'])
    assert.equal(launches.length, 2, 'deletion never starts a CLI turn')
    sinks.get(second.id)!.message('Late deleted output'); sinks.get(second.id)!.status('working')
    assert.deepEqual(app.ctx.sessions.history(first.id).messages.map(message => message.content), ['Keep this history'])
    assert.equal(app.ctx.sessions.states(workspaceId)[0]!.status, 'idle')
  })

  it('replaces the last deleted conversation with a fresh empty one and retains that selection after restart', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Old topic'); sinks.get(first.id)!.status('idle')
    const response = await remove(first.id)
    assert.equal(response.statusCode, 200)
    const result = response.json()
    assert.notEqual(result.session.id, first.id)
    assert.deepEqual(result.messages, [])
    assert.equal(result.conversations.length, 1)
    assert.equal(result.session.conversationTitle, '')
    assert.equal(app.ctx.sessionRepo.getResumeId(result.session.id), null)
    assert.ok(app.ctx.canvas.getRecord(workspaceId, input().boxId))
    assert.equal(launches.length, 1)
    await app.app.close()
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), options)
    assert.equal(app.ctx.sessions.open(input()).session.id, result.session.id)
    assert.equal(app.ctx.sessionRepo.get(first.id), null)
  })

  it('rejects deleting a working conversation or one outside the selected box and project', async () => {
    const first = app.ctx.sessions.open(input()).session
    const second = (await app.ctx.sessions.openConversation({ ...input(), newConversation: true })).session
    assert.equal((await remove(first.id)).statusCode, 409)
    assert.equal((await remove(second.id, workspaceId, 'shape:other')).statusCode, 404)
    assert.equal((await remove(second.id, app.ctx.workspaces.create('Other project').id)).statusCode, 404)
    assert.equal((await remove('missing')).statusCode, 404)
    app.ctx.sessions.send(second.id, 'Work')
    assert.equal((await remove(second.id)).statusCode, 409)
    assert.equal(app.ctx.sessions.open(input()).session.id, second.id)
    assert.equal(app.ctx.sessionRepo.listMessages(second.id).length, 1)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 2)
  })

  it('retains the transcript and selection when deleting cannot stop its CLI', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Keep until shutdown succeeds'); sinks.get(first.id)!.status('idle')
    stopRuntime = async () => { throw new Error('CLI shutdown failed') }
    await assert.rejects(app.ctx.sessions.deleteConversation(workspaceId, input().boxId, first.id), /CLI shutdown failed/)
    assert.equal(app.ctx.sessions.open(input()).session.id, first.id)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 1)
    assert.equal(app.ctx.sessionRepo.listMessages(first.id).length, 1)
    assert.equal((await remove(first.id)).statusCode, 409)
    stopRuntime = async () => {}
    await app.ctx.sessions.stop(first.id)
    assert.equal((await remove(first.id)).statusCode, 200)
    assert.equal(app.ctx.sessionRepo.get(first.id), null)
  })

  it('serializes deletion with switching, sending and a second deletion during CLI teardown', async () => {
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessions.send(first.id, 'Done'); sinks.get(first.id)!.status('idle')
    let finishStop!: () => void
    stopRuntime = () => new Promise(resolve => { finishStop = resolve })
    const deleting = app.ctx.sessions.deleteConversation(workspaceId, input().boxId, first.id)
    assert.equal((await remove(first.id)).statusCode, 409)
    await assert.rejects(app.ctx.sessions.openConversation({ ...input(), newConversation: true }), /finish or stop/)
    assert.throws(() => app.ctx.sessions.send(first.id, 'Overlap'), /already working/)
    finishStop()
    await deleting
    assert.equal(app.ctx.sessionRepo.get(first.id), null)
    assert.equal(app.ctx.sessionRepo.listByBox(workspaceId, input().boxId).length, 1)
  })

  it('protects delegated tasks and their pending replies from conversation deletion', async () => {
    const parent = app.ctx.sessions.open(input()).session
    const child = app.ctx.subagents.delegate(parent, 'request:delete-test', { key: 'review', title: 'Reviewer', task: 'Review the code' })
    assert.equal((await remove(parent.id)).statusCode, 409)
    const childSession = app.ctx.sessionRepo.findActiveByBox(workspaceId, child.childBoxId)!
    assert.equal((await remove(childSession.id, workspaceId, child.childBoxId)).statusCode, 409)
    assert.ok(app.ctx.sessionRepo.get(parent.id))
    assert.ok(app.ctx.sessionRepo.get(childSession.id))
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

  it('migrates an existing single-session database without losing history, native identity or global roles', () => {
    const oldRole = app.ctx.roles.create({name: 'Existing role', description: '', instructions: 'Keep existing role instructions.'})
    app.ctx.roles.assign(workspaceId, input().boxId, oldRole.id)
    const first = app.ctx.sessions.open(input()).session
    app.ctx.sessionRepo.addMessage({ id: 'old-message', sessionId: first.id, role: 'user', content: 'Existing transcript', createdAt: 1 })
    app.ctx.sessionRepo.setResumeId(first.id, 'existing-native-id')
    app.ctx.db.exec(`
      DROP INDEX role_presets_workspace;
      ALTER TABLE role_presets DROP COLUMN workspace_id;
      DROP INDEX one_selected_session_per_box;
      DROP INDEX sessions_box;
      ALTER TABLE agent_sessions DROP COLUMN selected;
      ALTER TABLE agent_sessions DROP COLUMN conversation_title;
      CREATE UNIQUE INDEX one_active_session_per_box ON agent_sessions(workspace_id,box_id) WHERE status='active';
      PRAGMA user_version=27;
    `)
    runMigrations(app.ctx.db)
    assert.equal(app.ctx.roles.forBox(workspaceId, input().boxId)?.id, oldRole.id)
    assert.equal(app.ctx.roles.require(oldRole.id).workspaceId, null)
    assert.equal(app.ctx.roles.require(oldRole.id).instructions, oldRole.instructions)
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
