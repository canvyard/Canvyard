import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type {
  CanvasSnapshotResponse,
  ListSessionsResponse,
  ListWorkspacesResponse,
  ServerMsg,
  SessionHistoryResponse,
  SettleResponse,
  WorkspaceResponse,
} from '@canvyard/shared'
import { loadConfig } from './config'
import type { AppContext } from './context'
import { EchoRuntimeFactory } from './runtime/EchoRuntime'
import { createApp } from './server'
import { slugify } from './fs/workspaceFs'

const schema = { schemaVersion: 2, sequences: {} }
const shape = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  typeName: 'shape',
  type: 'agent-box',
  x: 0,
  y: 0,
  props: { w: 320, h: 200, title: 'Researcher', color: 'violet', status: 'idle' },
  ...extra,
})

describe('daemon', () => {
  let home: string
  let app: FastifyInstance
  let ctx: AppContext
  let workspaceId: string

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-test-'))
    const created = await createApp(loadConfig({ CANVYARD_HOME: home }), {
      runtimeFactory: new EchoRuntimeFactory(5),
    })
    app = created.app
    ctx = created.ctx
  })

  after(async () => {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('creates the default workspace on first run', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/workspaces' })
    const body = res.json<ListWorkspacesResponse>()
    assert.equal(body.workspaces.length, 1)
    assert.equal(body.workspaces[0]?.slug, 'my-first-canvas')
    assert.ok(fs.existsSync(path.join(home, 'app.db')))
  })

  it('creates workspaces with unique slugs and a CONTEXT.md', async () => {
    const a = (await app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Demo Project' } })).json<WorkspaceResponse>()
    const b = (await app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Demo  project!' } })).json<WorkspaceResponse>()
    assert.equal(a.workspace.slug, 'demo-project')
    assert.equal(b.workspace.slug, 'demo-project-2')
    const contextFile = path.join(home, 'workspaces', 'demo-project', 'CONTEXT.md')
    assert.match(fs.readFileSync(contextFile, 'utf8'), /^# Demo Project/)
    assert.ok(fs.existsSync(path.join(home, 'workspaces', 'demo-project', 'sessions')))
    workspaceId = a.workspace.id
  })

  it('reads and writes CONTEXT.md', async () => {
    await app.inject({ method: 'PUT', url: `/api/workspaces/${workspaceId}/context`, payload: { content: '# Hi\n' } })
    const res = await app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/context` })
    assert.equal(res.json<{ content: string }>().content, '# Hi\n')
  })

  it('updates background and validates input', async () => {
    const ok = await app.inject({
      method: 'PATCH',
      url: `/api/workspaces/${workspaceId}`,
      payload: { background: { pattern: 'lines', color: '#ffffff' } },
    })
    assert.equal(ok.json<WorkspaceResponse>().workspace.background.pattern, 'lines')
    const bad = await app.inject({
      method: 'PATCH',
      url: `/api/workspaces/${workspaceId}`,
      payload: { background: { pattern: 'stripes', color: '#fff' } },
    })
    assert.equal(bad.statusCode, 400)
  })

  it('round-trips canvas diffs and ignores non-document records', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/canvas/changes`,
      payload: {
        schema,
        put: [
          shape('shape:box1'),
          shape('shape:note1', { type: 'note' }),
          { id: 'binding:b1', typeName: 'binding', type: 'arrow', fromId: 'shape:arrow1', toId: 'shape:box1' },
          { id: 'camera:page', typeName: 'camera' },
        ],
        removed: [],
      },
    })
    assert.deepEqual(res.json(), { put: 3, removed: 0, ignored: 1 })

    await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/canvas/changes`,
      payload: { schema, put: [], removed: ['shape:note1'] },
    })
    const snap = (await app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/canvas` })).json<CanvasSnapshotResponse>()
    assert.deepEqual(snap.schema, schema)
    assert.deepEqual(snap.records.map((r) => r.id).sort(), ['binding:b1', 'shape:box1'])
  })

  it('opens a session, echoes messages and publishes events', async () => {
    const events: ServerMsg[] = []
    const unsubscribe = ctx.bus.subscribe((e) => events.push(e))

    const { session } = ctx.sessions.open({ workspaceId, boxId: 'shape:box1', title: 'Researcher', color: 'violet' })
    const again = ctx.sessions.open({ workspaceId, boxId: 'shape:box1', title: 'Researcher', color: 'violet' })
    assert.equal(again.session.id, session.id, 'opening a box resumes its selected conversation')

    ctx.sessions.send(session.id, 'hello')
    await new Promise((r) => setTimeout(r, 30))
    unsubscribe()

    const history = ctx.sessions.history(session.id)
    assert.deepEqual(history.messages.map((m) => [m.role, m.content]), [
      ['user', 'hello'],
      ['agent', 'Echo: hello'],
    ])
    assert.deepEqual(
      events.map((e) => (e.type === 'session.status' ? `status:${e.status}` : e.type)),
      ['session.execution', 'chat.message', 'session.activity', 'status:working', 'context.captured', 'chat.message', 'agent.task.completed', 'session.activity', 'status:idle'],
    )
  })

  it('settles a session atomically and removes the box + bindings', async () => {
    const { session } = ctx.sessions.open({ workspaceId, boxId: 'shape:box1', title: 'Researcher', color: 'violet' })
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/settle` })
    const body = res.json<SettleResponse>()
    assert.equal(body.session.lifecycle, 'settled')
    assert.deepEqual(body.removedRecordIds.sort(), ['binding:b1', 'shape:box1'])

    const snap = (await app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/canvas` })).json<CanvasSnapshotResponse>()
    assert.equal(snap.records.length, 0)

    const settled = (await app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/sessions?status=settled` })).json<ListSessionsResponse>()
    assert.equal(settled.sessions.length, 1)
    assert.equal(settled.sessions[0]?.messageCount, 2)

    const again = await app.inject({ method: 'POST', url: `/api/sessions/${session.id}/settle` })
    assert.equal(again.statusCode, 409)
  })

  it('permanently deletes a settled session and its messages', async () => {
    const [settled] = ctx.sessionRepo.listByWorkspace(workspaceId, 'settled')
    assert.ok(settled)
    const history = (await app.inject({ method: 'GET', url: `/api/sessions/${settled.id}/messages` })).json<SessionHistoryResponse>()
    assert.equal(history.messages.length, 2)

    const del = await app.inject({ method: 'DELETE', url: `/api/sessions/${settled.id}` })
    assert.equal(del.statusCode, 204)
    const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }
    assert.equal(count.n, 0)
  })

  it('rejects non-local origins', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/workspaces', headers: { origin: 'https://evil.example' } })
    assert.equal(res.statusCode, 403)
    const ok = await app.inject({ method: 'GET', url: '/api/workspaces', headers: { origin: 'http://localhost:5173' } })
    assert.equal(ok.statusCode, 200)
  })

  it('settles an untouched box directly via /boxes/:boxId/settle', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/canvas/changes`,
      payload: {
        schema,
        put: [shape('shape:untouched')],
        removed: [],
      },
    })
    const res = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/boxes/shape:untouched/settle`,
      payload: { title: 'Quick Box', color: 'blue' },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json<SettleResponse>()
    assert.equal(body.session.lifecycle, 'settled')
    assert.equal(body.session.title, 'Researcher')
    assert.deepEqual(body.removedRecordIds, ['shape:untouched'])
    await app.inject({ method: 'DELETE', url: `/api/sessions/${body.session.id}` })
  })

  it('scopes gateway failures to the originating agent or session', { timeout: 5000 }, async t => {
    const missingWorkspace = 'missing-chat-workspace'
    const errors: Extract<ServerMsg, { type: 'error' }>[] = []
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const ws = await app.injectWS('/ws', { headers: { origin: 'http://localhost:5173' } }, {
      onInit: client => {
        client.on('message', raw => {
          const event = JSON.parse(raw.toString()) as ServerMsg
          if (event.type === 'hello') {
            client.send(JSON.stringify({ type: 'session.open', workspaceId: missingWorkspace, boxId: 'shape:missing-chat-window', title: 'Missing agent', color: 'violet' }))
            client.send(JSON.stringify({ type: 'chat.send', sessionId: 'missing-chat-session', text: 'Message' }))
          } else if (event.type === 'error') {
            errors.push(event)
            if (errors.length === 2) finish()
          }
        })
      },
    })
    t.after(() => ws.terminate())
    try {
      await done
      assert.ok(errors.some(error => error.workspaceId === missingWorkspace && error.boxId === 'shape:missing-chat-window' && !error.sessionId))
      assert.ok(errors.some(error => error.sessionId === 'missing-chat-session' && !error.boxId))
    } finally { ws.terminate() }
  })

  it('streams chat and status over the /ws WebSocket gateway', async () => {
    ctx.canvas.applyChanges(workspaceId, { schema, put: [shape('shape:wsbox')], removed: [] })
    const received: ServerMsg[] = []
    let doneResolve: (() => void) | null = null
    const done = new Promise<void>((resolve) => {
      doneResolve = resolve
    })

    const ws = await app.injectWS(
      '/ws',
      { headers: { origin: 'http://localhost:5173' } },
      {
        onInit: (client) => {
          client.on('message', (raw) => {
            const msg = JSON.parse(raw.toString()) as ServerMsg
            received.push(msg)
            if (msg.type === 'hello') {
              client.send(
                JSON.stringify({
                  type: 'session.open',
                  workspaceId,
                  boxId: 'shape:wsbox',
                  title: 'WS Box',
                  color: 'green',
                }),
              )
            } else if (msg.type === 'session.opened') {
              client.send(
                JSON.stringify({
                  type: 'chat.send',
                  sessionId: msg.session.id,
                  text: 'ping over ws',
                }),
              )
            } else if (msg.type === 'session.status' && msg.status === 'idle') {
              doneResolve?.()
            }
          })
        },
      },
    )

    await done
    ws.terminate()

    assert.equal(received[0]?.type, 'hello')
    assert.equal(received[1]?.type, 'session.opened')
    assert.ok(
      received.some(
        (m) => m.type === 'chat.message' && m.message.role === 'agent' && m.message.content === 'Echo: ping over ws',
      ),
    )
  })

  it('slugify handles unicode and empty names', () => {
    assert.equal(slugify('Café Ünïcode  Board'), 'cafe-unicode-board')
    assert.equal(slugify('!!!'), 'workspace')
  })
})
