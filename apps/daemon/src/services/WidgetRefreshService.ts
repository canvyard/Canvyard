import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { WidgetDataSchema, widgetSummary, type Widget, type WidgetData, type WidgetSummary } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import type { WidgetService } from './WidgetService'
import type { WorkspaceService } from './WorkspaceService'
import { readProjectEnv } from '../fs/projectEnv'
import { conflict } from '../errors'

export interface WidgetRefreshOptions {
  maintenance?: () => boolean
  now?: () => number
  pollMs?: number
  timeoutMs?: number
  maxOutputBytes?: number
  maxConcurrent?: number
}
interface Run {
  promise: Promise<WidgetSummary>
  child: ChildProcess | null
  cancelled: boolean
  terminate: (() => void) | null
}
class FetcherError extends Error {}

/** Detect accidental credential echoes without retaining script logs or environment values. */
function containsCredential(data: WidgetData, credentials: string[]): boolean {
  if (typeof data === 'string') return credentials.some(value => data.includes(value))
  if (Array.isArray(data)) return data.some(value => containsCredential(value, credentials))
  if (data && typeof data === 'object') return Object.entries(data).some(([key, value]) => credentials.some(secret => key.includes(secret)) || containsCredential(value, credentials))
  return false
}

/** Daemon-owned jobs: no shell, no browser credentials, one process at a time per widget. */
export class WidgetRefreshService {
  private readonly runs = new Map<string, Run>()
  private timer: ReturnType<typeof setInterval> | null = null
  private unsubscribe: (() => void) | null = null
  private closed = false
  private readonly now: () => number
  constructor(
    private readonly db: Db,
    private readonly widgets: WidgetService,
    private readonly workspaces: WorkspaceService,
    private readonly canvas: CanvasRepo,
    private readonly bus: EventBus,
    private readonly runnersDir: string,
    private readonly options: WidgetRefreshOptions = {},
  ) { this.now = options.now ?? Date.now }

  start(): void {
    if (this.timer || this.closed) return
    this.db.prepare("UPDATE widgets SET refresh_running=0, next_refresh_at=CASE WHEN refresh_enabled=1 THEN ? ELSE NULL END WHERE refresh_running=1").run(this.now())
    this.unsubscribe = this.bus.subscribe(event => {
      if (event.type === 'widget.updated' && event.widget.status === 'published') queueMicrotask(() => this.tick())
    })
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? 1000)
    this.timer.unref()
    this.tick()
  }

  tick(): void {
    if (this.closed || this.options.maintenance?.()) return
    for (const [id, run] of this.runs) {
      const row = this.db.prepare<[string], { workspace_id: string }>('SELECT workspace_id FROM widgets WHERE id=?').get(id)
      if (!row || !this.canvas.getRecord(row.workspace_id, `shape:widget-${id}`)) this.cancel(run)
    }
    const available = (this.options.maxConcurrent ?? 3) - this.runs.size
    if (available <= 0) return
    const due = this.db.prepare<[number], { id: string; workspace_id: string }>(`
      SELECT w.id,w.workspace_id FROM widgets w
      WHERE w.status='published' AND w.fetcher_script IS NOT NULL AND w.refresh_enabled=1
        AND w.next_refresh_at<=? AND EXISTS (
          SELECT 1 FROM canvas_records c WHERE c.workspace_id=w.workspace_id AND c.record_id='shape:widget-'||w.id AND c.shape_type='widget-box')
      ORDER BY w.next_refresh_at,w.rowid
    `).all(this.now())
    let started = 0
    for (const row of due) {
      if (this.runs.has(row.id)) continue
      try { void this.refresh(row.workspace_id, row.id).catch(() => {}) }
      catch { /* Invalid project bindings are paused by refresh(). */ }
      if (++started >= available) break
    }
  }

  private requireRunnable(workspaceId: string, id: string): { widget: Widget; directory: string } {
    if (this.closed || this.options.maintenance?.()) throw conflict('The widget refresh runner is paused or stopping.')
    const widget = this.widgets.get(workspaceId, id)
    if (widget.status !== 'published' || !widget.fetcherScript || !this.canvas.getRecord(workspaceId, widget.boxId)) throw conflict('Only published widgets with a fetch script can refresh.')
    const bound = this.db.prepare<[string], { approved_project_dir: string | null }>('SELECT approved_project_dir FROM widgets WHERE id=?').get(id)!
    let directory: string
    try { directory = this.workspaces.dirFor(this.workspaces.require(workspaceId)) }
    catch {
      this.db.prepare("UPDATE widgets SET refresh_error='Project folder is unavailable. The last successful data is still available.',next_refresh_at=CASE WHEN refresh_enabled=1 THEN ?+refresh_interval_seconds*1000 ELSE NULL END WHERE id=?").run(this.now(), id)
      this.publish(workspaceId, id)
      throw conflict('The project folder is unavailable.')
    }
    if (bound.approved_project_dir !== directory) {
      this.projectChanged(workspaceId)
      throw conflict('The project folder changed. Create and approve a new widget preview for this project.')
    }
    return { widget, directory }
  }

  refresh(workspaceId: string, id: string): Promise<WidgetSummary> {
    const { widget, directory } = this.requireRunnable(workspaceId, id)
    const existing = this.runs.get(id)
    if (existing) return existing.cancelled ? existing.promise.then(() => this.refresh(workspaceId, id)) : existing.promise
    if (this.runs.size >= (this.options.maxConcurrent ?? 3)) throw conflict('Other widget fetch scripts are running. Try again shortly.')
    const run: Run = { promise: Promise.resolve(widgetSummary(widget)), child: null, cancelled: false, terminate: null }
    this.runs.set(id, run)
    run.promise = Promise.resolve().then(() => this.perform(widget, directory, run)).finally(() => {
      if (this.runs.get(id) === run) this.runs.delete(id)
      if (!this.closed) queueMicrotask(() => this.tick())
    })
    return run.promise
  }

  setEnabled(workspaceId: string, id: string, enabled: boolean): WidgetSummary {
    if (enabled) this.requireRunnable(workspaceId, id)
    const widget = this.widgets.get(workspaceId, id)
    if (widget.status !== 'published' || !widget.fetcherScript) throw conflict('This widget has no approved fetch script.')
    if (!enabled) {
      const run = this.runs.get(id)
      if (run) this.cancel(run)
    }
    this.db.prepare('UPDATE widgets SET refresh_enabled=?,refresh_running=CASE WHEN ?=0 THEN 0 ELSE refresh_running END,next_refresh_at=? WHERE id=?')
      .run(enabled ? 1 : 0, enabled ? 1 : 0, enabled ? this.now() : null, id)
    return this.publish(workspaceId, id)
  }

  projectChanged(workspaceId: string): void {
    const ids = this.db.prepare<[string], { id: string }>("SELECT id FROM widgets WHERE workspace_id=? AND status='published' AND fetcher_script IS NOT NULL").all(workspaceId)
    this.db.prepare("UPDATE widgets SET refresh_enabled=0,refresh_running=0,next_refresh_at=NULL,refresh_error='Project folder changed. Approve a new widget preview for this project.' WHERE workspace_id=? AND status='published' AND fetcher_script IS NOT NULL").run(workspaceId)
    for (const { id } of ids) {
      const run = this.runs.get(id)
      if (run) this.cancel(run)
      this.publish(workspaceId, id)
    }
  }

  private publish(workspaceId: string, id: string): WidgetSummary {
    const widget = widgetSummary(this.widgets.get(workspaceId, id))
    this.bus.publish({ type: 'widget.updated', widget })
    return widget
  }

  private cancel(run: Run): void {
    run.cancelled = true
    run.terminate?.()
  }

  private async perform(widget: Widget, directory: string, run: Run): Promise<WidgetSummary> {
    let temporary: string | null = null
    if (run.cancelled || this.closed || this.widgets.get(widget.workspaceId, widget.id).revision !== widget.revision) return widgetSummary(this.widgets.get(widget.workspaceId, widget.id))
    this.db.prepare('UPDATE widgets SET refresh_running=1,last_attempt_at=?,next_refresh_at=NULL,refresh_error=NULL WHERE id=?').run(this.now(), widget.id)
    this.publish(widget.workspaceId, widget.id)
    try {
      const variables = parseEnv(readProjectEnv(directory).content)
      const environment: NodeJS.ProcessEnv = {}
      for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ']) {
        if (process.env[key] !== undefined) environment[key] = process.env[key]
      }
      Object.assign(environment, variables)
      // Project variables must not alter Node's bootstrap or preload arbitrary modules.
      delete environment['NODE_OPTIONS']
      delete environment['NODE_PATH']
      await fs.mkdir(this.runnersDir, { recursive: true, mode: 0o700 })
      temporary = await fs.mkdtemp(path.join(this.runnersDir, `${widget.id}-`))
      const scriptPath = path.join(temporary, 'fetch.mjs')
      await fs.writeFile(scriptPath, widget.fetcherScript!, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      if (run.cancelled || this.closed || this.widgets.get(widget.workspaceId, widget.id).revision !== widget.revision) return widgetSummary(this.widgets.get(widget.workspaceId, widget.id))
      const output = await this.execute(scriptPath, directory, environment, run)
      let data: WidgetData
      try { data = WidgetDataSchema.parse(JSON.parse(output)) }
      catch { throw new FetcherError('Fetch script must print one valid JSON value to stdout.') }
      const credentials = Object.entries(variables).flatMap(([key, value]) => value && /TOKEN|SECRET|PASS(?:WORD)?|CREDENTIAL|PRIVATE|API[_-]?KEY|AUTH/i.test(key) ? [value] : [])
      if (containsCredential(data, credentials)) throw new FetcherError('Fetch output contained a credential value. Return display data only.')
      if (run.cancelled || this.closed || !this.canvas.getRecord(widget.workspaceId, widget.boxId)) return widgetSummary(this.widgets.get(widget.workspaceId, widget.id))
      // Recheck the binding after all async work, even if a folder change bypassed HTTP.
      if (this.requireRunnable(widget.workspaceId, widget.id).widget.revision !== widget.revision) return widgetSummary(this.widgets.get(widget.workspaceId, widget.id))
      this.db.prepare('UPDATE widgets SET data_json=?,last_success_at=?,refresh_error=NULL WHERE id=?').run(JSON.stringify(data), this.now(), widget.id)
    } catch (error) {
      if (!run.cancelled && !this.closed) this.db.prepare('UPDATE widgets SET refresh_error=? WHERE id=? AND revision=?')
        .run(error instanceof FetcherError ? error.message : 'Unable to run the fetch script. Check its source and the project .env.', widget.id, widget.revision)
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
      if (!run.cancelled && !this.closed && this.widgets.get(widget.workspaceId, widget.id).revision === widget.revision) {
        this.db.prepare('UPDATE widgets SET refresh_running=0,next_refresh_at=CASE WHEN refresh_enabled=1 THEN ?+refresh_interval_seconds*1000 ELSE NULL END WHERE id=?').run(this.now(), widget.id)
        // A terminal event may immediately trigger another manual refresh. Release
        // the completed run first, so that request cannot reuse its old promise.
        if (this.runs.get(widget.id) === run) this.runs.delete(widget.id)
        this.publish(widget.workspaceId, widget.id)
      } else {
        this.db.prepare('UPDATE widgets SET refresh_running=0,next_refresh_at=CASE WHEN refresh_enabled=1 AND next_refresh_at IS NULL THEN ?+refresh_interval_seconds*1000 ELSE next_refresh_at END WHERE id=? AND revision=?').run(this.now(), widget.id, widget.revision)
      }
    }
    return widgetSummary(this.widgets.get(widget.workspaceId, widget.id))
  }

  private execute(scriptPath: string, directory: string, environment: NodeJS.ProcessEnv, run: Run): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath], { cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
      run.child = child
      let failure: FetcherError | null = null, bytes = 0
      const chunks: Buffer[] = []
      let force: ReturnType<typeof setTimeout> | null = null
      const signal = (value: NodeJS.Signals) => {
        try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, value); else child.kill(value) } catch { /* Process has exited. */ }
      }
      run.terminate = () => {
        signal('SIGTERM')
        if (!force) { force = setTimeout(() => signal('SIGKILL'), 1000); force.unref() }
      }
      const timeout = setTimeout(() => { failure = new FetcherError('Fetch script timed out. The last successful data is still available.'); run.terminate?.() }, this.options.timeoutMs ?? 30_000)
      timeout.unref()
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > (this.options.maxOutputBytes ?? 1_000_000)) { failure = new FetcherError('Fetch output exceeded 1 MB. Return a smaller JSON response.'); run.terminate?.() }
        else chunks.push(chunk)
      })
      // Never retain or forward stderr: upstream errors can contain credentials.
      child.stderr.resume()
      child.on('error', () => { failure = new FetcherError('Unable to start the widget fetch script.') })
      child.once('close', code => {
        clearTimeout(timeout)
        if (force) clearTimeout(force)
        run.terminate = null
        run.child = null
        if (failure) reject(failure)
        else if (run.cancelled) reject(new FetcherError('Fetch cancelled.'))
        else if (code !== 0) reject(new FetcherError('Fetch script failed. Check its source and the project .env.'))
        else resolve(Buffer.concat(chunks).toString('utf8'))
      })
      if (run.cancelled) run.terminate()
    })
  }

  async stop(): Promise<void> {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const run of this.runs.values()) this.cancel(run)
    await Promise.allSettled([...this.runs.values()].map(run => run.promise))
    this.db.prepare('UPDATE widgets SET refresh_running=0,next_refresh_at=CASE WHEN refresh_enabled=1 THEN ? ELSE NULL END WHERE status=\'published\' AND fetcher_script IS NOT NULL AND next_refresh_at IS NULL').run(this.now())
  }
}
