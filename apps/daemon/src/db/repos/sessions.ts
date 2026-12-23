import { nanoid } from 'nanoid'
import type { AgentContextUsage, AgentSession, CanvasRecord, ChatMessage, MessageRole, SessionLifecycle } from '@canvyard/shared'
import type { Db } from '../connection'

interface SessionRow {
  id: string
  selected: number
  conversation_title: string
  workspace_id: string
  box_id: string
  title: string
  color: string
  cli_provider: string | null
  cli_resume_id: string | null
  model: string
  hermes_profile: string
  hermes_profile_key: string
  hermes_history_after: string | null
  reasoning_effort: string
  fallback_for: string | null
  status: SessionLifecycle
  box_snapshot_json: string | null
  created_at: number
  settled_at: number | null
  message_count: number
  is_subagent: number
  context_usage_json: string | null
}

interface MessageRow {
  project_chat_id?: string | null
  project_chat_text?: string | null
  id: string
  session_id: string
  role: MessageRole
  content: string
  created_at: number
  peer_json: string | null
  delivery_id: string | null
  prompt_receipt_json: string | null
}

const SESSION_SELECT = `
  SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
    EXISTS(SELECT 1 FROM subagent_tasks t WHERE t.workspace_id = s.workspace_id AND t.child_box_id = s.box_id) AS is_subagent
  FROM agent_sessions s`

function toSession(row: SessionRow): AgentSession {
  return {
    id: row.id,
    selected: Boolean(row.selected),
    conversationTitle: row.conversation_title,
    workspaceId: row.workspace_id,
    boxId: row.box_id,
    title: row.title,
    color: row.color,
    cliProvider: row.cli_provider,
    model: row.model,
    reasoningEffort: row.reasoning_effort,
    hermesProfile: row.hermes_profile,
    usingFallback: row.fallback_for !== null,
    ...(row.is_subagent ? { isSubagent: true } : {}),
    lifecycle: row.status,
    createdAt: row.created_at,
    settledAt: row.settled_at,
    messageCount: row.message_count,
    ...(row.context_usage_json ? { contextUsage: JSON.parse(row.context_usage_json) as AgentContextUsage } : {}),
  }
}

function toMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    ...(row.peer_json ? { peer: {...JSON.parse(row.peer_json) as NonNullable<ChatMessage['peer']>, ...(row.role === 'user' && row.project_chat_id && row.project_chat_text != null ? {projectChat:{id:row.project_chat_id,text:row.project_chat_text}} : {})} } : {}),
    ...(row.delivery_id ? { deliveryId: row.delivery_id } : {}),
    ...(row.prompt_receipt_json ? { promptReceipt: JSON.parse(row.prompt_receipt_json) as NonNullable<ChatMessage['promptReceipt']> } : {}),
  }
}

export interface NewSession {
  id: string
  workspaceId: string
  boxId: string
  title: string
  color: string
  cliProvider: string | null
  model?: string
  reasoningEffort?: string
  hermesProfile?: string
  hermesProfileKey?: string
}

export class SessionRepo {
  constructor(private readonly db: Db) {}

  get(id: string): AgentSession | null {
    const row = this.db.prepare<[string], SessionRow>(`${SESSION_SELECT} WHERE s.id = ?`).get(id)
    return row ? toSession(row) : null
  }

  isSelected(id: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM agent_sessions WHERE id=? AND status='active' AND selected=1").get(id))
  }

  findActiveByBox(workspaceId: string, boxId: string): AgentSession | null {
    const row = this.db
      .prepare<[string, string], SessionRow>(
        `${SESSION_SELECT} WHERE s.workspace_id = ? AND s.box_id = ? AND s.status = 'active' AND s.selected = 1`,
      )
      .get(workspaceId, boxId)
    return row ? toSession(row) : null
  }

  listByBox(workspaceId: string, boxId: string): AgentSession[] {
    return this.db.prepare<[string, string], SessionRow>(`${SESSION_SELECT} WHERE s.workspace_id=? AND s.box_id=? AND s.status='active' ORDER BY s.created_at ASC,s.rowid ASC`)
      .all(workspaceId, boxId).map(toSession)
  }

  select(id: string): void {
    const session = this.get(id)
    if (!session || session.lifecycle !== 'active') throw new Error('Cannot select an inactive conversation')
    this.db.transaction(() => {
      this.db.prepare('UPDATE agent_sessions SET selected=0 WHERE workspace_id=? AND box_id=?').run(session.workspaceId, session.boxId)
      this.db.prepare('UPDATE agent_sessions SET selected=1 WHERE id=?').run(id)
    })()
  }

  nameConversation(id: string, text: string): void {
    this.db.prepare("UPDATE agent_sessions SET conversation_title=? WHERE id=? AND conversation_title=''")
      .run(text.replace(/\s+/g, ' ').trim().slice(0, 80), id)
  }

  renameConversation(id: string, title: string): void {
    this.db.prepare('UPDATE agent_sessions SET conversation_title=? WHERE id=?').run(title, id)
  }

  listByWorkspace(workspaceId: string, lifecycle: SessionLifecycle): AgentSession[] {
    const order = lifecycle === 'settled' ? 's.settled_at DESC' : 's.created_at ASC'
    return this.db
      .prepare<[string, SessionLifecycle], SessionRow>(
        `${SESSION_SELECT} WHERE s.workspace_id = ? AND s.status = ? ORDER BY ${order}`,
      )
      .all(workspaceId, lifecycle)
      .map(toSession)
  }

  listUsingFallback(): AgentSession[] {
    return this.db.prepare<[], SessionRow>(`${SESSION_SELECT} WHERE s.status = 'active' AND s.fallback_for IS NOT NULL`).all().map(toSession)
  }

  create(input: NewSession, now = Date.now()): AgentSession {
    this.db.transaction(() => {
      this.db.prepare('UPDATE agent_sessions SET selected=0 WHERE workspace_id=? AND box_id=?').run(input.workspaceId, input.boxId)
      this.db
        .prepare(
          `INSERT INTO agent_sessions (id, workspace_id, box_id, title, color, cli_provider, model, reasoning_effort, hermes_profile, hermes_profile_key, status, created_at)
         VALUES (@id, @workspaceId, @boxId, @title, @color, @cliProvider, @model, @reasoningEffort, @hermesProfile, @hermesProfileKey, 'active', @now)`,
        )
        .run({ ...input, model: input.model ?? '', reasoningEffort: input.reasoningEffort ?? '', hermesProfile: input.hermesProfile ?? '', hermesProfileKey: input.hermesProfileKey ?? '', now })
    })()
    const created = this.get(input.id)
    if (!created) throw new Error('Session insert failed')
    return created
  }

  updateLabel(id: string, title: string, color: string): void {
    this.db.prepare('UPDATE agent_sessions SET title = ?, color = ? WHERE id = ?').run(title, color, id)
  }

  updateProvider(id: string, provider: string | null): void {
    this.db.prepare('UPDATE agent_sessions SET cli_provider = ?, cli_resume_id = NULL, context_usage_json = NULL WHERE id = ?').run(provider, id)
  }

  getFallbackKey(id: string): string | null {
    return this.db.prepare<[string], { fallback_for: string | null }>('SELECT fallback_for FROM agent_sessions WHERE id = ?').get(id)?.fallback_for ?? null
  }

  setFallbackKey(id: string, key: string | null): void {
    this.db.prepare('UPDATE agent_sessions SET fallback_for = ? WHERE id = ?').run(key, id)
  }

  updateModelSettings(id: string, model: string, reasoningEffort: string, resetResume: boolean): void {
    this.db.prepare('UPDATE agent_sessions SET model = ?, reasoning_effort = ?, context_usage_json = NULL, cli_resume_id = CASE WHEN ? THEN NULL ELSE cli_resume_id END WHERE id = ?')
      .run(model, reasoningEffort, resetResume ? 1 : 0, id)
  }

  getHermesProfileKey(id: string): string {
    return this.db.prepare<[string], {hermes_profile_key:string}>('SELECT hermes_profile_key FROM agent_sessions WHERE id=?').get(id)?.hermes_profile_key ?? ''
  }

  bindHermesProfile(id: string, profile: string, key: string, resetHistory: boolean): void {
    const boundary = resetHistory ? this.listMessages(id).at(-1)?.id ?? null : null
    this.db.prepare(`UPDATE agent_sessions SET hermes_profile=?,hermes_profile_key=?,
      cli_resume_id=CASE WHEN ? THEN NULL ELSE cli_resume_id END,
      context_usage_json=CASE WHEN ? THEN NULL ELSE context_usage_json END,
      hermes_history_after=CASE WHEN ? THEN ? ELSE hermes_history_after END WHERE id=?`)
      .run(profile,key,resetHistory?1:0,resetHistory?1:0,resetHistory?1:0,boundary,id)
  }

  /** Profile switches keep the visible transcript but never import another profile's turns. */
  runtimeHistory(id: string): ChatMessage[] {
    const boundary=this.db.prepare<[string], {hermes_history_after:string|null}>('SELECT hermes_history_after FROM agent_sessions WHERE id=?').get(id)?.hermes_history_after
    const messages=this.listMessages(id)
    if (!boundary) return messages
    const index=messages.findIndex(message=>message.id===boundary)
    return index<0 ? [] : messages.slice(index+1)
  }

  getResumeId(id: string): string | null {
    return this.db.prepare<[string], { cli_resume_id: string | null }>('SELECT cli_resume_id FROM agent_sessions WHERE id = ?').get(id)?.cli_resume_id ?? null
  }

  setResumeId(id: string, resumeId: string | null): void {
    this.db.prepare('UPDATE agent_sessions SET cli_resume_id = ? WHERE id = ?').run(resumeId, id)
    if (resumeId === null) this.setContextUsage(id, null)
  }

  setContextUsage(id: string, usage: AgentContextUsage | null): void {
    this.db.prepare('UPDATE agent_sessions SET context_usage_json = ? WHERE id = ?').run(usage ? JSON.stringify(usage) : null, id)
  }

  markSettled(
    id: string,
    input: { boxSnapshot: unknown; resumeId: string | null; title?: string | undefined; color?: string | undefined },
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `UPDATE agent_sessions
         SET status = 'settled', selected = 0, settled_at = @now, cli_resume_id = @resumeId,
             box_snapshot_json = @snapshot,
             title = COALESCE(@title, title), color = COALESCE(@color, color)
         WHERE id = @id`,
      )
      .run({
        id,
        now,
        resumeId: input.resumeId,
        snapshot: input.boxSnapshot === null ? null : JSON.stringify(input.boxSnapshot),
        title: input.title ?? null,
        color: input.color ?? null,
      })
  }

  getBoxSnapshot(id: string): CanvasRecord | null {
    const row = this.db.prepare<[string], { box_snapshot_json: string | null }>(
      'SELECT box_snapshot_json FROM agent_sessions WHERE id = ?',
    ).get(id)
    return row?.box_snapshot_json ? JSON.parse(row.box_snapshot_json) as CanvasRecord : null
  }

  markActive(id: string): void {
    this.db.prepare("UPDATE agent_sessions SET status = 'active', settled_at = NULL WHERE id = ?").run(id)
    this.select(id)
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(id).changes > 0
  }

  addMessage(message: ChatMessage): ChatMessage {
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, created_at, peer_json, delivery_id, prompt_receipt_json)
         VALUES (@id, @sessionId, @role, @content, @createdAt, @peerJson, @deliveryId, @promptReceiptJson)`,
      )
      .run({ ...message, peerJson: message.peer ? JSON.stringify(message.peer) : null, deliveryId: message.deliveryId ?? null, promptReceiptJson: message.promptReceipt ? JSON.stringify(message.promptReceipt) : null })
    return message
  }

  /** Copy a transcript without sharing native resume IDs or live delivery ownership. */
  copyHistory(sourceId: string, targetId: string, throughId: string): void {
    const messages = this.listMessages(sourceId)
    const end = messages.findIndex(message => message.id === throughId)
    if (end < 0) throw new Error('Message not found')
    const runtimeIds = new Set(this.runtimeHistory(sourceId).map(message => message.id))
    const sameProfile = this.getHermesProfileKey(sourceId) === this.getHermesProfileKey(targetId)
    this.db.transaction(() => {
      let boundary: string | null = null
      for (const message of messages.slice(0, end + 1)) {
        const { deliveryId: _deliveryId, ...transcript } = message
        const id = nanoid(14)
        this.addMessage({ ...transcript, id, sessionId: targetId })
        if (!sameProfile || !runtimeIds.has(message.id)) boundary = id
      }
      this.db.prepare('UPDATE agent_sessions SET hermes_history_after=? WHERE id=?').run(boundary, targetId)
    })()
  }

  listMessages(sessionId: string): ChatMessage[] {
    return this.db
      .prepare<[string], MessageRow>(
        `SELECT m.*,p.id AS project_chat_id,p.text AS project_chat_text FROM messages m
         JOIN agent_sessions s ON s.id=m.session_id
         LEFT JOIN agent_deliveries d ON d.id=m.delivery_id AND d.workspace_id=s.workspace_id AND d.to_box_id=s.box_id
         LEFT JOIN project_chat_messages p ON p.id=d.project_chat_id AND p.workspace_id=s.workspace_id
         WHERE m.session_id=? ORDER BY m.created_at ASC,m.rowid ASC`,
      )
      .all(sessionId)
      .map(toMessage)
  }
}
