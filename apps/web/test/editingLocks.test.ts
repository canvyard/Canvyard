import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EditingLocks } from '../src/state/editingLocks.ts'

function memoryStorage() {
  const data = new Map<string, string>()
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
}

describe('editing locks', () => {
  it('restores a lock and an explicit unlock after fresh loads', () => {
    const storage = memoryStorage()
    const locks = new EditingLocks(() => storage)
    assert.equal(locks.get('canvas', 'project'), false)
    locks.set('canvas', 'project', true)
    const reloaded = new EditingLocks(() => storage)
    assert.equal(reloaded.get('canvas', 'project'), true)
    reloaded.set('canvas', 'project', false)
    assert.equal(new EditingLocks(() => storage).get('canvas', 'project'), false)
  })

  it('separates projects, dashboards, and surface types with the same ID', () => {
    const storage = memoryStorage(), locks = new EditingLocks(() => storage)
    locks.set('canvas', 'one', true)
    locks.set('dashboard', 'two', true)
    assert.equal(locks.get('canvas', 'two'), false)
    assert.equal(locks.get('dashboard', 'one'), false)
    locks.set('canvas', 'one', false)
    assert.equal(locks.get('dashboard', 'two'), true)
  })

  it('notifies mounted views and reads changes made by another tab', () => {
    const storage = memoryStorage(), locks = new EditingLocks(() => storage)
    const otherTab = new EditingLocks(() => storage)
    let updates = 0
    const unsubscribe = locks.subscribe(() => { updates++ })
    locks.set('dashboard', 'one', true)
    assert.equal(updates, 1)
    assert.equal(otherTab.get('dashboard', 'one'), true)
    otherTab.set('dashboard', 'one', false)
    assert.equal(locks.get('dashboard', 'one'), false)
    unsubscribe()
    locks.set('dashboard', 'one', true)
    assert.equal(updates, 1)
  })

  it('keeps the lock usable for the session when storage is denied or full', () => {
    const denied = new EditingLocks(() => { throw new Error('Storage denied') })
    const full = new EditingLocks(() => ({ getItem: () => 'false', setItem: () => { throw new Error('Storage full') } }))
    for (const locks of [denied, full]) {
      assert.equal(locks.get('canvas', 'one'), false)
      locks.set('canvas', 'one', true)
      assert.equal(locks.get('canvas', 'one'), true)
      locks.set('canvas', 'one', false)
      assert.equal(locks.get('canvas', 'one'), false)
    }
  })

  it('ignores malformed saved values', () => {
    const storage = memoryStorage(), locks = new EditingLocks(() => storage)
    for (const raw of ['null', '[]', '{}', '1', 'invalid', 'false']) {
      storage.setItem('editing-lock:v1:canvas:one', raw)
      assert.equal(locks.get('canvas', 'one'), false)
    }
  })
})
