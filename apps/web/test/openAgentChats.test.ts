import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { updateOpenAgentChats } from '../src/features/chat/openAgentChats.ts'

describe('multiple local chat windows', () => {
  it('opens one popup per agent and raises an existing popup without duplicates', () => {
    let ids = updateOpenAgentChats([], { type: 'open', boxId: 'planner' })
    ids = updateOpenAgentChats(ids, { type: 'open', boxId: 'reviewer' })
    assert.deepEqual(ids, ['planner', 'reviewer'])
    ids = updateOpenAgentChats(ids, { type: 'open', boxId: 'planner' })
    assert.deepEqual(ids, ['reviewer', 'planner'])
    assert.equal(updateOpenAgentChats(ids, { type: 'focus', boxId: 'planner' }), ids)
    assert.deepEqual(updateOpenAgentChats(ids, { type: 'focus', boxId: 'reviewer' }), ['planner', 'reviewer'])
  })

  it('closes or toggles only the requested agent and leaves the other windows open', () => {
    const ids = ['planner', 'reviewer', 'researcher']
    assert.deepEqual(updateOpenAgentChats(ids, { type: 'close', boxId: 'reviewer' }), ['planner', 'researcher'])
    assert.deepEqual(updateOpenAgentChats(ids, { type: 'toggle', boxId: 'researcher' }), ['planner', 'reviewer'])
    assert.deepEqual(updateOpenAgentChats(['planner'], { type: 'toggle', boxId: 'reviewer' }), ['planner', 'reviewer'])
    assert.equal(updateOpenAgentChats(ids, { type: 'close', boxId: 'missing' }), ids)
    assert.equal(updateOpenAgentChats(ids, { type: 'focus', boxId: 'missing' }), ids)
    assert.deepEqual(updateOpenAgentChats(ids, { type: 'clear' }), [])
  })
})
