import type { ActivityUpdate, AgentToolActivity } from '@canvyard/shared'
import path from 'node:path'

/** Keeps parallel tool calls distinct, and sends changes rather than token-level heartbeats. */
export class ActivityTracker {
  private tools = new Map<string, string>()
  private last = ''
  private closed = new Set<string>()
  private waiting = new Map<string, string>()
  private steps = new Map<string, AgentToolActivity>()
  constructor(private readonly emit: (activity: ActivityUpdate) => void) {}
  private publish(activity: ActivityUpdate) {
    if (this.steps.size) activity = { ...activity, steps: [...this.steps.values()].slice(-40) }
    const key = JSON.stringify(activity)
    if (key === this.last) return
    this.last = key; this.emit(activity)
  }
  work(phase: 'working' | 'thinking' = 'thinking') {
    if (this.waiting.size) this.publish({ phase: 'needs_attention', detail: [...this.waiting.values()].at(-1)! })
    else if (this.tools.size) this.publish({ phase: 'running_tools', tool: [...this.tools.values()].at(-1)!, toolCount: this.tools.size })
    else this.publish({ phase })
  }
  begin(id: string, name: string, summary = name) {
    if (!id || this.closed.has(id) || (this.tools.size >= 512 && !this.tools.has(id))) return
    this.tools.set(id, name || 'Tool')
    this.steps.set(id, { id, tool: name || 'Tool', summary: summary === name && this.steps.has(id) ? this.steps.get(id)!.summary : summary || name || 'Tool', state: 'running' })
    if (this.steps.size > 40) this.steps.delete(this.steps.keys().next().value!)
    this.work()
  }
  end(id: string, failed = false) {
    if (!id) return
    this.closed.add(id); if (this.closed.size > 512) this.closed.delete(this.closed.values().next().value!)
    const step = this.steps.get(id)
    if (step) this.steps.set(id, { ...step, state: failed ? 'failed' : 'completed' })
    const tool = this.tools.delete(id), waiting = this.waiting.delete(id); if (tool || waiting) this.work()
  }
  attention(detail: string, id?: string) { if (id && (this.waiting.size < 512 || this.waiting.has(id))) this.waiting.set(id, detail); this.publish({ phase: 'needs_attention', detail }) }
  start(phase: 'working' | 'thinking' = 'thinking') { this.tools.clear(); this.waiting.clear(); this.closed.clear(); this.steps.clear(); this.work(phase) }
  /** `working` closes a native segment while preserving history in the same app turn. */
  finish(phase: 'idle' | 'needs_attention' | 'working' = 'idle') {
    for (const id of [...this.tools.keys(), ...this.waiting.keys()]) {
      this.closed.add(id)
      const step = this.steps.get(id)
      if (step) this.steps.set(id, { ...step, state: 'interrupted' })
    }
    this.tools.clear(); this.waiting.clear(); this.publish({ phase })
  }
}
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {}
const str = (v: unknown) => typeof v === 'string' ? v : ''
const codexTools: Record<string, string> = {
  commandExecution: 'Shell', command_execution: 'Shell', mcpToolCall: 'MCP tool', mcp_tool_call: 'MCP tool',
  dynamicToolCall: 'Tool', dynamic_tool_call: 'Tool', fileChange: 'Edit files', file_change: 'Edit files',
  webSearch: 'Web search', web_search: 'Web search', imageGeneration: 'Generate image', image_generation: 'Generate image',
  collabAgentToolCall: 'Delegation', collab_tool_call: 'Delegation',
}
/** Use file labels and URL hosts only. Never echo commands, search queries or tool input. */
function commandSummary(command: string): string {
  const host = command.match(/https?:\/\/([a-z0-9.-]+)(?=[:/\s?'"\)]|$)/i)?.[1]
  if (/\b(?:curl|wget)\b/.test(command)) return host ? `Fetching data from ${host}` : 'Fetching data'
  const script = command.match(/\b(?:node|tsx|python3?|bun)\s+(?:['"])?([\w./-]+\.(?:[cm]?[jt]s|py))\b/)
  if (script) return `Running ${path.basename(script[1]!)}`
  if (/\b(?:npm|pnpm|bun)\s+(?:run\s+)?(?:test|typecheck|build)\b/.test(command)) return 'Running project checks'
  return 'Running a shell command'
}
function fileLabel(value: string): string {
  const name = path.basename(value)
  return /^[\w.-]+\.(?:[cm]?[jt]sx?|json|html?|css|md|py|ya?ml|toml|txt|svg|sql|sh)$/i.test(name) && !/sk-|token|secret|password/i.test(name) ? name : 'project file'
}
function codexSummary(item: Record<string, unknown>, name: string): string {
  if (['commandExecution', 'command_execution'].includes(str(item.type))) {
    const actions = Array.isArray(item.commandActions) ? item.commandActions.map(obj) : []
    const labels = actions.filter(action => action.type !== 'unknown').map(action => action.type === 'read' ? `Reading ${fileLabel(str(action.path) || str(action.name))}` : action.type === 'listFiles' ? 'Listing project files' : 'Searching project files')
    return labels.length ? [...new Set(labels)].slice(0, 3).join(' · ') : commandSummary(str(item.command))
  }
  if (['fileChange', 'file_change'].includes(str(item.type))) {
    const files = (Array.isArray(item.changes) ? item.changes.map(obj).map(change => fileLabel(str(change.path))) : []).filter(Boolean)
    return files.length ? `Editing ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` +${files.length - 3}` : ''}` : 'Editing project files'
  }
  return name
}
export function codexActivity(tracker: ActivityTracker, lifecycle: string, item: Record<string, unknown>) {
  const type = str(item.type), name = codexTools[type]
  if (name) {
    if (lifecycle === 'started' || lifecycle === 'updated') tracker.begin(str(item.id), (type === 'mcpToolCall' || type === 'mcp_tool_call' || type === 'dynamicToolCall' || type === 'dynamic_tool_call') ? str(item.tool) || name : name, codexSummary(item, name))
    else if (lifecycle === 'completed') tracker.end(str(item.id), item.status === 'failed' || typeof item.exitCode === 'number' && item.exitCode !== 0 || Boolean(item.error))
  } else if (['reasoning', 'agentMessage', 'agent_message'].includes(type)) tracker.work()
}
export function claudeActivity(tracker: ActivityTracker, event: Record<string, unknown>) {
  if (event.type === 'tool_progress') { tracker.begin(str(event.tool_use_id), str(event.tool_name)); return }
  const stream = obj(event.event)
  if (event.type === 'stream_event' && ['message_start', 'content_block_start', 'content_block_delta'].includes(str(stream.type))) tracker.work()
  const content = obj(event.message).content
  for (const value of Array.isArray(content) ? content : []) {
    const block = obj(value)
    if (event.type === 'assistant' && block.type === 'tool_use') {
      const name = str(block.name)
      if (['AskUserQuestion', 'ExitPlanMode'].includes(name)) tracker.attention(name === 'AskUserQuestion' ? 'Reply needed' : 'Plan review needed', str(block.id))
      else {
        const input = obj(block.input), file = fileLabel(str(input.file_path) || str(input.path))
        const summary = name === 'Bash' ? commandSummary(str(input.command)) : file && ['Read', 'Write', 'Edit'].includes(name) ? `${name === 'Read' ? 'Reading' : 'Editing'} ${file}` : name
        tracker.begin(str(block.id), name, summary)
      }
    } else if (event.type === 'user' && block.type === 'tool_result') tracker.end(str(block.tool_use_id), block.is_error === true)
    else if (event.type === 'assistant' && ['thinking', 'text'].includes(str(block.type))) tracker.work()
  }
}
