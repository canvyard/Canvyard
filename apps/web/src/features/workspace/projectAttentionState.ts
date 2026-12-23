import type { AgentActivity, AgentStatus, ServerMsg } from '@canvyard/shared'

type BoxAttention = { status?: AgentStatus | undefined; phase?: AgentActivity['phase'] | undefined }
export type ProjectAttention = Record<string, Record<string, BoxAttention>>

export function projectNeedsAttention(boxes: Record<string, BoxAttention> = {}) {
  return Object.values(boxes).some(box => box.status === 'needs_attention' || box.phase === 'needs_attention')
}

export function updateProjectAttention(state: ProjectAttention, event: ServerMsg): ProjectAttention {
  if (event.type === 'workspace.deleted') {
    const next = { ...state }
    delete next[event.workspaceId]
    return next
  }
  if (event.type === 'sessions.synced') return { ...state, [event.workspaceId]: Object.fromEntries(event.states.map(box => [box.boxId, { status: box.status, phase: box.activity?.phase }])) }
  if (event.type === 'session.settled') {
    const boxes = { ...state[event.session.workspaceId] }
    delete boxes[event.session.boxId]
    return { ...state, [event.session.workspaceId]: boxes }
  }
  if (event.type === 'session.status' || event.type === 'session.activity' || event.type === 'session.opened' || (event.type === 'agent.prompt.updated' && event.prompt.status === 'pending')) {
    const workspaceId = event.type === 'session.opened' ? event.session.workspaceId : event.type === 'agent.prompt.updated' ? event.prompt.workspaceId : event.workspaceId
    const boxId = event.type === 'session.opened' ? event.session.boxId : event.type === 'agent.prompt.updated' ? event.prompt.boxId : event.boxId
    const previous = state[workspaceId]?.[boxId]
    const box: BoxAttention = event.type === 'session.status' ? { status: event.status }
      : event.type === 'session.activity' ? { ...previous, phase: event.activity.phase }
      : event.type === 'session.opened' ? { status: event.status, phase: event.activity?.phase }
      : { ...previous, phase: 'needs_attention' }
    return { ...state, [workspaceId]: { ...state[workspaceId], [boxId]: box } }
  }
  return state
}
