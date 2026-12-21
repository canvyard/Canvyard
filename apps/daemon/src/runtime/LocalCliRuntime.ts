import { HermesAcpRuntime } from './HermesAcpRuntime'
import { AntigravityAcpRuntime } from './AntigravityAcpRuntime'
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { CLI_PROVIDERS, CLI_PROVIDER_LABELS, type CliProvider, type EffectiveContext } from '@canvyard/shared'
import { HttpError } from '../errors'
import type { AgentRuntime, AgentRuntimeFactory, RuntimeContext, RuntimeSink, StopResult } from './AgentRuntime'
import { NativeSubagentEvents } from './nativeSubagents'
import { cliArguments, cliPrompt, isQuotaFailure } from './cliProtocol'
export { cliArguments, cliPrompt, isQuotaFailure } from './cliProtocol'
import { CodexAppServerRuntime } from './CodexAppServerRuntime'
import { ClaudeInteractiveRuntime } from './ClaudeInteractiveRuntime'
import { ActivityTracker, codexActivity, claudeActivity } from './ActivityTracker'
import { findLocalCli } from './localAgents'
import { claudeContextTokens, codexContextUsage, contextUsage } from './contextUsage'

type SpawnCli = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams
export interface CliRuntimeOptions {
  provider: CliProvider
  executable: string
  spawn?: SpawnCli
  timeoutMs?: number
}
const object = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
const string = (value: unknown): string => typeof value === 'string' ? value : ''
const validResumeId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)

function safeError(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, '').replace(/\bsk-[a-zA-Z0-9_-]+/g, '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(-2500).trim()
}

/** One native CLI conversation per box, with one subprocess per turn and explicit resume IDs. */
export class LocalCliRuntime implements AgentRuntime {
  readonly provider: CliProvider
  private child: ChildProcessWithoutNullStreams | null = null
  private completion: Promise<void> = Promise.resolve()
  private resumeId: string | null
  private stopping = false
  private readonly native: NativeSubagentEvents

  constructor(private readonly ctx: RuntimeContext, private readonly sink: RuntimeSink, private readonly options: CliRuntimeOptions) {
    this.provider = options.provider
    this.native = new NativeSubagentEvents(this.provider, event => this.sink.nativeSubagent?.(event))
    this.resumeId = validResumeId(ctx.resumeId) ? ctx.resumeId : null
  }

  nativeCapabilities() {
    return { sendMode: null, canStop: false, reason: this.provider === 'agy'
      ? 'Antigravity exposes child observations only. Send follow-ups or stop work from the parent chat.'
      : 'This CLI adapter does not support native task controls.' } as const
  }

  send(text: string, context: EffectiveContext): void {
    if (this.child) throw new HttpError(409, 'This agent is already working. Stop it or wait for its reply.')
    this.stopping = false
    const activity = new ActivityTracker(update => this.sink.activity?.(update))
    let draft = ''
    let lastCommitted = ''
    let messageCount = 0
    let failure = ''
    let failureCode = ''
    let stderr = ''
    let pending = ''
    let claudeTokens: number | null = null
    let claudeModel = ''
    let forceTimer: NodeJS.Timeout | null = null
    const terminate = () => {
      this.signal('SIGTERM')
      if (!forceTimer) { forceTimer = setTimeout(() => this.signal('SIGKILL'), 2000); forceTimer.unref() }
    }
    const decoder = new StringDecoder('utf8')
    const completedItems = new Set<string>()
    const rememberId = (id: unknown) => {
      if (!validResumeId(id)) return
      this.resumeId = id
      this.sink.resumeId?.(id)
    }
    const delta = (text: string) => {
      if (!text || this.stopping) return
      draft += text
      this.sink.delta?.(text)
    }
    const commit = (text: string) => {
      if (!text.trim() || this.stopping) return
      if (text.startsWith(draft)) delta(text.slice(draft.length))
      lastCommitted = text
      messageCount++
      this.sink.message(text)
      draft = ''
    }
    const parse = (line: string) => {
      let event: Record<string, unknown>
      try { event = object(JSON.parse(line)) } catch { return }
      if (this.stopping) return
      const reportedContext = codexContextUsage(event)
      if (this.provider === 'codex' && reportedContext) this.sink.contextUsage?.(reportedContext)
      if (this.native.parse(event)) return
      if (this.provider === 'codex') {
        if (event.type === 'turn.started') activity.start()
        if (['item.started', 'item.updated', 'item.completed'].includes(string(event.type))) codexActivity(activity, string(event.type).split('.')[1]!, object(event.item))
        if (event['type'] === 'thread.started') rememberId(event['thread_id'])
        const item = object(event['item'])
        if (item['type'] === 'agent_message' && typeof item['text'] === 'string') {
          const text = item['text']
          const id = string(item['id'])
          if (id && completedItems.has(id)) return
          if (event['type'] === 'item.completed') {
            if (!id || !completedItems.has(id)) { commit(text); if (id) completedItems.add(id) }
          } else if (text.startsWith(draft)) delta(text.slice(draft.length))
        }
        if (event['type'] === 'turn.failed' || event['type'] === 'error') {
          failure = string(object(event['error'])['message']) || string(event['message']) || 'Codex could not complete this turn.'
          failureCode = string(object(event['error'])['code']) || string(object(event['error'])['type']) || string(object(event['error'])['codexErrorInfo']) || failureCode
        }
        if (event['type'] === 'turn.completed') { failure = ''; failureCode = '' }
      } else if (this.provider === 'agy') {
        rememberId(event['conversation_id'])
        if (event['event'] === 'step_update') {
          const step = object(event['step_update'])
          if (step['step_type'] === 'agent_response') { activity.work(); delta(string(step['text_delta'])) }
        }
        if (event['event'] === 'result') {
          const result = object(event['result'])
          rememberId(result['conversation_id'])
          const text = string(result['response'])
          if (result['status'] === 'ERROR' || result['error']) {
            failure = string(result['error']) || string(object(result['error'])['message']) || text || 'Antigravity could not complete this turn.'
            failureCode = string(object(result['error'])['code'])
          } else { failure = ''; failureCode = ''; if (text) commit(text) }
        }
      } else {
        claudeActivity(activity, event)
        rememberId(event['session_id'])
        if (event['type'] === 'stream_event') {
          const change = object(object(event['event'])['delta'])
          if (change['type'] === 'text_delta') delta(string(change['text']))
        }
        if (event['type'] === 'assistant') {
          const message = object(event['message'])
          // Ignore child sessions: their context belongs to a different agent.
          if (!event['parent_tool_use_id'] && !event['error']) {
            claudeTokens = claudeContextTokens(message['usage'])
            claudeModel = string(message['model'])
          }
          const content = Array.isArray(message['content']) ? message['content'] : []
          const text = content.map(block => object(block)['type'] === 'text' ? string(object(block)['text']) : '').join('\n')
          const id = string(message['id'])
          const key = `${id}:${text}`
          if (event['error']) { failure = text || 'Claude Code could not complete this turn.'; failureCode = string(event['error']) }
          else if (text && !completedItems.has(key)) { commit(text); completedItems.add(key) }
        }
        if (event['type'] === 'result') {
          const models = object(event['modelUsage'])
          const model = object(models[claudeModel])
          const usage = contextUsage(claudeTokens, model['contextWindow'])
          if (usage) this.sink.contextUsage?.(usage)
          if (event['is_error']) failure = string(event['result']) || (Array.isArray(event['errors']) ? event['errors'].map(String).join('\n') : 'Claude Code could not complete this turn.')
          else {
            failure = ''; failureCode = ''
            if (typeof event['result'] === 'string' && event['result'] !== lastCommitted) commit(event['result'])
          }
          if (Array.isArray(event['permission_denials']) && event['permission_denials'].length) {
            failure = 'Claude Code needs a tool permission that this unattended run cannot approve. Review the CLI permissions in a terminal, then retry.'
          }
        }
      }
    }
    const consume = (chunk: Buffer) => {
      pending += decoder.write(chunk)
      if (pending.length > 4_000_000) { failure = 'CLI output exceeded the supported event size.'; terminate(); return }
      let newline: number
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline)
        pending = pending.slice(newline + 1)
        parse(line)
      }
    }

    const launch = this.options.spawn ?? spawn
    const child = launch(this.options.executable, cliArguments(this.provider, this.resumeId, this.ctx.session), {
      cwd: this.ctx.workspaceDir, env: { ...process.env }, detached: process.platform !== 'win32', windowsHide: true,
    })
    this.child = child
    this.sink.status('working')
    const timeout = setTimeout(() => { failure = 'The CLI run timed out. You can retry or shorten the task.'; terminate() }, this.options.timeoutMs ?? 30 * 60_000)
    timeout.unref()
    this.completion = new Promise(resolve => {
      child.stdout.on('data', consume)
      child.stderr.on('data', (data: Buffer) => { stderr = (stderr + data.toString('utf8')).slice(-8000) })
      child.on('error', error => { failure = error.message })
      child.once('close', (code) => {
        clearTimeout(timeout)
        if (forceTimer) clearTimeout(forceTimer)
        pending += decoder.end()
        if (pending.trim()) parse(pending)
        if (!this.stopping) {
          if (draft.trim()) commit(draft)
          if (failure || code !== 0 || messageCount === 0) {
            const detail = safeError(failure || stderr || `CLI exited with code ${code ?? 'unknown'} without a reply.`)
            this.sink.error?.(`${CLI_PROVIDER_LABELS[this.provider]}: ${detail}`, isQuotaFailure(detail, failureCode) ? 'quota' : 'other')
            activity.finish('needs_attention'); this.sink.status('needs_attention')
          } else { activity.finish(); this.sink.status('idle') }
        }
        if (this.child === child) this.child = null
        resolve()
      })
      // EPIPE is followed by the process exit/error event, which supplies the useful diagnostic.
      child.stdin.on('error', () => {})
      const prompt = cliPrompt(this.ctx, context, text, this.resumeId !== null)
      this.ctx.capturePrompt?.(prompt, this.resumeId !== null)
      child.stdin.end(this.provider === 'agy' ? `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n` : prompt)
    })
  }

  private signal(signal: NodeJS.Signals): void {
    if (!this.child?.pid) return
    try { if (process.platform !== 'win32') process.kill(-this.child.pid, signal); else this.child.kill(signal) }
    catch { this.child.kill(signal) }
  }

  async stop(): Promise<StopResult> {
    this.stopping = true
    if (this.child) {
      this.signal('SIGTERM')
      const force = setTimeout(() => this.signal('SIGKILL'), 2000)
      force.unref()
      await this.completion
      clearTimeout(force)
    }
    return { resumeId: this.resumeId }
  }
}

export class LocalCliRuntimeFactory implements AgentRuntimeFactory {
  create(ctx: RuntimeContext, sink: RuntimeSink): AgentRuntime {
    const provider = ctx.session.cliProvider
    if (!CLI_PROVIDERS.includes(provider as CliProvider)) throw new HttpError(400, 'Choose a local CLI for this Agent card before sending a message.')
    const cliProvider = provider as CliProvider
    const executable = findLocalCli(cliProvider)
    if (!executable) throw new HttpError(400, `${CLI_PROVIDER_LABELS[cliProvider]} is not installed or is not on the daemon PATH.`)
    if (cliProvider === 'hermes') return new HermesAcpRuntime(ctx, sink, { executable })
    if (cliProvider === 'codex') return new CodexAppServerRuntime(ctx, sink, { executable })
    if (cliProvider === 'claude') return new ClaudeInteractiveRuntime(ctx, sink, { executable })
    return new AntigravityAcpRuntime(ctx, sink, { executable })
  }
}
