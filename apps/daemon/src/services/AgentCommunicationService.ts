import { createHash } from 'node:crypto'
import { nanoid } from 'nanoid'
import { AgentActionSchema, directedAgentLinks, summarizeAgentActivity, type AgentAction, type AgentCommunicationState, type AgentConversation, type AgentConversationEntry, type AgentDelivery, type AgentDeliverySummary } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import type { SessionManager } from '../runtime/SessionManager'
import { conflict, notFound } from '../errors'
import { boxExecutionConfig } from '../runtime/fallback'

interface DeliveryRow {
  project_chat_id?: string | null
  id: string; workspace_id: string; from_box_id: string; to_box_id: string; from_title: string; to_title: string
  kind: AgentDelivery['kind']; content: string; origin: AgentDelivery['origin']; status: AgentDelivery['status']
  chain_id: string; hop: number; created_at: number; updated_at: number; error: string | null
}
const convert = (row: DeliveryRow): AgentDelivery => ({ id: row.id, workspaceId: row.workspace_id, fromBoxId: row.from_box_id, toBoxId: row.to_box_id,
  fromTitle: row.from_title, toTitle: row.to_title, kind: row.kind, content: row.content, origin: row.origin, status: row.status,
  ...(row.project_chat_id ? {projectChatId: row.project_chat_id} : {}), chainId: row.chain_id, hop: row.hop, createdAt: row.created_at, updatedAt: row.updated_at, error: row.error })

export class AgentCommunicationService {
  private manager: SessionManager | null = null
  private closed = false
  private readonly pumping = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private readonly db: Db, private readonly canvas: CanvasRepo, private readonly bus: EventBus, private readonly maintenance: () => boolean = () => false) {}
  attach(manager: SessionManager): void { this.manager = manager }

  start(): void {
    const interrupted = this.db.prepare<[], DeliveryRow>("SELECT * FROM agent_deliveries WHERE status = 'running'").all()
    for (const row of interrupted) {
      this.update(row.id, 'failed', 'Interrupted by daemon restart. Review the recipient’s work before retrying.')
      this.pause(row.workspace_id, row.to_box_id, true)
    }
    const queued = this.db.prepare<[], { workspace_id: string; to_box_id: string }>("SELECT DISTINCT workspace_id,to_box_id FROM agent_deliveries WHERE status = 'queued'").all()
    for (const row of queued) this.schedule(row.workspace_id, row.to_box_id)
  }
  stop(): void {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
  box(workspaceId: string, boxId: string) {
    const record = this.canvas.getRecord(workspaceId, boxId)
    if (!record || record['type'] !== 'agent-box') throw notFound('Agent card')
    const props = record['props'] as Record<string, unknown> | undefined
    return { boxId, title: typeof props?.['title'] === 'string' ? props['title'] : 'Agent card' }
  }
  private linked(workspaceId: string, from: string, to: string): void {
    this.box(workspaceId, from); this.box(workspaceId, to)
    if ([from, to].some(id => (this.canvas.getRecord(workspaceId, id)?.['meta'] as Record<string, unknown> | undefined)?.['nativeSubagent'])) throw conflict('Native sub-agent conversations are controlled through their parent CLI.')
    if (!directedAgentLinks(this.canvas.getSnapshot(workspaceId).records).some(link => link.from === from && link.to === to)) throw conflict('Connect an arrow from the sender to this recipient before sending.')
  }
  private validateDelivery(delivery: AgentDelivery): void {
    if (!delivery.projectChatId) { this.linked(delivery.workspaceId, delivery.fromBoxId, delivery.toBoxId); return }
    const request = this.db.prepare<[string,string], {recipients_json:string}>('SELECT recipients_json FROM project_chat_messages WHERE id=? AND workspace_id=?').get(delivery.projectChatId, delivery.workspaceId)
    if (!request || delivery.origin !== 'user' || delivery.fromBoxId !== 'project-chat' || !JSON.parse(request.recipients_json).some((recipient: {boxId:string}) => recipient.boxId === delivery.toBoxId)) throw conflict('Invalid project chat delivery.')
    const record = this.canvas.getRecord(delivery.workspaceId, delivery.toBoxId)
    const meta = record?.['meta'] as Record<string,unknown> | undefined
    this.box(delivery.workspaceId, delivery.toBoxId)
    if (meta?.['nativeSubagent'] || meta?.['subagentTaskId'] || meta?.['subagent']) throw conflict('Choose a main project agent.')
  }
  projectChatMessage(delivery: AgentDelivery): {id:string;text:string} | undefined {
    if (!delivery.projectChatId) return undefined
    return this.db.prepare<[string,string],{id:string;text:string}>('SELECT id,text FROM project_chat_messages WHERE id=? AND workspace_id=?').get(delivery.projectChatId,delivery.workspaceId)
  }
  scheduleProjectDelivery(id: string): void {
    const delivery = this.get(id)
    if (!delivery?.projectChatId) throw notFound('Project chat delivery')
    this.validateDelivery(delivery)
    this.bus.publish({ type: 'agent.delivery', delivery })
    this.schedule(delivery.workspaceId, delivery.toBoxId)
  }
  state(workspaceId: string, boxId: string): AgentCommunicationState {
    this.box(workspaceId, boxId)
    const links = directedAgentLinks(this.canvas.getSnapshot(workspaceId).records)
    return { outgoing: links.filter(link => link.from === boxId).map(link => ({ ...this.box(workspaceId, link.to), inboxPaused: this.isPaused(workspaceId, link.to) })),
      incoming: links.filter(link => link.to === boxId).map(link => this.box(workspaceId, link.from)),
      deliveries: this.db.prepare<[string, string, string], DeliveryRow>('SELECT * FROM agent_deliveries WHERE workspace_id = ? AND (from_box_id = ? OR to_box_id = ?) ORDER BY created_at DESC,rowid DESC LIMIT 100').all(workspaceId, boxId, boxId).map(convert),
      paused: this.isPaused(workspaceId, boxId) }
  }
  conversation(workspaceId: string, boxId: string, peerBoxId: string, before?: string): AgentConversation {
    const agents: AgentConversation['agents'] = [this.box(workspaceId, boxId), this.box(workspaceId, peerBoxId)]
    if (boxId === peerBoxId) throw conflict('Choose two different agent cards.')
    let cursor = Number.MAX_SAFE_INTEGER
    if (before) {
      const row = this.db.prepare<[string,string,string,string,string,string], { sequence:number }>(`SELECT rowid AS sequence FROM agent_deliveries
        WHERE id=? AND workspace_id=? AND ((from_box_id=? AND to_box_id=?) OR (from_box_id=? AND to_box_id=?))`).get(before,workspaceId,boxId,peerBoxId,peerBoxId,boxId)
      if (!row) throw notFound('Conversation cursor')
      cursor = row.sequence
    }
    const rows = this.db.prepare<[string,string,string,string,string,number], DeliveryRow & {sequence:number}>(`SELECT *,rowid AS sequence FROM agent_deliveries
      WHERE workspace_id=? AND ((from_box_id=? AND to_box_id=?) OR (from_box_id=? AND to_box_id=?)) AND rowid<?
      ORDER BY rowid DESC LIMIT 31`).all(workspaceId,boxId,peerBoxId,peerBoxId,boxId,cursor)
    const page=rows.slice(0,30)
    const entries: AgentConversationEntry[] = page.reverse().map(row=>({delivery:convert(row),sequence:row.sequence,results:[]}))
    const byId=new Map(entries.map(entry=>[entry.delivery.id,entry]))
    if (entries.length) {
      const results=this.db.prepare<[string,string], {id:string;delivery_id:string;content:string;created_at:number}>(`SELECT m.id,m.delivery_id,m.content,m.created_at FROM messages m
        JOIN agent_sessions s ON s.id=m.session_id JOIN agent_deliveries d ON d.id=m.delivery_id
        WHERE d.workspace_id=? AND s.workspace_id=d.workspace_id AND s.box_id=d.to_box_id AND m.role='agent'
          AND m.delivery_id IN (SELECT value FROM json_each(?)) ORDER BY m.rowid`).all(workspaceId,JSON.stringify([...byId.keys()]))
      for (const result of results) byId.get(result.delivery_id)!.results.push({id:result.id,content:result.content,createdAt:result.created_at})
    }
    return {agents,entries,nextBefore:rows.length>30?entries[0]!.delivery.id:null}
  }
  counts(workspaceId: string): Record<string, number> {
    const rows = this.db.prepare<[string], { to_box_id: string; count: number }>("SELECT to_box_id,COUNT(*) AS count FROM agent_deliveries WHERE workspace_id = ? AND status IN ('queued','running') GROUP BY to_box_id").all(workspaceId)
    return Object.fromEntries(rows.map(row => [row.to_box_id, row.count]))
  }
  activity(workspaceId: string) {
    // Keep all pending work, even behind a large history. Only one terminal update per
    // direction is needed; no message bodies need to leave the database for arrows.
    const rows = this.db.prepare<[string], Omit<DeliveryRow, 'content' | 'workspace_id' | 'origin' | 'chain_id' | 'hop' | 'error'>>(`
      WITH ranked AS (
        SELECT id,from_box_id,to_box_id,from_title,to_title,kind,status,created_at,updated_at,rowid AS sequence,
          ROW_NUMBER() OVER (PARTITION BY from_box_id,to_box_id ORDER BY updated_at DESC,rowid DESC) AS rank
        FROM agent_deliveries WHERE workspace_id=? AND project_chat_id IS NULL
      ) SELECT * FROM ranked WHERE rank=1 OR status IN ('queued','running') ORDER BY sequence
    `).all(workspaceId)
    const summaries: AgentDeliverySummary[] = rows.map(row => ({ id: row.id, fromBoxId: row.from_box_id, toBoxId: row.to_box_id,
      fromTitle: row.from_title, toTitle: row.to_title, kind: row.kind, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at }))
    return { routes: summarizeAgentActivity(summaries), counts: this.counts(workspaceId) }
  }
  isPaused(workspaceId: string, boxId: string): boolean {
    return Boolean(this.db.prepare<[string,string], { paused: number }>('SELECT paused FROM agent_inboxes WHERE workspace_id = ? AND box_id = ?').get(workspaceId, boxId)?.paused)
  }
  pause(workspaceId: string, boxId: string, paused: boolean): void {
    this.db.prepare('INSERT INTO agent_inboxes(workspace_id,box_id,paused) VALUES(?,?,?) ON CONFLICT(workspace_id,box_id) DO UPDATE SET paused=excluded.paused').run(workspaceId, boxId, paused ? 1 : 0)
    this.bus.publish({ type: 'agent.inbox', workspaceId, boxId, paused })
    if (!paused) this.schedule(workspaceId, boxId)
  }
  get(id: string): AgentDelivery | null {
    const row = this.db.prepare<[string], DeliveryRow>('SELECT * FROM agent_deliveries WHERE id = ?').get(id)
    return row ? convert(row) : null
  }
  private update(id: string, status: AgentDelivery['status'], error: string | null = null): void {
    this.db.prepare('UPDATE agent_deliveries SET status=?,error=?,updated_at=? WHERE id=?').run(status, error, Date.now(), id)
    const delivery = this.get(id)
    if (delivery) this.bus.publish({ type: 'agent.delivery', delivery })
  }
  enqueue(workspaceId: string, fromBoxId: string, action: AgentAction, origin: 'user' | 'agent', requestId: string, parent?: AgentDelivery): AgentDelivery {
    action = AgentActionSchema.parse(action)
    this.linked(workspaceId, fromBoxId, action.to)
    const chainId = parent?.chainId ?? requestId, hop = (parent?.hop ?? 0) + 1
    if (this.db.prepare<[string,string], {id:string}>("SELECT id FROM agent_deliveries WHERE workspace_id=? AND chain_id=? AND error='Conversation cancelled by user.' LIMIT 1").get(workspaceId, chainId)) throw conflict('This conversation was cancelled. Send a new user request to continue.')
    if (hop > 6) throw conflict('Agent conversation reached its six-hop limit. Send a new user request to continue.')
    const dedupeKey = createHash('sha256').update(JSON.stringify([requestId, fromBoxId, action])).digest('hex')
    const previous = this.db.prepare<[string], DeliveryRow>('SELECT * FROM agent_deliveries WHERE dedupe_key=?').get(dedupeKey)
    if (previous) return convert(previous)
    const count = this.db.prepare<[string], { count: number }>('SELECT COUNT(*) AS count FROM agent_deliveries WHERE chain_id=?').get(chainId)!.count
    if (count >= 24) throw conflict('Agent conversation reached its 24-message limit. Send a new user request to continue.')
    const queued = this.db.prepare<[string,string], { count: number }>("SELECT COUNT(*) AS count FROM agent_deliveries WHERE workspace_id=? AND to_box_id=? AND status IN ('queued','running')").get(workspaceId, action.to)!.count
    if (queued >= 50) throw conflict('Recipient inbox is full. Review or cancel queued messages first.')
    const id = nanoid(16), now = Date.now(), from = this.box(workspaceId, fromBoxId), to = this.box(workspaceId, action.to)
    this.db.prepare(`INSERT INTO agent_deliveries(id,workspace_id,from_box_id,to_box_id,from_title,to_title,kind,content,origin,status,chain_id,hop,dedupe_key,created_at,updated_at,source_request_id)
      VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?)`).run(id, workspaceId, fromBoxId, action.to, from.title, to.title, action.kind, action.message, origin, chainId, hop, dedupeKey, now, now,requestId)
    const delivery = this.get(id)!
    this.bus.publish({ type: 'agent.delivery', delivery })
    this.schedule(workspaceId, action.to)
    return delivery
  }
  cancel(workspaceId: string, boxId: string, id: string): void {
    const delivery = this.get(id)
    if (!delivery || delivery.workspaceId !== workspaceId || (delivery.toBoxId !== boxId && delivery.fromBoxId !== boxId)) throw notFound('Delivery')
    if (delivery.status !== 'queued') throw conflict('Only queued messages can be cancelled. Stop the recipient to cancel a running turn.')
    this.update(id, 'cancelled', 'Cancelled by user.')
  }
  async cancelConversation(workspaceId: string, boxId: string, peerBoxId: string): Promise<void> {
    this.box(workspaceId, boxId); this.box(workspaceId, peerBoxId)
    if (boxId === peerBoxId) throw conflict('Choose two different agent cards.')
    const roots = this.db.prepare<[string,string,string,string,string], DeliveryRow>(`SELECT * FROM agent_deliveries WHERE workspace_id=?
      AND ((from_box_id=? AND to_box_id=?) OR (from_box_id=? AND to_box_id=?))`).all(workspaceId, boxId, peerBoxId, peerBoxId, boxId)
    await this.cancelChains(workspaceId, roots, [boxId, peerBoxId])
  }
  async cancelProjectConversation(workspaceId: string): Promise<void> {
    const roots = this.db.prepare<[string], DeliveryRow>('SELECT * FROM agent_deliveries WHERE workspace_id=? AND project_chat_id IS NOT NULL').all(workspaceId)
    await this.cancelChains(workspaceId, roots)
  }
  private async cancelChains(workspaceId: string, roots: DeliveryRow[], participants: string[] = []): Promise<void> {
    const chains = new Set(roots.map(row => row.chain_id))
    // Include downstream handoffs even when the original request has already finished.
    const rows = this.db.prepare<[string], DeliveryRow>('SELECT * FROM agent_deliveries WHERE workspace_id=?').all(workspaceId).filter(row => chains.has(row.chain_id))
    const pending = rows.filter(row => row.status === 'queued' || row.status === 'running')
    const activeChains = new Set(pending.map(row => row.chain_id))
    for (const row of rows) if (row.error === 'Conversation cancelled by user.' &&
      (this.manager?.boxStopFailed(workspaceId, row.from_box_id) || this.manager?.boxStopFailed(workspaceId, row.to_box_id))) activeChains.add(row.chain_id)
    const boxes = new Set(participants)
    for (const row of rows) if (activeChains.has(row.chain_id)) {
      if (row.from_box_id !== 'project-chat') boxes.add(row.from_box_id)
      boxes.add(row.to_box_id)
    }
    // Do all queue mutations before awaiting any CLI shutdown. In-flight dispatch
    // rechecks the paused inbox and saved status before starting a recipient turn.
    for (const boxId of boxes) this.pause(workspaceId, boxId, true)
    for (const row of pending) this.update(row.id, 'cancelled', 'Conversation cancelled by user.')
    const boxIds = [...boxes]
    const results = await Promise.allSettled(boxIds.map(boxId => this.manager?.stopBox(workspaceId, boxId)))
    const failures = results.flatMap((result, index) => result.status === 'rejected' ? [boxIds[index]!] : [])
    if (failures.length) throw conflict(`Queued messages cancelled and inboxes paused, but some agents could not stop: ${failures.join(', ')}. Retry cancellation.`)
  }
  retry(workspaceId: string, boxId: string, id: string): void {
    const delivery = this.get(id)
    if (!delivery || delivery.workspaceId !== workspaceId || (delivery.toBoxId !== boxId && delivery.fromBoxId !== boxId)) throw notFound('Delivery')
    if (delivery.status !== 'failed') throw conflict('Only failed deliveries can be retried.')
    this.validateDelivery(delivery)
    this.update(id, 'queued')
    this.pause(workspaceId, delivery.toBoxId, false)
  }
  finish(delivery: AgentDelivery | undefined, success: boolean, error?: string): void {
    if (!delivery || this.closed || this.get(delivery.id)?.status !== 'running') return
    this.update(delivery.id, success ? 'delivered' : 'failed', success ? null : error || 'Recipient needs attention. Review its chat before retrying.')
    if (!success) this.pause(delivery.workspaceId, delivery.toBoxId, true)
    else this.schedule(delivery.workspaceId, delivery.toBoxId)
  }
  stopped(workspaceId: string, boxId: string, settle = false): void {
    this.pause(workspaceId, boxId, true)
    const statuses = settle ? "('queued','running')" : "('running')"
    for (const row of this.db.prepare<[string,string], DeliveryRow>(`SELECT * FROM agent_deliveries WHERE workspace_id=? AND to_box_id=? AND status IN ${statuses}`).all(workspaceId, boxId)) this.update(row.id, 'cancelled', settle ? 'Recipient settled.' : 'Recipient stopped. Inbox paused.')
  }
  canvasChanged(workspaceId: string): void {
    for (const row of this.db.prepare<[string], DeliveryRow>("SELECT * FROM agent_deliveries WHERE workspace_id=? AND status='queued'").all(workspaceId)) {
      try { this.validateDelivery(convert(row)); this.schedule(workspaceId, row.to_box_id) }
      catch { this.update(row.id, 'cancelled', 'The connection or an agent card was removed before delivery.') }
    }
  }
  projectChanged(workspaceId: string): void {
    for (const row of this.db.prepare<[string], DeliveryRow>("SELECT * FROM agent_deliveries WHERE workspace_id=? AND status='queued'").all(workspaceId)) {
      this.update(row.id, 'cancelled', 'Workspace project changed. Review the task and send a new request for the new project.')
    }
  }
  wake(workspaceId: string, boxId: string): void { this.schedule(workspaceId, boxId) }
  private schedule(workspaceId: string, boxId: string, delay = 0): void {
    if (this.closed || this.maintenance()) return
    const key = JSON.stringify([workspaceId, boxId])
    if (this.timers.has(key)) return
    const timer = setTimeout(() => { this.timers.delete(key); void this.pump(workspaceId, boxId) }, delay)
    timer.unref(); this.timers.set(key, timer)
  }
  private async pump(workspaceId: string, boxId: string): Promise<void> {
    const key = JSON.stringify([workspaceId, boxId])
    if (this.closed || this.maintenance() || !this.manager || this.pumping.has(key) || this.isPaused(workspaceId, boxId) || this.manager.boxBusy(workspaceId, boxId)) return
    const row = this.db.prepare<[string,string], DeliveryRow>("SELECT * FROM agent_deliveries WHERE workspace_id=? AND to_box_id=? AND status='queued' ORDER BY created_at,rowid LIMIT 1").get(workspaceId, boxId)
    if (!row) return
    const delivery = convert(row)
    // An unconfigured box has not attempted any work. Keep its inbox queued until
    // a saved canvas edit supplies a CLI; do not turn setup into a failed, paused inbox.
    if (!boxExecutionConfig(this.canvas.getRecord(workspaceId, boxId)).primary.provider) return
    this.pumping.add(key)
    try {
      this.validateDelivery(delivery)
      const sent = await this.manager.receiveDelivery(delivery, () => {
        if (this.closed || this.isPaused(workspaceId, boxId) || this.get(delivery.id)?.status !== 'queued') throw conflict('Delivery was cancelled or the inbox paused.')
        this.validateDelivery(delivery)
        this.update(delivery.id, 'running')
      })
      if (!sent) this.schedule(workspaceId, boxId, 100)
    } catch (error) {
      if (!this.closed && this.get(delivery.id)?.status === 'queued' && this.isPaused(workspaceId, boxId)) return
      if (!this.closed && ['queued','running'].includes(this.get(delivery.id)?.status ?? '')) {
        this.update(delivery.id, 'failed', error instanceof Error ? error.message : 'Delivery failed.')
        this.pause(workspaceId, boxId, true)
      }
    } finally { this.pumping.delete(key) }
  }
}
