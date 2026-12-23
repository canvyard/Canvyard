import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AvailableRelease, UpdateJob } from '@canvyard/shared'

export interface ManagedConfig {
  schemaVersion: 1
  installRoot: string
  service: string
  origin: string
  node: string
  pnpm: string
  repository: string
}
export interface StoredJob extends UpdateJob {
  release: AvailableRelease
  config: ManagedConfig
  capability: string
  previous: string
  target: string
  backupReady: boolean
  activationStarted: boolean
  cancelRequested: boolean
}
export const updateDirectory = (dataDir: string): string => path.join(dataDir, 'updates')
export function atomicJSON(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700})
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, file)
    const dir = fs.openSync(path.dirname(file), 'r')
    try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) }
  } finally { fs.rmSync(temporary, {force: true}) }
}
export function readJSON<T>(file: string): T | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('Invalid local update state; inspect it before recovery.') }
}
export function jobDirectory(dataDir: string, id: string): string {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid update job ID.')
  return path.join(updateDirectory(dataDir), id)
}
export function loadJob(dataDir: string): StoredJob | null {
  const active = readJSON<{id: string}>(path.join(updateDirectory(dataDir), 'active.json'))
  if (!active) return null
  const job = readJSON<StoredJob>(path.join(jobDirectory(dataDir, active.id), 'job.json'))
  if (!job || job.id !== active.id) throw new Error('Update journal is incomplete; manual recovery is required.')
  return job
}
export function saveJob(dataDir: string, job: StoredJob): void {
  job.updatedAt = Date.now()
  atomicJSON(path.join(jobDirectory(dataDir, job.id), 'job.json'), job)
}
export function publicJob(job: StoredJob | null): UpdateJob | null {
  if (!job) return null
  const {id, requestId, version, phase, updatedAt, message} = job
  return {id, requestId, version, phase, updatedAt, message}
}
export function validateManagedConfig(value: unknown): ManagedConfig {
  const config = value as ManagedConfig
  if (!config || config.schemaVersion !== 1 || !/^[A-Za-z0-9][\w.-]*\.service$/.test(config.service) || config.service === 'canvyard-update.service'
    || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(config.repository)
    || ![config.installRoot, config.node, config.pnpm].every(file => typeof file === 'string' && path.isAbsolute(file) && !/[\n\r\0]/.test(file))) throw new Error('Invalid managed update configuration.')
  const origin = new URL(config.origin)
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.origin !== config.origin) throw new Error('Updater control requires a loopback HTTP origin.')
  return config
}

export function removeAbandonedRequestLock(dataDir: string): void {
  const file = path.join(updateDirectory(dataDir), 'request.lock')
  const owner = readJSON<{pid: number}>(file)
  if (!owner) return
  if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error('Request lock ownership cannot be verified.')
  try {process.kill(owner.pid, 0); throw new Error('The update request owner is still alive. Stop it before recovering its lock.')}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
  fs.rmSync(file)
}
