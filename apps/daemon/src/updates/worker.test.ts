import assert from 'node:assert/strict'
import { it, type TestContext } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { availableFixture, archiveFixture, githubFixture } from './testSupport'
import { atomicJSON, loadJob, jobDirectory, saveJob, type StoredJob } from './storage'
import { backupDatabase, prepareRelease, runUpdate, SimulatedWorkerCrash, type WorkerDependencies } from './worker'

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-worker-')))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const install = path.join(root, 'install'), data = path.join(root, 'data'), previous = path.join(install, 'releases/v0.1.0'), target = path.join(install, 'releases/v0.2.0')
  fs.mkdirSync(previous, {recursive: true}); fs.mkdirSync(target); fs.mkdirSync(data)
  fs.writeFileSync(path.join(previous, 'package.json'), '{"version":"0.1.0"}')
  fs.writeFileSync(path.join(target, 'package.json'), '{"version":"0.2.0"}')
  fs.symlinkSync(previous, path.join(install, 'current'))
  const database = new Database(path.join(data, 'app.db'))
  database.pragma('journal_mode=WAL'); database.exec('CREATE TABLE entries(value TEXT); INSERT INTO entries VALUES (\'keep-me\')'); database.close()
  const job: StoredJob = {id: randomUUID(), requestId: randomUUID(), version: '0.2.0', phase: 'queued', message: null, updatedAt: 0, release: availableFixture(), capability: 'capability-fixture', previous: '', target: '', backupReady: false, activationStarted: false, cancelRequested: false,
    config: {schemaVersion: 1, installRoot: install, service: 'canvyard.service', origin: 'http://127.0.0.1:4317', node: process.execPath, pnpm: '/usr/bin/true', repository: 'canvyard/Canvyard'}}
  saveJob(data, job); atomicJSON(path.join(data, 'updates/active.json'), {id: job.id})
  const maintenance = path.join(data, 'updates/maintenance.json'), calls: string[] = []
  let busy = false, failNew = false, failStop = false, commitLost = false
  const dependencies: WorkerDependencies = {
    validate: () => {},
    prepare: async (_job, _data, phase) => {phase('downloading'); phase('verifying'); phase('installing'); phase('building'); return target},
    async service(action, currentJob) {
      assert.equal(currentJob.config.service, 'canvyard.service')
      calls.push(action)
      if (action === 'stop' && failStop) throw new Error('stop failed')
      if (action === 'start' && fs.realpathSync(path.join(install, 'current')) === target) {
        const db = new Database(path.join(data, 'app.db'))
        db.exec("CREATE TABLE IF NOT EXISTS migration(value TEXT); INSERT INTO migration VALUES('new-schema'); UPDATE entries SET value='changed-by-new-version'")
        db.close()
      }
    },
    async health(_job, version) {calls.push(`health:${version}`); if (version === '0.2.0' && failNew) throw new Error('startup failed'); assert.ok(fs.existsSync(maintenance))},
    async control(_job, action) {
      calls.push(action)
      if (action === 'enter') {if (busy) return false; atomicJSON(maintenance, {jobId: job.id})}
      else {fs.rmSync(maintenance, {force: true}); if (action === 'commit' && commitLost) throw new Error('response lost')}
      return true
    },
    backup: backupDatabase,
  }
  const state = () => loadJob(data)!
  const values = () => {const db = new Database(path.join(data, 'app.db')); try {return {value: (db.prepare('SELECT value FROM entries').get() as {value: string}).value, migrated: !!db.prepare("SELECT name FROM sqlite_master WHERE name='migration'").get()}} finally {db.close()}}
  return {install, data, previous, target, job, dependencies, state, calls, values, maintenance,
    busy: (value: boolean) => {busy = value}, failNew: () => {failNew = true}, failStop: () => {failStop = true}, loseCommit: () => {commitLost = true}}
}

it('prepares, backs up, switches and verifies before admitting writes', async t => {
  const f = fixture(t)
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'complete')
  assert.equal(fs.realpathSync(path.join(f.install, 'current')), f.target)
  assert.deepEqual(f.calls, ['enter', 'stop', 'start', 'health:0.2.0', 'commit'])
  assert.equal(fs.existsSync(f.maintenance), false)
  assert.ok(fs.existsSync(path.join(jobDirectory(f.data, f.job.id), 'app.db')))
})
it('leaves the old version running on a preparation failure or busy activation', async t => {
  const f = fixture(t)
  f.dependencies.prepare = async () => {throw new Error('install failed')}
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'failed'); assert.deepEqual(f.calls, [])
  assert.equal(fs.realpathSync(path.join(f.install, 'current')), f.previous)
  assert.equal(f.values().value, 'keep-me')
  const busy = fixture(t); busy.busy(true)
  await runUpdate(busy.data, busy.dependencies)
  assert.equal(busy.state().phase, 'prepared'); assert.deepEqual(busy.calls, ['enter'])
  busy.busy(false); await runUpdate(busy.data, busy.dependencies)
  assert.equal(busy.state().phase, 'complete')
})
it('restores both the previous release and the pre-migration database after failed startup', async t => {
  const f = fixture(t); f.failNew()
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'rolled-back')
  assert.equal(fs.realpathSync(path.join(f.install, 'current')), f.previous)
  assert.deepEqual(f.values(), {value: 'keep-me', migrated: false})
  assert.deepEqual(f.calls, ['enter', 'stop', 'start', 'health:0.2.0', 'stop', 'start', 'health:0.1.0', 'resume'])
})
it('retains maintenance and recovery files when stopping the service cannot be confirmed', async t => {
  const f = fixture(t); f.failStop()
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'rolling-back')
  assert.ok(fs.existsSync(f.maintenance))
  assert.equal(f.values().value, 'keep-me')
  assert.equal(f.calls.includes('start'), false)
})
it('never rolls back after a commit response is lost or after a completed update is recovered later', async t => {
  const f = fixture(t); f.loseCommit()
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'complete')
  assert.equal(f.values().migrated, true)
  await runUpdate(f.data, f.dependencies, true)
  assert.equal(f.values().value, 'changed-by-new-version')
  assert.equal(f.calls.filter(call => call === 'stop').length, 1)
})
for (const point of ['downloading', 'verifying', 'installing', 'building', 'prepared', 'backing-up', 'stopped', 'switching', 'switched', 'restarting', 'checking', 'complete']) {
  it(`recovers safely after worker termination at ${point}`, async t => {
    const f = fixture(t)
    f.dependencies.checkpoint = phase => {if (phase === point) throw new SimulatedWorkerCrash(point)}
    await assert.rejects(runUpdate(f.data, f.dependencies), SimulatedWorkerCrash)
    // Model a new process after a confirmed dead owner; a live owner is never evicted.
    atomicJSON(path.join(f.data, 'updates/worker.lock'), {pid: 2147483647, jobId: f.job.id})
    delete f.dependencies.checkpoint
    await runUpdate(f.data, f.dependencies, true)
    const duringPreparation = ['downloading', 'verifying', 'installing', 'building', 'prepared'].includes(point)
    assert.equal(f.state().phase, point === 'complete' ? 'complete' : duringPreparation ? 'failed' : 'rolled-back')
    assert.equal(fs.realpathSync(path.join(f.install, 'current')), point === 'complete' ? f.target : f.previous)
    if (point !== 'complete') assert.deepEqual(f.values(), {value: 'keep-me', migrated: false})
    assert.equal(fs.existsSync(f.maintenance), false)
  })
}
for (const point of ['rolling-back', 'rollback-stopped', 'rollback-restored', 'rolled-back']) {
  it(`resumes rollback after termination at ${point}`, async t => {
    const f = fixture(t); f.failNew()
    f.dependencies.checkpoint = phase => {if (phase === point) throw new SimulatedWorkerCrash(point)}
    await assert.rejects(runUpdate(f.data, f.dependencies), SimulatedWorkerCrash)
    atomicJSON(path.join(f.data, 'updates/worker.lock'), {pid: 2147483647, jobId: f.job.id})
    delete f.dependencies.checkpoint
    await runUpdate(f.data, f.dependencies, true)
    assert.equal(f.state().phase, 'rolled-back')
    assert.deepEqual(f.values(), {value: 'keep-me', migrated: false})
    assert.equal(fs.existsSync(f.maintenance), false)
  })
}
it('backs up committed WAL content while another connection keeps the WAL open', async t => {
  const f = fixture(t), db = new Database(path.join(f.data, 'app.db'))
  db.pragma('journal_mode=WAL'); db.pragma('wal_autocheckpoint=0'); db.exec("INSERT INTO entries VALUES('in-wal')")
  assert.ok(fs.statSync(path.join(f.data, 'app.db-wal')).size > 0)
  const backup = path.join(f.data, 'wal-copy.db')
  await backupDatabase(path.join(f.data, 'app.db'), backup)
  const restored = new Database(backup)
  assert.deepEqual(restored.prepare('SELECT value FROM entries ORDER BY rowid').all(), [{value: 'keep-me'}, {value: 'in-wal'}])
  restored.close(); db.close()
})
it('refuses to take over a live worker lock and accepts cancellation before touching the service', async t => {
  const f = fixture(t)
  atomicJSON(path.join(f.data, 'updates/worker.lock'), {pid: process.pid, jobId: f.job.id})
  await assert.rejects(runUpdate(f.data, f.dependencies, true), /still alive/)
  fs.rmSync(path.join(f.data, 'updates/worker.lock'))
  atomicJSON(path.join(jobDirectory(f.data, f.job.id), 'cancel.json'), {cancel: true})
  await runUpdate(f.data, f.dependencies)
  assert.equal(f.state().phase, 'cancelled'); assert.deepEqual(f.calls, [])
})

it('revalidates the exact accepted tag, downloads audited assets and builds outside the running release', async t => {
  const f = fixture(t), archive = archiveFixture(), phases: string[] = [], commands: string[][] = []
  f.job.release.manifest.sha256 = createHash('sha256').update(archive).digest('hex')
  const github = githubFixture(f.job.release)
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('Canvyard-source.tar.gz')) return new Response(new Uint8Array(archive))
    if (String(url).includes('api.github.com')) assert.ok(String(url).endsWith('/tags/v0.2.0'))
    return github(url)
  }
  const command = (async (executable: string, args: string[], options: {cwd?: string; env: NodeJS.ProcessEnv}) => {
    if (args[0] === '--version') return {stdout: executable === f.job.config.node ? 'v24.11.0\n' : '11.25.0\n', stderr: ''}
    commands.push(args)
    assert.ok(options.cwd?.includes(`.staging-${f.job.id}`))
    assert.equal(options.env['NODE_OPTIONS'], undefined)
    assert.equal(fs.realpathSync(path.join(f.install, 'current')), f.previous)
    if (args[0] === 'build') {fs.mkdirSync(path.join(options.cwd!, 'apps/web/dist'), {recursive: true}); fs.writeFileSync(path.join(options.cwd!, 'apps/web/dist/index.html'), 'fixture')}
    return {stdout: '', stderr: ''}
  }) as NonNullable<NonNullable<Parameters<typeof prepareRelease>[3]>['command']>
  const built = await prepareRelease(f.job, f.data, phase => {phases.push(phase)}, {fetcher, command})
  assert.ok(fs.existsSync(path.join(built, 'apps/web/dist/index.html')))
  assert.deepEqual(commands, [['install', '--frozen-lockfile'], ['typecheck'], ['build']])
  assert.deepEqual(phases, ['downloading', 'verifying', 'installing', 'building'])
  assert.equal(f.values().value, 'keep-me')
  const changed = availableFixture(); changed.manifest.commit = 'c'.repeat(40)
  await assert.rejects(prepareRelease(f.job, f.data, () => {}, {fetcher: githubFixture(changed)}), /changed/)
})

it('recovers abandoned request locks without evicting a live request owner', async t => {
  const f = fixture(t), lock = path.join(f.data, 'updates/request.lock')
  atomicJSON(lock, {pid: process.pid})
  await assert.rejects(runUpdate(f.data, f.dependencies, true), /still alive/)
  atomicJSON(lock, {pid: 2147483647})
  await runUpdate(f.data, f.dependencies, true)
  assert.equal(fs.existsSync(lock), false)
  assert.equal(f.state().phase, 'failed')
  assert.deepEqual(f.calls, [])
})
