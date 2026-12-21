import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ProjectEnvResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'

describe('project .env editor', () => {
  let home: string
  let project: string
  let created: Awaited<ReturnType<typeof createApp>>
  let workspaceId: string
  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-env-')))
    project = path.join(home, 'project')
    fs.mkdirSync(project)
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    workspaceId = created.ctx.workspaces.create('Project', undefined, project).id
  })
  afterEach(async () => {
    await created.app.close()
    fs.rmSync(home, { recursive: true, force: true })
  })

  const url = () => `/api/workspaces/${workspaceId}/env`
  const save = (content: string) => created.app.inject({ method: 'PUT', url: url(), payload: { content } })

  it('creates only on explicit save, preserves raw contents, and makes saved files private', async () => {
    const initial = await created.app.inject({ url: url() })
    assert.equal(initial.statusCode, 200)
    assert.equal(initial.headers['cache-control'], 'no-store')
    assert.deepEqual(initial.json<ProjectEnvResponse>(), { content: '', path: path.join(project, '.env'), exists: false })
    assert.equal(fs.existsSync(path.join(project, '.env')), false)
    const content = '# Connection\nAPI_TOKEN="secret with spaces"\nAPI_URL=https://example.com?a=1\n'
    const saved = await save(content)
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.headers['cache-control'], 'no-store')
    assert.equal(saved.json<ProjectEnvResponse>().exists, true)
    assert.equal(fs.readFileSync(path.join(project, '.env'), 'utf8'), content)
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(project, '.env')).mode & 0o777, 0o600)
    assert.equal((await created.app.inject({ url: url() })).json<ProjectEnvResponse>().content, content)
    assert.deepEqual(fs.readdirSync(project), ['.env'])
    assert.equal((await save('')).statusCode, 200)
    assert.equal(fs.readFileSync(path.join(project, '.env'), 'utf8'), '')
  })

  it('reads external edits and keeps different projects and managed workspaces isolated', async () => {
    fs.writeFileSync(path.join(project, '.env'), 'SOURCE=existing\n')
    assert.equal((await created.app.inject({ url: url() })).json<ProjectEnvResponse>().content, 'SOURCE=existing\n')
    fs.writeFileSync(path.join(project, '.env'), 'SOURCE=external-edit\n')
    assert.equal((await created.app.inject({ url: url() })).json<ProjectEnvResponse>().content, 'SOURCE=external-edit\n')
    const managed = created.ctx.workspaces.create('Managed')
    const managedDir = created.ctx.workspaces.dirFor(managed)
    assert.equal((await created.app.inject({ method: 'PUT', url: `/api/workspaces/${managed.id}/env`, payload: { content: 'SOURCE=managed\n' } })).statusCode, 200)
    assert.equal(fs.readFileSync(path.join(managedDir, '.env'), 'utf8'), 'SOURCE=managed\n')
    assert.equal(fs.readFileSync(path.join(project, '.env'), 'utf8'), 'SOURCE=external-edit\n')
    const next = path.join(home, 'other-project')
    fs.mkdirSync(next)
    created.ctx.workspaces.update(workspaceId, { projectDir: next })
    assert.equal((await save('SOURCE=other\n')).statusCode, 200)
    assert.equal(fs.readFileSync(path.join(next, '.env'), 'utf8'), 'SOURCE=other\n')
    assert.equal(fs.readFileSync(path.join(project, '.env'), 'utf8'), 'SOURCE=external-edit\n')
  })

  it('keeps values out of inherited context, canvas, and websocket events', async () => {
    const events: unknown[] = []
    const unsubscribe = created.ctx.bus.subscribe(event => events.push(event))
    const content = 'PRIVATE_VALUE=env-only-secret'
    assert.equal((await save(content)).statusCode, 200)
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Agent' } }], removed: [] })
    const context = created.ctx.workspaces.resolveBoxEffectiveContext(workspaceId, 'shape:agent', created.ctx.canvas)
    const snapshot = created.ctx.canvas.getSnapshot(workspaceId)
    assert.doesNotMatch(JSON.stringify({ context, snapshot, events }), /env-only-secret/)
    unsubscribe()
  })

  it('rejects links and non-files without reading or overwriting their targets', async () => {
    const outside = path.join(home, 'outside.env')
    fs.writeFileSync(outside, 'OUTSIDE=untouched')
    fs.symlinkSync(outside, path.join(project, '.env'))
    assert.equal((await created.app.inject({ url: url() })).statusCode, 400)
    assert.equal((await save('OUTSIDE=changed')).statusCode, 400)
    assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE=untouched')
    fs.unlinkSync(path.join(project, '.env'))
    fs.mkdirSync(path.join(project, '.env'))
    assert.equal((await created.app.inject({ url: url() })).statusCode, 400)
    assert.equal((await save('KEY=value')).statusCode, 400)
    assert.equal(fs.statSync(path.join(project, '.env')).isDirectory(), true)
    assert.deepEqual(fs.readdirSync(project), ['.env'])
  })

  it('rejects invalid requests, oversized files and missing workspaces', async () => {
    assert.equal((await created.app.inject({ method: 'PUT', url: url(), payload: { content: 42 } })).statusCode, 400)
    assert.equal((await save('x'.repeat(1_000_001))).statusCode, 400)
    assert.equal((await save('é'.repeat(500_001))).statusCode, 400)
    assert.equal(fs.existsSync(path.join(project, '.env')), false)
    fs.writeFileSync(path.join(project, '.env'), 'x'.repeat(1_000_001))
    assert.equal((await created.app.inject({ url: url() })).statusCode, 400)
    assert.equal((await save('KEY=value')).statusCode, 400)
    assert.equal((await created.app.inject({ url: '/api/workspaces/missing/env' })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'PUT', url: '/api/workspaces/missing/env', payload: { content: '' } })).statusCode, 404)
  })
})
