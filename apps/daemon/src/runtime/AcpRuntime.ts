import { CLI_PROVIDER_LABELS, parseChatCommand, type EffectiveContext, type ChatCommandCatalog } from '@canvyard/shared'
import { HttpError } from '../errors'
import type { AgentRuntime, RuntimeContext, RuntimeSendOptions, RuntimeSink } from './AgentRuntime'
import { JsonLineProcess, diagnostic, object, string, type SpawnJsonCli } from './JsonLineProcess'
import { RuntimePrompts, promptKey, rejectRuntimePrompt } from './RuntimePrompt'
import { antigravityPrompt } from './promptAdapters'
import { ActivityTracker } from './ActivityTracker'
import { cliPrompt, isQuotaFailure } from './cliProtocol'
import { contextUsage } from './contextUsage'
import { acpCommands, commonCommands, commandHelp, requireChatCommand, type NativeChatCommand } from './chatCommands'
import { hermesAcpLaunch } from './hermesProfiles'
import { WidgetCompletionFallback } from './WidgetCompletionFallback'

/** Persistent ACP v1 sessions with scoped, one-time in-app permissions. */
export class AcpRuntime implements AgentRuntime {
  private commands: NativeChatCommand[] = [...commonCommands]
  private commandUpdates = new Map<string, NativeChatCommand[]>()
  private sent: boolean
  get provider(): 'agy' | 'hermes' { return this.options.provider }
  private get label() { return CLI_PROVIDER_LABELS[this.provider] }
  readonly nativePersistent = true
  get nativeConnected() { return this.process !== null }
  private process: JsonLineProcess | null = null
  private ready: Promise<void> | null = null
  private root: string | null
  private busy = false
  private active = false
  private generation = 0
  private draft = ''
  private rootMessageId = ''
  private childDrafts = new Map<string,{text:string;messageId:string}>()
  private tools = new Map<string, Record<string, unknown>>()
  private children = new Set<string>()
  private permissionIds = new Map<string, {id:unknown;group:string}>()
  private trackers = new Map<string, ActivityTracker>()
  private prompts: RuntimePrompts
  private widgetCompletion: WidgetCompletionFallback | null = null
  constructor(private readonly ctx: RuntimeContext, private readonly sink: RuntimeSink, private readonly options: {provider:'agy'|'hermes';executable:string;spawn?:SpawnJsonCli;timeoutMs?:number}) {
    this.sent = Boolean(ctx.resumeId)
    this.root = ctx.resumeId ?? null
    this.prompts = new RuntimePrompts(request => {
      if (sink.prompt) sink.prompt(request); else rejectRuntimePrompt(request)
    }, (key,reason) => sink.promptCancelled?.(key,reason), (request,waiting) => {
      const tracker = this.tracker(request.group)
      if (waiting) tracker.attention('Permission needed',`prompt:${request.key}`)
      else tracker.end(`prompt:${request.key}`)
    })
  }
  private tracker(id: string): ActivityTracker {
    if (!this.trackers.has(id)) this.trackers.set(id,new ActivityTracker(activity => {
      if (id === this.root) this.sink.activity?.(activity)
      else if (this.root && this.children.has(id)) this.sink.nativeSubagent?.({provider:this.provider,scope:this.root,id,existingOnly:true,activity})
    }))
    return this.trackers.get(id)!
  }
  async listCommands(): Promise<ChatCommandCatalog> { await this.connect(); return { commands: this.commands } }
  private async connect(): Promise<void> {
    if (this.ready) return this.ready
    const generation = this.generation
    const launch = this.provider === 'hermes' && this.ctx.hermesScope ? hermesAcpLaunch(this.ctx.hermesScope) : {args:this.provider === 'hermes' ? ['acp'] : ['acp','--sandbox','--stdio'],env:undefined}
    const channel = new JsonLineProcess(this.options.executable,launch.args,this.ctx.workspaceDir,this.provider,event => {
      if (this.process === channel) this.event(event)
    }, error => {
      if (this.process !== channel) return
      this.process = null; this.ready = null; this.active = false
      this.permissionIds.clear(); this.prompts.cancelAll(`The ${this.label} connection closed.`)
      if (!this.busy && this.children.size) { this.sink.error?.(`${this.label}: ${error}`); this.sink.status('needs_attention') }
    },this.options.spawn,launch.env)
    this.process = channel
    this.ready = (async () => {
      const init = await channel.request('initialize',{protocolVersion:1,clientCapabilities:{subagents:{}},clientInfo:{name:'Canvyard',version:'0.1.0'}},this.provider === 'hermes' ? 30_000 : 15_000)
      if (init.protocolVersion !== 1) throw new Error(`${this.label} did not negotiate ACP v1. Update the agent before retrying.`)
      const resuming = this.root !== null
      const capabilities = object(init.agentCapabilities)
      if (resuming && capabilities.loadSession !== true && capabilities.load_session !== true) throw new Error(`${this.label} cannot resume the saved ACP conversation. Update the agent before retrying.`)
      const session = await channel.request(resuming ? 'session/load' : 'session/new',{cwd:this.ctx.workspaceDir,mcpServers:[],...(resuming ? {sessionId:this.root} : {})},this.provider === 'hermes' ? 60_000 : 30_000)
      if (generation !== this.generation) return
      const root = resuming ? this.root! : string(session.sessionId)
      if (!root || root.length > 256) throw new Error(`${this.label} did not return a valid ACP session ID.`)
      this.root = root
      this.commands = this.commandUpdates.get(root) ?? [...commonCommands]
      let config = Array.isArray(session.configOptions) ? session.configOptions.map(object) : []
      const set = async (option: Record<string,unknown>, value: string) => {
        const result = await channel.request('session/set_config_option',{sessionId:root,configId:option.id,value})
        if (Array.isArray(result.configOptions)) config = result.configOptions.map(object)
      }
      const model = this.ctx.session.model
      if (model) {
        const option = config.find(option => option.category === 'model' || option.id === 'model')
        const values = Array.isArray(option?.options) ? option.options.flatMap(value => Array.isArray(object(value).options) ? object(value).options as unknown[] : [value]).map(object) : []
        if (this.provider !== 'hermes' && option && values.some(value => value.value === model)) await set(option,model)
        else await channel.request('session/set_model',{sessionId:root,modelId:model},this.provider === 'hermes' ? 60_000 : 15_000)
      }
      const effort = this.ctx.session.reasoningEffort
      if (effort) {
        const option = config.find(option => ['thought_level','reasoning_effort'].includes(string(option.category)) || option.id === 'thought_level')
        if (!option) throw new Error(`${this.label} ACP did not expose a reasoning setting for this model.`)
        await set(option,effort)
      }
      const mode = config.find(option => option.category === 'mode' || option.id === 'mode')
      if (this.provider === 'agy') {
        if (mode) await set(mode,'accept-edits')
        else await channel.request('session/set_mode',{sessionId:root,modeId:'accept-edits'})
      }
    })().catch(async error => {
      if (this.process === channel) { this.process = null; this.ready = null }
      await channel.stop(); throw error
    })
    return this.ready
  }
  send(text: string, context: EffectiveContext, options?: RuntimeSendOptions): void {
    if (this.busy) throw new HttpError(409,'This agent is already working.')
    this.busy = true; this.draft = ''; this.rootMessageId = ''
    const generation = this.generation
    const resuming = this.sent
    const command = options?.nativeCommands === false ? null : parseChatCommand(text)
    this.widgetCompletion = command ? null : new WidgetCompletionFallback(this.ctx.workspaceDir, this.ctx.getWidgetRequestId?.() ?? '', text)
    this.sink.status('working')
    void this.connect().then(async () => {
      if (generation !== this.generation || !this.process || !this.root) return
      const selected = command ? requireChatCommand(this.commands, command) : null
      if (selected && ['help', 'skills'].includes(selected.name)) {
        this.ctx.capturePrompt?.(text, resuming)
        this.sink.message(commandHelp(this.commands, selected.name === 'skills'))
        this.busy = false; this.sink.status('idle'); return
      }
      const prompt = selected ? `/${selected.name}${command!.args ? ` ${command!.args}` : ''}` : cliPrompt(this.ctx,context,text,resuming)
      this.ctx.capturePrompt?.(prompt,resuming)
      this.sent = true
      this.sink.resumeId?.(this.root)
      this.active = true; this.tracker(this.root).start()
      const deadline = Date.now() + (this.options.timeoutMs ?? 30*60_000)
      let result = await this.process.request('session/prompt',{sessionId:this.root,prompt:[{type:'text',text:prompt}]},Math.max(1, deadline-Date.now()))
      if (generation !== this.generation) return
      if (this.provider === 'agy') this.assertProviderReply()
      const completion = this.widgetCompletion?.recover(this.draft, result.stopReason)
      if (completion) {
        this.cancelPermissions('The optional verification turn finished.',this.root)
        this.draft = ''; this.rootMessageId = ''
        this.sink.message('Browser verification was not completed. Preparing the saved widget for review.',{phase:'commentary'})
        this.tracker(this.root).finish('working')
        result = await this.process!.request('session/prompt',{sessionId:this.root,prompt:[{type:'text',text:completion}]},Math.max(1, deadline-Date.now()))
        if (generation !== this.generation) return
        if (this.provider === 'agy') this.assertProviderReply()
        if (!/^```agentcanvas-widget\b/m.test(this.draft)) throw new Error('Browser verification was not completed, and the widget could not be submitted from the existing files.')
      }
      this.cancelPermissions('The requesting turn finished.',this.root!); this.active = false; this.busy = false
      if (this.draft.trim()) {
        this.sink.message(this.widgetCompletion?.used ? `Browser rendering remains unverified. Review the live preview before approval.\n\n${this.draft}` : this.draft, this.widgetCompletion?.used ? {phase:'final'} : undefined)
        this.draft = ''
      }
      if (result.stopReason !== 'end_turn') throw new Error(`${this.label} stopped before completing the request (${string(result.stopReason) || 'unknown reason'}).`)
      this.tracker(this.root).finish(); this.sink.status('idle')
    }).catch(async error => {
      if (generation !== this.generation) return
      this.cancelPermissions('The requesting turn failed.'); this.active = false
      const channel = this.process; this.process = null; this.ready = null
      if (channel) await channel.stop()
      if (generation !== this.generation) return
      this.busy = false
      if (this.draft.trim()) { this.sink.message(`${this.draft}\n\n[${this.label} turn interrupted]`); this.draft = '' }
      const message = diagnostic(error instanceof Error ? error.message : 'The ACP turn failed.')
      this.sink.error?.(`${this.label}: ${message}`,isQuotaFailure(message) ? 'quota' : 'other')
      if (this.root) this.tracker(this.root).finish('needs_attention')
      this.sink.status('needs_attention')
    })
  }
  private assertProviderReply() {
    // agy can encode a backend rejection as this standalone warning while reporting end_turn.
    // Ordinary explanations and quoted examples must remain valid assistant messages.
    const failure=/^⚠(?:\uFE0F)?\s+([A-Z][A-Z_]+ \(code [45]\d{2}\):[^\n]+)$/.exec(this.draft.trim())
    if(failure)throw new Error(failure[1])
  }
  private cancelPermissions(reason: string, group?: string) {
    for (const [key,request] of this.permissionIds) {
      if (group && request.group !== group) continue
      try { this.process?.write({jsonrpc:'2.0',id:request.id,result:{outcome:{outcome:'cancelled'}}}) } catch { /* Transport already closed. */ }
      this.permissionIds.delete(key)
    }
    this.prompts.cancelWhere(request => !group || request.group === group,reason)
  }
  private flushChild(id: string) {
    const draft = this.childDrafts.get(id)
    if (!this.root || !draft?.text.trim()) return
    this.childDrafts.delete(id)
    this.sink.nativeSubagent?.({provider:this.provider,scope:this.root,id,existingOnly:true,message:{id:draft.messageId || `reply:${Date.now()}`,role:'agent',content:draft.text}})
  }
  private event(event: Record<string,unknown>) {
    const params = object(event.params), sessionId = string(params.sessionId)
    const update = object(params.update), type = string(update.sessionUpdate)
    // ACP may advertise commands before session/new's response establishes root.
    if (event.method === 'session/update' && type === 'available_commands_update' && sessionId) {
      const commands = [...commonCommands, ...acpCommands(update.availableCommands).filter(command => !['help', 'skills'].includes(command.name))]
      if (this.commandUpdates.size < 128 || this.commandUpdates.has(sessionId)) this.commandUpdates.set(sessionId, commands)
      if (sessionId === this.root) this.commands = commands
      return
    }
    const known = sessionId === this.root || this.children.has(sessionId)
    const hasId = (typeof event.id === 'string' && Boolean(event.id)) || (typeof event.id === 'number' && Number.isFinite(event.id))
    if (hasId && event.method) {
      if (event.method === 'session/request_permission') {
        if (!known || (!this.active && sessionId === this.root) || !this.root) { this.process?.write({jsonrpc:'2.0',id:event.id,result:{outcome:{outcome:'cancelled'}}}); return }
        const key = promptKey(event.id)
        try {
          const toolId = string(object(params.toolCall).toolCallId)
          const channel = this.process
          const prompt = antigravityPrompt(event,this.root,frame => { if (!channel || channel !== this.process) throw new Error(`The ${this.label} permission channel closed.`); channel.write(frame); this.permissionIds.delete(key) },this.tools.get(`${sessionId}:${toolId}`),this.provider)
          if (prompt) {
            const respond = prompt.respond
            prompt.respond = response => {
              const answer = respond(response)
              if (response.action === 'reject' && sessionId === this.root) this.widgetCompletion?.denied({
                ...this.tools.get(`${sessionId}:${toolId}`),
                ...Object.fromEntries(Object.entries(object(params.toolCall)).filter(([,value]) => value != null)),
              })
              return answer
            }
            this.permissionIds.set(key,{id:event.id,group:sessionId}); this.prompts.add(prompt); return
          }
        } catch { /* Unsupported requests are rejected below. */ }
        this.process?.write({jsonrpc:'2.0',id:event.id,result:{outcome:{outcome:'cancelled'}}}); return
      }
      this.process?.write({jsonrpc:'2.0',id:event.id,error:{code:-32601,message:'This client does not support this request.'}}); return
    }
    if (event.method !== 'session/update' || !known) return
    if (type === 'subagent_update') {
      const id = string(update.sessionId)
      if (!id || id === this.root || id === sessionId || id.length > 256 || !this.root || this.children.size >= 128 && !this.children.has(id)) return
      const fresh = !this.children.has(id); this.children.add(id)
      const state = object(update.state)
      const status = ['running','requires_action'].includes(string(state.state)) ? 'running' : state.state === 'idle' ? state.stopReason === 'cancelled' ? 'cancelled' : state.stopReason === 'end_turn' ? 'completed' : state.stopReason ? 'needs_attention' : undefined : undefined
      const unknown = update.state === null || state.state === 'unknown' || (!status && fresh)
      const failure = string(object(state.error).message)
      if (state.state === 'idle') this.flushChild(id)
      this.sink.nativeSubagent?.({provider:this.provider,scope:this.root,id,...(sessionId !== this.root ? {parentId:sessionId} : {}),agentId:id,...(string(update.title) ? {title:string(update.title)} : {}),...(string(update.description) ? {prompt:string(update.description)} : {}),...(status ? {status} : {}),...(unknown ? {observationUnknown:true} : {}),...(state.state === 'requires_action' ? {activity:{phase:'needs_attention',detail:'Permission needed'}} : {}),...(failure ? {message:{id:`state:${Date.now()}`,role:'system',content:failure}} : {})})
      return
    }
    if (!this.active && sessionId === this.root) return // Loading a native session may replay its old transcript.
    const tracker = this.tracker(sessionId), content = object(update.content)
    if (type === 'agent_message_chunk' && content.type === 'text') {
      const text = string(content.text)
      const messageId = string(update.messageId)
      if (sessionId === this.root) {
        const separator = messageId && this.rootMessageId && messageId !== this.rootMessageId ? '\n\n' : ''
        this.rootMessageId = messageId || this.rootMessageId
        this.draft += separator+text; this.sink.delta?.(separator+text)
      } else {
        const previous = this.childDrafts.get(sessionId)
        if (messageId && previous?.messageId && messageId !== previous.messageId) this.flushChild(sessionId)
        const current = this.childDrafts.get(sessionId)
        this.childDrafts.set(sessionId,{text:((current?.text ?? '')+text).slice(0,100_000),messageId:messageId || current?.messageId || ''})
        this.sink.nativeSubagent?.({provider:this.provider,scope:this.root!,id:sessionId,existingOnly:true,delta:text})
      }
      tracker.work()
    } else if (type === 'agent_thought_chunk') tracker.work()
    else if (type === 'tool_call' || type === 'tool_call_update') {
      const id = string(update.toolCallId)
      if (!id || id.length > 256) return
      const key = `${sessionId}:${id}`
      if (this.tools.size >= 512 && !this.tools.has(key)) this.tools.delete(this.tools.keys().next().value!)
      const reviewFields = new Set(['toolCallId','title','kind','rawInput','locations','content'])
      const details = {...this.tools.get(key),...Object.fromEntries(Object.entries(update).filter(([field,value]) => reviewFields.has(field) && value != null))}
      this.tools.set(key,JSON.stringify(details).length <= 128_000 ? details : {toolCallId:id,title:update.title,_canvyardTruncated:true})
      if (sessionId === this.root) this.widgetCompletion?.observe(details, update)
      if (['completed','failed'].includes(string(update.status))) tracker.end(id,update.status === 'failed')
      else tracker.begin(id,string(update.title) || 'Tool')
    } else if (type === 'usage_update' && sessionId === this.root) {
      const usage = contextUsage(update.used,update.size)
      if (usage) this.sink.contextUsage?.(usage)
    } else if (type === 'session_message' && sessionId !== this.root && Array.isArray(update.content)) {
      const text = update.content.map(object).filter(block => block.type === 'text').map(block => string(block.text)).join('\n')
      if (text) this.sink.nativeSubagent?.({provider:this.provider,scope:this.root!,id:sessionId,existingOnly:true,message:{id:string(update.messageId) || `message:${Date.now()}`,role:'system',content:text}})
    }
  }
  nativeCapabilities() { return {sendMode:null,canStop:false,reason:`${this.label} child sessions are controlled by their owning agent.`} as const }
  async stop() {
    ++this.generation; this.cancelPermissions('The owning session stopped.')
    const channel = this.process
    if (channel && this.root && this.active) { try { channel.write({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:this.root}}) } catch { /* Already closed. */ } }
    this.process = null; this.ready = null; this.active = false; this.busy = false
    this.widgetCompletion = null
    this.tools.clear(); this.children.clear(); this.trackers.clear(); this.childDrafts.clear(); this.commandUpdates.clear()
    if (channel) await channel.stop()
    return {resumeId:this.sent ? this.root : null}
  }
}
