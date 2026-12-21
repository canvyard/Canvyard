import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CliQuotaSnapshot } from '@canvyard/shared'
import { parseAgyQuota, parseClaudeQuota, parseCodexQuota, QuotaService } from './quota'

describe('CLI quota normalization', () => {
  it('converts Codex used percentages and epoch seconds, without duplicating multi-bucket snapshots', () => {
    const bucket = { primary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: 1797919270 }, secondary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null } }
    const snapshot = parseCodexQuota({ accountId: 'private-account', ordinaryUsageAllowed: false, rateLimits: bucket, rateLimitsByLimitId: { codex: bucket } })
    assert.equal(snapshot.groups.length, 1)
    assert.equal(snapshot.groups[0]?.blocked, true)
    assert.deepEqual(snapshot.groups[0]?.windows.map(window => [window.label, window.remainingPercent, window.resetsAt]), [['Weekly', 91, 1797919270000], ['5-hour', 0, null]])
    assert.doesNotMatch(JSON.stringify(snapshot), /private-account/)
  })

  it('does not turn missing Codex usage into a full allowance, or unlimited spend caps into percentages', () => {
    assert.equal(parseCodexQuota({ rateLimits: { primary: { usedPercent: null } } }).status, 'unavailable')
    const unlimited = parseCodexQuota({ rateLimits: { individualLimit: { limit: 'unlimited', remainingPercent: 100, resetsAt: 0 } } }).groups[0]!.windows[0]!
    assert.equal(unlimited.unlimited, true)
    assert.equal(unlimited.remainingPercent, null)
    assert.equal(unlimited.resetsAt, null)
  })

  it('keeps Claude session, weekly, and model-specific scopes with precise utilization and ISO resets', () => {
    const reset = '2026-12-16T17:00:01.001835+00:00'
    const snapshot = parseClaudeQuota({ rate_limits_available: true, session: { private: 'do not expose' }, rate_limits: {
      five_hour: { utilization: 2, utilization_precise: 1.5, resets_at: reset }, seven_day: { utilization: 4, utilization_precise: 3.3, resets_at: null },
      model_scoped: [{ display_name: 'Fable', utilization: 0, resets_at: reset }],
    } })
    assert.equal(snapshot.groups[0]?.windows[0]?.remainingPercent, 98.5)
    assert.equal(snapshot.groups[0]?.windows[0]?.resetsAt, Date.parse(reset))
    assert.equal(snapshot.groups[0]?.windows[1]?.remainingPercent, 96.7)
    assert.equal(snapshot.groups[1]?.label, 'Fable')
    assert.equal(snapshot.groups[1]?.windows[0]?.remainingPercent, 100)
    assert.doesNotMatch(JSON.stringify(snapshot), /do not expose/)
    assert.equal(parseClaudeQuota({ rate_limits_available: false }).status, 'unavailable')
  })

  it('preserves independent Antigravity pools and exhausted 5-hour windows', () => {
    const snapshot = parseAgyQuota({ command: { data: { groups: [
      { name: 'Gemini Models', buckets: [{ id: 'g-week', window: 'weekly', remaining_fraction: 0.74, reset_time: '2026-12-21T09:36:24Z' }, { id: 'g-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-12-16T14:36:10Z' }] },
      { name: 'Claude and GPT models', buckets: [{ id: '3p', window: 'weekly', remaining_fraction: 0.33, reset_time: '2026-12-17T10:04:44Z' }] },
    ] } } })
    assert.equal(snapshot.groups.length, 2)
    assert.equal(snapshot.groups[0]?.windows[1]?.remainingPercent, 0)
    assert.equal(snapshot.groups[0]?.windows[1]?.resetsAt, Date.parse('2026-12-16T14:36:10Z'))
    assert.equal(snapshot.groups[1]?.windows[0]?.remainingPercent, 33)
    assert.equal(parseAgyQuota({}).status, 'unavailable')
  })

  it('rejects invalid reset times and distinguishes zero usage from absent usage', () => {
    const value = parseClaudeQuota({ rate_limits: { five_hour: { utilization: 0, resets_at: 'invalid' }, seven_day: { utilization: null } } })
    assert.equal(value.groups[0]?.windows.length, 1)
    assert.equal(value.groups[0]?.windows[0]?.remainingPercent, 100)
    assert.equal(value.groups[0]?.windows[0]?.resetsAt, null)
    assert.equal(parseCodexQuota({ rateLimits: { primary: { usedPercent: 50, resetsAt: Number.MAX_VALUE } } }).groups[0]?.windows[0]?.resetsAt, null)
  })
})

describe('quota polling cache', () => {
  it('coalesces reads, permits manual refresh, and expires at the next reset', async () => {
    let now = 100_000, calls = 0
    let release: ((snapshot: CliQuotaSnapshot) => void) | undefined
    const quota: CliQuotaSnapshot = { provider: 'codex', status: 'available', checkedAt: now, groups: [{ id: 'all', label: 'All', windows: [{ id: 'one', label: '5-hour', remainingPercent: 0, resetsAt: now + 1000 }] }] }
    const service = new QuotaService(async () => { calls++; if (calls === 1) return new Promise(resolve => { release = resolve }); return quota }, () => now)
    const first = service.list('codex', '/project')
    const duplicate = service.list('codex', '/project', true)
    assert.equal(calls, 1)
    release!(quota)
    await Promise.all([first, duplicate])
    await service.list('codex', '/project')
    assert.equal(calls, 1)
    now += 1001
    await service.list('codex', '/project')
    assert.equal(calls, 2)
    await service.list('codex', '/project', true)
    assert.equal(calls, 3)
  })

  it('returns a truthful error snapshot and permits retry rather than inventing quota', async () => {
    let calls = 0
    const service = new QuotaService(async () => { calls++; throw new Error('private stderr must not reach the client') })
    const snapshot = await service.list('agy', '/project')
    assert.equal(snapshot.status, 'error')
    assert.deepEqual(snapshot.groups, [])
    assert.doesNotMatch(JSON.stringify(snapshot), /private stderr/)
    await service.list('agy', '/project', true)
    assert.equal(calls, 2)
  })
})
