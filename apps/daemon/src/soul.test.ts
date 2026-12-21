import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CanvasRecord, CanvasSnapshotResponse, ContextResponse, EffectiveContext } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'

describe('per-agent SOUL.md', () => {
  let home: string
  let created: Awaited<ReturnType<typeof createApp>>
  let workspaceId: string
  const received: EffectiveContext[] = []
  const box = (id: string, requirements = ''): CanvasRecord => ({
    id, typeName: 'shape', type: 'agent-box', parentId: 'page:main',
    props: { title: 'Reviewer', provider: 'codex', requirements },
  })
  const soulUrl = (id: string) => `/api/workspaces/${workspaceId}/boxes/${encodeURIComponent(id)}/soul`
  const persist = async (put: CanvasRecord[]) => {
    const response = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/canvas/changes`, payload: { schema: {}, put, removed: [] } })
    assert.equal(response.statusCode, 200, response.body)
  }
  const read = async (id: string) => {
    const response = await created.app.inject({ url: soulUrl(id) })
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ContextResponse>()
  }
  const save = async (id: string, content: string) => {
    const response = await created.app.inject({ method: 'PUT', url: soulUrl(id), payload: { content } })
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ContextResponse>()
  }
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-soul-'))
    received.length = 0
    created = await createApp(loadConfig({ CANVYARD_HOME: home }), {
      runtimeFactory: { create: (_ctx, sink) => ({ provider: 'codex', send: (_text, context) => { received.push(context); sink.status('idle') }, stop: async () => ({ resumeId: null }) }) },
    })
    workspaceId = created.ctx.workspaces.list()[0]!.id
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('migrates existing text exactly once and keeps agents with identical names isolated', async () => {
    const legacy = '  # Identity\n\nKeep this exact text.\n'
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [box('shape:a_B', legacy), box('shape:ab', 'Another agent.')], removed: [] })
    const a = await read('shape:a_B'), b = await read('shape:ab')
    assert.equal(a.content, legacy)
    assert.equal(fs.readFileSync(a.path, 'utf8'), legacy)
    assert.equal(path.basename(a.path), 'SOUL.md')
    assert.notEqual(a.path, b.path)
    fs.writeFileSync(a.path, '# Identity\nChanged outside the app.')
    assert.equal((await read('shape:a_B')).content, '# Identity\nChanged outside the app.')
    assert.equal((await read('shape:ab')).content, 'Another agent.')
  })

  it('saves agent instructions, exposes the path, and injects only its current file on the next turn', async () => {
    await persist([box('shape:a', 'Old identity.'), box('shape:b', 'Sibling identity.')])
    const saved = await save('shape:a', '# Identity\nBe concise and cite evidence.')
    const { session } = created.ctx.sessions.open({ workspaceId, boxId: 'shape:a', title: 'Reviewer', color: 'violet' })
    created.ctx.sessions.send(session.id, 'Review this.')
    assert.equal(received.at(-1)?.agentSoulPath, saved.path)
    assert.match(received.at(-1)?.combinedMarkdown ?? '', /### SOUL\.md[\s\S]*Be concise and cite evidence/)
    assert.doesNotMatch(received.at(-1)?.combinedMarkdown ?? '', /Old identity|Sibling identity/)
    fs.writeFileSync(saved.path, '# Principles\nAsk when unsure.')
    created.ctx.sessions.send(session.id, 'Review again.')
    assert.match(received.at(-1)?.combinedMarkdown ?? '', /Ask when unsure/)
    const change = created.ctx.contextInspection.inspect(workspaceId, 'shape:a').captures[0]!
    assert.equal(created.ctx.contextInspection.get(workspaceId, 'shape:a', change.id).context.agentRequirements, '# Principles\nAsk when unsure.')
    assert.equal((await read('shape:b')).content, 'Sibling identity.')
  })

  it('keeps disk edits through moves and renames, and refreshes the card preview on reload', async () => {
    const initial = box('shape:a', 'Cached preview.')
    await persist([initial])
    const soul = await read(initial.id)
    fs.writeFileSync(soul.path, 'Live file instructions.')
    await persist([{ ...initial, x: 150, props: { ...initial['props'] as object, title: 'Renamed' } }])
    assert.equal((await read(initial.id)).path, soul.path)
    assert.equal((await read(initial.id)).content, 'Live file instructions.')
    const snapshot = (await created.app.inject({ url: `/api/workspaces/${workspaceId}/canvas` })).json<CanvasSnapshotResponse>()
    assert.equal((snapshot.records[0]?.['props'] as Record<string, unknown>)['requirements'], 'Live file instructions.')
    const current = created.ctx.workspaces.resolveBoxEffectiveContext(workspaceId, initial.id, created.ctx.canvas)
    assert.equal(current.agentName, 'Renamed')
    assert.equal(current.agentRequirements, 'Live file instructions.')
  })

  it('keeps canvas edits and undo in sync, and preserves a cleared file across a daemon restart', async () => {
    await persist([box('shape:a', 'Original principles.')])
    await persist([box('shape:a', 'Updated principles.')])
    assert.equal((await read('shape:a')).content, 'Updated principles.')
    await persist([box('shape:a', 'Original principles.')])
    assert.equal((await read('shape:a')).content, 'Original principles.')
    await save('shape:a', '')
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    assert.equal((await read('shape:a')).content, '')
    assert.doesNotMatch(created.ctx.workspaces.resolveBoxEffectiveContext(workspaceId, 'shape:a', created.ctx.canvas).combinedMarkdown, /Original principles/)
  })

  it('validates writes and keeps unusual agent IDs inside workspace storage', async () => {
    const id = 'shape:../../outside'
    await persist([box(id), { id: 'shape:note', typeName: 'shape', type: 'note' }])
    const soul = await save(id, 'Stay inside this agent.')
    assert.ok(soul.path.startsWith(path.join(home, 'workspaces', 'my-first-canvas', 'agents') + path.sep))
    assert.equal((await created.app.inject({ url: soulUrl('missing') })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PUT', url: soulUrl('shape:note'), payload: { content: 'Invalid owner.' } })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PUT', url: soulUrl(id), payload: { content: 42 } })).statusCode, 400)
    assert.equal((await read(id)).content, 'Stay inside this agent.')
  })
})
