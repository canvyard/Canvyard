import { z } from 'zod'
import type { AgentDelivery } from './domain.ts'

export interface ProjectChatAgent { boxId: string; title: string; handle: string; color?: string; configured: boolean; paused?: boolean }
export interface ProjectChatReply { id: string; content: string; createdAt: number; sessionId?: string | null }
export interface ProjectChatEntry {
  id: string
  sequence: number
  text: string
  createdAt: number
  recipients: { boxId: string; title: string; color?: string }[]
  deliveries: { delivery: AgentDelivery; replies: ProjectChatReply[]; streamingText: string; sessionId: string | null }[]
}
export interface ProjectChatHistory { entries: ProjectChatEntry[]; nextBefore: string | null; agents: ProjectChatAgent[] }
export const ProjectChatSendSchema = z.object({
  requestId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(20_000),
  recipients: z.array(z.string().min(1).max(256)).max(100).default([]),
  bindings: z.array(z.object({ handle: z.string().min(1).max(256), boxId: z.string().min(1).max(256) })).max(100).default([]),
})
export type ProjectChatSend = z.infer<typeof ProjectChatSendSchema>

/** Child agents are controlled by their parents and never included in a room broadcast. */
export function projectChatAgents(records: readonly {id:string;typeName:string;type?:unknown;meta?:unknown;props?:unknown}[]): ProjectChatAgent[] {
  const agents = records.filter(record => record['type'] === 'agent-box' && !(record['meta'] as Record<string, unknown> | undefined)?.['subagentTaskId'] && !(record['meta'] as Record<string, unknown> | undefined)?.['nativeSubagent'] && !(record['meta'] as Record<string, unknown> | undefined)?.['subagent'])
    .sort((a, b) => a.id.localeCompare(b.id))
  const used = new Set(['all'])
  return agents.map(record => {
    const props = record['props'] as Record<string, unknown> | undefined
    const title = typeof props?.['title'] === 'string' ? props['title'] : 'Agent'
    const base = title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'agent'
    let handle = base, suffix = 2
    while (used.has(handle)) handle = `${base}-${suffix++}`
    used.add(handle)
    const color = typeof props?.['color'] === 'string' ? props['color'] : 'violet'
    return { boxId: record.id, title, handle, color, configured: Boolean(props?.['provider']) }
  })
}

/** Explicit mentions override the visible selection retained for untagged follow-ups. */
export function resolveProjectChatRecipients(text: string, agents: ProjectChatAgent[], selected: string[] = [], bindings: ProjectChatSend['bindings'] = []): string[] {
  const handles = [...text.matchAll(/(?:^|\s)@([\p{L}\p{N}_-]+)/gu)].map(match => match[1]!.toLowerCase())
  const ids = new Set(agents.map(agent => agent.boxId))
  const result = handles.length ? handles.flatMap(handle => {
    if (handle === 'all') return agents.map(agent => agent.boxId)
    const bound = bindings.find(binding => binding.handle.toLowerCase() === handle)
    const id = bound?.boxId ?? agents.find(agent => agent.handle === handle)?.boxId
    if (!id || !ids.has(id)) throw new Error(`Unknown agent @${handle}. Choose an agent from the mention picker.`)
    return [id]
  }) : selected
  if (result.some(id => !ids.has(id))) throw new Error('A selected agent is no longer available. Choose recipients again.')
  const unique = [...new Set(result)]
  if (!unique.length) throw new Error('Mention an agent or select recipients before sending.')
  if (unique.length > 100) throw new Error('Choose at most 100 agents per message.')
  return unique
}
