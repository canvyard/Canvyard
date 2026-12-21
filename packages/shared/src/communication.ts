import type { AgentDeliverySummary, AgentRouteActivity, CanvasRecord } from './domain.ts'

export const agentRouteKey = (from: string, to: string): string => JSON.stringify([from, to])

/** The input includes every pending delivery and the latest update for each direction. */
export function summarizeAgentActivity(deliveries: AgentDeliverySummary[]): AgentRouteActivity[] {
  const routes = new Map<string, AgentRouteActivity>()
  for (const delivery of deliveries) {
    const key = agentRouteKey(delivery.fromBoxId, delivery.toBoxId)
    let route = routes.get(key)
    if (!route) {
      route = { fromBoxId: delivery.fromBoxId, toBoxId: delivery.toBoxId, queued: 0, running: 0, latest: delivery, active: null }
      routes.set(key, route)
    }
    // Equal timestamps preserve the database's row order (newest row comes last).
    if (delivery.updatedAt >= route.latest.updatedAt) route.latest = delivery
    if (delivery.status !== 'queued' && delivery.status !== 'running') continue
    route[delivery.status]++
    if (!route.active || (delivery.status === 'running' && route.active.status !== 'running') ||
      (delivery.status === route.active.status && delivery.createdAt < route.active.createdAt)) route.active = delivery
  }
  return [...routes.values()]
}

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
export function directedAgentLinks(records: CanvasRecord[]): { from: string; to: string }[] {
  const agents = new Set(records.filter(record => record.typeName === 'shape' && record['type'] === 'agent-box' && !object(record['meta'])['nativeSubagent']).map(record => record.id))
  const links = new Map<string, { from: string; to: string }>()
  for (const arrow of records.filter(record => record.typeName === 'shape' && record['type'] === 'arrow')) {
    const bindings = records.filter(record => record.typeName === 'binding' && record['type'] === 'arrow' && record['fromId'] === arrow.id)
    const starts = bindings.filter(binding => object(binding['props'])['terminal'] === 'start')
    const ends = bindings.filter(binding => object(binding['props'])['terminal'] === 'end')
    if (starts.length !== 1 || ends.length !== 1) continue
    const from = starts[0]!['toId'], to = ends[0]!['toId']
    if (typeof from !== 'string' || typeof to !== 'string' || from === to || !agents.has(from) || !agents.has(to)) continue
    const props = object(arrow['props'])
    const add = (from: string, to: string) => links.set(agentRouteKey(from, to), { from, to })
    if (props['arrowheadEnd'] && props['arrowheadEnd'] !== 'none') add(from, to)
    if (props['arrowheadStart'] && props['arrowheadStart'] !== 'none') add(to, from)
  }
  return [...links.values()]
}
