import { Loader2, RefreshCw } from 'lucide-react'
import { CLI_PROVIDER_LABELS, type CliProvider } from '@canvyard/shared'
import { useCliQuota } from './useCliQuota'

const percentage = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const resetDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const fullResetDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' })
const checkedTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

export function quotaResetLabel(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return 'Reset not reported'
  const minutes = Math.ceil((resetsAt - now) / 60_000)
  if (minutes <= 0) return 'Reset due · refresh to check'
  if (minutes < 60) return `Resets in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Resets in ${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
  return `Resets in ${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ''}`
}

export function CliQuotaPanel({ workspaceId, projectDir, provider }: { workspaceId: string; projectDir: string | null; provider: CliProvider }) {
  const { snapshot, loading, error, now, refresh } = useCliQuota(workspaceId, projectDir, provider)

  const groups = snapshot?.groups ?? []
  return <section data-testid="cli-quota-panel" aria-label={`${CLI_PROVIDER_LABELS[provider]} quota`} className="mx-3 mt-2 shrink-0 rounded-xl border border-slate-200 bg-slate-50/70">
    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
      <span className="text-[10px] font-medium text-slate-600">Remaining quota</span>
      <div className="flex items-center gap-1.5">{snapshot && <span title={fullResetDate.format(snapshot.checkedAt)} className="text-[9px] text-slate-400">{error ? groups.length ? 'Last known' : 'Checked' : 'Updated'} {checkedTime.format(snapshot.checkedAt)}</span>}<button type="button" aria-label="Refresh quota" disabled={loading} onClick={() => void refresh(true)} className="cursor-pointer rounded p-1 text-slate-400 hover:bg-white disabled:cursor-default">{loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}</button></div>
    </div>
    <div className="max-h-40 overflow-y-auto px-2.5 pb-2">
      {groups.length > 0 ? <div className="space-y-2">{groups.map(group => <div key={group.id}>
        <div className="mb-1 flex items-center justify-between gap-1"><span className="text-[9px] font-medium text-slate-500">{group.label}</span>{group.blocked && <span className="text-[9px] text-rose-600">Usage blocked</span>}</div>
        <div className="grid grid-cols-2 gap-2">{group.windows.map(window => <div data-testid="cli-quota-window" key={window.id} className="min-w-0 rounded-md bg-white px-2 py-1.5">
          <div className="flex items-baseline justify-between gap-1 text-[10px]"><span className="truncate text-slate-500">{window.label}</span><span className={`shrink-0 font-semibold tabular-nums ${window.remainingPercent !== null && window.remainingPercent <= 10 ? 'text-rose-600' : 'text-slate-700'}`}>{window.unlimited ? 'Unlimited' : window.remainingPercent === null ? 'Unknown' : `${percentage.format(window.remainingPercent)}% left`}</span></div>
          {window.remainingPercent !== null && !window.unlimited && <div role="meter" aria-label={`${group.label} ${window.label} quota remaining`} aria-valuenow={window.remainingPercent} aria-valuemin={0} aria-valuemax={100} className="my-1 h-1 overflow-hidden rounded-full bg-slate-100"><div style={{ width: `${window.remainingPercent}%` }} className={`h-full rounded-full ${window.remainingPercent <= 10 ? 'bg-rose-400' : 'bg-indigo-400'}`} /></div>}
          <p className="mt-0.5 text-[9px] text-slate-500">{quotaResetLabel(window.resetsAt, now)}</p>
          {window.resetsAt !== null && <time dateTime={new Date(window.resetsAt).toISOString()} title={fullResetDate.format(window.resetsAt)} className="block text-[9px] text-slate-400">{resetDate.format(window.resetsAt)}</time>}
        </div>)}</div>
      </div>)}</div> : <p role="status" className="text-[10px] leading-relaxed text-slate-400">{loading ? `Reading ${CLI_PROVIDER_LABELS[provider]} quota…` : error || snapshot?.message || 'Quota is not available.'}</p>}
      {groups.length > 0 && error && <p role="status" className="mt-2 text-[9px] text-amber-700">{error} Showing last-known values.</p>}
    </div>
  </section>
}
