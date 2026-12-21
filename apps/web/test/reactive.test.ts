import test from 'node:test'
import assert from 'node:assert/strict'
import { atom } from '../src/state/reactive.ts'

test('atom get, set, update and subscriptions', () => {
  const count = atom('count', 1)
  let notifications = 0
  const unsubscribe = count.subscribe(() => notifications++)
  assert.equal(count.get(), 1)
  count.set(2)
  count.update(value => value + 3)
  count.set(5)
  assert.equal(count.get(), 5)
  assert.equal(notifications, 2)
  unsubscribe()
  count.set(6)
  assert.equal(notifications, 2)
})
