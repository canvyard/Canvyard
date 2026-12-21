import type { CliQuotaSnapshot } from '@canvyard/shared'

/** Summarize the most-used allowance; keep individual pools in the details panel. */
export function quotaUsageSummary(snapshot: CliQuotaSnapshot | null, now: number, error: string | null) {
  const groups = snapshot?.groups ?? []
  const windows = groups.flatMap(group => group.windows)
  const percentages = windows.flatMap(window => !window.unlimited && window.remainingPercent !== null ? [100 - window.remainingPercent] : [])
  const used = percentages.length ? Math.max(...percentages) : null
  const blocked = groups.some(group => group.blocked)
  const unlimited = windows.length > 0 && windows.every(window => window.unlimited)
  const stale = Boolean(error || (snapshot && now - snapshot.checkedAt > 90_000) || windows.some(window => window.resetsAt !== null && window.resetsAt <= now))
  return { used, blocked, unlimited, stale }
}
