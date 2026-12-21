import type { AgentStatus } from './domain.ts'

export type AgentActivityPhase = 'idle' | 'working' | 'thinking' | 'running_tools' | 'needs_attention' | 'finalizing'
export interface AgentToolActivity {
  id: string
  tool: string
  summary: string
  state: 'running' | 'completed' | 'failed' | 'interrupted'
}
export interface ActivityUpdate {
  phase: AgentActivityPhase
  /** A tool name only; arguments, commands, output, and reasoning text are never included. */
  tool?: string
  toolCount?: number
  detail?: string
  /** Bounded public task summaries, never raw arguments, stdout or reasoning. */
  steps?: AgentToolActivity[]
}
export interface AgentActivity extends ActivityUpdate { updatedAt: number }
export function activityForStatus(status: AgentStatus, updatedAt: number): AgentActivity {
  return { phase: status === 'working' ? 'working' : status === 'needs_attention' ? 'needs_attention' : 'idle', updatedAt }
}
export function normalizeActivity(update: ActivityUpdate, updatedAt: number): AgentActivity {
  const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80)
  return { phase: update.phase, updatedAt,
    ...(update.phase === 'running_tools' && update.tool ? { tool: clean(update.tool) } : {}),
    ...(update.phase === 'running_tools' ? { toolCount: Math.max(1, Math.min(512, Math.floor(typeof update.toolCount === 'number' && Number.isFinite(update.toolCount) ? update.toolCount : 1))) } : {}),
    ...(['needs_attention', 'finalizing'].includes(update.phase) && update.detail ? { detail: clean(update.detail) } : {}),
    ...(update.steps?.length ? { steps: update.steps.slice(-40).map(step => ({ id: clean(step.id), tool: clean(step.tool), summary: step.summary.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 180), state: step.state })) } : {}),
  }
}

export function sameActivity(a: ActivityUpdate | undefined, b: ActivityUpdate): boolean {
  return a?.phase === b.phase && a.tool === b.tool && a.toolCount === b.toolCount && a.detail === b.detail && JSON.stringify(a.steps) === JSON.stringify(b.steps)
}
