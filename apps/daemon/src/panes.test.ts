import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { paneContextSlug, panesOverlap, placePane, PANE_GAP, type CanvasRecord, type EffectiveContext, type SubcontextResponse, type WorkspaceResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'

describe('pane placement', () => {
  it('keeps clear positions and snaps overlapping or resized panes beside all peers', () => {
    const peers = [{ x: 0, y: 0, w: 400, h: 300 }, { x: 416, y: 0, w: 400, h: 300 }, { x: 0, y: 316, w: 400, h: 300 }]
    const clear = { x: 900, y: 50, w: 300, h: 250 }
    assert.deepEqual(placePane(clear, peers), clear)
    for (const proposed of [{ x: 20, y: 20, w: 400, h: 300 }, { x: 350, y: 150, w: 700, h: 600 }, { x: -50, y: -50, w: 2000, h: 2000 }]) {
      const placed = placePane(proposed, peers)
      assert.equal(placed.w, proposed.w)
      assert.equal(placed.h, proposed.h)
      assert.ok(peers.every(peer => !panesOverlap(placed, peer, PANE_GAP)))
    }
  })

  it('gives each pane a safe stable file identity, even with similar IDs and names', () => {
    assert.notEqual(paneContextSlug('shape:a_B'), paneContextSlug('shape:ab'))
    assert.equal(paneContextSlug('shape:renamed', 'original-scope'), 'original-scope')
    assert.match(paneContextSlug('shape:../escape'), /^[a-z0-9-]{1,64}$/)
  })
})

describe('pane Markdown and live agent context', () => {
  let home: string
  let created: Awaited<ReturnType<typeof createApp>>
  let workspaceId: string
  const received: EffectiveContext[] = []
  const schema = { schemaVersion: 2, sequences: {} }
  const pane = (id: string, name = 'Research'): CanvasRecord => ({ id, typeName: 'shape', type: 'frame', parentId: 'page:main', x: 0, y: 0, props: { name, w: 500, h: 400 } })
  const box = (parentId: string): CanvasRecord => ({ id: 'shape:context-agent', typeName: 'shape', type: 'agent-box', parentId })
  const persist = async (put: CanvasRecord[]) => {
    const res = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/canvas/changes`, payload: { schema, put, removed: [] } })
    assert.equal(res.statusCode, 200)
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-panes-'))
    created = await createApp(loadConfig({ CANVYARD_HOME: home }), {
      runtimeFactory: { create: (_ctx, sink) => ({ provider: null, send: (_text, context) => { received.push(context); sink.status('idle') }, stop: async () => ({ resumeId: null }) }) },
    })
    workspaceId = (await created.app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Scopes' } })).json<WorkspaceResponse>().workspace.id
    await created.app.inject({ method: 'PUT', url: `/api/workspaces/${workspaceId}/context`, payload: { content: '# Workspace\nUse TypeScript.\n' } })
  })
  after(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('creates distinct files for same-name panes and preserves rules across a rename', async () => {
    await persist([pane('shape:research-a'), pane('shape:research-b')])
    const a = paneContextSlug('shape:research-a')
    const b = paneContextSlug('shape:research-b')
    const file = path.join(home, 'workspaces', 'scopes', 'subcontexts', `${a}.md`)
    assert.ok(fs.existsSync(file))
    assert.ok(fs.existsSync(path.join(path.dirname(file), `${b}.md`)))
    await created.app.inject({ method: 'PUT', url: `/api/workspaces/${workspaceId}/subcontexts/${a}`, payload: { content: '# Research\n## Skills\n- Review sources\n## Rules\n- Cite every claim.\n' } })
    await persist([pane('shape:research-a', 'Evidence')])
    const read = (await created.app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/subcontexts/${a}` })).json<SubcontextResponse>()
    assert.equal(read.subcontext.path, file)
    assert.match(read.subcontext.content, /Cite every claim/)
  })

  it('supplies updated scope on every message, including group attachment and leaving a pane', async () => {
    await persist([{ id: 'shape:group', typeName: 'shape', type: 'group', parentId: 'shape:research-a' }, box('shape:group')])
    const { session } = created.ctx.sessions.open({ workspaceId, boxId: 'shape:context-agent', title: 'Scoped agent', color: 'violet' })
    created.ctx.sessions.send(session.id, 'first')
    assert.equal(received[0]?.frameName, 'Evidence')
    assert.match(received[0]?.combinedMarkdown ?? '', /Use TypeScript[\s\S]*Cite every claim/)
    const file = received[0]!.subcontextPath!
    fs.writeFileSync(file, '# Updated\nUse primary sources only.\n')
    created.ctx.sessions.send(session.id, 'second')
    assert.match(received[1]?.combinedMarkdown ?? '', /Use primary sources only/)
    await persist([box('shape:research-b')])
    created.ctx.sessions.send(session.id, 'third')
    assert.equal(received[2]?.subcontextSlug, paneContextSlug('shape:research-b'))
    assert.doesNotMatch(received[2]?.combinedMarkdown ?? '', /primary sources/)
    await persist([box('page:main')])
    created.ctx.sessions.send(session.id, 'fourth')
    assert.equal(received[3]?.frameId, null)
    assert.equal(received[3]?.combinedMarkdown, '# Workspace\nUse TypeScript.\n')
  })

  it('reports the same combined context through the inspector API', async () => {
    await persist([box('shape:research-a')])
    const res = await created.app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/boxes/shape%3Acontext-agent/context` })
    assert.equal(res.statusCode, 200)
    assert.match(res.json<EffectiveContext>().combinedMarkdown, /Use TypeScript[\s\S]*Use primary sources only/)
    const missing = await created.app.inject({ method: 'GET', url: `/api/workspaces/${workspaceId}/boxes/missing/context` })
    assert.equal(missing.statusCode, 404)
  })

  it('keeps agent names and requirements specific to each box and supplies live edits to its runtime', async () => {
    const requirements = '- Return an accessibility checklist.\n- Include keyboard navigation checks.'
    const configured = {
      ...box('shape:research-a'),
      props: { title: 'Accessibility reviewer', requirements },
    }
    await persist([
      configured,
      { ...box('shape:research-a'), id: 'shape:sibling', props: { title: 'Sibling', requirements: 'Write database migrations.' } },
    ])
    const resolved = created.ctx.workspaces.resolveBoxEffectiveContext(workspaceId, configured.id, created.ctx.canvas)
    assert.equal(resolved.agentName, 'Accessibility reviewer')
    assert.equal(resolved.agentRequirements, requirements)
    assert.match(resolved.combinedMarkdown, /Use TypeScript[\s\S]*Use primary sources only[\s\S]*Agent: Accessibility reviewer[\s\S]*keyboard navigation/)
    assert.doesNotMatch(resolved.combinedMarkdown, /database migrations/)

    const { session } = created.ctx.sessions.open({ workspaceId, boxId: configured.id, title: 'Accessibility reviewer', color: 'violet' })
    const updated = { ...configured, props: { title: 'UI reviewer', requirements: 'Report blockers before suggestions.' } }
    await persist([updated])
    created.ctx.sessions.send(session.id, 'review')
    assert.equal(received.at(-1)?.agentName, 'UI reviewer')
    assert.match(received.at(-1)?.combinedMarkdown ?? '', /Report blockers before suggestions/)
    assert.doesNotMatch(received.at(-1)?.combinedMarkdown ?? '', /keyboard navigation/)

    await persist([{ ...updated, parentId: 'page:main' }])
    const outside = created.ctx.workspaces.resolveBoxEffectiveContext(workspaceId, configured.id, created.ctx.canvas)
    assert.equal(outside.frameId, null)
    assert.match(outside.combinedMarkdown, /Use TypeScript[\s\S]*Report blockers before suggestions/)
    assert.doesNotMatch(outside.combinedMarkdown, /primary sources/)
    await created.ctx.sessions.settle(session.id)
    assert.equal(created.ctx.sessions.history(session.id).session.title, 'UI reviewer')
  })
})
