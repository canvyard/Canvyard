import { Gauge } from 'lucide-react'
import type { AgentContextUsage } from '@canvyard/shared'

const tokens = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

export function AgentCardContextIndicator({ usage }: { usage: AgentContextUsage | undefined }) {
  const used = usage ? Math.min(100, Math.max(0, usage.usedTokens / usage.maxTokens * 100)) : null
  const value = used === null ? '—' : `${Math.round(used)}%`
  const detail = usage ? `${usage.usedTokens.toLocaleString()} of ${usage.maxTokens.toLocaleString()} context tokens used. Latest CLI report.` : 'Context-window usage is not reported yet by this CLI.'
  return <div data-testid="agent-box-context" title={detail} className={`flex min-h-4 shrink-0 items-center gap-1.5 text-[10px] leading-4 tabular-nums ${used !== null && used >= 90 ? 'text-rose-600' : 'text-slate-500'}`}>
    <Gauge aria-hidden="true" className="h-3 w-3 shrink-0" /><span className="shrink-0">Context {value}</span>
    {used !== null && <div role="meter" aria-label="Context window used" aria-valuenow={Math.round(used)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${value} used`} className="h-1 min-w-4 flex-1 overflow-hidden rounded-full bg-slate-200/70"><div className={`h-full rounded-full ${used >= 90 ? 'bg-rose-400' : used >= 75 ? 'bg-amber-400' : 'bg-indigo-400'}`} style={{ width: `${used}%` }} /></div>}
    {usage && <span className="ml-auto shrink-0 text-[9px] text-slate-400">{tokens.format(usage.usedTokens)} / {tokens.format(usage.maxTokens)}</span>}
  </div>
}
