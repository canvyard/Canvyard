import { AgentActionSchema, type AgentAction } from '@canvyard/shared'
import { z } from 'zod'

export function visibleAgentStream(output: string): string {
  return output.replace(/^```agentcanvas[^\n]*\n[\s\S]*?(?:^```[ \t]*(?:\n|$)|$(?![\s\S]))/gm, '').trimEnd()
}

/** CLI-independent output actions. Only complete, explicitly tagged blocks are executable. */
export function parseAgentActions(output: string, requestId: string): { text: string; actions: AgentAction[]; errors: string[] } {
  const actions: AgentAction[] = [], errors: string[] = []
  let text = output.replace(/^```agentcanvas\s*\n([\s\S]*?)^```\s*$/gm, (_block, json: string) => {
    try {
      const { requestId: actionRequestId, ...action } = AgentActionSchema.extend({ requestId: z.string().min(1) }).parse(JSON.parse(json))
      if (actionRequestId !== requestId) throw new Error('Action belongs to another turn')
      actions.push(action)
    } catch { errors.push('Invalid or stale agent communication action. Use this turn’s requestId with to, kind, and message.') }
    return ''
  }).trim()
  if (/^```agentcanvas\b/m.test(text)) { errors.push('Incomplete agent communication action.'); text = visibleAgentStream(text) }
  if (actions.length > 5) { errors.push('At most five agent communication actions are allowed per turn.'); actions.length = 0 }
  return { text, actions, errors }
}
