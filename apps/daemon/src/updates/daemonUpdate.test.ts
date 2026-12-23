import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { availableFixture } from './testSupport'
import { atomicJSON, loadJob, saveJob, type StoredJob } from './storage'
import { runUpdate, systemWorkerDependencies, type WorkerDependencies } from './worker'

it('updates real isolated daemon processes, checks HTTP/assets/WebSocket, and rolls back a migrated database', {timeout: 30_000}, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-process-update-')))
  const source = fileURLToPath(new URL('../../../../', import.meta.url))
  const install = path.join(root, 'install'), data = path.join(root, 'data')
  fs.mkdirSync(data)
  const releases = ['0.1.0', '0.2.0', '0.3.0'].map(version => {
    const release = path.join(install, 'releases', `v${version}`)
    fs.mkdirSync(path.join(release, 'apps/daemon'), {recursive: true})
    fs.cpSync(path.join(source, 'apps/daemon/src'), path.join(release, 'apps/daemon/src'), {recursive: true, filter: file => !file.endsWith('.test.ts')})
    fs.symlinkSync(path.join(source, 'apps/daemon/node_modules'), path.join(release, 'apps/daemon/node_modules'))
    fs.writeFileSync(path.join(release, 'package.json'), JSON.stringify({type: 'module', version, packageManager: 'pnpm@11.25.0'}))
    fs.mkdirSync(path.join(release, 'web/assets'), {recursive: true})
    fs.writeFileSync(path.join(release, 'web/index.html'), '<!doctype html><script src="/assets/startup.js"></script>')
    fs.writeFileSync(path.join(release, 'web/assets/startup.js'), 'window.syntheticStartup = true;')
    if (version !== '0.1.0') {
      const migrations = path.join(release, 'apps/daemon/src/db/migrations.ts')
      const sql = 'CREATE TABLE update_probe(value TEXT); INSERT INTO update_probe VALUES (\'keep-migration\');'
      const next = version === '0.3.0' ? "\n  `UPDATE update_probe SET value='must-rollback'; CREATE TABLE failed_update_probe(value TEXT);`," : ''
      fs.writeFileSync(migrations, fs.readFileSync(migrations, 'utf8').replace('\n]\n\nexport function', `\n  \`${sql}\`,${next}\n]\n\nexport function`))
    }
    fs.writeFileSync(path.join(release, 'bootstrap.mjs'), `
      import {createApp} from './apps/daemon/src/server.ts';
      import {loadConfig} from './apps/daemon/src/config.ts';
      const config = loadConfig();
      const {app} = await createApp(config, {webRoot:new URL('./web',import.meta.url).pathname, updates:{managed:false,fetcher:async()=>new Response(null,{status:404})}});
      let closing=false; process.on('SIGTERM',()=>{if(!closing){closing=true;app.close().then(()=>process.exit(0))}});
      const address=await app.listen({host:'127.0.0.1',port:Number(process.env.TEST_PORT)});
      console.log('READY '+address);
    `)
    return release
  })
  fs.symlinkSync(releases[0]!, path.join(install, 'current'))
  let child: ChildProcess | null = null, origin = '', port = '0'
  const stop = async () => {
    if (!child) return
    const current = child; child = null
    if (current.exitCode !== null) return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {current.kill('SIGKILL'); reject(new Error('Synthetic daemon did not stop.'))}, 7000)
      current.once('exit', () => {clearTimeout(timer); resolve()}); current.kill('SIGTERM')
    })
  }
  t.after(async () => {await stop(); fs.rmSync(root, {recursive: true, force: true})})
  const start = async () => {
    const current = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(install, 'current/bootstrap.mjs')], {stdio: ['ignore', 'pipe', 'pipe'], env: {PATH: process.env['PATH'], CANVYARD_HOME: data, CANVYARD_PORT: port === '0' ? '4317' : port, TEST_PORT: port}})
    child = current
    origin = await new Promise<string>((resolve, reject) => {
      let output = '', errors = ''
      const timer = setTimeout(() => reject(new Error(`Synthetic daemon startup timed out: ${errors.slice(0, 1000)}`)), 7000)
      current.stderr?.on('data', chunk => {errors += String(chunk).slice(0, 2000)})
      current.stdout?.on('data', chunk => {output += String(chunk); const match = output.match(/READY (http:\/\/127\.0\.0\.1:\d+)/); if (match) {clearTimeout(timer); resolve(match[1]!)}})
      current.once('exit', () => {clearTimeout(timer); reject(new Error(`Synthetic daemon exited: ${errors.slice(0, 1000)}`))})
    })
    port = new URL(origin).port
  }
  await start()
  const originalWorkspaces = await fetch(`${origin}/api/workspaces`).then(response => response.json())
  const run = async (version: string, previous: string, target: string, failHealth: boolean) => {
    const job: StoredJob = {id: randomUUID(), requestId: randomUUID(), version, phase: 'queued', updatedAt: 0, message: null, release: availableFixture(version), capability: randomUUID(), previous: '', target: '', backupReady: false, activationStarted: false, cancelRequested: false,
      config: {schemaVersion: 1, installRoot: install, service: 'canvyard.service', origin, node: process.execPath, pnpm: '/usr/bin/true', repository: 'canvyard/Canvyard'}}
    saveJob(data, job); atomicJSON(path.join(data, 'updates/active.json'), {id: job.id})
    const dependencies: WorkerDependencies = {...systemWorkerDependencies, validate: () => {}, prepare: async () => target,
      service: async action => {if (action === 'stop') await stop(); else await start()},
      health: async (current, actual) => {await systemWorkerDependencies.health(current, actual); if (failHealth && actual === version) throw new Error('Synthetic startup acceptance failure')},
    }
    await runUpdate(data, dependencies)
    assert.equal(loadJob(data)!.phase, failHealth ? 'rolled-back' : 'complete')
    assert.equal(fs.realpathSync(path.join(install, 'current')), failHealth ? previous : target)
    assert.deepEqual(await fetch(`${origin}/api/workspaces`).then(response => response.json()), originalWorkspaces)
    assert.equal((await fetch(`${origin}/`)).headers.get('cache-control'), 'no-store')
  }
  await run('0.2.0', releases[0]!, releases[1]!, false)
  const db = new Database(path.join(data, 'app.db'))
  assert.equal((db.prepare('SELECT value FROM update_probe').get() as {value: string}).value, 'keep-migration')
  const schema = db.pragma('user_version', {simple: true}); db.close()
  await run('0.3.0', releases[1]!, releases[2]!, true)
  const restored = new Database(path.join(data, 'app.db'))
  assert.equal(restored.pragma('user_version', {simple: true}), schema)
  assert.equal((restored.prepare('SELECT value FROM update_probe').get() as {value: string}).value, 'keep-migration')
  restored.close()
})
