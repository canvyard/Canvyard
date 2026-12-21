import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CliQuotaSnapshot } from '@canvyard/shared'
import { quotaUsageSummary } from '../../../web/src/features/chat/usageSummary'

const snapshot = (remaining: number | null): CliQuotaSnapshot => ({ provider: 'codex', status: 'available', checkedAt: 1000, groups: [{ id: 'all', label: 'Account', windows: [{ id: '5h', label: '5-hour', remainingPercent: remaining, resetsAt: 50_000 }] }] })

describe('global usage strip summary', () => {
  it('converts remaining allowance into used and selects the most-used window', () => {
    const value = snapshot(66)
    value.groups[0]!.windows.push({ id: 'week', label: 'Weekly', remainingPercent: 80, resetsAt: null })
    assert.deepEqual(quotaUsageSummary(value, 2000, null), { used: 34, blocked: false, unlimited: false, stale: false })
    assert.equal(quotaUsageSummary(snapshot(0), 2000, null).used, 100)
    assert.equal(quotaUsageSummary(snapshot(100), 2000, null).used, 0)
  })
  it('keeps unavailable, unlimited, blocked, and stale states distinct', () => {
    assert.equal(quotaUsageSummary(null, 2000, null).used, null)
    assert.equal(quotaUsageSummary(snapshot(null), 2000, null).used, null)
    const value = snapshot(null)
    value.groups[0]!.windows[0]!.unlimited = true
    assert.equal(quotaUsageSummary(value, 2000, null).unlimited, true)
    value.groups[0]!.blocked = true
    assert.equal(quotaUsageSummary(value, 2000, null).blocked, true)
    assert.equal(quotaUsageSummary(snapshot(66), 2000, 'Disconnected').stale, true)
    assert.equal(quotaUsageSummary(snapshot(66), 50_000, null).stale, true)
    assert.equal(quotaUsageSummary(snapshot(66), 100_000, null).stale, true)
  })
})
