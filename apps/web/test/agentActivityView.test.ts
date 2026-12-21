import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { agentActivityView } from '../src/features/chat/agentActivityView.ts'

describe('agent activity during connection loss', () => {
  it('keeps the last reported thinking activity visible while live updates reconnect, then restores its live label', () => {
    const activity = { phase: 'thinking' as const, updatedAt: 100 }
    const connected = agentActivityView('working', activity, true)
    const offline = agentActivityView('working', activity, false)
    assert.equal(connected.label, 'Thinking')
    assert.equal(offline.phase, 'thinking')
    assert.equal(offline.label, 'Last: Thinking')
    assert.equal(offline.stale, true)
    assert.match(offline.title, /Live updates are reconnecting; agents may continue working/)
    assert.deepEqual(agentActivityView('working', activity, true), connected)
  })

  it('preserves child activity and parallel tool details rather than replacing them with a connection label', () => {
    assert.equal(agentActivityView('running', undefined, false).label, 'Last: Working')
    const tools = agentActivityView('running', { phase: 'running_tools', tool: 'Read', toolCount: 2, updatedAt: 200 }, false)
    assert.equal(tools.phase, 'running_tools')
    assert.equal(tools.label, 'Last: Tools (2)')
    assert.match(tools.title, /Last reported activity: Read · 2 active tool calls/)
    const attention = agentActivityView('working', { phase: 'needs_attention', detail: 'Reply needed', updatedAt: 300 }, false)
    assert.equal(attention.label, 'Last: Attention')
    assert.match(attention.title, /Reply needed/)
  })

  it('does not turn completed, stopped, or unavailable tasks into working or reconnecting tasks', () => {
    const staleActivity = { phase: 'thinking' as const, updatedAt: 100 }
    for (const [status, label] of [['completed', 'Completed'], ['cancelled', 'Stopped'], ['unknown', 'Status unavailable']] as const) {
      const view = agentActivityView(status, staleActivity, false)
      assert.equal(view.phase, status)
      assert.equal(view.label, label)
      assert.equal(view.stale, false)
    }
    assert.equal(agentActivityView('idle', { phase: 'running_tools', updatedAt: 100 }, true).label, 'Idle')
    assert.equal(agentActivityView('queued', undefined, false).label, 'Last: Queued')
    assert.equal(agentActivityView('loading', undefined, false).label, 'Loading…')
  })
})
