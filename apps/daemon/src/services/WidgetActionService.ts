import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { RunWidgetActionBodySchema, WidgetDataSchema, widgetSummary, type RunWidgetActionBody, type WidgetActionResult, type WidgetData } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import type { WidgetService } from './WidgetService'
import type { WorkspaceService } from './WorkspaceService'
import { readProjectEnv } from '../fs/projectEnv'
import { conflict, HttpError, notFound } from '../errors'
import { parseWith } from '../validation'

export interface WidgetActionOptions { timeoutMs?: number; maxOutputBytes?: number; maxConcurrent?: number; maintenance?: () => boolean }
interface Receipt { request_id: string; name: string; input_hash: string; status: WidgetActionResult['status']; data_json: string | null; error: string | null }
interface Run { controller: AbortController; promise: Promise<WidgetActionResult>; workspaceId: string; widgetId: string }
const resultOf = (row: Receipt): WidgetActionResult => ({ requestId: row.request_id, name: row.name, status: row.status, data: row.data_json === null ? null : JSON.parse(row.data_json), error: row.error })
const uncertain = 'The action was interrupted. External changes may already have happened. Check the service before starting a new request.'
class ActionError extends Error {}

/** Only immutable, user-approved action scripts run here; requests never supply executable code. */
export class WidgetActionService {
  private readonly runs = new Map<string, Run>()
  private closed = false
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly db: Db, private readonly widgets: WidgetService, private readonly workspaces: WorkspaceService,
    private readonly canvas: CanvasRepo, private readonly bus: EventBus, private readonly runnersDir: string, private readonly options: WidgetActionOptions = {}) {
    // A daemon restart must never replay a write whose external outcome is unknown.
    db.prepare("UPDATE widget_action_runs SET status='unknown',error=?,finished_at=? WHERE status='running'").run(uncertain, Date.now())
    this.timer = setInterval(() => this.canvasChanged(), 1000)
    this.timer.unref()
  }

  private receipt(id: string, requestId: string): Receipt | undefined {
    return this.db.prepare<[string, string], Receipt>('SELECT * FROM widget_action_runs WHERE widget_id=? AND request_id=?').get(id, requestId)
  }

  get(workspaceId: string, id: string, requestId: string): WidgetActionResult {
    this.widgets.get(workspaceId, id)
    const row = this.receipt(id, requestId)
    if (!row) throw notFound('Widget action request')
    return resultOf(row)
  }

  private requireRunnable(workspaceId: string, id: string): string {
    if (this.closed || this.options.maintenance?.()) throw conflict('The widget action runner is paused or stopping.')
    const widget = this.widgets.get(workspaceId, id)
    const card = this.canvas.getRecord(workspaceId, widget.boxId)
    if (widget.status !== 'published' || card?.['type'] !== 'widget-box' || (card['props'] as Record<string, unknown>)?.['widgetId'] !== id) throw conflict('Only published widgets present on the canvas can run actions.')
    if (!widget.actionsEnabled) throw conflict('Widget actions are paused. Enable them in the expanded widget view.')
    const binding = this.db.prepare<[string], { actions_project_dir: string | null }>('SELECT actions_project_dir FROM widgets WHERE id=?').get(id)!
    let directory: string
    try { directory = this.workspaces.dirFor(this.workspaces.require(workspaceId)) }
    catch { throw conflict('The approved project folder is unavailable.') }
    if (binding.actions_project_dir !== directory) throw conflict('The project folder changed. Create and approve a new widget preview.')
    return directory
  }

  setEnabled(workspaceId: string, id: string, enabled: boolean) {
    const widget = this.widgets.get(workspaceId, id)
    if (widget.status !== 'published' || !widget.actions.length) throw conflict('This widget has no approved actions.')
    if (enabled) {
      const binding = this.db.prepare<[string], { actions_project_dir: string | null }>('SELECT actions_project_dir FROM widgets WHERE id=?').get(id)!
      if (binding.actions_project_dir !== this.workspaces.dirFor(this.workspaces.require(workspaceId))) throw conflict('The project folder changed. Create and approve a new widget preview.')
    }
    this.db.prepare('UPDATE widgets SET actions_enabled=? WHERE id=?').run(enabled ? 1 : 0, id)
    if (!enabled) for (const run of this.runs.values()) if (run.widgetId === id) run.controller.abort()
    const updated = widgetSummary(this.widgets.get(workspaceId, id))
    this.bus.publish({ type: 'widget.updated', widget: updated })
    return updated
  }

  projectChanged(workspaceId: string): void {
    this.db.prepare('UPDATE widgets SET actions_enabled=0,actions_project_dir=NULL WHERE workspace_id=?').run(workspaceId)
    for (const run of this.runs.values()) if (run.workspaceId === workspaceId) run.controller.abort()
    for (const widget of this.widgets.list(workspaceId).widgets) this.bus.publish({ type: 'widget.updated', widget })
  }

  canvasChanged(): void {
    for (const run of this.runs.values()) {
      try { this.requireRunnable(run.workspaceId, run.widgetId) }
      catch { run.controller.abort() }
    }
  }

  run(workspaceId: string, id: string, body: RunWidgetActionBody): Promise<WidgetActionResult> {
    body = parseWith(RunWidgetActionBodySchema, body)
    if (Buffer.byteLength(JSON.stringify(body.input)) > 65_536) throw new HttpError(413, 'Action input exceeds 64 KiB.')
    const widget = this.widgets.get(workspaceId, id)
    const inputJson = JSON.stringify(body.input, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)
    const hash = createHash('sha256').update(inputJson).digest('hex')
    const key = `${id}/${body.requestId}`
    const previous = this.receipt(id, body.requestId)
    if (previous) {
      if (previous.name !== body.name || previous.input_hash !== hash) throw conflict('This requestId was already used with a different action or input.')
      return this.runs.get(key)?.promise ?? Promise.resolve(resultOf(previous))
    }
    if (body.revision !== undefined && body.revision !== widget.revision) throw conflict('This widget was updated. Wait for the new version to load before running an action.')
    const directory = this.requireRunnable(workspaceId, id)
    const action = widget.actions.find(action => action.name === body.name)
    if (!action) throw notFound('Approved widget action')
    if ([...this.runs.values()].some(run => run.widgetId === id)) throw conflict('Another action is running for this widget. Wait for its result.')
    if (this.runs.size >= (this.options.maxConcurrent ?? 3)) throw conflict('Other widget actions are running. Try again shortly.')
    this.db.prepare("INSERT INTO widget_action_runs(widget_id,request_id,name,input_hash,status,created_at) VALUES(?,?,?,?,'running',?)").run(id, body.requestId, body.name, hash, Date.now())
    const run: Run = { controller: new AbortController(), promise: Promise.resolve(this.get(workspaceId, id, body.requestId)), workspaceId, widgetId: id }
    this.runs.set(key, run)
    run.promise = this.perform(directory, action.script, body, run).finally(() => this.runs.delete(key))
    return run.promise
  }

  private async perform(directory: string, script: string, body: RunWidgetActionBody, run: Run): Promise<WidgetActionResult> {
    let temporary: string | null = null, data: WidgetData = null, error: string | null = null
    let status: WidgetActionResult['status'] = 'succeeded'
    try {
      const variables = parseEnv(readProjectEnv(directory).content)
      const environment: NodeJS.ProcessEnv = {}
      for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ']) if (process.env[key] !== undefined) environment[key] = process.env[key]
      Object.assign(environment, variables)
      delete environment['NODE_OPTIONS']; delete environment['NODE_PATH']
      await fs.mkdir(this.runnersDir, { recursive: true, mode: 0o700 })
      temporary = await fs.mkdtemp(path.join(this.runnersDir, 'action-'))
      await fs.writeFile(path.join(temporary, 'action.mjs'), script, { mode: 0o600, flag: 'wx' })
      const bootstrap = "let raw='';for await(const chunk of process.stdin)raw+=chunk;globalThis.widgetAction=JSON.parse(raw);await import('./action.mjs');"
      await fs.writeFile(path.join(temporary, 'run.mjs'), bootstrap, { mode: 0o600, flag: 'wx' })
      this.requireRunnable(run.workspaceId, run.widgetId)
      if (run.controller.signal.aborted) throw new ActionError(uncertain)
      const output = await this.execute(path.join(temporary, 'run.mjs'), directory, environment, body, run.controller.signal)
      try { data = WidgetDataSchema.parse(JSON.parse(output)) }
      catch { throw new ActionError('Action must print exactly one JSON value. External changes may already have happened.') }
      const credentials = Object.entries(variables).flatMap(([key, value]) => value && /TOKEN|SECRET|PASS(?:WORD)?|CREDENTIAL|PRIVATE|API[_-]?KEY|AUTH/i.test(key) ? [value] : [])
      if (credentials.some(value => output.includes(value) || JSON.stringify(data).includes(JSON.stringify(value).slice(1, -1)))) throw new ActionError('Action output contained a credential value. Return display data only.')
      this.requireRunnable(run.workspaceId, run.widgetId)
      if (run.controller.signal.aborted) throw new ActionError(uncertain)
    } catch (cause) {
      data = null
      status = run.controller.signal.aborted ? 'unknown' : 'failed'
      error = run.controller.signal.aborted ? uncertain : cause instanceof ActionError ? cause.message : 'Unable to run the action. Check its script and project .env. External changes may already have happened.'
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
    }
    this.db.prepare('UPDATE widget_action_runs SET status=?,data_json=?,error=?,finished_at=? WHERE widget_id=? AND request_id=?')
      .run(status, status === 'succeeded' ? JSON.stringify(data) : null, error, Date.now(), run.widgetId, body.requestId)
    return this.get(run.workspaceId, run.widgetId, body.requestId)
  }

  private execute(scriptPath: string, directory: string, environment: NodeJS.ProcessEnv, body: RunWidgetActionBody, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath], { cwd: directory, env: environment, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
      let failure: ActionError | null = null, bytes = 0
      const chunks: Buffer[] = []
      let force: ReturnType<typeof setTimeout> | null = null
      const kill = (value: NodeJS.Signals) => { try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, value); else child.kill(value) } catch { /* Already exited. */ } }
      const terminate = () => { kill('SIGTERM'); if (!force) { force = setTimeout(() => kill('SIGKILL'), 1000); force.unref() } }
      signal.addEventListener('abort', terminate, { once: true })
      const timer = setTimeout(() => { failure = new ActionError('Action timed out. External changes may already have happened. Check before retrying.'); terminate() }, this.options.timeoutMs ?? 30_000)
      timer.unref()
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > (this.options.maxOutputBytes ?? 1_000_000)) { failure = new ActionError('Action output exceeded its limit. External changes may already have happened.'); terminate() }
        else chunks.push(chunk)
      })
      child.stderr.resume() // Never retain or forward potentially credential-bearing logs.
      child.stdin.on('error', () => {}) // A script may exit before reading input.
      child.on('error', () => { failure = new ActionError('Unable to start the widget action script.') })
      child.once('close', code => {
        clearTimeout(timer); if (force) clearTimeout(force)
        signal.removeEventListener('abort', terminate)
        if (failure) reject(failure)
        else if (signal.aborted) reject(new ActionError(uncertain))
        else if (code !== 0) reject(new ActionError('Action script failed. External changes may already have happened. Check before retrying.'))
        else resolve(Buffer.concat(chunks).toString('utf8'))
      })
      child.stdin.end(JSON.stringify({ input: body.input, requestId: body.requestId }))
      if (signal.aborted) terminate()
    })
  }

  async stop(): Promise<void> {
    this.closed = true
    clearInterval(this.timer)
    for (const run of this.runs.values()) run.controller.abort()
    await Promise.allSettled([...this.runs.values()].map(run => run.promise))
  }
}
