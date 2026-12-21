import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerMsg, WorkspaceResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { EchoRuntimeFactory } from './runtime/EchoRuntime'

describe('project deletion', () => {
  let home: string
  let created: Awaited<ReturnType<typeof createApp>>
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-deletion-'))
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), { runtimeFactory: new EchoRuntimeFactory(60_000) })
  })
  afterEach(async () => {
    await created.app.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  for (const attached of [false, true]) {
    it(`removes ${attached ? 'attached' : 'managed'} project data while preserving files and other projects`, async () => {
      const { app, ctx } = created
      const other = ctx.workspaces.list()[0]!
      const projectDir = path.join(home, 'code')
      fs.mkdirSync(projectDir)
      const response = await app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Delete me', ...(attached ? { projectDir } : {}) } })
      const { workspace } = response.json<WorkspaceResponse>()
      const directory = ctx.workspaces.dirFor(workspace)
      fs.writeFileSync(path.join(directory, 'keep.txt'), 'User files')
      ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [
        { id: 'page:main', typeName: 'page', name: 'Page 1', index: 'a1' },
        { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Agent' } },
      ], removed: [] })
      const { session } = ctx.sessions.open({ workspaceId: workspace.id, boxId: 'shape:agent', title: 'Agent', color: 'blue' })
      ctx.sessionRepo.addMessage({ id: 'message:test', sessionId: session.id, role: 'user', content: 'Saved transcript', createdAt: Date.now() })
      const widget = ctx.widgets.propose(workspace.id, 'shape:agent', 'test-widget', { title: 'Pinned test', icon: '📌', html: '<p>Saved widget</p>' })
      ctx.widgets.approve(workspace.id, widget.id, {})
      ctx.widgets.setPinned(workspace.id, widget.id, true)
      assert.equal(ctx.widgets.dashboard().widgets.length, 1)
      const events: ServerMsg[] = []
      const off = ctx.bus.subscribe(event => events.push(event))
      const deleted = await app.inject({ method: 'DELETE', url: `/api/workspaces/${workspace.id}` })
      off()
      assert.equal(deleted.statusCode, 204, deleted.body)
      assert.equal(ctx.workspaces.list().some(item => item.id === workspace.id), false)
      assert.ok(ctx.workspaces.require(other.id))
      assert.equal((await app.inject({ url: `/api/workspaces/${workspace.id}/canvas` })).statusCode, 404)
      assert.equal((await app.inject({ method: 'DELETE', url: `/api/workspaces/${workspace.id}` })).statusCode, 404)
      assert.equal(ctx.sessionRepo.get(session.id), null)
      for (const table of ['canvas_records', 'canvas_schema', 'agent_sessions', 'widgets']) {
        assert.equal((ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id=?`).get(workspace.id) as { n: number }).n, 0)
      }
      assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id=?').get(session.id) as { n: number }).n, 0)
      assert.equal(fs.readFileSync(path.join(directory, 'keep.txt'), 'utf8'), 'User files')
      assert.equal(ctx.widgets.dashboard().widgets.length, 0)
      assert.ok(events.some(event => event.type === 'workspace.deleted' && event.workspaceId === workspace.id))
      assert.ok(events.some(event => event.type === 'dashboard.changed'))
    })
  }

  it('rejects deletion during an agent run and allows it after stopping', async () => {
    const { app, ctx } = created
    const workspace = ctx.workspaces.list()[0]!
    ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ id: 'shape:agent', typeName: 'shape', type: 'agent-box', props: { title: 'Agent' } }], removed: [] })
    const { session } = ctx.sessions.open({ workspaceId: workspace.id, boxId: 'shape:agent', title: 'Agent', color: 'blue' })
    ctx.sessions.send(session.id, 'Wait')
    const blocked = await app.inject({ method: 'DELETE', url: `/api/workspaces/${workspace.id}` })
    assert.equal(blocked.statusCode, 409, blocked.body)
    assert.match(blocked.json().error, /Stop.*running agents.*deleting/)
    assert.ok(ctx.workspaces.require(workspace.id))
    await ctx.sessions.stop(session.id)
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/workspaces/${workspace.id}` })).statusCode, 204)
    assert.deepEqual(ctx.workspaces.list(), [])
  })
})
