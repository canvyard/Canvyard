import { DelegationActionSchema, type Delegation } from '@canvyard/shared'

export function parseDelegations(output: string, requestId: string): { text: string; tasks: Delegation[]; errors: string[] } {
  const tasks: Delegation[] = [], errors: string[] = []
  let text = output.replace(/^```agentcanvas-delegate[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm, (_block, json: string) => {
    try {
      const { requestId: actual, ...task } = DelegationActionSchema.parse(JSON.parse(json))
      if (!requestId || requestId !== actual) throw new Error('Stale action')
      tasks.push(task)
    } catch { errors.push('Invalid or stale sub-agent request. Use this turn’s requestId with key, title, and task.') }
    return ''
  }).trim()
  if (/^```agentcanvas-delegate\b/m.test(text)) {
    text = text.replace(/^```agentcanvas-delegate[^\n]*\n[\s\S]*$/m, '').trimEnd()
    errors.push('Incomplete sub-agent request.')
  }
  if (tasks.length > 3 || new Set(tasks.map(task => task.key)).size !== tasks.length) {
    errors.push('Delegate at most three tasks per turn, each with a unique key.'); tasks.length = 0
  }
  return { text, tasks, errors }
}
