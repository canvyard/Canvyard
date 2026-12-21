import { createHash, randomUUID } from 'node:crypto'
import { nanoid } from 'nanoid'
import { activityForStatus, normalizeActivity, sameActivity, type AgentActivity, type ActivityUpdate, DelegationSchema, type AgentDelivery, type AgentSession, type CanvasRecord, type Delegation, type SubagentStatus, type SubagentTask, type SubagentsResponse } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { SessionRepo } from '../db/repos/sessions'
import type { EventBus } from '../events/bus'
import type { SessionManager } from '../runtime/SessionManager'
import type { AgentCommunicationService } from './AgentCommunicationService'
import type { NativeTarget } from '../runtime/NativeControl'
import type { NativeSubagentEvent } from '../runtime/nativeSubagents'
import type { RolePresetService } from './RolePresetService'
import type { WorkspaceService } from './WorkspaceService'
import { conflict, notFound } from '../errors'

interface Row {
  id: string; workspace_id: string; parent_box_id: string; child_box_id: string; root_box_id: string
  depth: number; request_id: string; task_key: string; title: string; task: string; status: SubagentStatus
  native_provider: NativeSubagentEvent['provider'] | null; native_aliases_json: string; native_draft: string; native_run_id: string | null; native_agent_id: string | null; native_task_id: string | null
  delivery_id: string | null; result_delivery_id: string | null; created_at: number; error: string | null
  native_status_unknown: number; native_last_turn: string; auto_archived_turn: string | null; auto_archive_records_json: string | null
}
const propsOf = (record: CanvasRecord) => record['props'] as Record<string, unknown> ?? {}
const number = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
const index = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '')}V`

export class SubagentService {
  private activities = new Map<string, AgentActivity>()
  private manager: SessionManager | null = null
  private off: (() => void) | null = null
  private closed = false
  private archiveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private readonly db: Db, private readonly canvas: CanvasRepo, private readonly sessions: SessionRepo, private readonly communications: AgentCommunicationService, private readonly bus: EventBus, private readonly workspaces: WorkspaceService, private readonly roles?: RolePresetService) {}
  attach(manager: SessionManager) { this.manager = manager }
  start() {
    const interruptedControls = this.db.prepare<[], { workspace_id: string; child_box_id: string }>("SELECT DISTINCT t.workspace_id,t.child_box_id FROM native_controls c JOIN subagent_tasks t ON t.id=c.task_id WHERE c.state IN ('pending','queued','stopping')").all()
    this.db.transaction(() => {
      this.db.prepare("UPDATE native_controls SET state='failed',error='The daemon restarted before control delivery was confirmed. Inspect the task before retrying.' WHERE state IN ('pending','queued','stopping')").run()
      for (const task of interruptedControls) {
        const child = this.sessions.findActiveByBox(task.workspace_id, task.child_box_id)
        if (child) this.sessions.addMessage({ id: nanoid(16), sessionId: child.id, role: 'system', content: 'The daemon restarted before this native control was confirmed. It was not replayed. Inspect the task before retrying.', createdAt: Date.now() })
      }
    })()
    // Missing lifecycle events are unavailable observations, not reported task failures.
    this.db.prepare("UPDATE subagent_tasks SET status='cancelled',native_status_unknown=1,error=NULL WHERE native_provider IS NOT NULL AND (status IN ('queued','running') OR error IN ('The CLI ended before a final native task status was observed.','The daemon restarted before a final native status was observed.'))").run()
    this.reconcileArchived()
    this.off = this.bus.subscribe(event => {
      if (event.type === 'session.restored') { this.cancelArchive(event.session.workspaceId, event.session.boxId); return }
      if (event.type === 'agent.task.completed') {
        const row = this.db.prepare<[string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND child_box_id=?').get(event.workspaceId, event.boxId)
        if (row?.status === 'completed') this.scheduleArchive(row.id)
        return
      }
      if (event.type !== 'agent.delivery' || this.closed) return
      const row = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE delivery_id=?').get(event.delivery.id)
      if (!row) return
      const status: SubagentStatus = ({ queued: 'queued', running: 'running', delivered: 'completed', failed: 'needs_attention', cancelled: 'cancelled' } as const)[event.delivery.status]
      this.db.prepare('UPDATE subagent_tasks SET status=?,error=? WHERE id=?').run(status, event.delivery.error, row.id)
      if (status === 'completed') this.returnResult(row, event.delivery)
      else if (status === 'needs_attention') this.notifyParent(row, `Sub-agent ${row.title} needs attention. Open its chat or retry its failed task from Connections & inbox.`)
      this.publish(row.id)
      if (status === 'completed') this.scheduleArchive(row.id)
    })
    for (const row of this.db.prepare<[], Row>("SELECT * FROM subagent_tasks WHERE status='completed' AND error IS NULL").all()) this.scheduleArchive(row.id)
  }
  stop() { this.closed = true; this.off?.(); this.off = null; for (const timer of this.archiveTimers.values()) clearTimeout(timer); this.archiveTimers.clear() }
  cancelArchive(workspaceId: string, boxId: string) {
    const row = this.db.prepare<[string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND child_box_id=?').get(workspaceId, boxId)
    if (!row) return
    const timer = this.archiveTimers.get(row.id)
    if (timer) clearTimeout(timer)
    this.archiveTimers.delete(row.id)
    this.db.prepare('UPDATE subagent_tasks SET auto_archived_turn=NULL,auto_archive_records_json=NULL WHERE id=?').run(row.id)
  }
  private scheduleArchive(id: string) {
    if (this.closed || this.archiveTimers.has(id)) return
    const timer = setTimeout(() => { this.archiveTimers.delete(id); void this.archiveCompleted(id) }, 1000)
    timer.unref(); this.archiveTimers.set(id, timer)
  }
  private async archiveCompleted(id: string) {
    if (this.closed || !this.manager) return
    const row = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE id=?').get(id)
    if (!row || row.status !== 'completed' || row.native_status_unknown || row.error) return
    const child = this.sessions.findActiveByBox(row.workspace_id, row.child_box_id)
    if (!child || this.canvas.getRecord(row.workspace_id, row.child_box_id)?.['type'] !== 'agent-box') return
    // Results must reach the parent before their route disappears. Never stop a
    // follow-up or nested task just to tidy the canvas.
    const result = row.result_delivery_id ? this.communications.get(row.result_delivery_id) : null
    if (!row.native_provider && (!result || !['queued','running','delivered'].includes(result.status))) return
    if (this.manager.boxBusy(row.workspace_id, row.child_box_id) || (result && result.status !== 'delivered') ||
      this.list(row.workspace_id).tasks.some(task => task.parentBoxId === row.child_box_id) ||
      this.db.prepare("SELECT 1 FROM native_controls WHERE task_id=? AND state IN ('pending','queued','stopping')").get(id)) {
      this.scheduleArchive(id); return
    }
    const records = this.list(row.workspace_id).records.filter(record => record.id === row.child_box_id || (record['meta'] as Record<string, unknown> | undefined)?.['subagentTaskId'] === id || record.id.startsWith(`binding:subagent-${id}-`))
    this.db.prepare('UPDATE subagent_tasks SET auto_archived_turn=?,auto_archive_records_json=? WHERE id=?').run(row.native_last_turn, JSON.stringify(records), id)
    try { await this.manager.settle(child.id, true) }
    catch { this.cancelArchive(row.workspace_id, row.child_box_id) }
  }
  private reconcileArchived(workspaceId?: string) {
    const rows = workspaceId
      ? this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND auto_archived_turn IS NOT NULL').all(workspaceId)
      : this.db.prepare<[], Row>('SELECT * FROM subagent_tasks WHERE auto_archived_turn IS NOT NULL').all()
    for (const row of rows) {
      if (this.sessions.findActiveByBox(row.workspace_id, row.child_box_id)) continue
      const removed = this.canvas.removeShapeWithBindings(row.workspace_id, row.child_box_id)
      removed.push(...this.canvas.removeShapeWithBindings(row.workspace_id, `shape:subagent-${row.id}-link`))
      if (removed.length && !this.closed) this.bus.publish({ type: 'subagent.updated', task: this.convert(row), removedRecordIds: removed })
    }
  }
  private convert(row: Row): SubagentTask {
    const active = this.sessions.findActiveByBox(row.workspace_id, row.child_box_id)
    const preview = active ? this.db.prepare<[string], { content: string }>("SELECT content FROM messages WHERE session_id=? AND role='agent' ORDER BY rowid DESC LIMIT 1").get(active.id)?.content.slice(0, 500) ?? '' : ''
    return { id: row.id, workspaceId: row.workspace_id, parentBoxId: row.parent_box_id, childBoxId: row.child_box_id, rootBoxId: row.root_box_id, depth: row.depth,
      title: row.title, task: row.task, status: row.native_status_unknown ? 'unknown' : row.status, deliveryId: row.delivery_id, resultDeliveryId: row.result_delivery_id, createdAt: row.created_at, error: row.error, preview: row.native_draft.slice(0, 500) || preview, ...(row.native_provider ? { nativeProvider: row.native_provider, streamingText: row.native_draft, activity: this.nativeActivity(row) } : {}) }
  }
  private nativeActivity(row: Row): AgentActivity {
    if (row.status === 'running') return this.activities.get(row.id) ?? activityForStatus('working', row.created_at)
    return activityForStatus(row.status === 'needs_attention' ? 'needs_attention' : 'idle', row.created_at)
  }
  private setActivity(row: Row, update: ActivityUpdate) {
    if (!['running', 'queued'].includes(row.status)) update = activityForStatus(row.status === 'needs_attention' ? 'needs_attention' : 'idle', Date.now())
    const activity = normalizeActivity(update, Date.now())
    if (sameActivity(this.activities.get(row.id), activity)) return
    this.activities.set(row.id, activity)
    const child = this.sessions.findActiveByBox(row.workspace_id, row.child_box_id)
    if (child && !this.closed) this.bus.publish({ type: 'session.activity', sessionId: child.id, workspaceId: row.workspace_id, boxId: row.child_box_id, activity })
  }
  private publish(id: string, records?: CanvasRecord[]) {
    const row = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE id=?').get(id)
    if (row && !this.closed) this.bus.publish({ type: 'subagent.updated', task: this.convert(row), ...(records ? { records } : {}) })
  }
  forChild(workspaceId: string, childBoxId: string): SubagentTask | null {
    const row = this.db.prepare<[string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND child_box_id=?').get(workspaceId, childBoxId)
    return row ? this.convert(row) : null
  }
  list(workspaceId: string): SubagentsResponse {
    const rows = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? ORDER BY created_at,rowid').all(workspaceId)
      .filter(row => this.canvas.getRecord(workspaceId, row.child_box_id)?.['type'] === 'agent-box')
    const ids = new Set(rows.flatMap(row => [row.child_box_id, `shape:subagent-${row.id}-link`, `binding:subagent-${row.id}-start`, `binding:subagent-${row.id}-end`]))
    return { tasks: rows.map(row => this.convert(row)), records: this.canvas.getSnapshot(workspaceId).records.filter(record => ids.has(record.id)) }
  }

  delegate(parent: AgentSession, requestId: string, action: Delegation, delivery?: AgentDelivery, native?: NativeSubagentEvent): SubagentTask {
    if (!native) action = DelegationSchema.parse(action)
    const previous = this.db.prepare<[string, string, string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND parent_box_id=? AND request_id=? AND task_key=?').get(parent.workspaceId, parent.boxId, requestId, action.key)
    if (previous) return this.convert(previous) // Never recreate a child the user removed or settled.
    const source = this.canvas.getRecord(parent.workspaceId, parent.boxId)
    if (source?.['type'] !== 'agent-box' || this.sessions.get(parent.id)?.lifecycle !== 'active') throw notFound('Parent agent')
    if (!native && this.db.prepare('SELECT 1 FROM subagent_tasks WHERE workspace_id=? AND child_box_id=?').get(parent.workspaceId, parent.boxId)) throw conflict('Sub-agents cannot delegate another level. Return the task to the parent coordinator.')
    const existing = this.list(parent.workspaceId).tasks.filter(task => task.parentBoxId === parent.boxId)
    if (!native && existing.length >= 12) throw conflict('This parent has twelve child boxes. Settle or remove a finished child before delegating more work.')
    if (!native && existing.filter(task => this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE id=?').get(task.id)?.request_id === requestId).length >= 3) throw conflict('Delegate at most three tasks per turn.')
    const parentTask = this.forChild(parent.workspaceId, parent.boxId)
    if (native && (existing.length >= 64 || (parentTask?.depth ?? 0) >= 8)) throw conflict('Native visualization limit reached (64 children per parent, eight levels).')
    const snapshot = this.canvas.getSnapshot(parent.workspaceId)
    if (!snapshot.schema) throw conflict('Save the canvas before delegating a task.')
    const props = propsOf(source), id = nanoid(16), childBoxId = `shape:subagent-${id}`, edgeId = `shape:subagent-${id}-link`, sessionId = nanoid(16)
    const parentId = source['parentId']
    if (typeof parentId !== 'string') throw conflict('Parent agent is no longer on the canvas.')
    let x = number(source['x'], 0) + number(props['w'], 320) + 72, y = number(source['y'], 0)
    const siblings = snapshot.records.filter(record => record.typeName === 'shape' && record['parentId'] === parentId && record['type'] !== 'arrow')
    const container = this.canvas.getRecord(parent.workspaceId, parentId)
    const containerProps = container ? propsOf(container) : {}
    const frame = container?.['type'] === 'frame'
    if (frame) x = Math.max(12, Math.min(x, number(containerProps['w'], 800) - 272))
    while (siblings.some(record => {
      const p = propsOf(record)
      return x < number(record['x'], 0) + number(p['w'], 320) + 16 && x + 276 > number(record['x'], 0) && y < number(record['y'], 0) + number(p['h'], 260) + 16 && y + 196 > number(record['y'], 0)
    })) y += 212
    if (frame) y = Math.max(12, Math.min(y, number(containerProps['h'], 600) - 192))
    const color = typeof props['color'] === 'string' ? props['color'] : 'violet'
    const childProps = { w: 260, h: 180, title: action.title, color, status: 'idle', sessionId, lastPreview: '',
      requirements: `${this.workspaces.readSoul(parent.workspaceId, parent.boxId, this.canvas).content}\n\nDelegated task: ${action.task}`.trim(),
      hermesProfile: native ? parent.hermesProfile ?? '' : props['hermesProfile'] ?? '', fallbackHermesProfile: props['fallbackHermesProfile'] ?? '',
      provider: native?.provider ?? props['provider'] ?? parent.cliProvider ?? '', model: native ? '' : props['model'] ?? '', reasoningEffort: native ? '' : props['reasoningEffort'] ?? '',
      fallbackProvider: props['fallbackProvider'] ?? '', fallbackModel: props['fallbackModel'] ?? '', fallbackReasoningEffort: props['fallbackReasoningEffort'] ?? '' }
    const base = { typeName: 'shape', parentId, rotation: 0, isLocked: false, opacity: 1 }
    const records: CanvasRecord[] = [
      { ...base, id: childBoxId, type: 'agent-box', index: index('a2'), x, y, props: childProps, meta: { subagentTaskId: id, subagentParentBoxId: parent.boxId, ...(native ? { nativeSubagent: native.provider } : {}) } },
      { ...base, id: edgeId, type: 'arrow', index: index('a0'), x: number(source['x'], 0), y: number(source['y'], 0), meta: { subagentTaskId: id }, props: {
        kind: 'arc', elbowMidPoint: 0.5, dash: 'solid', size: 's', fill: 'none', color, labelColor: color, bend: 0,
        start: { x: number(props['w'], 320), y: number(props['h'], 260) / 2 }, end: { x: x - number(source['x'], 0), y: y - number(source['y'], 0) + 90 },
        arrowheadStart: 'arrow', arrowheadEnd: 'arrow', richText: { type: 'doc', content: [{ type: 'paragraph' }] }, labelPosition: 0.5, font: 'sans', scale: 1,
      } },
      ...(['start', 'end'] as const).map(terminal => ({ id: `binding:subagent-${id}-${terminal}`, typeName: 'binding', type: 'arrow', fromId: edgeId, toId: terminal === 'start' ? parent.boxId : childBoxId,
        props: { terminal, normalizedAnchor: { x: terminal === 'start' ? 1 : 0, y: 0.5 }, isExact: false, isPrecise: true, snap: 'none' }, meta: {} })),
    ]
    this.db.transaction(() => {
      this.canvas.applyChanges(parent.workspaceId, { schema: snapshot.schema!, put: records, removed: [] })
      this.sessions.create({ id: sessionId, workspaceId: parent.workspaceId, boxId: childBoxId, title: action.title, color,
        cliProvider: String(childProps.provider) || null, model: String(childProps.model), reasoningEffort: String(childProps.reasoningEffort) })
      this.db.prepare("INSERT INTO subagent_tasks(id,workspace_id,parent_box_id,child_box_id,root_box_id,depth,request_id,task_key,title,task,status,created_at) VALUES(?,?,?,?,?,?,?, ?,?,?,'queued',?)")
        .run(id, parent.workspaceId, parent.boxId, childBoxId, parentTask?.rootBoxId ?? parent.boxId, (parentTask?.depth ?? 0) + 1, requestId, action.key, action.title, action.task, Date.now())
      if (native) {
        this.db.prepare('UPDATE subagent_tasks SET native_provider=?,native_aliases_json=? WHERE id=?').run(native.provider, JSON.stringify([native.id, ...(native.aliases ?? [])]), id)
      } else {
        this.roles?.inherit(parent.workspaceId, parent.boxId, childBoxId)
        const queued = this.communications.enqueue(parent.workspaceId, parent.boxId, { to: childBoxId, kind: 'handoff', message: action.task }, 'agent', `subagent:${requestId}:${action.key}`, delivery)
        this.db.prepare('UPDATE subagent_tasks SET delivery_id=? WHERE id=?').run(queued.id, id)
      }
    })()
    this.publish(id, records)
    return this.convert(this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE id=?').get(id)!)
  }

  hasLiveNative(owner: AgentSession): boolean {
    const prefix = `native:${owner.id}:`
    return Boolean(this.db.prepare("SELECT 1 FROM subagent_tasks WHERE workspace_id=? AND substr(request_id,1,length(?))=? AND native_provider IS NOT NULL AND status IN ('queued','running') LIMIT 1").get(owner.workspaceId, prefix, prefix))
  }
  promptSession(owner: AgentSession, provider: 'codex' | 'claude' | 'agy' | 'hermes', scope: string, id: string): AgentSession {
    if (this.sessions.getResumeId(owner.id) !== scope || owner.cliProvider !== provider) throw conflict('The native conversation changed before this prompt arrived.')
    const requestId = `native:${owner.id}:${provider}:${scope}`
    let row = this.db.prepare<[string, string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND request_id=? AND EXISTS (SELECT 1 FROM json_each(native_aliases_json) WHERE value=?)').get(owner.workspaceId, requestId, id)
    if (!row) {
      this.nativeEvent(owner, { provider, scope, id, status: 'running' })
      row = this.db.prepare<[string, string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND request_id=? AND EXISTS (SELECT 1 FROM json_each(native_aliases_json) WHERE value=?)').get(owner.workspaceId, requestId, id)
    }
    const session = row ? this.sessions.findActiveByBox(owner.workspaceId, row.child_box_id) : null
    if (!session || !row || !['queued', 'running', 'needs_attention'].includes(row.status) || this.canvas.getRecord(owner.workspaceId, session.boxId)?.['type'] !== 'agent-box') throw conflict('The requesting native child is no longer available.')
    return session
  }
  nativeTarget(workspaceId: string, childBoxId: string): { task: SubagentTask; owner: AgentSession; target: NativeTarget } {
    const row = this.db.prepare<[string, string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=? AND child_box_id=?').get(workspaceId, childBoxId)
    if (!row?.native_provider || this.canvas.getRecord(workspaceId, childBoxId)?.['type'] !== 'agent-box' || !this.sessions.findActiveByBox(workspaceId, childBoxId)) throw notFound('Native sub-agent')
    const match = /^native:([^:]+):(codex|claude|agy|hermes):(.+)$/.exec(row.request_id)
    const owner = match ? this.sessions.get(match[1]!) : null
    if (!owner || owner.workspaceId !== workspaceId || owner.lifecycle !== 'active' || this.canvas.getRecord(workspaceId, owner.boxId)?.['type'] !== 'agent-box') throw conflict('The owning native session is no longer available.')
    if (owner.cliProvider !== row.native_provider || this.sessions.getResumeId(owner.id) !== match![3]) throw conflict('The parent has changed native conversations. This task can no longer be controlled from this project.')
    return { task: this.convert(row), owner, target: { provider: row.native_provider, scope: match![3]!, id: row.task_key, agentId: row.native_agent_id, taskId: row.native_task_id } }
  }

  /** Native tasks are observed conversations; only their owning parent CLI executes them. */
  nativeEvent(root: AgentSession, event: NativeSubagentEvent, turnId = ''): void {
    if (this.closed || !event.id || event.id.length > 256 || !event.scope || event.scope.length > 256) return
    if (!this.canvas.getRecord(root.workspaceId, root.boxId) || this.sessions.get(root.id)?.lifecycle !== 'active') return
    const requestId = `native:${root.id}:${event.provider}:${event.scope}`
    const find = (ids: string[]) => this.db.prepare<[string, string, string], Row>(`SELECT * FROM subagent_tasks WHERE workspace_id=? AND request_id=? AND EXISTS (SELECT 1 FROM json_each(native_aliases_json) WHERE value IN (SELECT value FROM json_each(?)))`).get(root.workspaceId, requestId, JSON.stringify(ids))
    const aliases = [...new Set([event.id, ...(event.aliases ?? [])])].filter(id => id && id.length <= 256).slice(0, 32)
    let row = find(aliases)
    if (!row) {
      if (event.existingOnly) return
      let parent = root
      if (event.parentId && event.parentId !== event.scope && !aliases.includes(event.parentId)) {
        let parentRow = find([event.parentId])
        if (!parentRow) {
          this.nativeEvent(root, { provider: event.provider, scope: event.scope, id: event.parentId, title: 'Native coordinator' })
          parentRow = find([event.parentId])
        }
        if (!parentRow) return
        const observedParent = this.sessions.findActiveByBox(root.workspaceId, parentRow.child_box_id)
        if (!observedParent) return
        parent = observedParent
      }
      const providerName = { codex: 'Codex', claude: 'Claude', agy: 'Antigravity', hermes: 'Hermes' }[event.provider]
      const task = this.delegate(parent, requestId, { key: event.id, title: (event.title || `${providerName} task`).slice(0, 120), task: (event.prompt || 'Native CLI delegated task. Showing the events exposed by its parent.').slice(0, 20_000) }, undefined, event)
      row = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE id=?').get(task.id)!
    }
    if (event.agentId) this.db.prepare('UPDATE subagent_tasks SET native_agent_id=? WHERE id=?').run(event.agentId, row.id)
    if (event.taskId) this.db.prepare('UPDATE subagent_tasks SET native_task_id=? WHERE id=?').run(event.taskId, row.id)
    if (event.runId && row.native_run_id && event.runId < row.native_run_id) return // Ignore a late notification from an earlier resumed run.
    const newRun = Boolean(event.runId && event.runId !== row.native_run_id)
    if (event.runId) this.db.prepare('UPDATE subagent_tasks SET native_run_id=? WHERE id=?').run(event.runId, row.id)
    // Automatic archival is reversible for a genuinely new native run. Explicit
    // deletion/settlement and replayed events remain durable dismissals.
    let session = this.sessions.findActiveByBox(root.workspaceId, row.child_box_id)
    if (!session && row.auto_archived_turn !== null && event.status === 'running' && (newRun || turnId && turnId !== row.auto_archived_turn)) {
      const archived = this.sessions.listByWorkspace(root.workspaceId, 'settled').find(item => item.boxId === row!.child_box_id)
      if (archived && this.manager) {
        const records = JSON.parse(row.auto_archive_records_json || '[]') as CanvasRecord[]
        this.manager.restore(archived.id)
        const snapshot = this.canvas.getSnapshot(root.workspaceId)
        const missing = records.filter(record => !this.canvas.getRecord(root.workspaceId, record.id))
        this.canvas.applyChanges(root.workspaceId, { schema: snapshot.schema ?? {}, put: missing, removed: [] })
        session = this.sessions.findActiveByBox(root.workspaceId, row.child_box_id)
        this.publish(row.id, records)
      }
    }
    if (!session || this.canvas.getRecord(root.workspaceId, row.child_box_id)?.['type'] !== 'agent-box') return
    if (event.activity && !event.status && !event.message && event.delta === undefined && !event.title && !event.prompt && !event.delivery) { this.setActivity(row, event.activity); return }
    const merged = [...new Set([...JSON.parse(row.native_aliases_json) as string[], ...aliases])].slice(0, 128)
    const resuming = event.status === 'running' && (row.status !== 'running' || newRun)
    if (resuming && row.native_draft.trim()) {
      const id = createHash('sha256').update(`${row.id}:partial:${turnId}:${row.native_draft}`).digest('hex')
      if (!this.db.prepare('SELECT 1 FROM messages WHERE id=?').get(id)) {
        const message = this.sessions.addMessage({ id, sessionId: session.id, role: 'agent', content: `${row.native_draft}\n\n[Previous native run interrupted]`, createdAt: Date.now() })
        this.bus.publish({ type: 'chat.message', message, workspaceId: root.workspaceId, boxId: row.child_box_id })
      }
    }
    const previousDraft = resuming ? '' : row.native_draft
    const draft = event.delta !== undefined ? (previousDraft + event.delta).slice(0, 100_000) : event.message?.role === 'agent' ? '' : previousDraft
    const status = event.observationUnknown ? 'cancelled' : event.status === 'cancelled' && row.status === 'completed' ? row.status : event.status ?? row.status
    const error = status === 'needs_attention' ? event.message?.content || row.error || 'Native task needs attention. Review its parent chat.' : event.status ? null : row.error
    this.db.prepare('UPDATE subagent_tasks SET status=?,error=?,native_aliases_json=?,native_draft=?,native_status_unknown=?,native_last_turn=? WHERE id=?').run(status, error, JSON.stringify(merged), draft, event.observationUnknown ? 1 : event.status ? 0 : row.native_status_unknown, turnId || row.native_last_turn, row.id)
    if (event.title || event.prompt) {
      // Keep user-edited box labels and geometry; refresh task metadata only.
      this.db.prepare('UPDATE subagent_tasks SET title=?,task=? WHERE id=?').run((event.title || row.title).slice(0, 120), (event.prompt || row.task).slice(0, 20_000), row.id)
    }
    if (event.status && !['running', 'queued'].includes(event.status)) this.db.prepare("UPDATE native_controls SET state='sent' WHERE task_id=? AND action='stop' AND state IN ('pending','stopping')").run(row.id)
    if (event.message?.content.trim()) {
      const id = createHash('sha256').update(`${row.id}:${turnId}:${event.message.id}`).digest('hex')
      const last = this.sessions.listMessages(session.id).at(-1)
      const echoedControl = event.message.role === 'user' && Boolean(this.db.prepare('SELECT 1 FROM native_controls c JOIN messages m ON m.id=c.message_id WHERE c.task_id=? AND m.content=?').get(row.id, event.message.content))
      const repeatedReply = event.message.role === 'agent' && last?.role === 'agent' && last.content === event.message.content
      if (!echoedControl && !repeatedReply && !this.db.prepare('SELECT 1 FROM messages WHERE id=?').get(id)) {
        const message = this.sessions.addMessage({ id, sessionId: session.id, role: event.message.role, content: event.message.content.slice(0, 100_000), createdAt: Date.now() })
        this.bus.publish({ type: 'chat.message', message, workspaceId: root.workspaceId, boxId: row.child_box_id })
      }
    }
    if (event.activity) this.setActivity({ ...row, status }, event.activity)
    else if (newRun || status !== row.status || !['running', 'queued'].includes(status)) this.setActivity({ ...row, status }, activityForStatus(this.nativeStatus(status), Date.now()))
    this.bus.publish({ type: 'chat.stream', sessionId: session.id, workspaceId: root.workspaceId, boxId: row.child_box_id, text: draft })
    this.bus.publish({ type: 'session.status', sessionId: session.id, workspaceId: root.workspaceId, boxId: row.child_box_id, status: this.nativeStatus(status) })
    this.publish(row.id)
    const completedBox = this.canvas.getRecord(root.workspaceId, row.child_box_id)
    if (status === 'completed' && ['queued', 'running'].includes(row.status) && completedBox?.['type'] === 'agent-box') this.bus.publish({ type: 'agent.task.completed', id: `native:${row.id}:${randomUUID()}`, workspaceId: root.workspaceId, boxId: row.child_box_id, sessionId: session.id,
      title: typeof propsOf(completedBox)['title'] === 'string' ? String(propsOf(completedBox)['title']) : row.title, completedAt: Date.now() })
    if (status === 'completed' && (row.status !== 'completed' || newRun || row.native_status_unknown)) this.scheduleArchive(row.id)
  }
  nativeStatus(status: SubagentStatus) { return status === 'running' || status === 'queued' ? 'working' as const : status === 'needs_attention' ? 'needs_attention' as const : 'idle' as const }
  finishNative(workspaceId: string, parentBoxId: string, status: 'unknown' | 'cancelled' = 'unknown') {
    const parent = this.sessions.findActiveByBox(workspaceId, parentBoxId)
    if (!parent) return
    const rows = this.db.prepare<[string, string, string], Row>("SELECT * FROM subagent_tasks WHERE workspace_id=? AND substr(request_id,1,length(?))=? AND native_provider IS NOT NULL").all(workspaceId, `native:${parent.id}:`, `native:${parent.id}:`)
    for (const row of rows) {
      const cancelled = this.db.prepare("UPDATE native_controls SET state='failed',error='The owning session stopped or disconnected before this control was confirmed.' WHERE task_id=? AND state IN ('pending','queued','stopping')").run(row.id).changes
      if (cancelled) {
        const child = this.sessions.findActiveByBox(workspaceId, row.child_box_id)
        if (child) {
          const message = this.sessions.addMessage({ id: nanoid(16), sessionId: child.id, role: 'system', content: 'Pending native control cancelled: the owning session stopped or disconnected before confirmation.', createdAt: Date.now() })
          this.bus.publish({ type: 'chat.message', message, workspaceId, boxId: row.child_box_id })
        }
      }
      if (!['running', 'queued'].includes(row.status)) continue
      const error = status === 'cancelled' ? 'The parent stopped observing this task.' : null
      // The persisted cancelled status ends observation. The public unknown status
      // avoids claiming that the task succeeded, failed, or was stopped.
      this.db.prepare('UPDATE subagent_tasks SET status=?,native_status_unknown=?,error=? WHERE id=?').run('cancelled', status === 'unknown' ? 1 : 0, error, row.id)
      this.setActivity({ ...row, status }, activityForStatus(this.nativeStatus(status), Date.now()))
      const child = this.sessions.findActiveByBox(workspaceId, row.child_box_id)
      if (child) this.bus.publish({ type: 'session.status', sessionId: child.id, workspaceId, boxId: child.boxId, status: this.nativeStatus(status) })
      this.publish(row.id)
    }
  }

  private returnResult(row: Row, delivery: AgentDelivery) {
    if (row.result_delivery_id) return
    const child = this.sessions.findActiveByBox(row.workspace_id, row.child_box_id)
    const results = child ? this.sessions.listMessages(child.id).filter(message => message.role === 'agent' && message.deliveryId === delivery.id).map(message => message.content).join('\n\n') : ''
    try {
      if (!results.trim()) throw conflict('No child reply was available. Open its chat to review the task.')
      const returned = this.communications.enqueue(row.workspace_id, row.child_box_id, { to: row.parent_box_id, kind: 'message', message: `Sub-agent ${row.title} completed its task.\n\n${results}`.slice(0, 20_000) }, 'agent', `subagent-result:${row.id}`, delivery)
      this.db.prepare('UPDATE subagent_tasks SET result_delivery_id=? WHERE id=?').run(returned.id, row.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to return child result. Open its chat.'
      this.db.prepare('UPDATE subagent_tasks SET error=? WHERE id=?').run(message, row.id)
      this.notifyParent(row, `Sub-agent ${row.title} finished; its result remains in its chat. ${message}`)
    }
  }
  private notifyParent(row: Row, content: string) {
    const parent = this.sessions.findActiveByBox(row.workspace_id, row.parent_box_id)
    if (!parent || !this.canvas.getRecord(row.workspace_id, row.parent_box_id)) return
    const message = this.sessions.addMessage({ id: nanoid(16), sessionId: parent.id, role: 'system', content, createdAt: Date.now() })
    this.bus.publish({ type: 'chat.message', message, workspaceId: row.workspace_id, boxId: row.parent_box_id })
  }
  async stopChildren(workspaceId: string, parentBoxId: string) {
    this.finishNative(workspaceId, parentBoxId, 'cancelled')
    for (const task of this.list(workspaceId).tasks.filter(task => task.parentBoxId === parentBoxId && !task.nativeProvider)) {
      this.communications.stopped(workspaceId, task.childBoxId, true)
      const session = this.sessions.findActiveByBox(workspaceId, task.childBoxId)
      if (session && this.manager?.boxBusy(workspaceId, task.childBoxId)) await this.manager.stopBox(workspaceId, task.childBoxId)
    }
  }
  async canvasChanged(workspaceId: string) {
    // A disconnected tab can flush an older snapshot after automatic removal.
    // The settled registry wins until an explicit restore/new native run occurs.
    this.reconcileArchived(workspaceId)
    const rows = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=?').all(workspaceId)
    for (const row of rows) {
      if (this.canvas.getRecord(workspaceId, row.child_box_id)?.['type'] === 'agent-box' && this.canvas.getRecord(workspaceId, row.parent_box_id)?.['type'] === 'agent-box') continue
      if (row.native_provider && this.canvas.getRecord(workspaceId, row.parent_box_id)?.['type'] !== 'agent-box') this.finishNative(workspaceId, row.parent_box_id, 'cancelled')
      if (row.native_provider && ['queued', 'running'].includes(row.status)) {
        this.db.prepare("UPDATE subagent_tasks SET status='cancelled',error='The native task or its parent was removed from the canvas.' WHERE id=?").run(row.id)
        this.publish(row.id)
      }
      this.communications.stopped(workspaceId, row.child_box_id, true)
      const session = this.sessions.findActiveByBox(workspaceId, row.child_box_id)
      if (session && this.manager?.boxBusy(workspaceId, row.child_box_id)) await this.manager.stop(session.id)
    }
    this.removeOrphanLinks(workspaceId)
  }
  removeOrphanLinks(workspaceId: string, publish = true): string[] {
    const removed: string[] = []
    const rows = this.db.prepare<[string], Row>('SELECT * FROM subagent_tasks WHERE workspace_id=?').all(workspaceId)
    for (const row of rows) {
      if (this.canvas.getRecord(workspaceId, row.child_box_id)?.['type'] === 'agent-box' && this.canvas.getRecord(workspaceId, row.parent_box_id)?.['type'] === 'agent-box') continue
      const ids = this.canvas.removeShapeWithBindings(workspaceId, `shape:subagent-${row.id}-link`)
      removed.push(...ids)
      if (publish && ids.length && !this.closed) this.bus.publish({ type: 'subagent.updated', task: this.convert(row), removedRecordIds: ids })
    }
    return removed
  }
}
