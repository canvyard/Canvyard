import { DropdownPopover } from '../../ui/DropdownPopover'
import * as Popover from '@radix-ui/react-popover'
import { useRef, useState } from 'react'
import { Bot, Loader2, RefreshCw, X } from 'lucide-react'
import { stopEventPropagation, useValue } from '../../canvas/engine/index.ts'
import { CLI_PROVIDER_LABELS, type CliProvider, type Workspace } from '@canvyard/shared'
import { activeWorkspaceAtom, localAgentsAtom } from '../../state/appState'
import { cliQuotaResource, useCliQuota } from './useCliQuota'
import { CliQuotaPanel } from './CliQuotaPanel'
import { quotaUsageSummary } from './usageSummary'

const percentage = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
const providerOrder: CliProvider[] = ['hermes', 'codex', 'agy', 'claude']

function ProviderIcon({ provider }: { provider: CliProvider }) {
  if (provider === 'hermes') return <Bot aria-hidden="true" className="h-3.5 w-3.5 text-indigo-600" />
  if (provider === 'agy') return <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3.5 w-3.5"><path d="m3 17 7-14 3 6" fill="none" stroke="#4285f4" strokeWidth="3" strokeLinecap="round" /><path d="m10 3 7 14" fill="none" stroke="#ec6b8d" strokeWidth="3" strokeLinecap="round" /><path d="m6 11 4-2 4 2" fill="none" stroke="#57c9d5" strokeWidth="2" /></svg>
  if (provider === 'claude') return <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3.5 w-3.5 text-[#c87858]">{Array.from({ length: 12 }, (_, i) => <path key={i} d="M10 2v5" transform={`rotate(${i * 30} 10 10)`} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />)}</svg>
  return <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3.5 w-3.5 text-slate-700">{Array.from({ length: 6 }, (_, i) => <rect key={i} x="7" y="2" width="7" height="11" rx="3.5" transform={`rotate(${i * 60} 10 10)`} fill="none" stroke="currentColor" strokeWidth="1.2" />)}</svg>
}

function ProviderUsage({ workspace, provider, open, onClick }: { workspace: Workspace; provider: CliProvider; open: boolean; onClick: (button: HTMLButtonElement) => void }) {
  const { snapshot, loading, error, now } = useCliQuota(workspace.id, workspace.projectDir, provider)
  const { used, blocked, unlimited, stale } = quotaUsageSummary(snapshot, now, error)
  const value = provider === 'hermes' ? 'Hermes' : blocked ? 'Blocked' : unlimited ? '∞' : used === null ? '—' : `${percentage.format(used)}%`
  const detail = provider === 'hermes' ? 'Model and account managed by Hermes' : blocked ? 'Usage blocked' : unlimited ? 'Unlimited allowance' : used === null ? snapshot?.message || error || (loading ? 'Reading usage…' : 'Usage unavailable') : `${percentage.format(used)}% used · most-used allowance`
  return <button type="button" data-provider={provider} data-stale={stale} aria-expanded={open} aria-label={`${CLI_PROVIDER_LABELS[provider]}: ${detail}${stale ? ', last known' : ''}. Show quota details`} title={`${CLI_PROVIDER_LABELS[provider]} · ${detail}${stale ? '\nLast-known usage; refresh to check.' : ''}`} onClick={event => onClick(event.currentTarget)}
    className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-1.5 text-[10px] tabular-nums hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-500 ${open ? 'bg-slate-100' : ''} ${blocked || (used !== null && used >= 90) ? 'text-rose-600' : stale ? 'text-amber-700' : 'text-slate-600'}`}>
    <ProviderIcon provider={provider} />{!snapshot && loading ? <Loader2 aria-label="Reading usage" className="h-3 w-3 animate-spin motion-reduce:animate-none" /> : <span>{value}</span>}{stale && <span aria-hidden="true" className="h-1 w-1 rounded-full bg-amber-500" />}
  </button>
}

export function AgentUsageStrip() {
  const workspace = useValue('usage workspace', () => activeWorkspaceAtom.get(), [])
  const agents = useValue('usage providers', () => localAgentsAtom.get(), [])
  const providers = providerOrder.filter(provider => agents?.some(agent => agent.id === provider && agent.installed))
  return workspace && providers.length ? <WorkspaceUsageStrip key={`${workspace.id}:${workspace.projectDir}`} workspace={workspace} providers={providers} /> : null
}

function WorkspaceUsageStrip({ workspace, providers }: { workspace: Workspace; providers: CliProvider[] }) {
  const [selected, setSelected] = useState<CliProvider | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const refresh = async () => {
    setRefreshing(true)
    try { await Promise.all(providers.map(provider => cliQuotaResource(workspace.id, workspace.projectDir, provider).refresh(true))) }
    finally { setRefreshing(false) }
  }
  return <div ref={container} data-testid="agent-usage-strip" onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation} onKeyDown={stopEventPropagation} onWheel={stopEventPropagation} className="pointer-events-auto relative ml-3 mb-2 max-w-[calc(100vw-24px)]">
    <Popover.Root open={selected !== null} onOpenChange={open => { if (!open) setSelected(null) }}>
      {selected && <DropdownPopover role="region" aria-label={`${CLI_PROVIDER_LABELS[selected]} usage details`} side="top" align="start" className="w-80 pb-3"
        onCanvasPointerDownOutside={() => setSelected(null)}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}
        onInteractOutside={event => { if (container.current?.contains(event.detail.originalEvent.target as Node)) event.preventDefault() }}
      >
        <div className="flex items-center justify-between px-3 pt-3 text-xs font-medium text-slate-700"><span>{CLI_PROVIDER_LABELS[selected]} usage</span><button type="button" aria-label="Close usage details" onClick={() => { setSelected(null); trigger.current?.focus() }} className="cursor-pointer rounded p-1 hover:bg-slate-100"><X className="h-3.5 w-3.5" /></button></div>
        <CliQuotaPanel workspaceId={workspace.id} projectDir={workspace.projectDir} provider={selected} />
      </DropdownPopover>}
      <Popover.Anchor asChild><div role="group" aria-label="Agent account usage" className="flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/95 px-2 py-0.5 shadow-sm">
        <span className="mr-0.5 text-[10px] text-slate-400">Used</span>
        {providers.map(provider => <ProviderUsage key={provider} workspace={workspace} provider={provider} open={selected === provider} onClick={button => { trigger.current = button; setSelected(previous => previous === provider ? null : provider) }} />)}
        <button type="button" aria-label="Refresh agent usage" title="Refresh agent usage" disabled={refreshing} onClick={() => void refresh()} className="ml-1 cursor-pointer rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:cursor-default disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} /></button>
      </div></Popover.Anchor>
    </Popover.Root>
  </div>
}
