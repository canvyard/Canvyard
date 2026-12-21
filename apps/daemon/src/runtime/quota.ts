import type { CliProvider, CliQuotaGroup, CliQuotaSnapshot, CliQuotaWindow } from '@canvyard/shared'
import { findLocalCli } from './localAgents'
import { queryCli } from './cliQuery'

const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
const percent = (value: number | null): number | null => value === null ? null : Math.max(0, Math.min(100, value))
const remaining = (used: unknown) => { const value = number(used); return value === null ? null : percent(100 - value) }
function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) { const result = value > 1e12 ? value : value * 1000; return result <= 8.64e15 ? result : null }
  if (typeof value === 'string') { const result = Date.parse(value); if (Number.isFinite(result) && result > 0) return result }
  return null
}
const result = (provider: CliProvider, groups: CliQuotaGroup[], message?: string): CliQuotaSnapshot => ({
  provider, status: groups.length ? 'available' : 'unavailable', groups, checkedAt: Date.now(),
  ...(!groups.length ? { message: message ?? 'This CLI did not report quota information for the current account.' } : {}),
})

function durationLabel(minutes: unknown, fallback: string): string {
  const value = number(minutes)
  if (value === 10080) return 'Weekly'
  if (value === 300) return '5-hour'
  if (value === null || value <= 0) return fallback
  return value % 1440 === 0 ? `${value / 1440}-day` : value % 60 === 0 ? `${value / 60}-hour` : `${value}-minute`
}

export function parseCodexQuota(input: unknown): CliQuotaSnapshot {
  const response = obj(input)
  const buckets = Object.entries(obj(response['rateLimitsByLimitId']))
  const source = buckets.length ? buckets : [['codex', response['rateLimits']] as const]
  const groups: CliQuotaGroup[] = []
  for (const [id, value] of source) {
    const bucket = obj(value)
    const windows: CliQuotaWindow[] = []
    for (const key of ['primary', 'secondary']) {
      const window = obj(bucket[key])
      const left = remaining(window['usedPercent'])
      if (left === null) continue
      windows.push({ id: `${id}:${key}`, label: durationLabel(window['windowDurationMins'], key === 'primary' ? 'Primary window' : 'Secondary window'), remainingPercent: left, resetsAt: timestamp(window['resetsAt']) })
    }
    const limit = obj(bucket['individualLimit'])
    if (limit['limit'] === 'unlimited') windows.push({ id: `${id}:spend`, label: 'Spend allowance', remainingPercent: null, resetsAt: timestamp(limit['resetsAt']), unlimited: true })
    else if (number(limit['remainingPercent']) !== null) windows.push({ id: `${id}:spend`, label: 'Spend allowance', remainingPercent: percent(number(limit['remainingPercent'])), resetsAt: timestamp(limit['resetsAt']) })
    const blocked = response['ordinaryUsageAllowed'] === false || bucket['spendControlReached'] === true
    if (windows.length || blocked) groups.push({ id, label: str(bucket['limitName']) || (id === 'codex' ? 'Codex' : id), windows, ...(blocked ? { blocked: true } : {}) })
  }
  return result('codex', groups)
}

export function parseClaudeQuota(input: unknown): CliQuotaSnapshot {
  const response = obj(input)
  if (response['rate_limits_available'] === false) return result('claude', [], 'Claude Code does not expose subscription quota for this account or provider.')
  const limits = obj(response['rate_limits'])
  const groups: CliQuotaGroup[] = []
  const window = (id: string, label: string, raw: unknown): CliQuotaWindow | null => {
    const value = obj(raw)
    const left = remaining(value['utilization_precise'] ?? value['utilization'] ?? value['used_percentage'])
    return left === null ? null : { id, label, remainingPercent: left, resetsAt: timestamp(value['resets_at']) }
  }
  const common = [window('five_hour', '5-hour', limits['five_hour']), window('seven_day', 'Weekly', limits['seven_day'])].filter((value): value is CliQuotaWindow => value !== null)
  if (common.length) groups.push({ id: 'all', label: 'All models', windows: common })
  const scopedNames = new Set<string>()
  for (const [index, raw] of arr(limits['model_scoped']).entries()) {
    const scope = obj(raw)
    const label = str(scope['display_name'])
    const scoped = window(`model:${index}`, 'Weekly', scope)
    if (label && scoped) { scopedNames.add(label.toLowerCase()); groups.push({ id: `model:${label}`, label, windows: [scoped] }) }
  }
  for (const [key, label] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet'], ['seven_day_oauth_apps', 'OAuth apps'], ['spend_limit', 'Spend allowance']]) {
    const scoped = window(key!, key === 'spend_limit' ? 'Allowance' : 'Weekly', limits[key!])
    if (scoped && !scopedNames.has(label!.toLowerCase())) groups.push({ id: key!, label: label!, windows: [scoped] })
  }
  return result('claude', groups)
}

export function parseAgyQuota(input: unknown): CliQuotaSnapshot {
  const groups: CliQuotaGroup[] = []
  for (const [index, raw] of arr(obj(obj(obj(input)['command'])['data'])['groups']).entries()) {
    const group = obj(raw)
    const windows = arr(group['buckets']).flatMap((raw, bucketIndex): CliQuotaWindow[] => {
      const bucket = obj(raw)
      const fraction = number(bucket['remaining_fraction'])
      if (fraction === null) return []
      return [{ id: str(bucket['id']) || `bucket:${bucketIndex}`, label: bucket['window'] === 'weekly' ? 'Weekly' : bucket['window'] === '5h' ? '5-hour' : str(bucket['name']) || 'Allowance', remainingPercent: percent(fraction * 100), resetsAt: timestamp(bucket['reset_time']) }]
    })
    if (windows.length) groups.push({ id: `pool:${index}`, label: str(group['name']) || 'Model pool', windows })
  }
  return result('agy', groups)
}

export async function readCliQuota(provider: CliProvider, cwd: string): Promise<CliQuotaSnapshot> {
  if (provider === 'hermes') return result(provider, [], 'Hermes manages the underlying model account. ACP does not report subscription quota.')
  const executable = findLocalCli(provider)
  if (!executable) return result(provider, [], 'CLI is not installed or is not on the daemon PATH.')
  return queryCli<CliQuotaSnapshot>({
    executable, cwd,
    args: provider === 'codex' ? ['app-server', '--stdio'] : provider === 'claude'
      ? ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['usage', '--json'],
    ...(provider === 'agy' ? {
      onText: (output: string) => {
        const response = obj(JSON.parse(output))
        if (response['status'] === 'ERROR') throw new Error('Antigravity could not read quota. Check CLI sign-in and retry.')
        return parseAgyQuota(response)
      },
    } : {
      initialMessages: [provider === 'codex'
        ? { id: 1, method: 'initialize', params: { clientInfo: { name: 'canvyard', version: '0.1.0' }, capabilities: null } }
        : { type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } }],
      onEvent: (event, send) => {
        if (provider === 'codex') {
          if (event['error']) return result(provider, [], 'Codex could not report account quota. Check its provider configuration and sign-in.')
          if (event['id'] === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }) }
          else if (event['id'] === 2) return parseCodexQuota(event['result'])
        } else if (event['type'] === 'control_response') {
          const response = obj(event['response'])
          if (response['subtype'] === 'error') return result(provider, [], 'The installed Claude Code CLI could not provide quota. Check sign-in or update the CLI.')
          if (response['request_id'] === 'init') send({ type: 'control_request', request_id: 'quota', request: { subtype: 'get_usage', skip_behaviors: true, detached: true } })
          else if (response['request_id'] === 'quota') return parseClaudeQuota(response['response'])
        }
        return undefined
      },
    }),
  })
}

export class QuotaService {
  private readonly cache = new Map<string, { expiresAt: number; pending: boolean; promise: Promise<CliQuotaSnapshot> }>()
  constructor(private readonly read = readCliQuota, private readonly now = Date.now) {}
  list(provider: CliProvider, cwd: string, refresh = false): Promise<CliQuotaSnapshot> {
    const key = `${provider}:${cwd}`
    const previous = this.cache.get(key)
    if (previous && (previous.pending || (!refresh && previous.expiresAt > this.now()))) return previous.promise
    const entry = { expiresAt: this.now() + 60_000, pending: true, promise: Promise.resolve(result(provider, [])) }
    entry.promise = this.read(provider, cwd).catch((): CliQuotaSnapshot => ({ provider, status: 'error', groups: [], checkedAt: this.now(), message: 'Unable to read quota from the CLI. Check sign-in and refresh to retry.' })).then(snapshot => {
      entry.pending = false
      const nextReset = snapshot.groups.flatMap(group => group.windows).map(window => window.resetsAt).filter((value): value is number => value !== null && value > this.now())
      entry.expiresAt = Math.min(this.now() + (snapshot.status === 'error' ? 10_000 : 60_000), ...nextReset)
      return snapshot
    })
    this.cache.set(key, entry)
    return entry.promise
  }
}
