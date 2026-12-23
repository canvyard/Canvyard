import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from '../errors'
import { atomicJSON, readJSON, updateDirectory } from './storage'

/** One synchronous admission gate shared by HTTP, WebSockets and schedulers. */
export class MaintenanceGate {
  private blocked: boolean
  private readonly operations = new Set<string>()
  private readonly file: string
  constructor(dataDir: string, private readonly onChange: (active: boolean) => void = () => {}) {
    this.file = path.join(updateDirectory(dataDir), 'maintenance.json')
    this.blocked = readJSON(this.file) !== null
  }
  get active(): boolean { return this.blocked }
  get pending(): number { return this.operations.size }
  admit(id: string): void {
    if (this.blocked) throw new HttpError(503, 'Canvyard is restarting for an update. Try again shortly.')
    this.operations.add(id)
  }
  release(id: string): void { this.operations.delete(id) }
  enter(jobId: string, busyReason: () => string | null): void {
    if (this.blocked) throw new HttpError(409, 'Maintenance is already active.')
    this.blocked = true
    let persisting = false
    try {
      const reason = this.pending ? 'Requests are still in progress. Try activation again when idle.' : busyReason()
      if (reason) throw new HttpError(409, reason)
      persisting = true
      atomicJSON(this.file, {jobId})
      this.onChange(true)
    } catch (error) { this.blocked = persisting; if (persisting) this.onChange(true); throw error }
  }
  leave(): void {
    fs.rmSync(this.file, {force: true})
    this.blocked = false
    this.onChange(false)
  }
}
