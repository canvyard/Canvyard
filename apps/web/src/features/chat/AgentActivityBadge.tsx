import { BrainCircuit, CheckCircle2, Clock3, Cog, Hand, Loader2, WifiOff, X } from 'lucide-react'
import { useValue } from '../../canvas/engine/index.ts'
import type { AgentActivity } from '@canvyard/shared'
import { boxActivityAtom } from '../../state/appState'
import { useDaemonConnection } from '../../api/useDaemonConnection'
import { agentActivityView, type AgentCardStatus } from './agentActivityView'

export function AgentActivityBadge({ boxId, status, fallbackActivity, testId = 'agent-box-status' }: {
  boxId: string; status: AgentCardStatus; fallbackActivity?: AgentActivity | undefined; testId?: string
}) {
  const activity = useValue('agent activity', () => boxActivityAtom.get()[boxId] ?? fallbackActivity, [boxId, fallbackActivity])
  const connected = useDaemonConnection() === 'connected'
  const { phase, stale, label, title } = agentActivityView(status, activity, connected)
  const presentation = {
    idle: { Icon: null, colors: 'bg-white/80 text-slate-600 ring-slate-300/80', motion: '' },
    working: { Icon: Loader2, colors: 'bg-amber-100 text-amber-800 ring-amber-300/80', motion: 'activity-working' },
    thinking: { Icon: BrainCircuit, colors: 'bg-violet-100 text-violet-800 ring-violet-300/80', motion: 'activity-thinking' },
    finalizing: { Icon: Loader2, colors: 'bg-indigo-100 text-indigo-800 ring-indigo-300/80', motion: 'activity-working' },
    running_tools: { Icon: Cog, colors: 'bg-sky-100 text-sky-800 ring-sky-300/80', motion: 'activity-tools' },
    needs_attention: { Icon: Hand, colors: 'bg-rose-100 text-rose-800 ring-rose-300/80', motion: 'activity-attention' },
    queued: { Icon: Clock3, colors: 'bg-slate-100 text-slate-600 ring-slate-300/80', motion: '' },
    loading: { Icon: Loader2, colors: 'bg-slate-100 text-slate-600 ring-slate-300/80', motion: 'activity-working' },
    completed: { Icon: CheckCircle2, colors: 'bg-emerald-100 text-emerald-800 ring-emerald-300/80', motion: '' },
    cancelled: { Icon: X, colors: 'bg-slate-100 text-slate-600 ring-slate-300/80', motion: '' },
    unknown: { Icon: WifiOff, colors: 'bg-slate-100 text-slate-600 ring-slate-300/80', motion: '' },
  }[phase]
  const Icon = stale ? WifiOff : presentation.Icon
  return <span data-testid={testId} data-status={status} data-activity={phase} data-stale={stale} role="status" aria-live="polite" aria-atomic="true" aria-label={`${label}${title !== label ? `: ${title}` : ''}`} title={title} className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 ${stale ? 'bg-slate-100 text-slate-600 ring-slate-300/80' : presentation.colors}`}>
    {Icon ? <Icon aria-hidden="true" className={`h-3 w-3 ${stale ? '' : presentation.motion}`} /> : <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
    {label}
  </span>
}
