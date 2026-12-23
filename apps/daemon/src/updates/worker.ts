import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { terminalUpdate } from '@canvyard/shared'
import { APPLICATION_PACKAGE, DAEMON_VERSION } from '../config'
import { unpackRelease } from './archive'
import { boundedFetch, discoverRelease, type Fetcher } from './releases'
import { validateLayout, validateService } from './installation'
import { atomicJSON, jobDirectory, loadJob, readJSON, removeAbandonedRequestLock, saveJob, updateDirectory, type StoredJob } from './storage'

const exec = promisify(execFile)
export interface WorkerDependencies {
  prepare?: (job: StoredJob, dataDir: string, phase: (value: StoredJob['phase']) => void) => Promise<string>
  service: (action: 'stop' | 'start', job: StoredJob) => Promise<void>
  health: (job: StoredJob, version: string) => Promise<void>
  control: (job: StoredJob, action: 'enter' | 'commit' | 'resume') => Promise<boolean>
  validate: (job: StoredJob, dataDir: string) => void
  backup: (source: string, destination: string) => Promise<void>
  /** Fault injection runs after durable writes, including the irreversible phases. */
  checkpoint?: (phase: string) => void
}
export class SimulatedWorkerCrash extends Error {}
export function switchCurrent(root: string, target: string): void {
  if (path.dirname(target) !== path.join(fs.realpathSync(root), 'releases') || !fs.statSync(target).isDirectory()) throw new Error('Invalid release target.')
  const temporary = path.join(root, `.current-${randomUUID()}`)
  try { fs.symlinkSync(target, temporary); fs.renameSync(temporary, path.join(root, 'current')) }
  finally { fs.rmSync(temporary, {force: true}) }
  const fd = fs.openSync(root, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
export async function backupDatabase(source: string, destination: string): Promise<void> {
  const database = new Database(source, {readonly: true, fileMustExist: true})
  try { await database.backup(destination) } finally { database.close() }
  const backup = new Database(destination, {readonly: true, fileMustExist: true})
  try { if (backup.pragma('integrity_check', {simple: true}) !== 'ok') throw new Error('Database backup failed its integrity check.') } finally { backup.close() }
  fs.chmodSync(destination, 0o600)
  const fd = fs.openSync(destination, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
function environment(job: StoredJob): NodeJS.ProcessEnv {
  return {HOME: os.homedir(), PATH: `${path.dirname(job.config.node)}:${path.dirname(job.config.pnpm)}:/usr/local/bin:/usr/bin:/bin`,
    XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'], DBUS_SESSION_BUS_ADDRESS: process.env['DBUS_SESSION_BUS_ADDRESS'], TMPDIR: os.tmpdir()}
}
export async function prepareRelease(job: StoredJob, dataDir: string, phase: (value: StoredJob['phase']) => void,
  options: {fetcher?: Fetcher; command?: typeof exec} = {}): Promise<string> {
  const config = job.config
  const fetcher = options.fetcher ?? fetch, command = options.command ?? exec
  const cache = await discoverRelease(config.repository, DAEMON_VERSION, APPLICATION_PACKAGE.packageManager,
    {available: null, checkedAt: null, etag: null, error: null, retryAfter: 0}, fetcher, job.release.tag)
  if (!cache.available || JSON.stringify(cache.available.manifest) !== JSON.stringify(job.release.manifest) || cache.available.downloadUrl !== job.release.downloadUrl) throw new Error('Accepted release is no longer available or has changed.')
  const root = fs.realpathSync(config.installRoot)
  const target = path.join(root, 'releases', `${job.release.tag}-${job.id}`)
  const staging = path.join(root, 'releases', `.staging-${job.id}`)
  if (fs.existsSync(target)) throw new Error('That release directory already exists. Inspect it before retrying.')
  if (fs.existsSync(staging)) throw new Error('An interrupted staging directory needs recovery.')
  const disk = fs.statfsSync(root)
  if (Number(disk.bavail) * Number(disk.bsize) < 2 * 1024 ** 3) throw new Error('At least 2 GiB free disk space is required for preparation.')
  phase('downloading')
  const download = await boundedFetch(job.release.downloadUrl, 128 * 1024 ** 2, fetcher, {}, 120_000)
  if (!download.response.ok) throw new Error('Release download failed.')
  phase('verifying')
  unpackRelease(download.data, staging, job.release.manifest)
  atomicJSON(path.join(staging, 'release.json'), job.release.manifest)
  const cancelled = () => fs.existsSync(path.join(jobDirectory(dataDir, job.id), 'cancel.json'))
  const run = async (args: string[]) => {
    if (cancelled()) throw new Error('Cancelled')
    try { await command(config.pnpm, args, {cwd: staging, env: environment(job), timeout: 15 * 60_000, maxBuffer: 4 * 1024 ** 2}) }
    catch { throw new Error(`Release ${job.phase} failed; the running release was kept.`) }
    if (cancelled()) throw new Error('Cancelled')
  }
  const nodeVersion = await command(config.node, ['--version'], {env: environment(job), timeout: 10_000})
  const pnpmVersion = await command(config.pnpm, ['--version'], {env: environment(job), timeout: 10_000})
  if (!/^v24\./.test(nodeVersion.stdout.trim()) || `pnpm@${pnpmVersion.stdout.trim()}` !== job.release.manifest.packageManager) throw new Error('The configured runtime does not match the release requirements.')
  phase('installing'); await run(['install', '--frozen-lockfile'])
  phase('building'); await run(['typecheck']); await run(['build'])
  if (!fs.statSync(path.join(staging, 'apps/web/dist/index.html')).isFile()) throw new Error('Release web build is missing.')
  fs.renameSync(staging, target)
  return target
}

export const systemWorkerDependencies: WorkerDependencies = {
  validate(job, dataDir) {
    if (process.platform !== 'linux') throw new Error('Managed updates require Linux systemd user services.')
    validateLayout(job.config, dataDir)
    validateService(job.config)
  },
  async service(action, job) {
    await exec('systemctl', ['--user', action, job.config.service], {env: environment(job), timeout: 60_000})
    if (action === 'stop') {
      const state = await exec('systemctl', ['--user', 'show', job.config.service, '--property=ActiveState', '--property=MainPID'], {env: environment(job), timeout: 10_000})
      if (!/^ActiveState=(inactive|failed)$/m.test(state.stdout) || !/^MainPID=0$/m.test(state.stdout)) throw new Error('The application service has not stopped; database restore is forbidden.')
    }
  },
  async health(job, version) {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      try {
        const health = await fetch(`${job.config.origin}/api/health`, {signal: AbortSignal.timeout(2000)}).then(response => response.json()) as {ok: boolean; version: string}
        if (!health.ok || health.version !== version) throw new Error('Unexpected daemon version.')
        const status = await fetch(`${job.config.origin}/api/updates`, {signal: AbortSignal.timeout(2000)}).then(response => response.json()) as {maintenance: boolean; installed: string}
        if (!status.maintenance || status.installed !== version) throw new Error('Startup must remain in maintenance.')
        const page = await fetch(`${job.config.origin}/`, {signal: AbortSignal.timeout(2000)})
        const html = await page.text()
        const asset = html.match(/(?:src|href)="(\/assets\/[^"<>]+\.js)"/)
        if (!page.ok || !asset) throw new Error('Web entry point is not ready.')
        const script = await fetch(`${job.config.origin}${asset[1]}`, {signal: AbortSignal.timeout(2000)})
        if (!script.ok || !script.headers.get('content-type')?.includes('javascript')) throw new Error('Web asset is not ready.')
        await new Promise<void>((resolve, reject) => {
          const socket = new WebSocket(`${job.config.origin.replace('http:', 'ws:')}/ws`)
          const timer = setTimeout(() => {socket.close(); reject(new Error('WebSocket startup timed out.'))}, 2000)
          socket.addEventListener('message', event => {clearTimeout(timer); socket.close(); try {const hello = JSON.parse(String(event.data)) as {type: string; version: string}; hello.type === 'hello' && hello.version === version ? resolve() : reject(new Error('Unexpected WebSocket version.'))} catch {reject(new Error('Invalid WebSocket startup.'))}}, {once: true})
          socket.addEventListener('error', () => {clearTimeout(timer); socket.close(); reject(new Error('WebSocket startup failed.'))}, {once: true})
        })
        return
      } catch { await new Promise(resolve => setTimeout(resolve, 750)) }
    }
    throw new Error('The release did not pass startup verification.')
  },
  async control(job, action) {
    const response = await fetch(`${job.config.origin}/api/updates/${job.id}/control`, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Canvyard-Worker': job.capability}, body: JSON.stringify({action}), signal: AbortSignal.timeout(10_000)})
    if (action === 'enter' && response.status === 409) return false
    if (!response.ok) throw new Error('Update maintenance control failed.')
    return true
  },
  backup: backupDatabase,
}

/** Execute outside the application service. All dependencies touching systemd are injectable. */
export async function runUpdate(dataDir: string, dependencies: WorkerDependencies = systemWorkerDependencies, recover = false): Promise<void> {
  if (recover) removeAbandonedRequestLock(dataDir)
  const job = loadJob(dataDir)
  if (!job) {if (recover) return; throw new Error('No update job to run.')}
  const directory = jobDirectory(dataDir, job.id)
  const lock = path.join(updateDirectory(dataDir), 'worker.lock')
  if (fs.existsSync(lock)) {
    const owner = readJSON<{pid: number}>(lock)
    if (!recover || !owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error('Update worker is locked. Use explicit recovery after confirming the old worker has stopped.')
    try { process.kill(owner.pid, 0); throw new Error('The owning update worker is still alive.') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    fs.unlinkSync(lock)
  }
  const fd = fs.openSync(lock, 'wx', 0o600)
  fs.writeFileSync(fd, JSON.stringify({pid: process.pid, jobId: job.id})); fs.fsyncSync(fd); fs.closeSync(fd)
  const checkpoint = (name: string) => dependencies.checkpoint?.(name)
  const phase = (value: StoredJob['phase'], message: string | null = null) => {job.phase = value; job.message = message; saveJob(dataDir, job); checkpoint(value)}
  const backup = path.join(directory, 'app.db')
  const maintenance = path.join(updateDirectory(dataDir), 'maintenance.json')
  let crashed = false
  const restore = async () => {
    phase('rolling-back', 'Restoring the previous release and its database.')
    await dependencies.service('stop', job)
    checkpoint('rollback-stopped')
    if (job.backupReady) {
      const source = new Database(backup, {readonly: true, fileMustExist: true})
      try { if (source.pragma('integrity_check', {simple: true}) !== 'ok') throw new Error('Recovery database is invalid.') } finally { source.close() }
      const destination = path.join(dataDir, 'app.db'), temporary = `${destination}.restore-${job.id}`
      fs.copyFileSync(backup, temporary)
      fs.chmodSync(temporary, 0o600)
      const restoreFd = fs.openSync(temporary, 'r'); try {fs.fsyncSync(restoreFd)} finally {fs.closeSync(restoreFd)}
      fs.rmSync(`${destination}-wal`, {force: true}); fs.rmSync(`${destination}-shm`, {force: true})
      fs.renameSync(temporary, destination)
    }
    switchCurrent(job.config.installRoot, job.previous)
    checkpoint('rollback-restored')
    await dependencies.service('start', job)
    const version = (JSON.parse(fs.readFileSync(path.join(job.previous, 'package.json'), 'utf8')) as {version: string}).version
    await dependencies.health(job, version)
    phase('rolled-back', 'Update failed. The previous version and database were restored.')
    await dependencies.control(job, 'resume')
  }
  try {
    dependencies.validate(job, dataDir)
    if (terminalUpdate(job.phase) && !fs.existsSync(maintenance)) return
    if (recover && (job.activationStarted || fs.existsSync(maintenance))) {
      // The persisted gate prevents startup writes while recovery verifies either side.
      if (job.phase === 'complete') {
        await dependencies.health(job, job.version)
        await dependencies.control(job, 'commit')
      } else if (job.phase === 'rolled-back') {
        const version = (JSON.parse(fs.readFileSync(path.join(job.previous, 'package.json'), 'utf8')) as {version: string}).version
        await dependencies.health(job, version); await dependencies.control(job, 'resume')
      } else await restore()
      return
    }
    if (terminalUpdate(job.phase)) return
    if (recover) {
      phase('failed', 'Preparation was interrupted. The running release was kept; create a new update request.')
      return
    }
    if (job.phase !== 'queued' && job.phase !== 'prepared') throw new Error('Interrupted update needs explicit recovery.')
    if (fs.existsSync(path.join(directory, 'cancel.json'))) {phase('cancelled', 'Update cancelled.'); return}
    if (job.phase === 'queued') {
      job.previous = validateLayout(job.config, dataDir)
      saveJob(dataDir, job)
      job.target = await (dependencies.prepare ?? prepareRelease)(job, dataDir, phase)
      phase('prepared')
    }
    if (fs.existsSync(path.join(directory, 'cancel.json'))) {phase('cancelled', 'Update cancelled.'); return}
    // Both directories must be pinned; activation cannot replace a different installation.
    if (fs.realpathSync(path.join(job.config.installRoot, 'current')) !== job.previous) throw new Error('The current release changed during preparation.')
    const disk = fs.statfsSync(dataDir), dbSize = fs.statSync(path.join(dataDir, 'app.db')).size + (fs.statSync(path.join(dataDir, 'app.db-wal'), {throwIfNoEntry: false})?.size ?? 0)
    if (Number(disk.bavail) * Number(disk.bsize) < Math.max(dbSize * 3, 64 * 1024 ** 2)) throw new Error('Insufficient disk space for database backup and restore.')
    if (!await dependencies.control(job, 'enter')) {
      if (fs.existsSync(path.join(directory, 'cancel.json'))) phase('cancelled', 'Update cancelled.')
      else phase('prepared', 'Work is active. Activate again when agents, prompts and widgets are idle.')
      return
    }
    // If the process dies between enter and this write, recovery also checks maintenance.json.
    job.activationStarted = true
    phase('backing-up')
    await dependencies.service('stop', job)
    checkpoint('stopped')
    await dependencies.backup(path.join(dataDir, 'app.db'), backup)
    job.backupReady = true
    phase('switching')
    switchCurrent(job.config.installRoot, job.target)
    checkpoint('switched')
    phase('restarting')
    await dependencies.service('start', job)
    phase('checking')
    await dependencies.health(job, job.version)
    phase('complete', 'Update installed and verified.')
    await dependencies.control(job, 'commit')
  } catch (error) {
    if (error instanceof SimulatedWorkerCrash) {crashed = true; throw error}
    if (job.phase === 'complete') {
      // Commit may already have admitted writes even when its HTTP response was lost.
      // Never restore a database after this point. Recovery may retry only commit.
      job.message = 'Startup passed. Reconnect or run updates:recover to reconcile the maintenance commit.'
      saveJob(dataDir, job)
    } else if (job.activationStarted || fs.existsSync(maintenance)) {
      try { await restore() }
      catch (recoveryError) {
        if (recoveryError instanceof SimulatedWorkerCrash) {crashed = true; throw recoveryError}
        phase('rolling-back', 'Recovery is incomplete. Maintenance remains active. Run updates:recover after inspecting the user service.')
      }
    } else phase(fs.existsSync(path.join(directory, 'cancel.json')) ? 'cancelled' : 'failed', 'Preparation failed. The running version and data were kept. Inspect configuration and release assets before retrying.')
  } finally {
    // A real process crash leaves the ownership record for explicit recovery.
    if (!crashed) fs.rmSync(lock, {force: true})
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const recover = process.argv.includes('--recover')
  const dataDir = process.argv.slice(2).find(value => value !== '--recover') ?? process.env['CANVYARD_HOME'] ?? path.join(os.homedir(), '.canvyard')
  try { await runUpdate(path.resolve(dataDir), systemWorkerDependencies, recover) }
  catch { console.error('Update worker stopped. Inspect the private update journal and recover explicitly if necessary.'); process.exitCode = 1 }
}
