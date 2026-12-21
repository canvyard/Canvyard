import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

type SpawnQuery = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams
interface CliQuery<T> {
  executable: string
  args: string[]
  cwd: string
  initialMessages?: unknown[]
  onEvent?: (event: Record<string, unknown>, send: (request: unknown) => void) => T | undefined
  onText?: (output: string) => T
  timeoutMs?: number
  spawn?: SpawnQuery
}

/** A bounded, prompt-free CLI query. Callers whitelist the metadata they return. */
export function queryCli<T>(query: CliQuery<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = (query.spawn ?? spawn)(query.executable, query.args, { cwd: query.cwd, env: { ...process.env }, detached: process.platform !== 'win32', windowsHide: true })
    const decoder = new StringDecoder('utf8')
    let finished = false, exited = false, pending = '', output = '', total = 0
    const kill = (signal: NodeJS.Signals) => { if (exited) return; try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, signal); else child.kill(signal) } catch { /* Already exited. */ } }
    const finish = (result?: T, error?: Error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      child.stdin.end()
      if (!exited) {
        kill('SIGTERM')
        const force = setTimeout(() => kill('SIGKILL'), 2000)
        force.unref()
        child.once('close', () => clearTimeout(force))
      }
      if (error) reject(error)
      else resolve(result as T)
    }
    const timer = setTimeout(() => finish(undefined, new Error('CLI query timed out. Check CLI sign-in and retry.')), query.timeoutMs ?? 20_000)
    const send = (request: unknown) => { if (!finished) child.stdin.write(`${JSON.stringify(request)}\n`) }
    const parse = (line: string) => {
      let event: unknown
      try { event = JSON.parse(line) } catch { return }
      if (!event || typeof event !== 'object') return
      try {
        const result = query.onEvent?.(event as Record<string, unknown>, send)
        if (result !== undefined) finish(result)
      } catch (error) { finish(undefined, error instanceof Error ? error : new Error('Could not read the CLI response.')) }
    }
    child.stdout.on('data', chunk => {
      if (finished) return
      total += chunk.length
      if (total > 4_000_000) { finish(undefined, new Error('CLI query output was too large.')); return }
      const text = decoder.write(chunk)
      if (query.onText) { output += text; return }
      pending += text
      let index: number
      while (!finished && (index = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, index); pending = pending.slice(index + 1); parse(line) }
    })
    child.stderr.on('data', () => {})
    child.stdin.on('error', () => {})
    child.once('error', () => finish(undefined, new Error('Could not start the installed CLI.')))
    child.once('close', code => {
      exited = true
      if (finished) return
      if (query.onText && code === 0) {
        try { finish(query.onText(output + decoder.end())) }
        catch (error) { finish(undefined, error instanceof Error ? error : new Error('Could not read the CLI response.')) }
      } else {
        pending += decoder.end()
        if (pending.trim()) parse(pending)
        if (!finished) finish(undefined, new Error('The CLI query failed. Check its configuration and sign-in.'))
      }
    })
    for (const message of query.initialMessages ?? []) send(message)
    if (!query.initialMessages?.length) child.stdin.end()
  })
}
