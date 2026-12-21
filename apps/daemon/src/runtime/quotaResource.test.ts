import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CliQuotaSnapshot } from '@canvyard/shared'
import { QuotaResource } from '../../../web/src/features/chat/quotaResource'

const quota = (checkedAt: number, resetsAt = checkedAt + 120_000): CliQuotaSnapshot => ({ provider: 'codex', status: 'available', checkedAt, groups: [{ id: 'codex', label: 'Codex', windows: [{ id: '5h', label: '5-hour', remainingPercent: 0, resetsAt }] }] })

describe('shared box and picker quota resource', () => {
  it('coalesces reads across subscribers, shares manual refresh, and stops polling without subscribers', async () => {
    let now = 100_000, calls = 0
    const resource = new QuotaResource(async () => { calls++; return quota(now) }, () => now)
    let firstUpdates = 0, secondUpdates = 0
    const offFirst = resource.subscribe(() => firstUpdates++)
    const offSecond = resource.subscribe(() => secondUpdates++)
    try {
      const pending = resource.refresh()
      assert.equal(resource.refresh(true), pending)
      await pending
      assert.equal(calls, 1)
      assert.equal(resource.getSnapshot().snapshot?.groups[0]?.windows[0]?.remainingPercent, 0)
      assert.ok(firstUpdates && secondUpdates)
      now += 60_000
      resource.tick()
      await resource.refresh()
      assert.equal(calls, 2)
      const secondBefore = secondUpdates
      offSecond()
      await resource.refresh(true)
      assert.equal(secondUpdates, secondBefore)
      assert.equal(calls, 3)
    } finally { offFirst(); offSecond() }
    // The test process also exits naturally only when the resource's interval was cleared.
  })
  it('preserves last-known allowance on API errors and rejected reads until recovery', async () => {
    let now = 100_000, mode: 'good' | 'error' | 'throw' = 'good'
    const resource = new QuotaResource(async () => {
      if (mode === 'throw') throw new Error('Offline')
      return mode === 'error' ? { ...quota(now), status: 'error', groups: [], message: 'Unavailable' } : quota(now)
    }, () => now)
    await resource.refresh()
    const initial = resource.getSnapshot().snapshot
    for (const failure of ['error', 'throw'] as const) {
      mode = failure; now += 60_000
      await resource.refresh(true)
      assert.equal(resource.getSnapshot().snapshot, initial)
      assert.ok(resource.getSnapshot().error)
      const pending = resource.refresh(true)
      assert.ok(resource.getSnapshot().error, 'last known stays marked during retry')
      await pending
    }
    mode = 'good'
    await resource.refresh(true)
    assert.equal(resource.getSnapshot().error, null)
    assert.equal(resource.getSnapshot().snapshot?.checkedAt, now)
  })
  it('forces a read once at an observed reset without fabricating a replenished allowance', async () => {
    let now = 100_000
    const forced: boolean[] = []
    const resource = new QuotaResource(async force => { forced.push(force); return quota(100_000, 101_000) }, () => now)
    await resource.refresh()
    now = 101_000
    resource.tick()
    await resource.refresh()
    assert.deepEqual(forced, [false, true])
    resource.tick()
    assert.equal(forced.length, 2)
    assert.equal(resource.getSnapshot().snapshot?.groups[0]?.windows[0]?.remainingPercent, 0)
    now += 60_000
    resource.tick()
    await resource.refresh()
    assert.deepEqual(forced, [false, true, false])
  })
  it('updates its clock and refreshes when a cached resource is mounted again', async () => {
    let now = 100_000, calls = 0
    const resource = new QuotaResource(async () => { calls++; return quota(now) }, () => now)
    const off = resource.subscribe(() => {})
    await resource.refresh()
    off()
    now += 130_000
    const offAgain = resource.subscribe(() => {})
    try {
      await resource.refresh()
      assert.equal(calls, 2)
      assert.equal(resource.getSnapshot().now, now)
      assert.equal(resource.getSnapshot().snapshot?.checkedAt, now)
    } finally { offAgain() }
  })
})
