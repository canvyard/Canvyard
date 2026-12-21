import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { WidgetProposalSchema } from '@canvyard/shared'

const browser = /\b(?:browser|playwright|puppeteer|chromium|chrome|webdriver|selenium)\b/i
const unavailable = /(?:browser|playwright|puppeteer|chromium|chrome|webdriver).{0,180}(?:unavailable|not found|not installed|missing|failed to launch|doesn't exist|does not exist|startup timed out)|cannot find (?:module|package).{0,100}(?:playwright|puppeteer)|spawn.{0,100}ENOENT/i

/** One completion-only continuation, never an approval or a retry of the blocked check. */
export class WidgetCompletionFallback {
  private readonly before: Map<string, { hash: string; proposal: boolean }>
  private blocked: 'rejected' | 'unavailable' | null = null
  private otherDenied = false
  used = false
  constructor(private readonly directory: string, private readonly requestId: string, private readonly request: string) {
    this.before = this.artifacts()
  }

  private read(file: string, limit: number): string | null {
    try {
      const root = fs.realpathSync(this.directory), candidate = path.resolve(root, file)
      const relative = path.relative(root, fs.realpathSync(candidate))
      if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative) || fs.lstatSync(candidate).isSymbolicLink()) return null
      const fd = fs.openSync(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      try {
        const stat = fs.fstatSync(fd)
        if (!stat.isFile() || stat.size > limit) return null
        const buffer = Buffer.alloc(limit + 1)
        const size = fs.readSync(fd, buffer, 0, buffer.length, 0)
        return size <= limit ? buffer.subarray(0, size).toString('utf8') : null
      } finally { fs.closeSync(fd) }
    } catch { return null }
  }

  private artifacts() {
    const result = new Map<string, { hash: string; proposal: boolean }>()
    if (!this.requestId) return result
    try {
      for (const file of fs.readdirSync(this.directory).filter(file => /\.(?:html|json)$/i.test(file)).sort().slice(0, 64)) {
        const text = this.read(file, /\.html$/i.test(file) ? 500_000 : 2_000_000)
        if (!text?.trim()) continue
        let proposal = false
        if (/\.json$/i.test(file)) {
          try { proposal = WidgetProposalSchema.safeParse(JSON.parse(text)).success } catch { /* Not a proposal. */ }
          if (!proposal) continue
        }
        result.set(file, { hash: createHash('sha256').update(text).digest('hex'), proposal })
      }
    } catch { /* An unavailable project cannot be recovered. */ }
    return result
  }

  private browserCheck(tool: Record<string, unknown>): boolean {
    // A denied edit/read/fetch is not optional browser verification, even when
    // its source or project path mentions a browser.
    if (['edit', 'delete', 'move', 'read', 'search', 'fetch'].includes(String(tool.kind))) return false
    const command = JSON.stringify({ title: tool.title, input: tool.rawInput }).slice(0, 128_000)
    let description = command.split(this.directory).join('')
    try { description = description.split(fs.realpathSync(this.directory)).join('') } catch { /* Missing project. */ }
    if (browser.test(description)) return true
    // Permission requests often name only `node verify-widget.mjs`. Inspect local
    // source as data, without executing it or following paths outside the project.
    return [...command.matchAll(/[\w./-]+\.(?:mjs|cjs|js|py)\b/g)].slice(0, 8)
      .some(match => browser.test(this.read(match[0], 256_000) ?? ''))
  }

  denied(tool: Record<string, unknown>) {
    if (this.browserCheck(tool)) this.blocked = 'rejected'
    else this.otherDenied = true
  }

  observe(tool: Record<string, unknown>, update: Record<string, unknown>) {
    if (this.browserCheck(tool) && unavailable.test(JSON.stringify(update.content ?? '').slice(0, 128_000))) this.blocked ??= 'unavailable'
  }

  recover(draft: string, stopReason: unknown): string | null {
    if (this.used || !this.blocked || this.otherDenied || !this.requestId || !['end_turn', 'cancelled'].includes(String(stopReason)) || /^```agentcanvas-widget\b/m.test(draft)) return null
    const fresh = [...this.artifacts()].filter(([name, value]) => this.before.get(name)?.hash !== value.hash)
    const requestedWidget = /\bwidget\b/i.test(this.request)
    if (!fresh.some(([, value]) => value.proposal || requestedWidget)) return null
    this.used = true
    return [
      'Canvyard completion fallback for the SAME user request, not a new task.',
      `The optional browser verification was ${this.blocked}. It remains unverified. Do not retry the denied/unavailable check, use another browser/driver, install tools, disable sandbox protections, or run further shell/network commands.`,
      `Work only with the widget files already created in project ${JSON.stringify(this.directory)}. Use file-edit tools to save the complete proposal JSON if necessary, preserving the existing HTML, fetcher, actions and real sample data. Do not repeat external operations or invent data.`,
      `Finish now with a brief honest summary of the unverified browser check and a standalone fenced agentcanvas-widget-file block containing {"requestId":${JSON.stringify(this.requestId)},"path":"widget.json"} (or the actual saved proposal path). The opening fence and JSON must be on separate lines. This stages an unapproved preview only; the user still approves it.`,
      'If the artifact cannot be completed from the existing files, state the concrete blocker. Do not claim completion or emit an invalid proposal.',
    ].join('\n\n')
  }
}
