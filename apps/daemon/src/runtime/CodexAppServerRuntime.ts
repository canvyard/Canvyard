import { parseChatCommand, type EffectiveContext, type ChatCommandCatalog } from '@canvyard/shared'
import { HttpError } from '../errors'
import type { AgentRuntime, RuntimeContext, RuntimeSendOptions, RuntimeSink } from './AgentRuntime'
import type { NativeCapabilities, NativeTarget } from './NativeControl'
import { JsonLineProcess, object, string, type SpawnJsonCli } from './JsonLineProcess'
import { cliPrompt, isQuotaFailure } from './cliProtocol'
import { NativeSubagentEvents } from './nativeSubagents'
import { RuntimePrompts, promptKey, rejectRuntimePrompt } from './RuntimePrompt'
import { codexPrompt } from './promptAdapters'
import { ActivityTracker, codexActivity } from './ActivityTracker'
import { contextUsage } from './contextUsage'
import { codexCommands, codexSkills, commandHelp, requireChatCommand, type NativeChatCommand } from './chatCommands'

/** One app-server per owning box, so child controls use the live owning process. */
export class CodexAppServerRuntime implements AgentRuntime {
  private commands: NativeChatCommand[] = [...codexCommands]
  private sent: boolean
  readonly provider = 'codex'
  readonly nativePersistent = true
  get nativeConnected() { return this.process !== null }
  private process: JsonLineProcess | null = null
  private ready: Promise<void> | null = null
  private root: string | null
  private busy = false
  private generation = 0
  private threads = new Set<string>()
  private active = new Map<string, string>()
  private controls = new Map<string, string>()
  private attaching = new Map<string, Promise<void>>()
  private committed = new Set<string>()
  private rootTimer: NodeJS.Timeout | null = null
  private activity = new Map<string, ActivityTracker>()
  private items = new Map<string, Record<string, unknown>>()
  private messagePhases = new Map<string, 'commentary' | 'final'>()
  private prompts: RuntimePrompts
  private native: NativeSubagentEvents
  constructor(private readonly ctx: RuntimeContext, private readonly sink: RuntimeSink, private readonly options: { executable: string; spawn?: SpawnJsonCli; timeoutMs?: number }) {
    this.sent = Boolean(ctx.resumeId)
    this.root = ctx.resumeId ?? null
    this.native = new NativeSubagentEvents('codex', event => sink.nativeSubagent?.(event))
    this.prompts = new RuntimePrompts(request => {
      if (sink.prompt) sink.prompt(request); else rejectRuntimePrompt(request)
    }, (key, reason) => sink.promptCancelled?.(key, reason), (request, waiting) => {
      const tracker = this.tracker(request.group)
      if (waiting) tracker.attention(request.kind === 'question' ? 'Reply needed' : 'Permission needed', `prompt:${request.key}`)
      else tracker.end(`prompt:${request.key}`)
    })
  }
  private async connect(): Promise<void> {
    if (this.ready) return this.ready
    const channel = new JsonLineProcess(this.options.executable, ['app-server', '--listen', 'stdio://'], this.ctx.workspaceDir, 'codex', event => this.event(event), error => {
      if (this.process !== channel) return
      this.process = null; this.ready = null
      this.prompts.cancelAll('The Codex connection closed.'); this.attaching.clear(); this.activity.clear()
      for (const id of this.active.keys()) if (id !== this.root) this.sink.nativeSubagent?.({ provider: 'codex', scope: this.root!, id, status: 'needs_attention', message: { id: `transport:${Date.now()}`, role: 'system', content: error } })
      this.active.clear()
      this.busy = false; this.clearTimer(); this.sink.error?.(error); this.sink.status('needs_attention')
    }, this.options.spawn)
    this.process = channel
    this.ready = (async () => {
      await channel.request('initialize', { clientInfo: { name: 'canvyard', version: '0.1.0' }, capabilities: { experimentalApi: true, requiredHumanApproval: true } })
      channel.write({ method: 'initialized', params: {} })
      const config = this.ctx.session.reasoningEffort ? { model_reasoning_effort: this.ctx.session.reasoningEffort } : undefined
      const params = { cwd: this.ctx.workspaceDir, approvalPolicy: 'on-request', sandbox: 'workspace-write', ...(this.ctx.session.model ? { model: this.ctx.session.model } : {}), ...(config ? { config } : {}) }
      const response = await channel.request(this.root ? 'thread/resume' : 'thread/start', { ...params, ...(this.root ? { threadId: this.root, excludeTurns: true } : {}) })
      const id = string(object(response.thread).id)
      if (!id) throw new Error('Codex did not return its owning thread ID.')
      // Discovery can create an empty thread. Persist its resume handle only
      // when a prompt is sent, so a reconnect cannot lose app-only history.
      this.root = id; this.threads.add(id)
      this.native.parse({ type: 'thread.started', thread_id: id })
    })().catch(async error => { if (this.process === channel) { this.process = null; this.ready = null }; await channel.stop(); throw error })
    return this.ready
  }
  private rpc(method: string, params: Record<string, unknown>) {
    if (!this.process) throw new Error('Codex control channel is unavailable.')
    return this.process.request(method, params)
  }
  private clearTimer() { if (this.rootTimer) clearTimeout(this.rootTimer); this.rootTimer = null }
  async listCommands(): Promise<ChatCommandCatalog> {
    await this.connect()
    try {
      const skills = codexSkills(await this.rpc('skills/list', { cwds: [this.ctx.workspaceDir], forceReload: true }))
      this.commands = [...codexCommands, ...skills]
      return { commands: this.commands }
    } catch {
      this.commands = [...codexCommands]
      return { commands: this.commands, warning: 'Codex skill discovery failed. Retry by typing $ again.' }
    }
  }
  send(text: string, context: EffectiveContext, options?: RuntimeSendOptions) {
    if (this.busy) throw new HttpError(409, 'This agent is already working.')
    this.busy = true; const generation = this.generation
    const resuming = this.sent
    const prompt = cliPrompt(this.ctx, context, text, resuming)
    const command = options?.nativeCommands === false ? null : parseChatCommand(text)
    this.sink.status('working')
    void this.connect().then(async () => {
      if (command) await this.listCommands()
      if (generation !== this.generation) return
      const selected = command ? requireChatCommand(this.commands, command) : null
      if (selected && ['help', 'skills'].includes(selected.name) && selected.kind === 'builtin') {
        this.ctx.capturePrompt?.(text, resuming)
        this.sink.message(commandHelp(this.commands, selected.name === 'skills'))
        this.busy = false; this.sink.status('idle'); return
      }
      if (selected?.kind === 'builtin' && selected.name === 'compact') {
        this.ctx.capturePrompt?.(text, resuming)
        await this.rpc('thread/compact/start', { threadId: this.root })
      } else if (selected?.kind === 'builtin' && selected.name === 'review') {
        const instructions = cliPrompt(this.ctx, context, command!.args || 'Review the current uncommitted changes.', resuming)
        this.ctx.capturePrompt?.(instructions, resuming)
        this.sent = true
        this.sink.resumeId?.(this.root!)
        await this.rpc('review/start', { threadId: this.root, target: { type: 'custom', instructions }, delivery: 'inline' })
      } else {
        const input: Record<string, unknown>[] = [{ type: 'text', text: prompt, text_elements: [] }]
        if (selected?.path) input.push({ type: 'skill', name: selected.name, path: selected.path })
        this.ctx.capturePrompt?.(selected ? JSON.stringify(input) : prompt, resuming)
        this.sent = true
        this.sink.resumeId?.(this.root!)
        await this.rpc('turn/start', { threadId: this.root, input })
      }
      if (!this.busy) return
      this.rootTimer = setTimeout(() => { void this.stop().then(() => { this.sink.error?.('Codex turn timed out.'); this.sink.status('needs_attention') }) }, this.options.timeoutMs ?? 30 * 60_000); this.rootTimer.unref()
    }).catch(error => { if (generation !== this.generation) return; this.busy = false; this.clearTimer(); this.sink.error?.(error.message, isQuotaFailure(error.message) ? 'quota' : 'other'); this.sink.status('needs_attention') })
  }
  nativeCapabilities(target: NativeTarget): NativeCapabilities {
    if (target.provider !== 'codex' || target.scope !== this.root) return { sendMode: null, canStop: false, reason: 'The original Codex conversation is unavailable.' }
    return { sendMode: 'direct', canStop: Boolean(this.process) }
  }
  private async attach(id: string) {
    if (this.attaching.has(id)) return this.attaching.get(id)
    const promise = this.rpc('thread/resume', { threadId: id, excludeTurns: true }).then(() => {})
    this.attaching.set(id, promise)
    try { await promise } catch (error) { this.attaching.delete(id); throw error }
  }
  private async activeTurn(id: string): Promise<string | null> {
    // Read the live turn immediately before controls; steer additionally uses its ID as a precondition.
    const response = await this.rpc('thread/read', { threadId: id, includeTurns: true })
    const turns = object(response.thread).turns
    const current = Array.isArray(turns) ? turns.map(object).findLast(turn => turn.status === 'inProgress') : undefined
    return current ? string(current.id) : Array.isArray(turns) ? null : this.active.get(id) ?? null
  }
  async sendNative(target: NativeTarget, text: string, requestId: string): Promise<'sent'> {
    if (!this.nativeCapabilities(target).sendMode) throw new HttpError(409, 'The original Codex conversation is unavailable.')
    await this.connect(); this.threads.add(target.id); await this.attach(target.id)
    const active = await this.activeTurn(target.id)
    this.controls.set(target.id, requestId)
    await this.rpc(active ? 'turn/steer' : 'turn/start', { threadId: target.id, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId: requestId, ...(active ? { expectedTurnId: active } : {}) })
    return 'sent'
  }
  async stopNative(target: NativeTarget) {
    if (target.provider !== 'codex' || target.scope !== this.root || !this.process) throw new HttpError(409, 'The owning Codex process is not connected. Reconnect with a follow-up before stopping live work.')
    this.threads.add(target.id); await this.attach(target.id)
    const turnId = await this.activeTurn(target.id)
    if (!turnId) throw new HttpError(409, 'This native task has already finished.')
    await this.rpc('turn/interrupt', { threadId: target.id, turnId })
    this.prompts.cancelWhere(request => request.group === target.id, 'The native task stopped.')
  }
  private tracker(id: string): ActivityTracker {
    if (!this.activity.has(id)) this.activity.set(id, new ActivityTracker(activity => {
      if (id === this.root) this.sink.activity?.(activity)
      else this.sink.nativeSubagent?.({ provider: 'codex', scope: this.root!, id, existingOnly: true, activity })
    }))
    return this.activity.get(id)!
  }
  private event(event: Record<string, unknown>) {
    if (event.id !== undefined && event.method) {
      const params = object(event.params), id = string(params.threadId)
      try {
        if (this.root && this.threads.has(id) && this.active.has(id) && this.active.get(id) === params.turnId) {
          const prompt = codexPrompt(event, this.root, frame => this.process!.write(frame), this.items.get(`${id}:${string(params.itemId)}`))
          if (prompt) { this.prompts.add(prompt); return }
        }
      } catch { /* Unsupported/malformed requests fail closed below. */ }
      this.process?.write({ id: event.id, error: { code: -32601, message: 'This request is unsupported or no longer active in Canvyard.' } }); return
    }
    const params = object(event.params), thread = object(params.thread)
    const id = string(params.threadId) || string(thread.id)
    if (event.method === 'serverRequest/resolved') { this.prompts.cancel(promptKey(params.requestId), 'The CLI resolved or cancelled this request.'); return }
    if (!this.root || !id) return
    if (event.method === 'thread/started' && string(thread.parentThreadId) && this.threads.has(string(thread.parentThreadId))) {
      this.threads.add(id)
      this.sink.nativeSubagent?.({ provider: 'codex', scope: this.root, id, parentId: string(thread.parentThreadId), title: string(thread.agentNickname) || 'Codex task', status: 'running' })
    }
    if (!this.threads.has(id)) return
    const child = id !== this.root, turn = object(params.turn), item = object(params.item)
    if (!child && event.method === 'thread/tokenUsage/updated') {
      const tokens = object(params.tokenUsage)
      const usage = contextUsage(object(tokens.last).totalTokens, tokens.modelContextWindow)
      if (usage) this.sink.contextUsage?.(usage)
    }
    const emit = (data: Parameters<NonNullable<RuntimeSink['nativeSubagent']>>[0]) => this.sink.nativeSubagent?.({ ...data, ...(this.controls.get(id) ? { controlId: this.controls.get(id)! } : {}) })
    if (event.method === 'turn/started') {
      if (!child) this.messagePhases.clear()
      this.prompts.cancelWhere(request => request.group === id && Boolean(request.turnId && request.turnId !== turn.id), 'A new turn replaced this request.')
      this.active.set(id, string(turn.id))
      if (child) emit({ provider: 'codex', scope: this.root, id, status: 'running' })
      this.tracker(id).start()
    }
    if (!child && event.method === 'item/started' && item.type === 'agentMessage') {
      this.messagePhases.set(string(item.id), item.phase === 'final_answer' ? 'final' : 'commentary')
    }
    if (event.method === 'item/started' && ['commandExecution', 'fileChange'].includes(string(item.type))) {
      this.items.set(`${id}:${string(item.id)}`, item)
      if (this.items.size > 256) this.items.delete(this.items.keys().next().value!)
    }
    if (event.method === 'item/completed') this.items.delete(`${id}:${string(item.id)}`)
    if (!child && event.method === 'item/completed' && item.type === 'contextCompaction') this.sink.message('Conversation compacted.')
    if (['item/started', 'item/updated', 'item/completed'].includes(string(event.method))) codexActivity(this.tracker(id), string(event.method).split('/')[1]!, item)
    if (event.method === 'item/agentMessage/delta') {
      this.tracker(id).work()
      const delta = string(params.delta)
      if (child) emit({ provider: 'codex', scope: this.root, id, delta })
      else this.sink.delta?.(delta, { phase: this.messagePhases.get(string(params.itemId)) ?? 'commentary' })
    }
    if (['item/started', 'item/completed'].includes(string(event.method)) && item.type === 'collabAgentToolCall') {
      const states = object(item.agentsStates), receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(string) : []
      for (const receiver of receivers) { this.threads.add(receiver); void this.attach(receiver).catch(() => {}) }
      this.native.parse({ type: event.method === 'item/completed' ? 'item.completed' : 'item.started', item: { ...item, type: 'collab_tool_call', tool: string(item.tool).replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()), sender_thread_id: item.senderThreadId, receiver_thread_ids: receivers, agents_states: Object.fromEntries(Object.entries(states).map(([key, value]) => [key, { ...object(value), status: string(object(value).status).replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()) }])) } })
    }
    if (event.method === 'item/completed' && item.type === 'agentMessage') {
      const key = `${id}:${string(params.turnId)}:${string(item.id)}`
      if (!this.committed.has(key)) {
        this.committed.add(key)
        if (child) emit({ provider: 'codex', scope: this.root, id, message: { id: key, role: 'agent', content: string(item.text) } })
        else this.sink.message(string(item.text), { phase: item.phase === 'final_answer' ? 'final' : this.messagePhases.get(string(item.id)) ?? 'commentary' })
      }
      if (!child) this.messagePhases.delete(string(item.id))
    }
    if (event.method === 'turn/completed') {
      this.prompts.cancelWhere(request => request.group === id, 'The requesting turn finished or stopped.')
      this.active.delete(id)
      const status = turn.status === 'completed' ? 'completed' : turn.status === 'interrupted' ? 'cancelled' : 'needs_attention'
      this.tracker(id).finish(status === 'needs_attention' ? 'needs_attention' : 'idle')
      if (child) emit({ provider: 'codex', scope: this.root, id, status, ...(status === 'needs_attention' ? { message: { id: `error:${string(turn.id)}`, role: 'system', content: string(object(turn.error).message) || 'Native Codex turn failed.' } } : {}) })
      else {
        this.busy = false; this.clearTimer()
        const error = object(turn.error)
        if (status === 'needs_attention') this.sink.error?.(string(error.message) || 'Codex could not complete its turn.', isQuotaFailure(string(error.message), string(error.codexErrorInfo)) ? 'quota' : 'other')
        this.sink.status(status === 'completed' ? 'idle' : 'needs_attention')
      }
    }
  }
  async stop() {
    ++this.generation; this.clearTimer(); this.busy = false
    this.prompts.cancelAll('The owning session stopped.'); this.items.clear(); this.messagePhases.clear()
    const channel = this.process; this.process = null; this.ready = null
    if (channel) await channel.stop()
    this.active.clear(); this.attaching.clear(); this.activity.clear()
    return { resumeId: this.sent ? this.root : null }
  }
}
