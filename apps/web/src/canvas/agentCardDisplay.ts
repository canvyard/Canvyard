import type { JsonObject } from './engine/index.ts'

export const AGENT_ICON_SIZE = 56

interface AgentCardDisplayState {
  props: { w: number; h: number }
  meta: JsonObject
  isLocked?: boolean
}

// Persisted canvas metadata keeps its original spelling across app renames.
export function isAgentCardCollapsed(shape: AgentCardDisplayState): boolean {
  return shape.meta['agentBoxCollapsed'] === true
}

/** Keep display state in canvas metadata so existing agent records remain compatible. */
export function toggleAgentCardDisplay(shape: AgentCardDisplayState) {
  if (shape.isLocked) return undefined
  const collapsed = isAgentCardCollapsed(shape)
  const saved = shape.meta['agentBoxExpandedSize']
  const size = saved && typeof saved === 'object' && !Array.isArray(saved)
    && typeof saved['w'] === 'number' && Number.isFinite(saved['w']) && saved['w'] > 0
    && typeof saved['h'] === 'number' && Number.isFinite(saved['h']) && saved['h'] > 0
    ? { w: saved['w'], h: saved['h'] }
    : { w: 320, h: 260 }
  const meta: JsonObject = { ...shape.meta, agentBoxCollapsed: !collapsed }
  if (collapsed) {
    delete meta['agentBoxExpandedSize']
    return { props: size, meta }
  }
  return {
    props: { w: AGENT_ICON_SIZE, h: AGENT_ICON_SIZE },
    meta: { ...meta, agentBoxExpandedSize: { w: shape.props.w, h: shape.props.h } },
  }
}
