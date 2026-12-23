import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { UpdateStatus, UpdatePhase } from '@canvyard/shared'
import { canCancelUpdate, shouldReloadForUpdate, updatePollingDelay } from '../src/features/updates/updateState.ts'

const status = (phase: UpdatePhase, maintenance = false, installed = '0.2.0'): UpdateStatus => ({installed, commit: null, enabled: true, unavailableReason: null, available: null, checkedAt: 0, checking: false, checkError: null, maintenance, busyReason: null,
  job: {id: 'job', requestId: 'request', version: '0.2.0', phase, updatedAt: 0, message: null}})
it('reloads only committed versions and recovers tabs first opened during maintenance or rollback', () => {
  assert.equal(shouldReloadForUpdate(status('checking', true), '0.1.0'), false)
  assert.equal(shouldReloadForUpdate(status('complete', true), '0.1.0'), false)
  assert.equal(shouldReloadForUpdate(status('complete'), '0.1.0'), true)
  assert.equal(shouldReloadForUpdate(status('complete'), '0.2.0'), false)
  assert.equal(shouldReloadForUpdate(status('complete'), '0.2.0', true), true)
  assert.equal(shouldReloadForUpdate(status('rolled-back', false, '0.1.0'), '0.1.0', true), true)
  assert.equal(shouldReloadForUpdate(status('rolled-back', false, '0.1.0'), '0.1.0'), false)
  assert.equal(shouldReloadForUpdate(status('complete', false, '0.1.0'), '0.1.0'), false)
})
it('polls locally during preparation and reconnects with bounded backoff', () => {
  assert.equal(updatePollingDelay(status('building'), false, 0), 2000)
  assert.equal(updatePollingDelay(status('complete'), false, 0), 60_000)
  assert.equal(updatePollingDelay(status('complete'), true, 0), 2000)
  assert.equal(updatePollingDelay(null, false, 1), 2000)
  assert.equal(updatePollingDelay(null, false, 20), 15_000)
})
it('permits cancellation only during preparation and while waiting for idle', () => {
  for (const phase of ['queued', 'installing', 'building', 'prepared'] as const) assert.equal(canCancelUpdate(status(phase)), true)
  for (const phase of ['backing-up', 'switching', 'checking', 'rolling-back', 'complete', 'failed', 'rolled-back', 'cancelled'] as const) assert.equal(canCancelUpdate(status(phase)), false)
  assert.equal(canCancelUpdate(status('prepared', true)), false)
})
