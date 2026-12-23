import assert from 'node:assert/strict'
import { it, type TestContext } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import type { UpdateStatus } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { EchoRuntimeFactory } from './runtime/EchoRuntime'
import type { AgentRuntimeFactory, RuntimeSink } from './runtime/AgentRuntime'
import { githubFixture } from './updates/testSupport'
import { loadJob, saveJob, atomicJSON } from './updates/storage'
import { MaintenanceGate } from './updates/maintenance'
import { UpdateService } from './updates/UpdateService'

const headers = {'x-canvyard-update': '1', 'content-type': 'application/json', host: 'localhost:4317'}
const origin = 'https://private-node.example.ts.net:8443'
async function fixture(t: TestContext, managed = true, runtimeFactory: AgentRuntimeFactory = new EchoRuntimeFactory(60_000)) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-update-api-'))
  let launches = 0, fetches = 0
  const fetcher = githubFixture()
  const {app, ctx} = await createApp(loadConfig({CANVYARD_HOME: data}), {runtimeFactory, allowedOrigin: origin,
    updates: {managed: managed ? {schemaVersion: 1, installRoot: '/opt/example-canvyard', service: 'canvyard.service', origin: 'http://127.0.0.1:4317', node: '/usr/bin/node', pnpm: '/usr/bin/pnpm', repository: 'canvyard/Canvyard'} : false,
      fetcher: async (url, init) => {fetches++; return fetcher(url)}, launch: async () => {launches++}}})
  t.after(async () => {await app.close(); fs.rmSync(data, {recursive: true, force: true})})
  const check = () => app.inject({method: 'POST', url: '/api/updates/check', headers, payload: {}})
  const create = (requestId = randomUUID(), version = '0.2.0') => app.inject({method: 'POST', url: '/api/updates', headers, payload: {version, requestId}})
  return {app, ctx, data, check, create, launches: () => launches, fetches: () => fetches}
}
it('provides cached discovery and read-only version information without enabling installation in a development checkout', async t => {
  const f = await fixture(t, false)
  assert.equal((await f.check()).statusCode, 200)
  const status = (await f.app.inject('/api/updates')).json<UpdateStatus>()
  const manifest = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  assert.equal(status.installed, manifest.version); assert.equal(status.enabled, false); assert.equal(status.available?.version, '0.2.0')
  assert.equal((await f.create()).statusCode, 409)
  assert.equal(f.launches(), 0)
  const count = f.fetches()
  await Promise.all([f.app.inject('/api/updates'), f.app.inject('/api/updates'), f.app.inject('/api/updates')])
  assert.equal(f.fetches(), count)
  assert.equal((await f.check()).statusCode, 429)
})
it('pins accepted versions, deduplicates lost-response retries, excludes a second job and withholds worker secrets', async t => {
  const f = await fixture(t)
  await f.check()
  const requestId = randomUUID()
  const response = await f.create(requestId)
  assert.equal(response.statusCode, 202)
  const id = response.json().job.id as string
  assert.equal((await f.create(requestId)).json().job.id, id)
  assert.equal(f.launches(), 1)
  assert.equal((await f.create()).statusCode, 409)
  assert.equal((await f.create(requestId, '0.3.0')).statusCode, 409)
  const internal = loadJob(f.data)!
  const status = await f.app.inject('/api/updates')
  assert.equal(status.body.includes(internal.capability), false)
  assert.equal(status.body.includes(internal.config.installRoot), false)
  assert.equal(response.body.includes(internal.capability), false)
  assert.equal(fs.statSync(path.join(f.data, 'updates', id, 'job.json')).mode & 0o777, 0o600)
  const invalid = await f.app.inject({method: 'POST', url: '/api/updates', headers, payload: {version: '0.2.0', requestId: randomUUID(), command: 'arbitrary'}})
  assert.equal(invalid.statusCode, 400)
})
it('rejects browser mutations without UI headers, hostile hosts/origins and invalid worker capabilities', async t => {
  const f = await fixture(t); await f.check()
  for (const extra of [{host: 'evil.example'}, {'sec-fetch-site': 'cross-site'}, {origin: 'https://evil.example'}, {'x-canvyard-update': ''}]) {
    assert.equal((await f.app.inject({method: 'POST', url: '/api/updates', headers: {...headers, ...extra}, payload: {version: '0.2.0', requestId: randomUUID()}})).statusCode, 403)
  }
  const allowed = await f.app.inject({method: 'POST', url: '/api/updates', headers: {...headers, origin, host: 'private-node.example.ts.net:8443'}, payload: {version: '0.2.0', requestId: randomUUID()}})
  assert.equal(allowed.statusCode, 202)
  const job = loadJob(f.data)!, url = `/api/updates/${job.id}/control`
  job.phase = 'prepared'; saveJob(f.data, job)
  assert.equal((await f.app.inject({method: 'POST', url, payload: {action: 'enter'}})).statusCode, 403)
  assert.equal((await f.app.inject({method: 'POST', url, headers: {'x-canvyard-worker': job.capability, origin}, payload: {action: 'enter'}})).statusCode, 403)
})
it('atomically rejects in-flight work, blocks existing WebSocket commands and preserves the gate across restart', async t => {
  const f = await fixture(t); await f.check(); await f.create()
  const job = loadJob(f.data)!; job.phase = 'prepared'; saveJob(f.data, job)
  const control = (action: string) => f.app.inject({method: 'POST', url: `/api/updates/${job.id}/control`, headers: {'x-canvyard-worker': job.capability}, payload: {action}})
  const socket = await f.app.injectWS('/ws')
  try {
  f.ctx.maintenance.admit('previous-request')
  assert.equal((await control('enter')).statusCode, 409)
  assert.equal(f.ctx.maintenance.active, false)
  f.ctx.maintenance.release('previous-request')
  assert.equal((await control('enter')).statusCode, 200)
  assert.equal((await f.app.inject({method: 'POST', url: '/api/workspaces', payload: {name: 'Blocked'}})).statusCode, 503)
  assert.equal((await f.app.inject('/api/workspaces')).statusCode, 503)
  const response = new Promise<string>(resolve => socket.on('message', data => {if (JSON.parse(data.toString()).type === 'error') resolve(data.toString())}))
  socket.send(JSON.stringify({type: 'sessions.sync', workspaceId: f.ctx.workspaces.list()[0]!.id}))
  assert.match(await response, /maintenance|restarting/)
  assert.equal((await f.app.inject('/api/health')).statusCode, 200)
  assert.equal((await f.app.inject('/api/updates')).json<UpdateStatus>().maintenance, true)
  assert.equal(new MaintenanceGate(f.data).active, true)
  assert.equal((await control('commit')).statusCode, 409)
  job.phase = 'rolled-back'; saveJob(f.data, job)
  assert.equal((await control('resume')).statusCode, 200)
  assert.equal((await f.app.inject('/api/workspaces')).statusCode, 200)
  } finally {socket.terminate()}
})
it('refuses activation for working conversations even if the conversation is no longer selected', async t => {
  const f = await fixture(t); await f.check(); await f.create()
  const workspaceId = f.ctx.workspaces.list()[0]!.id
  f.ctx.canvas.applyChanges(workspaceId, {schema: {}, put: [{id: 'shape:agent', typeName: 'shape', type: 'agent-box', x: 0, y: 0, props: {title: 'Example agent', color: 'violet'}}], removed: []})
  const session = f.ctx.sessions.open({workspaceId, boxId: 'shape:agent', title: 'Example agent', color: 'violet'}).session
  f.ctx.sessions.send(session.id, 'Synthetic work')
  f.ctx.db.prepare('UPDATE agent_sessions SET selected=0 WHERE id=?').run(session.id)
  const job = loadJob(f.data)!; job.phase = 'prepared'; saveJob(f.data, job)
  const blocked = await f.app.inject({method: 'POST', url: `/api/updates/${job.id}/control`, headers: {'x-canvyard-worker': job.capability}, payload: {action: 'enter'}})
  assert.equal(blocked.statusCode, 409)
  assert.match(blocked.body, /working|agent/)
  assert.equal(f.ctx.maintenance.active, false)
  f.ctx.db.prepare('UPDATE agent_sessions SET selected=1 WHERE id=?').run(session.id)
  await f.ctx.sessions.stop(session.id)
})
it('shares concurrent release checks and retains last successful metadata when offline', async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-update-cache-'))
  t.after(() => fs.rmSync(data, {recursive: true, force: true}))
  const gate = new MaintenanceGate(data), fetcher = githubFixture()
  let calls = 0, release: (() => void) | null = null
  const barrier = new Promise<void>(resolve => {release = resolve})
  const service = new UpdateService(data, gate, () => null, () => {}, {managed: false, fetcher: async url => {calls++; await barrier; return fetcher(url)}})
  const first = service.check(), second = service.check()
  assert.equal(first, second)
  ;(release as unknown as () => void)()
  await first
  assert.equal(calls, 3)
  const cachedAt = service.status().checkedAt
  const offline = new UpdateService(data, gate, () => null, () => {}, {managed: false, fetcher: async () => {throw new Error('offline')}})
  await offline.check(true)
  assert.equal(offline.status().checkedAt, cachedAt)
  assert.equal(offline.status().available?.version, '0.2.0')
  assert.match(offline.status().checkError!, /Unable/)
})
it('blocks maintenance for unanswered permission prompts even when the runtime currently reports idle', async t => {
  let sink: RuntimeSink | null = null
  const runtimeFactory: AgentRuntimeFactory = {create: (_context, callbacks) => {
    sink = callbacks
    return {provider: null, nativePersistent: true, nativeConnected: true, send: () => callbacks.status('idle'), stop: async () => ({resumeId: null})}
  }}
  const f = await fixture(t, true, runtimeFactory); await f.check(); await f.create()
  const workspaceId = f.ctx.workspaces.list()[0]!.id
  f.ctx.canvas.applyChanges(workspaceId, {schema: {}, put: [{id: 'shape:prompt-agent', typeName: 'shape', type: 'agent-box', x: 0, y: 0, props: {title: 'Example agent', color: 'violet'}}], removed: []})
  const session = f.ctx.sessions.open({workspaceId, boxId: 'shape:prompt-agent', title: 'Example agent', color: 'violet'}).session
  f.ctx.sessions.send(session.id, 'Synthetic request')
  ;(sink as unknown as RuntimeSink).prompt!({key: 'synthetic-permission', provider: 'codex', kind: 'permission', title: 'Approve a synthetic action', details: '', questions: [], canApprove: true, approveLabel: 'Approve once', group: 'fixture', respond: () => {}})
  assert.equal(f.ctx.sessions.listPrompts(workspaceId, 'shape:prompt-agent').prompts.length, 1)
  const job = loadJob(f.data)!; job.phase = 'prepared'; saveJob(f.data, job)
  const blocked = await f.app.inject({method: 'POST', url: `/api/updates/${job.id}/control`, headers: {'x-canvyard-worker': job.capability}, payload: {action: 'enter'}})
  assert.equal(blocked.statusCode, 409)
  assert.equal(f.ctx.maintenance.active, false)
})
