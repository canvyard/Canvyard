import type { CliQuotaGroup, CliQuotaSnapshot, CliQuotaWindow } from './domain.ts'

export interface CompactQuota {
  group: CliQuotaGroup | null
  window: CliQuotaWindow | null
  blocked: boolean
  ambiguous: boolean
}

/** Select only limits known to apply to this box; never combine independent model pools. */
export function applicableQuotaGroups(snapshot: CliQuotaSnapshot, model: string): CliQuotaGroup[] {
  const tokens = model.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  let groups = snapshot.groups
  if (snapshot.provider === 'claude') {
    groups = groups.filter(group => {
      if (group.id === 'all' || group.id === 'spend_limit' || group.id === 'seven_day_oauth_apps') return true
      return group.label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every(token => tokens.includes(token))
    })
  } else if (snapshot.provider === 'agy') {
    const gemini = tokens.includes('gemini') || tokens.includes('orchestrator')
    const thirdParty = tokens.includes('claude') || tokens.includes('gpt')
    groups = groups.filter(group => gemini ? group.windows.some(window => window.id.startsWith('gemini-'))
      : thirdParty ? group.windows.some(window => window.id.startsWith('3p-')) : false)
  } else if (snapshot.provider === 'codex' && groups.length > 1) {
    // Unknown quota aliases must not make an ordinary Codex model look exhausted.
    groups = groups.filter(group => group.id === 'codex' || group.id === model)
  }
  return groups
}

/** Recovery needs confirmed allowance in every applicable window, including spend caps. */
export function quotaAvailable(snapshot: CliQuotaSnapshot, model: string, now: number): boolean {
  if (snapshot.status !== 'available' || snapshot.checkedAt > now || now - snapshot.checkedAt > 90_000) return false
  const groups = applicableQuotaGroups(snapshot, model)
  const windows = groups.flatMap(group => group.windows)
  return windows.length > 0 && !groups.some(group => group.blocked) && windows.every(window =>
    (window.unlimited || (window.remainingPercent !== null && window.remainingPercent > 0)) &&
    // A snapshot read before a reset boundary cannot confirm the allowance after it.
    !(window.resetsAt !== null && window.resetsAt <= now && snapshot.checkedAt < window.resetsAt))
}

export function compactQuota(snapshot: CliQuotaSnapshot, model: string): CompactQuota {
  const groups = applicableQuotaGroups(snapshot, model)
  const blocked = groups.find(group => group.blocked)
  if (blocked) return { group: blocked, window: null, blocked: true, ambiguous: false }
  const windows = groups.flatMap(group => group.windows.map(window => ({ group, window })))
  const metered = windows.filter(({ window }) => !window.unlimited && window.remainingPercent !== null)
  metered.sort((a, b) => a.window.remainingPercent! - b.window.remainingPercent! ||
    // When multiple windows are exhausted, the later (or unknown) reset is the constraint.
    (b.window.resetsAt ?? Infinity) - (a.window.resetsAt ?? Infinity))
  const selected = metered[0] ?? windows.find(({ window }) => window.unlimited)
  return { group: selected?.group ?? null, window: selected?.window ?? null, blocked: false,
    ambiguous: snapshot.groups.length > 0 && groups.length === 0 }
}
