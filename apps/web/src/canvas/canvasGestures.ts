import type { Editor } from './engine/editor.ts'
import { Box, type Point } from './engine/model.ts'

export interface AlignmentGuide { axis: 'x' | 'y'; value: number; from: number; to: number }

/** Use page coordinates, with a constant on-screen snap distance at every zoom. */
export function snapCanvasMove(editor: Editor, id: string, position: Point, movingIds: string[], zoom: number) {
  const bounds = editor.getShapePageBounds(id)
  const shape = editor.getShape(id)
  if (!bounds || !shape) return { dx: 0, dy: 0, guides: [] as AlignmentGuide[] }
  const origin = editor.getShapePageTransform(shape).applyToPoint({ x: 0, y: 0 })
  const delta = { x: position.x - origin.x, y: position.y - origin.y }
  const moving = new Set(movingIds)
  const allBounds = movingIds.flatMap(id => editor.getShapePageBounds(id) ?? [])
  const union = Box.fromPoints((allBounds.length ? allBounds : [bounds]).flatMap(box => [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.maxY }]))
  const proposed = new Box(union.x + delta.x, union.y + delta.y, union.w, union.h)
  const peers = editor.getCurrentPageShapes().filter(peer => peer.type !== 'arrow' && !moving.has(peer.id)
    && !movingIds.some(id => editor.hasAncestor(peer, id) || editor.hasAncestor(id, peer.id)))
    .flatMap(peer => editor.getShapePageBounds(peer) ?? [])
  const guides: AlignmentGuide[] = []
  const result = { dx: 0, dy: 0, guides }
  for (const axis of ['x', 'y'] as const) {
    const horizontal = axis === 'x'
    const anchors = (box: Box) => horizontal ? [box.minX, box.center.x, box.maxX] : [box.minY, box.center.y, box.maxY]
    let best: { offset: number; value: number; peer: Box } | undefined
    for (const peer of peers) for (const target of anchors(peer)) for (const anchor of anchors(proposed)) {
      const offset = target - anchor
      if (Math.abs(offset) <= 6 / Math.max(.05, zoom) && (!best || Math.abs(offset) < Math.abs(best.offset))) best = { offset, value: target, peer }
    }
    if (!best) continue
    result[horizontal ? 'dx' : 'dy'] = best.offset
    guides.push({ axis, value: best.value, from: Math.min(horizontal ? proposed.minY : proposed.minX, horizontal ? best.peer.minY : best.peer.minX) - 16,
      to: Math.max(horizontal ? proposed.maxY : proposed.maxX, horizontal ? best.peer.maxY : best.peer.maxX) + 16 })
  }
  return result
}

export function normalizeStroke(points: Point[]) {
  const bounds = Box.fromPoints(points)
  return { x: bounds.x, y: bounds.y, w: Math.max(1, bounds.w), h: Math.max(1, bounds.h), points: points.map(point => ({ x: point.x - bounds.x, y: point.y - bounds.y })) }
}
