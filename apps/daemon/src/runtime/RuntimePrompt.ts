import type { AgentPrompt, PromptResponse } from '@canvyard/shared'

export interface RuntimePrompt {
  key: string
  provider: 'codex' | 'claude' | 'agy' | 'hermes'
  kind: AgentPrompt['kind']
  title: string
  details: string
  questions: AgentPrompt['questions']
  canApprove: boolean
  approveLabel: string
  target?: { scope: string; id: string }
  group: string
  turnId?: string
  ttlMs?: number
  respond(response: PromptResponse): void | Promise<void>
}
export const promptKey = (id: unknown) => `${typeof id}:${String(id)}`
/** Write the denial immediately, before a concurrent task-stop acknowledgement can cancel the request. */
export function rejectRuntimePrompt(request: RuntimePrompt) {
  try { void Promise.resolve(request.respond({ action: 'reject' })).catch(() => {}) } catch { /* The owning transport may already be closed. */ }
}

/** Keeps server request IDs in the owning transport; the browser receives opaque app IDs. */
export class RuntimePrompts {
  private requests = new Map<string, RuntimePrompt>()
  constructor(private readonly onOpen: (request: RuntimePrompt) => void, private readonly onClose: (key: string, reason: string) => void, private readonly onWaiting: (request: RuntimePrompt, waiting: boolean) => void) {}
  add(request: RuntimePrompt) {
    if (this.requests.has(request.key)) return
    if (this.requests.size >= 64) { rejectRuntimePrompt(request); return }
    const reply = request.respond
    const pending = { ...request, respond: async (response: PromptResponse) => {
      if (this.requests.get(request.key) !== pending) throw new Error('This CLI request is no longer waiting for a response.')
      await reply(response)
      this.requests.delete(request.key); this.onWaiting(request, false)
    } }
    this.requests.set(request.key, pending)
    this.onOpen(pending)
    if (this.requests.has(request.key)) this.onWaiting(request, true)
  }
  cancel(key: string, reason: string) {
    const request = this.requests.get(key)
    if (!request) return
    this.requests.delete(key); this.onWaiting(request, false); this.onClose(key, reason)
  }
  cancelWhere(predicate: (request: RuntimePrompt) => boolean, reason: string) { for (const [key, request] of this.requests) if (predicate(request)) this.cancel(key, reason) }
  cancelAll(reason: string) { this.cancelWhere(() => true, reason) }
}
