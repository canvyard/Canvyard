import { it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from './config'
import { createApp } from './server'
import { EchoRuntimeFactory } from './runtime/EchoRuntime'

const origin = 'https://private-node.example.ts.net:8443'

it('allows exactly the configured HTTPS origin for browser reads, writes and WebSockets', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-proxy-'))
  const { app } = await createApp(loadConfig({ CANVYARD_HOME: home }), {
    runtimeFactory: new EchoRuntimeFactory(), allowedOrigin: `${origin}/`,
  })
  t.after(async () => { await app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  assert.equal((await app.inject({ url: '/api/workspaces', headers: { origin } })).statusCode, 200)
  const created = await app.inject({ method: 'POST', url: '/api/workspaces', headers: { origin }, payload: { name: 'Proxy test' } })
  assert.equal(created.statusCode, 201)
  const ws = await app.injectWS('/ws', { headers: { origin } })
  assert.equal(ws.readyState, ws.OPEN)
  ws.terminate()
  for (const foreign of ['https://evil.example', 'https://other.example.ts.net:8443', 'https://private-node.example.ts.net', 'http://private-node.example.ts.net:8443', `${origin}.evil.example`, `${origin}/extra`, 'null']) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/workspaces', headers: { origin: foreign }, payload: { name: 'Blocked' } })).statusCode, 403, foreign)
    await assert.rejects(app.injectWS('/ws', { headers: { origin: foreign } }))
  }
  assert.equal((await app.inject({ url: '/api/workspaces', headers: { origin: 'http://localhost:5173' } })).statusCode, 200)
})

it('does not trust a forwarded host or an unconfigured tailnet origin', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-proxy-default-'))
  const { app } = await createApp(loadConfig({ CANVYARD_HOME: home }), { runtimeFactory: new EchoRuntimeFactory() })
  t.after(async () => { await app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  assert.equal((await app.inject({ url: '/api/workspaces', headers: { origin, host: 'private-node.example.ts.net:8443', 'x-forwarded-host': 'private-node.example.ts.net:8443' } })).statusCode, 403)
})

it('rejects invalid proxy origins before creating the data directory', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-proxy-invalid-'))
  try {
    for (const allowedOrigin of ['*', 'http://node.example', 'https://name:secret@node.example', 'https://node.example/path', 'https://node.example?query=1', 'https://node.example#fragment']) {
      await assert.rejects(createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'unused') }), { allowedOrigin }))
    }
    assert.equal(fs.existsSync(path.join(home, 'unused')), false)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})
