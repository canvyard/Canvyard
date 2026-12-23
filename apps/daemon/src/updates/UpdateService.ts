import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { newerVersion, terminalUpdate, type UpdateStatus, type UpdateJob } from '@canvyard/shared'
import { APPLICATION_PACKAGE, BUILD_COMMIT, DAEMON_VERSION } from '../config'
import { HttpError, conflict } from '../errors'
import type { MaintenanceGate } from './maintenance'
import { atomicJSON, jobDirectory, loadJob, publicJob, readJSON, saveJob, updateDirectory, validateManagedConfig, type ManagedConfig, type StoredJob } from './storage'
import { DEFAULT_REPOSITORY, discoverRelease, type Fetcher, type ReleaseCache } from './releases'
import { validateLayout } from './installation'

const exec = promisify(execFile)
const sourceRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const emptyCache = (): ReleaseCache => ({available: null, checkedAt: null, etag: null, error: null, retryAfter: 0})
export interface UpdateServiceOptions {
  fetcher?: Fetcher
  /** Test seam; production always reads the local opt-in configuration. */
  managed?: ManagedConfig | false
  launch?: (job: StoredJob, recover: boolean) => Promise<void>
}
export class UpdateService {
  private cache: ReleaseCache
  private checking: Promise<void> | null = null
  private lastAttempt = 0
  private config: ManagedConfig | null = null
  private unavailableReason: string | null = null
  constructor(private readonly dataDir: string, private readonly gate: MaintenanceGate, private readonly busy: () => string | null,
    private readonly resume: () => void, private readonly options: UpdateServiceOptions = {}) {
    this.cache = emptyCache()
    try {
      const local = options.managed === false ? null : options.managed ?? readJSON<ManagedConfig>(path.join(updateDirectory(dataDir), 'config.json'))
      if (!local) this.unavailableReason = 'Updates are installed manually for this installation.'
      else {
        const config = validateManagedConfig(local)
        if (options.managed === undefined) {
          if (process.platform !== 'linux' || Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Managed updates require Linux and Node 24.')
          validateLayout(config, dataDir, sourceRoot)
        }
        this.config = config
      }
    } catch { this.unavailableReason = 'Managed update configuration is invalid. Run updates:setup from the current release.' }
    try {
      const cached = readJSON<ReleaseCache & {repository: string}>(path.join(updateDirectory(dataDir), 'release-cache.json'))
      if (cached?.repository === (this.config?.repository ?? DEFAULT_REPOSITORY)) this.cache = cached
    } catch { /* Invalid discovery cache can be fetched again without affecting application data. */ }
  }
  status(): UpdateStatus {
    return {installed: DAEMON_VERSION, commit: BUILD_COMMIT, enabled: this.config !== null, unavailableReason: this.unavailableReason,
      available: this.cache.available && newerVersion(this.cache.available.version, DAEMON_VERSION) ? this.cache.available : null, checkedAt: this.cache.checkedAt, checkError: this.cache.error, checking: Boolean(this.checking), maintenance: this.gate.active,
      busyReason: this.gate.active ? null : this.busy(), job: publicJob(loadJob(this.dataDir))}
  }
  check(force = false): Promise<void> {
    if (this.checking) return this.checking
    if (this.gate.active) return Promise.resolve()
    const now = Date.now()
    if (force && (now < this.cache.retryAfter || now - this.lastAttempt < 60_000)) throw new HttpError(429, 'Please wait before checking releases again.')
    if (now < this.cache.retryAfter || now - this.lastAttempt < 60_000 || (!force && this.cache.checkedAt !== null && now - this.cache.checkedAt < 6 * 3600_000)) return Promise.resolve()
    this.lastAttempt = now
    this.checking = (async () => {
      try { this.cache = await discoverRelease(this.config?.repository ?? DEFAULT_REPOSITORY, DAEMON_VERSION, APPLICATION_PACKAGE.packageManager, this.cache, this.options.fetcher) }
      catch { this.cache = {...this.cache, error: 'Unable to verify GitHub releases. Check your connection and try again later.'} }
      atomicJSON(path.join(updateDirectory(this.dataDir), 'release-cache.json'), {...this.cache, repository: this.config?.repository ?? DEFAULT_REPOSITORY})
    })().finally(() => { this.checking = null })
    return this.checking
  }
  async request(version: string, requestId: string): Promise<UpdateJob> {
    if (!this.config) throw new HttpError(409, this.unavailableReason ?? 'Managed updates are disabled.')
    const directory = updateDirectory(this.dataDir)
    fs.mkdirSync(directory, {recursive: true, mode: 0o700})
    const lock = path.join(directory, 'request.lock')
    let fd: number
    try { fd = fs.openSync(lock, 'wx', 0o600) } catch { throw conflict('Another update request is being saved. Retry with the same request ID.') }
    let job: StoredJob
    try {
      fs.writeFileSync(fd, JSON.stringify({pid: process.pid})); fs.fsyncSync(fd)
      const receiptFile = path.join(directory, 'requests', `${requestId}.json`)
      const receipt = readJSON<{id: string; version: string}>(receiptFile)
      if (receipt) {
        if (receipt.version !== version) throw conflict('This request ID already belongs to another version.')
        const previous = readJSON<StoredJob>(path.join(jobDirectory(this.dataDir, receipt.id), 'job.json'))
        if (!previous) throw conflict('Update receipt needs recovery.')
        return publicJob(previous)!
      }
      const active = loadJob(this.dataDir)
      if (active?.requestId === requestId) {
        if (active.version !== version) throw conflict('This request ID already belongs to another version.')
        atomicJSON(receiptFile, {id: active.id, version})
        return publicJob(active)!
      }
      if (fs.existsSync(path.join(directory, 'worker.lock'))) throw conflict('An update worker still owns the installation. Inspect or recover it before starting another job.')
      if (this.gate.active || (active && !terminalUpdate(active.phase))) throw conflict('Another update is already active. Inspect or recover that job first.')
      const release = this.cache.available
      if (!release || release.version !== version || this.cache.error || !this.cache.checkedAt || Date.now() - this.cache.checkedAt > 6 * 3600_000) throw conflict('Check releases again before accepting this version.')
      const id = randomUUID()
      job = {id, requestId, version, phase: 'queued', message: null, updatedAt: Date.now(), release, config: this.config, capability: randomBytes(32).toString('hex'),
        previous: '', target: '', backupReady: false, activationStarted: false, cancelRequested: false}
      saveJob(this.dataDir, job)
      atomicJSON(path.join(directory, 'active.json'), {id})
      atomicJSON(receiptFile, {id, version})
    } finally { fs.closeSync(fd); fs.rmSync(lock, {force: true}) }
    try { await this.launch(job, false) }
    catch { job.phase = 'failed'; job.message = 'Cannot start the update worker. Inspect the systemd user journal.'; saveJob(this.dataDir, job) }
    return publicJob(job)!
  }
  async activate(id: string): Promise<UpdateJob> {
    if (!this.config) throw conflict('Managed updates are disabled for this installation.')
    const job = this.requireJob(id)
    if (job.phase !== 'prepared') throw conflict('This update is not prepared for activation.')
    if (this.gate.active) throw conflict('Maintenance is already active.')
    // The worker rechecks the gate; this check gives a useful immediate response.
    const reason = this.busy()
    if (reason) throw conflict(reason)
    await this.launch(job, false)
    return publicJob(job)!
  }
  cancel(id: string): UpdateJob {
    const job = this.requireJob(id)
    if (job.activationStarted || this.gate.active || terminalUpdate(job.phase)) throw conflict('This update can no longer be cancelled.')
    // A separate signal avoids lost updates while the worker advances its journal.
    atomicJSON(path.join(jobDirectory(this.dataDir, id), 'cancel.json'), {cancel: true})
    if (job.phase === 'prepared') { job.phase = 'cancelled'; job.message = 'Update cancelled.'; saveJob(this.dataDir, job) }
    return publicJob(job)!
  }
  control(id: string, capability: string, action: 'enter' | 'commit' | 'resume'): void {
    const job = this.requireJob(id)
    const supplied = Buffer.from(capability), expected = Buffer.from(job.capability)
    if (!capability || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HttpError(403, 'Invalid worker capability.')
    if (action === 'enter') {
      if (!['prepared', 'backing-up'].includes(job.phase)) throw conflict('This job cannot enter maintenance.')
      if (fs.existsSync(path.join(jobDirectory(this.dataDir, id), 'cancel.json'))) throw conflict('Preparation was cancelled.')
      this.gate.enter(id, this.busy)
    } else {
      if (action === 'commit' && (job.phase !== 'complete' || job.version !== DAEMON_VERSION)) throw conflict('The running version has not passed startup verification.')
      if (action === 'resume' && job.phase !== 'rolled-back') throw conflict('Rollback has not been verified.')
      this.gate.leave()
      this.resume()
    }
  }
  private requireJob(id: string): StoredJob {
    const job = loadJob(this.dataDir)
    if (!job || job.id !== id) throw new HttpError(404, 'Update job not found.')
    return job
  }
  private async launch(job: StoredJob, recover: boolean): Promise<void> {
    if (this.options.launch) return this.options.launch(job, recover)
    await exec('systemd-run', ['--user', '--collect', '--unit=canvyard-update', '--property=Type=exec', '--property=UMask=0077',
      '--setenv=NODE_OPTIONS=', '--setenv=NODE_PATH=',
      '--property=TimeoutStopSec=30', `--setenv=PATH=${path.dirname(job.config.node)}:${path.dirname(job.config.pnpm)}:/usr/local/bin:/usr/bin:/bin`,
      job.config.node, '--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./worker.ts', import.meta.url)), ...(recover ? ['--recover'] : []), this.dataDir], {timeout: 15_000})
  }
}
