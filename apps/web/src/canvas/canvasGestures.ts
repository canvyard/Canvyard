import type { Editor } from './engine/editor.ts'
import { Box, type Point, type TLArrowShape, type TLShape } from './engine/model.ts'
import { arrowGeometry, finishNodeDrop } from './engine/geometry.ts'

interface MovePointer { pointerId: number; clientX: number; clientY: number }

/** Edges have no React Flow node drag behavior, so move their selection in page space. */
export class CanvasMoveGesture {
  private origin: (MovePointer & { point: Point; shapes: TLShape[] }) | null = null
  private moved = false
  private editor: Editor
  constructor(editor: Editor) { this.editor = editor }
  get pointerId() { return this.origin?.pointerId }

  begin(id: string, event: MovePointer) {
    const shape = this.editor.getShape(id)
    if (!shape || this.editor.getIsReadonly() || this.editor.isShapeOrAncestorLocked(shape)) return false
    if (!this.editor.getSelectedShapeIds().includes(id)) this.editor.select(id)
    const selected = this.editor.getSelectedShapes().filter(shape => !this.editor.isShapeOrAncestorLocked(shape))
    const shapes = selected.filter(shape => !selected.some(parent => this.editor.hasAncestor(shape, parent.id)))
    this.origin = { ...event, point: this.editor.screenToPage({ x: event.clientX, y: event.clientY }), shapes }
    this.moved = false
    return true
  }

  move(event: MovePointer) {
    const origin = this.origin
    if (!origin || origin.pointerId !== event.pointerId) return false
    if (this.editor.getIsReadonly()) return true
    if (!this.moved) {
      if (Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY) < 3) return true
      this.editor.beginHistoryGroup('move canvas items')
      this.editor.setInputState({ isDragging: true })
      // Detach only endpoints whose targets stay behind, preserving the visible
      // curve rather than jumping back to the arrow's stored anchor coordinates.
      this.editor.run(() => {
        origin.shapes = origin.shapes.map(shape => {
          if (shape.type !== 'arrow' || this.editor.isShapeOrAncestorLocked(shape)) return shape
          const arrow = shape as TLArrowShape
          const geometry = arrowGeometry(this.editor, arrow)
          const inverse = this.editor.getShapePageTransform(arrow).invert()
          const bindings = this.editor.getBindingsFromShape(arrow, 'arrow').filter(binding =>
            !origin.shapes.some(moving => moving.id === binding.toId || this.editor.hasAncestor(binding.toId, moving.id)))
          this.editor.deleteBindings(bindings.map(binding => binding.id))
          this.editor.updateShape<TLArrowShape>({ id: arrow.id, type: 'arrow', props: Object.fromEntries(
            bindings.map(binding => [binding.props.terminal, inverse.applyToPoint(geometry[binding.props.terminal])])) })
          return this.editor.getShape(arrow.id)!
        })
      })
      this.moved = true
    }
    const point = this.editor.screenToPage({ x: event.clientX, y: event.clientY })
    this.editor.run(() => {
      for (const shape of origin.shapes) {
        const inverse = this.editor.getShapePageTransform(shape.parentId).invert()
        const start = inverse.applyToPoint(origin.point), end = inverse.applyToPoint(point)
        this.editor.updateShape({ id: shape.id, type: shape.type, x: shape.x + end.x - start.x, y: shape.y + end.y - start.y })
      }
    })
    return true
  }

  end(pointerId: number) {
    if (this.origin?.pointerId !== pointerId) return false
    const moved = this.moved
    if (moved) {
      this.editor.run(() => { for (const shape of this.origin!.shapes) finishNodeDrop(this.editor, shape.id) })
      this.editor.setInputState({ isDragging: false })
      this.editor.endHistoryGroup()
    }
    this.origin = null
    this.moved = false
    return moved
  }
}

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
