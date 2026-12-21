import type { AgentActivity, AgentStatus, SubagentStatus } from '@canvyard/shared'

export type AgentCardStatus = AgentStatus | SubagentStatus | 'loading'

/** Connection health qualifies the last report; it never replaces task activity. */
export function agentActivityView(status: AgentCardStatus, activity: AgentActivity | undefined, connected: boolean) {
  const terminal = status === 'completed' || status === 'cancelled' || status === 'unknown'
  const busy = status === 'working' || status === 'running'
  const phase = status === 'needs_attention' ? 'needs_attention' : !terminal && activity?.phase === 'needs_attention' ? 'needs_attention'
    : status === 'queued' || status === 'loading' ? status : status === 'idle' || terminal ? status
      : activity?.phase && activity.phase !== 'idle' ? activity.phase : busy ? 'working' : 'idle'
  const label = {
    idle: 'Idle', working: 'Working', thinking: 'Thinking',
    finalizing: activity?.detail || 'Finishing response',
    running_tools: (activity?.toolCount ?? 1) > 1 ? `Tools (${activity!.toolCount})` : 'Running tool',
    needs_attention: 'Attention', queued: 'Queued', loading: 'Loading…',
    completed: 'Completed', cancelled: 'Stopped', unknown: 'Status unavailable',
  }[phase]
  const detail = phase === 'running_tools'
    ? `${activity?.tool || 'Tool'} · ${activity?.toolCount ?? 1} active tool call${(activity?.toolCount ?? 1) > 1 ? 's' : ''}`
    : phase === 'needs_attention' ? activity?.detail || 'Open the chat to review what the agent needs.' : label
  const stale = !connected && !terminal && phase !== 'loading'
  return { phase, stale, label: stale ? `Last: ${label}` : label,
    title: stale ? `Last reported activity: ${detail}. Live updates are reconnecting; agents may continue working.` : detail }
}
