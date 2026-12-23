import type { AgentSession } from '@canvyard/shared'

export interface SettledAgent {
  key: string
  title: string
  color: string
  sessions: AgentSession[]
}

/** Group archived conversations by agent identity, including agents still on the canvas. */
export function groupSettledAgents(sessions: AgentSession[]): SettledAgent[] {
  const agents = new Map<string, SettledAgent>()
  const newestFirst = sessions.filter(session => !session.isSubagent && session.lifecycle === 'settled')
    .sort((a, b) => (b.settledAt ?? b.createdAt) - (a.settledAt ?? a.createdAt))
  for (const session of newestFirst) {
    const key = JSON.stringify([session.workspaceId, session.boxId])
    const agent = agents.get(key)
    if (agent) agent.sessions.push(session)
    else agents.set(key, { key, title: session.title, color: session.color, sessions: [session] })
  }
  return [...agents.values()]
}
