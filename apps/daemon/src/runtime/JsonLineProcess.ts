import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
export type SpawnJsonCli = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams
export const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
export const string = (value: unknown): string => typeof value === 'string' ? value : ''
export const diagnostic = (value: string) => value.replace(/\x1b\[[0-9;]*m/g, '').replace(/\bsk-[a-zA-Z0-9_-]+/g, '[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(-2500).trim()

/** Bounded JSONL transport; each owner has its own process and request namespace. */
export class JsonLineProcess {
  readonly child: ChildProcessWithoutNullStreams
  readonly closed: Promise<void>
  private stopped = false
  private pending = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  private counter = 0
  constructor(command: string, args: string[], cwd: string, private readonly protocol: 'codex' | 'claude' | 'agy' | 'hermes', onEvent: (event: Record<string, unknown>) => void, onExit: (error: string) => void, launch: SpawnJsonCli = spawn, environment?: NodeJS.ProcessEnv) {
    this.child = launch(command, args, { cwd, env: { ...process.env, ...environment }, detached: process.platform !== 'win32', windowsHide: true })
    let buffer = '', stderr = '', failure = ''
    const decoder = new StringDecoder('utf8')
    const parse = (line: string) => {
      let event: Record<string, unknown>
      try { event = object(JSON.parse(line)) } catch { return }
      const response = protocol === 'claude' ? object(event.response) : event
      const id = protocol === 'claude' ? string(response.request_id) : String(event.id ?? '')
      const request = this.pending.get(id)
      if (request && (protocol === 'claude' ? event.type === 'control_response' : !event.method)) {
        clearTimeout(request.timer); this.pending.delete(id)
        if (response.error || response.subtype === 'error') request.reject(new Error(diagnostic(string(object(response.error).message) || string(response.error) || 'The CLI rejected this control.')))
        else request.resolve(object(protocol === 'claude' ? response.response : event.result))
        return
      }
      onEvent(event)
    }
    this.child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      if (buffer.length > 4_000_000) { failure = 'CLI event exceeded the supported size.'; this.child.kill('SIGTERM'); return }
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1); parse(line) }
    })
    this.child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-8000) })
    this.child.on('error', error => { failure = error.message })
    this.child.stdin.on('error', () => {})
    this.closed = new Promise(resolve => this.child.once('close', code => {
      buffer += decoder.end(); if (buffer.trim()) parse(buffer)
      const error = diagnostic(failure || stderr || `CLI control channel closed (${code ?? 'unknown'}).`)
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new Error(error)) }
      this.pending.clear()
      if (!this.stopped) onExit(error)
      resolve()
    }))
  }
  write(event: unknown) {
    if (this.stopped || this.child.stdin.destroyed || this.child.stdin.writableEnded) throw new Error('The native CLI control channel is closed.')
    this.child.stdin.write(JSON.stringify(event) + '\n')
  }
  request(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    const id = String(++this.counter)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Native CLI control timed out (${method}). Its result is unknown; inspect the task before retrying.`)) }, timeoutMs)
      timer.unref()
      this.pending.set(id, { resolve, reject, timer })
      try { this.write(this.protocol === 'claude' ? { type: 'control_request', request_id: id, request: { subtype: method, ...params } } : { ...(['agy', 'hermes'].includes(this.protocol) ? {jsonrpc:'2.0'} : {}), id, method, params }) }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
    })
  }
  async stop() {
    this.stopped = true
    const signal = (name: NodeJS.Signals) => {
      if (!this.child.pid) return
      try { if (process.platform !== 'win32') process.kill(-this.child.pid, name); else this.child.kill(name) } catch { this.child.kill(name) }
    }
    signal('SIGTERM')
    const timer = setTimeout(() => signal('SIGKILL'), 2000); timer.unref()
    await this.closed; clearTimeout(timer)
  }
}
