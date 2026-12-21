import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AGENT_ICON_SIZE, isAgentCardCollapsed, toggleAgentCardDisplay } from '../src/canvas/agentCardDisplay.ts'

describe('collapsible agent cards', () => {
  const agent = {
    id: 'shape:agent', x: 120, y: 80, parentId: 'shape:pane',
    props: { w: 440, h: 310, title: 'Researcher', requirements: 'Review the code', sessionId: 'session:1' },
    meta: { subagentTaskId: 'task:1', subagentParentBoxId: 'shape:parent' },
  }

  it('uses the icon bounds while retaining agent identity, context, and session', () => {
    assert.equal(isAgentCardCollapsed(agent), false)
    const change = toggleAgentCardDisplay(agent)!
    const collapsed = { ...agent, ...change, props: { ...agent.props, ...change.props } }
    assert.equal(isAgentCardCollapsed(collapsed), true)
    assert.equal(collapsed.props.w, AGENT_ICON_SIZE)
    assert.equal(collapsed.props.h, AGENT_ICON_SIZE)
    assert.equal(collapsed.props.sessionId, agent.props.sessionId)
    assert.equal(collapsed.props.requirements, agent.props.requirements)
    assert.equal(collapsed.meta['subagentTaskId'], 'task:1')
    assert.equal(collapsed.meta['subagentParentBoxId'], 'shape:parent')
    assert.deepEqual(agent.meta, { subagentTaskId: 'task:1', subagentParentBoxId: 'shape:parent' })
  })

  it('restores a custom card size after saving, reloading, and dragging the icon', () => {
    const collapsed = JSON.parse(JSON.stringify({ ...agent, ...toggleAgentCardDisplay(agent) }))
    const moved = { ...collapsed, x: 650, y: -40 }
    const change = toggleAgentCardDisplay(moved)!
    const expanded = { ...moved, ...change }
    assert.equal(isAgentCardCollapsed(expanded), false)
    assert.deepEqual(change.props, { w: 440, h: 310 })
    assert.equal(expanded.x, 650)
    assert.equal(expanded.y, -40)
    assert.equal(expanded.id, agent.id)
    assert.equal(expanded.parentId, agent.parentId)
    assert.deepEqual(change.meta, { ...agent.meta, agentBoxCollapsed: false })
  })

  it('remembers the latest expanded size on subsequent collapses', () => {
    const collapsed = { ...agent, ...toggleAgentCardDisplay(agent)! }
    const expanded = { ...collapsed, ...toggleAgentCardDisplay(collapsed)!, props: { w: 500, h: 400 } }
    const collapsedAgain = { ...expanded, ...toggleAgentCardDisplay(expanded)! }
    assert.deepEqual(toggleAgentCardDisplay(collapsedAgain)!.props, { w: 500, h: 400 })
  })

  it('keeps locked agents unchanged in either display mode', () => {
    assert.equal(toggleAgentCardDisplay({ ...agent, isLocked: true }), undefined)
    assert.equal(toggleAgentCardDisplay({ ...agent, ...toggleAgentCardDisplay(agent), isLocked: true }), undefined)
  })

  it('recovers a usable card size from missing or invalid saved dimensions', () => {
    for (const saved of [null, [], { w: -1, h: 200 }, { w: 300, h: 0 }, { w: '300', h: 260 }]) {
      const shape = { ...agent, meta: { agentBoxCollapsed: true, agentBoxExpandedSize: saved } }
      assert.deepEqual(toggleAgentCardDisplay(shape)!.props, { w: 320, h: 260 })
    }
  })
})
