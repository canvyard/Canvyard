import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RestoreSessionResponse, ServerMsg } from '@canvyard/shared'
import type { RuntimeContext as AgentRuntimeContext } from './runtime/AgentRuntime'
import { createApp } from './server'
import { loadConfig } from './config'

const page = { id: 'page:main', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }
const pane = { id: 'shape:pane', typeName: 'shape', type: 'frame', parentId: page.id, props: { name: 'Research' } }
const box = {
  id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: pane.id,
  x: 24, y: 88, rotation: 0, index: 'a1', isLocked: false, opacity: 1, meta: {},
  props: { w: 320, h: 260, title: 'Researcher', color: 'violet', status: 'working', sessionId: '', lastPreview: 'Previous answer',
    requirements: 'Keep my requirements', provider: 'codex', model: 'gpt-test', reasoningEffort: 'high',
    fallbackProvider: '', fallbackModel: '', fallbackReasoningEffort: '' },
}

describe('settled canvyard restoration', () => {
  let home: string, workspaceId: string
  let app: Awaited<ReturnType<typeof createApp>>
  let launches: AgentRuntimeContext[]
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-restore-'))
    launches = []
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), {
      runtimeFactory: { create: (ctx, sink) => {
        launches.push(ctx)
        return { provider: ctx.session.cliProvider, send: () => { sink.message('Continued'); sink.status('idle') }, stop: async () => ({ resumeId: ctx.resumeId ?? null }) }
      } },
    })
    workspaceId = app.ctx.workspaces.create('Restore test').id
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [page, pane, box], removed: [] })
  })
  afterEach(async () => { await app.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  const settle = async () => {
    const { session } = app.ctx.sessions.open({ workspaceId, boxId: box.id, title: box.props.title, color: box.props.color })
    app.ctx.sessionRepo.addMessage({ id: 'message:original', sessionId: session.id, role: 'user', content: 'Original request', createdAt: 1 })
    app.ctx.sessionRepo.setResumeId(session.id, 'native-resume-id')
    await app.ctx.sessions.settle(session.id)
    return session.id
  }
  const restore = (id: string) => app.app.inject({ method: 'POST', url: `/api/sessions/${id}/restore` })

  it('restores the same box, settings and transcript, then resumes its native conversation on the next turn', async () => {
    const id = await settle()
    const events: ServerMsg[] = []
    const off = app.ctx.bus.subscribe(event => events.push(event))
    const response = await restore(id)
    off()
    assert.equal(response.statusCode, 200)
    const result = response.json<RestoreSessionResponse>()
    assert.equal(result.session.id, id)
    assert.equal(result.session.lifecycle, 'active')
    assert.equal(result.session.settledAt, null)
    assert.equal(result.session.messageCount, 1)
    assert.deepEqual(result.record, { ...box, props: { ...box.props, status: 'idle', sessionId: id } })
    assert.deepEqual(app.ctx.canvas.getRecord(workspaceId, box.id), result.record)
    assert.equal(app.ctx.sessionRepo.getResumeId(id), 'native-resume-id')
    assert.equal(app.ctx.sessionRepo.listByWorkspace(workspaceId, 'settled').length, 0)
    assert.equal(launches.length, 0, 'restore must not start a model request')
    assert.deepEqual(events, [{ type: 'session.restored', ...result }])
    const opened = app.ctx.sessions.open({ workspaceId, boxId: box.id, title: box.props.title, color: box.props.color })
    assert.equal(opened.session.id, id)
    assert.equal(opened.messages[0]?.content, 'Original request')
    app.ctx.sessions.send(id, 'Continue')
    assert.equal(launches[0]?.resumeId, 'native-resume-id')
    assert.equal(launches[0]?.session.model, box.props.model)
    assert.equal(app.ctx.sessions.history(id).messages[0]?.content, 'Original request')
    await app.ctx.sessions.settle(id)
    assert.equal((await restore(id)).statusCode, 200, 'a restored canvyard can be settled and restored again')
  })

  it('returns to the page if its original context pane was deleted', async () => {
    const id = await settle()
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [pane.id] })
    const response = await restore(id)
    assert.equal(response.statusCode, 200)
    assert.equal(response.json<RestoreSessionResponse>().record['parentId'], page.id)
  })

  it('restores persisted canvyardes after a daemon restart', async () => {
    const id = await settle()
    await app.app.close()
    app = await createApp(loadConfig({ CANVYARD_HOME: home }), {
      runtimeFactory: { create: () => { throw new Error('Restoring must not launch a CLI') } },
    })
    assert.equal((await restore(id)).statusCode, 200)
    assert.equal(app.ctx.sessionRepo.getResumeId(id), 'native-resume-id')
    assert.equal(app.ctx.sessions.history(id).messages[0]?.content, 'Original request')
    assert.equal(app.ctx.canvas.getRecord(workspaceId, box.id)?.['parentId'], pane.id)
  })

  it('rejects duplicate restores and conflicting shape IDs without overwriting active content', async () => {
    const id = await settle()
    const replacement = { ...box, props: { ...box.props, title: 'Replacement' } }
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [replacement], removed: [] })
    assert.equal((await restore(id)).statusCode, 409)
    assert.equal(app.ctx.sessionRepo.get(id)?.lifecycle, 'settled')
    assert.deepEqual(app.ctx.canvas.getRecord(workspaceId, box.id), replacement)
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [box.id] })
    assert.equal((await restore(id)).statusCode, 200)
    assert.equal((await restore(id)).statusCode, 409)
    assert.equal(app.ctx.sessionRepo.listByWorkspace(workspaceId, 'active').length, 1)
  })

  it('keeps the transcript when a snapshot or destination page is unavailable', async () => {
    const id = await settle()
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [pane.id, page.id] })
    assert.equal((await restore(id)).statusCode, 409)
    assert.equal(app.ctx.sessionRepo.get(id)?.lifecycle, 'settled')
    app.ctx.db.prepare('UPDATE agent_sessions SET box_snapshot_json = NULL WHERE id = ?').run(id)
    assert.equal((await restore(id)).statusCode, 409)
    assert.equal(app.ctx.sessions.history(id).messages[0]?.content, 'Original request')
    assert.equal((await restore('missing')).statusCode, 404)
  })
})
