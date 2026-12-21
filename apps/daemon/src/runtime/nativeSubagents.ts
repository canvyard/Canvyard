import { createHash } from 'node:crypto'
import { ActivityTracker, claudeActivity } from './ActivityTracker'
import type { ActivityUpdate, NativeSubagentProvider, SubagentStatus } from '@canvyard/shared'

export interface NativeSubagentEvent {
  provider: NativeSubagentProvider; scope: string; id: string; parentId?: string; aliases?: string[]
  activity?: ActivityUpdate
  title?: string; prompt?: string; status?: Exclude<SubagentStatus, 'unknown'>
  message?: { id: string; role: 'user' | 'agent' | 'system'; content: string }
  agentId?: string; taskId?: string; controlId?: string
  delivery?: { message: string; ok: boolean; error?: string }
  delta?: string; existingOnly?: boolean; runId?: string; observationUnknown?: boolean
}
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {}
const str = (v: unknown): string => typeof v === 'string' ? v : ''
const text = (v: unknown): string => typeof v === 'string' ? v : Array.isArray(v) ? v.map(b => obj(b).type === 'text' ? str(obj(b).text) : '').filter(Boolean).join('\n') : ''
const digest = (v: string) => createHash('sha256').update(v).digest('hex')
const statuses: Record<string, Exclude<SubagentStatus, 'unknown'>> = { pending_init: 'queued', pending: 'queued', running: 'running', completed: 'completed', interrupted: 'cancelled', shutdown: 'cancelled', stopped: 'cancelled', killed: 'cancelled', errored: 'needs_attention', failed: 'needs_attention', not_found: 'needs_attention' }

/** Adapts documented exec/stream-json envelopes; never infers children from prose. */
export class NativeSubagentEvents {
  private scope = ''
  private tools = new Set<string>()
  private background = new Set<string>()
  private tasks = new Map<string, string>()
  private toolOwners = new Map<string, string>()
  private activities = new Map<string, ActivityTracker>()
  private deliveries = new Map<string, { agentId: string; message: string }>()
  private agyInvocations = new Map<string, number>()
  constructor(private readonly provider: string, private readonly emit: (event: NativeSubagentEvent) => void) {}
  promptOwner(request: Record<string, unknown>): string | null {
    return this.toolOwners.get(str(request.tool_use_id)) || str(request.parent_tool_use_id) || str(request.agent_id) || null
  }
  sameAgent(a: string, b: string): boolean { return a === b || (this.tasks.get(a) ?? a) === (this.tasks.get(b) ?? b) }
  promptActivity(agentId: string, key: string, waiting: boolean, detail: string) {
    const id = this.tasks.get(agentId) ?? agentId
    if (!this.scope || id === this.scope) return
    if (!this.activities.has(id)) this.activities.set(id, new ActivityTracker(activity => this.emit({ provider: 'claude', scope: this.scope, id, existingOnly: true, activity })))
    const tracker = this.activities.get(id)!
    if (waiting) tracker.attention(detail, `prompt:${key}`)
    else tracker.end(`prompt:${key}`)
  }
  permissionActivity(request: Record<string, unknown>): boolean {
    const id = str(request.agent_id) || this.toolOwners.get(str(request.tool_use_id))
    if (!id || id === this.scope || !this.scope) return false
    this.emit({ provider: 'claude', scope: this.scope, id, existingOnly: true, activity: { phase: 'needs_attention', detail: 'Permission needed' } })
    return true
  }
  parse(event: Record<string, unknown>): boolean {
    if (this.provider === 'agy') return this.antigravity(event)
    if (this.provider !== 'codex' && this.provider !== 'claude') return false
    const scope = event.type === 'thread.started' ? str(event.thread_id) : this.provider === 'claude' && !event.parent_tool_use_id ? str(event.session_id) : ''
    if (scope && scope !== this.scope) { this.scope = scope; this.tools.clear(); this.tasks.clear(); this.background.clear(); this.deliveries.clear(); this.activities.clear(); this.toolOwners.clear() }
    if (!this.scope) return Boolean(event.parent_tool_use_id)
    const send = (id: string, data: Omit<NativeSubagentEvent, 'provider' | 'scope' | 'id'>) => {
      if (id && id !== this.scope && id.length <= 256) this.emit({ provider: this.provider as 'codex' | 'claude', scope: this.scope, id, ...data })
    }
    if (this.provider === 'codex') {
      const item = obj(event.item)
      if (item.type !== 'collab_tool_call' || !['item.started', 'item.updated', 'item.completed'].includes(str(event.type))) return false
      const states = obj(item.agents_states)
      const receivers = Array.isArray(item.receiver_thread_ids) ? item.receiver_thread_ids.map(str) : []
      const ids = new Set([...receivers, ...Object.keys(states)])
      for (const id of ids) {
        const state = obj(states[id]), stateStatus = str(state.status)
        const status = statuses[stateStatus] ?? (item.tool === 'spawn_agent' ? 'running' : undefined)
        const prompt = str(item.prompt), result = str(state.message)
        send(id, { ...(str(item.sender_thread_id) !== this.scope ? { parentId: str(item.sender_thread_id) } : {}),
          ...(item.tool === 'spawn_agent' && prompt ? { prompt, title: 'Codex task' } : {}), ...(status ? { status } : {}),
          ...(prompt && ['spawn_agent', 'send_input', 'send_message', 'followup_task'].includes(str(item.tool)) ? { message: { id: `input:${str(item.id)}:${digest(prompt)}`, role: 'user', content: prompt } } : {}),
        })
        // Exec emits state snapshots, not the child's complete internal event stream.
        if (result) send(id, { message: { id: `state:${digest(stateStatus + result)}`, role: stateStatus === 'errored' ? 'system' : 'agent', content: result } })
      }
      return false
    }
    const parent = str(event.parent_tool_use_id) || (event.type === 'tool_progress' ? this.tasks.get(str(event.task_id)) ?? '' : '')
    if (parent) {
      if (!this.activities.has(parent)) this.activities.set(parent, new ActivityTracker(activity => send(parent, { aliases: str(event.agent_id) ? [str(event.agent_id)] : [], existingOnly: true, activity })))
      const blocks = obj(event.message).content
      for (const block of Array.isArray(blocks) ? blocks.map(obj) : []) if (block.type === 'tool_use' && str(block.id)) this.toolOwners.set(str(block.id), parent)
      claudeActivity(this.activities.get(parent)!, event)
    }
    const content = obj(event.message).content
    const blocks = Array.isArray(content) ? content.map(obj) : []
    for (const block of blocks) {
      if (block.type === 'tool_use' && block.name === 'SendMessage') {
        const input = obj(block.input), recipient = str(input.to) || str(input.recipient), message = str(input.message) || str(input.content)
        if (recipient && message) this.deliveries.set(str(block.id), { agentId: recipient, message })
      }
      if (block.type === 'tool_use' && ['Agent', 'Task'].includes(str(block.name))) {
        const id = str(block.id), input = obj(block.input)
        this.tools.add(id)
        if (input.run_in_background === true) this.background.add(id)
        if (str(input.resume) && str(input.prompt)) this.deliveries.set(id, { agentId: str(input.resume), message: str(input.prompt) })
        send(id, { ...(str(input.resume) ? { aliases: [str(input.resume)] } : {}), ...(parent ? { parentId: parent } : {}), title: str(input.description) || str(input.subagent_type) || 'Claude task', prompt: str(input.prompt), status: 'running',
          ...(str(input.prompt) ? { message: { id: `prompt:${id}`, role: 'user', content: str(input.prompt) } } : {}) })
      }
      if (block.type === 'tool_result' && this.deliveries.has(str(block.tool_use_id))) {
        const delivery = this.deliveries.get(str(block.tool_use_id))!; this.deliveries.delete(str(block.tool_use_id))
        const error = block.is_error ? text(block.content) || 'Claude could not deliver this child message.' : ''
        send(delivery.agentId, { existingOnly: true, agentId: delivery.agentId, delivery: { message: delivery.message, ok: !block.is_error, ...(error ? { error } : {}) }, ...(!block.is_error ? { message: { id: `delivered:${str(block.tool_use_id)}`, role: 'user', content: delivery.message } } : {}) })
      }
      if (block.type === 'tool_result' && this.tools.has(str(block.tool_use_id))) {
        const result = text(block.content)
        const detail = obj(event.tool_use_result)
        if (str(detail.agentId)) send(str(block.tool_use_id), { agentId: str(detail.agentId), aliases: [str(detail.agentId)] })
        // A background Agent returns a launcher acknowledgement before the task ends.
        const launched = this.background.has(str(block.tool_use_id)) || /(?:launched|running|started) (?:async|in (?:the )?background)|async agent|output_file:|run_in_background|agent is still running/i.test(result)
        if (!launched || block.is_error) this.activities.get(str(block.tool_use_id))?.finish(block.is_error ? 'needs_attention' : 'idle')
        send(str(block.tool_use_id), { ...(block.is_error ? { status: 'needs_attention' } : !launched ? { status: 'completed' } : {}),
          ...(result ? { message: { id: `result:${str(block.tool_use_id)}:${digest(result)}`, role: block.is_error || launched ? 'system' : 'agent', content: result } } : {}) })
      }
    }
    if (event.type === 'system') {
      const id = str(event.tool_use_id) || this.tasks.get(str(event.task_id)) || str(event.task_id)
      if (event.subtype === 'task_started' && !event.ambient && (event.task_type === 'local_agent' || event.subagent_type || this.tools.has(str(event.tool_use_id)))) {
        this.tools.add(id); this.tasks.set(str(event.task_id), id)
        this.activities.get(id)?.start('working')
        if (event.is_backgrounded === true) this.background.add(id)
        send(id, { agentId: str(event.task_id), taskId: str(event.task_id), ...(event.run_id ? { runId: str(event.run_id) } : {}), aliases: [str(event.task_id), str(event.tool_use_id)].filter(Boolean), ...(event.parent_task_id ? { parentId: str(event.parent_task_id) } : {}), title: str(event.description), prompt: str(event.prompt), status: 'running' })
      } else if (['task_notification', 'task_progress', 'task_updated'].includes(str(event.subtype)) ) {
        const patch = event.subtype === 'task_updated' ? obj(event.patch) : event
        if (statuses[str(patch.status)] && !['running', 'queued'].includes(statuses[str(patch.status)]!)) this.activities.get(id)?.finish(statuses[str(patch.status)] === 'needs_attention' ? 'needs_attention' : 'idle')
        if (patch.is_backgrounded === true) this.background.add(id)
        const summary = str(event.summary) || str(patch.error) || str(event.last_tool_name)
        send(id, { ...(event.run_id ? { runId: str(event.run_id) } : {}), existingOnly: true, aliases: [str(event.task_id), str(event.tool_use_id)].filter(Boolean), ...(statuses[str(patch.status)] ? { status: statuses[str(patch.status)] } : {}),
          ...(summary ? { message: { id: `task:${str(event.uuid) || digest(JSON.stringify(event))}`, role: event.subtype === 'task_notification' && patch.status === 'completed' ? 'agent' : 'system', content: summary } } : {}) })
      }
    }
    if (!parent) return false
    const id = str(event.agent_id) || parent
    if (event.type === 'stream_event') {
      const change = obj(obj(event.event).delta)
      if (change.type === 'text_delta') send(id, { aliases: [parent], delta: str(change.text) })
    } else if (event.type === 'assistant' || event.type === 'user') {
      const value = text(content)
      if (value) send(id, { ...(event.agent_id ? { agentId: str(event.agent_id) } : {}), aliases: [parent], message: { id: `${str(obj(event.message).id) || str(event.uuid)}:${digest(value)}`, role: event.type === 'assistant' ? 'agent' : 'user', content: value } })
    }
    return true // Child envelopes must never enter the parent's transcript or resume handle.
  }

  /** Headless stream-json exposes children in subagent_info, not Claude/Codex tool envelopes. */
  private antigravity(event: Record<string, unknown>): boolean {
    if (event.event === 'init') {
      const scope = str(event.conversation_id)
      if (scope && scope !== this.scope) { this.scope = scope; this.agyInvocations.clear() }
    }
    if (!this.scope || event.event !== 'step_update') return false
    const step = obj(event.step_update), owner = str(step.conversation_id)
    // Only the app-launched owning conversation may introduce child observations.
    if (owner !== this.scope || !Number.isSafeInteger(step.step_index)) return false
    const info = obj(step.subagent_info)
    for (const child of Array.isArray(info.subagents) ? info.subagents.map(obj) : []) {
      const id = str(child.conversation_id)
      if (!id || id === this.scope || id.length > 256) continue
      const title = str(child.role) || str(child.type_name) || 'Antigravity task'
      const invocation = step.step_index as number
      const previous = this.agyInvocations.get(id)
      if (previous !== undefined && invocation < previous) continue
      this.agyInvocations.set(id, invocation)
      this.emit({ provider: 'agy', scope: this.scope, id, agentId: id, title,
        ...(str(child.initial_prompt) || str(child.role) ? { prompt: str(child.initial_prompt) || str(child.role) } : {}),
        // DONE describes the spawning step, not a confirmed final child status.
        ...(previous !== invocation ? { status: 'running' } : {}),
      })
    }
    const tool = obj(step.tool_info)
    if (step.state === 'DONE' && tool.name === 'manage_subagents' && obj(tool.parameters).Action === 'list' && !tool.error) {
      // The CLI emits a fixed heading followed by a JSON array, not parent response prose.
      const output = str(tool.output)
      const payload = /^You have \d+ active subagent\(s\):\r?\n(\[[\s\S]*\])\s*$/.exec(output)?.[1]
      let children: unknown
      try { children = payload ? JSON.parse(payload) : Array.isArray(tool.output) ? tool.output : null } catch { children = null }
      const states: Record<string, Exclude<SubagentStatus, 'unknown'>> = { running: 'running', idle: 'completed', completed: 'completed', failed: 'needs_attention', errored: 'needs_attention', error: 'needs_attention', killed: 'cancelled', stopped: 'cancelled', cancelled: 'cancelled' }
      for (const child of Array.isArray(children) ? children.map(obj) : []) {
        const id = str(child.conversationId), status = states[str(child.state)], previous = this.agyInvocations.get(id)
        if (!id || id === this.scope || id.length > 256 || !status || (previous !== undefined && (step.step_index as number) < previous)) continue
        this.agyInvocations.set(id, step.step_index as number)
        this.emit({ provider: 'agy', scope: this.scope, id, status, existingOnly: true,
          ...(status === 'needs_attention' ? { message: { id: `status:${step.step_index}:${id}`, role: 'system', content: str(child.error) || 'Antigravity reported that this child task failed.' } } : {}),
        })
      }
    }
    // The parent response and terminal result still belong in the parent's chat.
    return false
  }
}
