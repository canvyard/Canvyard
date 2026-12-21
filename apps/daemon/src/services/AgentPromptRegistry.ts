import { createHash, randomUUID } from 'node:crypto'
import type { AgentPrompt, AgentPromptReceipt, AgentSession, PromptResponse } from '@canvyard/shared'
import type { SessionRepo } from '../db/repos/sessions'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import type { AgentRuntime } from '../runtime/AgentRuntime'
import type { RuntimePrompt } from '../runtime/RuntimePrompt'
import { conflict, notFound } from '../errors'

type Entry = { prompt: AgentPrompt; ownerId: string; runtime: AgentRuntime; request?: RuntimePrompt; timer: NodeJS.Timeout; fingerprint?: string; answering?: Promise<AgentPrompt> }
export class AgentPromptRegistry {
  private entries = new Map<string, Entry>()
  constructor(private readonly sessions: SessionRepo, private readonly canvas: CanvasRepo, private readonly bus: EventBus, private readonly isCurrent: (ownerId: string, runtime: AgentRuntime) => boolean, private readonly record: (session: AgentSession, message: string, receipt: AgentPromptReceipt) => void, private readonly now = Date.now) {}
  private live(entry: Entry) {
    const owner = this.sessions.get(entry.ownerId), target = this.sessions.get(entry.prompt.sessionId)
    return this.isCurrent(entry.ownerId, entry.runtime) && owner?.lifecycle === 'active' && target?.lifecycle === 'active'
      && this.canvas.getRecord(owner.workspaceId, owner.boxId)?.['type'] === 'agent-box' && this.canvas.getRecord(target.workspaceId, target.boxId)?.['type'] === 'agent-box'
  }
  private publish(entry: Entry) { this.bus.publish({ type: 'agent.prompt.updated', prompt: entry.prompt }) }
  add(owner: AgentSession, target: AgentSession, runtime: AgentRuntime, request: RuntimePrompt) {
    const previous = [...this.entries.values()].find(e => e.ownerId === owner.id && e.runtime === runtime && e.request?.key === request.key && e.prompt.status === 'pending')
    if (previous) return previous.prompt
    if ([...this.entries.values()].filter(e => e.prompt.status === 'pending').length >= 256) throw conflict('Too many unanswered agent requests. Respond to an existing prompt first.')
    const createdAt = this.now(), ttl = Math.max(10, Math.min(15 * 60_000, request.ttlMs ?? 15 * 60_000))
    const prompt: AgentPrompt = { id: randomUUID(), sessionId: target.id, workspaceId: target.workspaceId, boxId: target.boxId, ownerBoxId: owner.boxId,
      provider: request.provider, kind: request.kind, title: request.title.slice(0, 300), details: request.details, questions: request.questions, canApprove: request.canApprove, approveLabel: request.approveLabel,
      createdAt, expiresAt: createdAt + ttl, status: 'pending' }
    const timer = setTimeout(() => this.expire(entry, 'This request timed out. Ask the agent to retry.', true), ttl); timer.unref()
    const entry: Entry = { prompt, ownerId: owner.id, runtime, request, timer }
    if (!this.live(entry)) { clearTimeout(timer); throw conflict('The requesting run is no longer active.') }
    this.entries.set(prompt.id, entry); this.publish(entry)
    for (const [id, old] of this.entries) if (this.entries.size > 512 && old.prompt.status !== 'pending') this.entries.delete(id)
    return prompt
  }
  list(workspaceId: string, boxId: string): AgentPrompt[] {
    for (const entry of this.entries.values()) if (entry.prompt.workspaceId === workspaceId && entry.prompt.boxId === boxId && entry.prompt.status === 'pending' && (!this.live(entry) || entry.prompt.expiresAt <= this.now())) this.expire(entry, 'The requesting run is no longer waiting.', true)
    return [...this.entries.values()].filter(e => e.prompt.workspaceId === workspaceId && e.prompt.boxId === boxId && e.prompt.status === 'pending').map(e => e.prompt)
  }
  waiting(sessionId: string): AgentPrompt | undefined { return [...this.entries.values()].find(e => e.prompt.sessionId === sessionId && e.prompt.status === 'pending')?.prompt }
  private close(entry: Entry, status: AgentPromptReceipt['status'], reason?: string) {
    clearTimeout(entry.timer)
    const receipt: AgentPromptReceipt = { id: entry.prompt.id, provider: entry.prompt.provider, kind: entry.prompt.kind, title: entry.prompt.title,
      details: entry.prompt.kind === 'permission' ? entry.prompt.details : '', approveLabel: entry.prompt.approveLabel, status, resolvedAt: this.now(), ...(reason ? { reason } : {}) }
    entry.prompt = { ...entry.prompt, status, details: '', questions: [], ...(reason ? { reason } : {}) }
    delete entry.request
    this.publish(entry)
    const session = this.sessions.get(entry.prompt.sessionId)
    if (session?.lifecycle === 'active') this.record(session, status === 'approved' ? 'Approved this permission request.' : status === 'answered' ? 'Replied to the agent’s question.' : status === 'rejected' ? 'Rejected the agent’s request.' : `Agent request expired: ${reason || 'The run stopped waiting.'}`, receipt)
  }
  private expire(entry: Entry, reason: string, reject: boolean) {
    if (entry.prompt.status !== 'pending') return
    const request = entry.request
    this.close(entry, 'expired', reason)
    if (reject && request && this.isCurrent(entry.ownerId, entry.runtime)) void Promise.resolve().then(() => request.respond({ action: 'reject' })).catch(() => {})
  }
  sweep(workspaceId: string) { for (const entry of this.entries.values()) if (entry.prompt.workspaceId === workspaceId && !this.live(entry)) this.expire(entry, 'The requesting agent or its box is no longer available.', true) }
  cancel(ownerId: string, runtime: AgentRuntime, key: string, reason: string) { for (const entry of this.entries.values()) if (entry.ownerId === ownerId && entry.runtime === runtime && entry.request?.key === key) this.expire(entry, reason, false) }
  expireOwner(ownerId: string, reason: string) { for (const entry of this.entries.values()) if (entry.ownerId === ownerId) this.expire(entry, reason, false) }
  expireBox(workspaceId: string, boxId: string, reason: string, reject = false) { for (const entry of this.entries.values()) if (entry.prompt.workspaceId === workspaceId && entry.prompt.boxId === boxId) this.expire(entry, reason, reject) }
  stop() { for (const entry of this.entries.values()) this.expire(entry, 'The daemon stopped.', false); this.entries.clear() }
  async answer(workspaceId: string, boxId: string, id: string, response: PromptResponse): Promise<AgentPrompt> {
    const entry = this.entries.get(id)
    if (!entry || entry.prompt.workspaceId !== workspaceId || entry.prompt.boxId !== boxId) throw notFound('Agent request')
    const fingerprint = createHash('sha256').update(JSON.stringify(response.action === 'reply' ? { action: response.action, answers: Object.fromEntries(Object.entries(response.answers).sort(([a], [b]) => a.localeCompare(b))) } : response)).digest('hex')
    if (entry.answering) { if (entry.fingerprint !== fingerprint) throw conflict('Another response is already being sent.'); return entry.answering }
    if (entry.prompt.status !== 'pending') {
      if (entry.fingerprint === fingerprint && entry.prompt.status !== 'expired') return entry.prompt
      throw conflict(entry.prompt.reason || 'This request has already been resolved.')
    }
    if (!this.live(entry) || entry.prompt.expiresAt <= this.now()) { this.expire(entry, 'This request is no longer active.', true); throw conflict('This request is no longer active.') }
    if (response.action === 'approve' && (entry.prompt.kind !== 'permission' || !entry.prompt.canApprove)) throw conflict('This request cannot be approved. Review it or reject it.')
    if (response.action === 'reply') {
      if (entry.prompt.kind !== 'question') throw conflict('This request needs approval or rejection.')
      const questions = entry.prompt.questions
      if (Object.keys(response.answers).length !== questions.length || JSON.stringify(response.answers).length > 64_000) throw conflict('Answer each question with a supported response.')
      for (const question of questions) {
        const answers = response.answers[question.id]
        if (!answers?.length || (!question.multiSelect && answers.length !== 1) || (!question.allowOther && answers.some(value => !question.options.some(option => option.label === value)))) throw conflict('Answer each question using the displayed choices.')
      }
    }
    entry.fingerprint = fingerprint
    entry.answering = (async () => {
      try {
        await entry.request!.respond(response)
        if (entry.prompt.status === 'pending') this.close(entry, response.action === 'approve' ? 'approved' : response.action === 'reply' ? 'answered' : 'rejected')
        if (entry.prompt.status === 'expired') throw conflict('The CLI stopped waiting before the response was confirmed.')
        return entry.prompt
      } catch (error) { this.expire(entry, 'The response could not be sent to the active CLI. Inspect the run before retrying.', false); throw conflict(error instanceof Error ? error.message : 'Unable to send response.') }
      finally { delete entry.answering }
    })()
    return entry.answering
  }
}
