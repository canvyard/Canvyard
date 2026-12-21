import { placePane } from '@canvyard/shared'
import type { Editor } from './editor.ts'
import { Box, Transform, type Point, type TLArrowBinding, type TLArrowShape, type TLFrameShape, type TLShape, type TLShapeId } from './model.ts'

interface ArrowGeometry {
  start: Point
  end: Point
  control: Point
  middle: Point
  path: string
}

interface BoundEndpoint {
  bounds: Box
  transform: Transform
  point: Point
  exact: boolean
}

function finiteOr(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function getBoundEndpoint(editor: Editor, binding: TLArrowBinding | undefined): BoundEndpoint | undefined {
  if (!binding) return
  const shape = editor.getShape(binding.toId)
  if (!shape) return

  const isGroup = shape.type === 'group'
  const transform = isGroup ? new Transform() : editor.getShapePageTransform(shape)
  const bounds = isGroup ? editor.getShapePageBounds(shape) : editor.getShapeGeometry(shape).bounds
  if (!bounds) return

  const anchor = binding.props?.normalizedAnchor
  return {
    bounds, transform, exact: binding.props?.isExact === true,
    point: {
      x: bounds.x + bounds.w * finiteOr(anchor?.x, .5),
      y: bounds.y + bounds.h * finiteOr(anchor?.y, .5),
    },
  }
}

function pullToBoundary(endpoint: BoundEndpoint, toward: Point, fallbackDirection: Point): Point {
  const { bounds, transform, point, exact } = endpoint
  if (exact) return transform.applyToPoint(point)
  const target = transform.invert().applyToPoint(toward)
  let dx = target.x - point.x
  let dy = target.y - point.y
  if (Math.hypot(dx, dy) < 1e-8) {
    const direction = new Transform(0, 0, -transform.rotation).applyToPoint(fallbackDirection)
    dx = direction.x
    dy = direction.y
  }
  const horizontal = dx > 0 ? (bounds.maxX - point.x) / dx : dx < 0 ? (bounds.minX - point.x) / dx : Infinity
  const vertical = dy > 0 ? (bounds.maxY - point.y) / dy : dy < 0 ? (bounds.minY - point.y) / dy : Infinity
  const t = Math.min(horizontal, vertical)
  return transform.applyToPoint(Number.isFinite(t) && t >= 0 ? { x: point.x + dx * t, y: point.y + dy * t } : point)
}

export function arrowGeometry(editor: Editor, arrow: TLArrowShape): ArrowGeometry {
  const transform = editor.getShapePageTransform(arrow)
  const storedStart = transform.applyToPoint(arrow.props.start)
  const storedEnd = transform.applyToPoint(arrow.props.end)
  const bindings = editor.getBindingsFromShape(arrow, 'arrow')
  const startBinding = getBoundEndpoint(editor, bindings.find(binding => binding.props?.terminal === 'start'))
  const endBinding = getBoundEndpoint(editor, bindings.find(binding => binding.props?.terminal === 'end'))
  const startAnchor = startBinding ? startBinding.transform.applyToPoint(startBinding.point) : storedStart
  const endAnchor = endBinding ? endBinding.transform.applyToPoint(endBinding.point) : storedEnd
  const storedDirection = { x: storedEnd.x - storedStart.x, y: storedEnd.y - storedStart.y }
  const start = startBinding ? pullToBoundary(startBinding, endAnchor, storedDirection) : storedStart
  const end = endBinding ? pullToBoundary(endBinding, startAnchor, { x: -storedDirection.x, y: -storedDirection.y }) : storedEnd

  const dx = end.x - start.x, dy = end.y - start.y
  const length = Math.hypot(dx, dy) || 1
  const bend = finiteOr(arrow.props.bend, 0)
  const center = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  // The persisted bend is the signed midpoint displacement from the chord.
  // A quadratic control point contributes half its displacement at t = 0.5.
  const middle = { x: center.x - dy / length * bend, y: center.y + dx / length * bend }
  const control = { x: 2 * middle.x - center.x, y: 2 * middle.y - center.y }
  const path = bend ? `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`
    : `M ${start.x} ${start.y} L ${end.x} ${end.y}`
  return { start, end, control, middle, path }
}

/** Bend in page space, retaining endpoint positions, bindings and routing direction. */
export function moveArrowMidpoint(editor: Editor, id: TLShapeId, point: Point) {
  const arrow=editor.getShape<TLArrowShape>(id)
  if(arrow?.type!=='arrow'||editor.getIsReadonly()||editor.isShapeOrAncestorLocked(arrow)||!Number.isFinite(point.x)||!Number.isFinite(point.y))return
  const {start,end}=arrowGeometry(editor,arrow)
  const dx=end.x-start.x,dy=end.y-start.y,length=Math.hypot(dx,dy)
  if(length<1e-8)return
  const center={x:(start.x+end.x)/2,y:(start.y+end.y)/2}
  const bend=(-(point.x-center.x)*dy+(point.y-center.y)*dx)/length
  editor.updateShape<TLArrowShape>({id,type:'arrow',props:{bend:Math.abs(bend)<1e-8?0:bend}})
}

const MIN_PANE_WIDTH = 240
const MIN_PANE_HEIGHT = 180
const PANE_HEADER = 88
const PANE_PADDING = 20

export function constrainContextPane(editor: Editor, id: TLShapeId) {
  const pane = editor.getShape<TLFrameShape>(id)
  if (!pane || pane.type !== 'frame' || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(pane)) return

  const page = editor.getAncestorPageId(pane) ?? editor.getCurrentPageId()
  const origin = editor.getShapePageTransform(pane)
  const width = Math.max(MIN_PANE_WIDTH, finiteOr(pane.props.w, MIN_PANE_WIDTH))
  const height = Math.max(MIN_PANE_HEIGHT, finiteOr(pane.props.h, MIN_PANE_HEIGHT))
  const neighbors = editor.getCurrentPageShapes()
    .filter(peer => peer.type === 'frame' && peer.id !== id && editor.getAncestorPageId(peer) === page)
    .flatMap(peer => editor.getShapePageBounds(peer) ?? [])
  const bounds = placePane({ x: origin.x, y: origin.y, w: width, h: height }, neighbors)
  editor.run(() => {
    if (pane.parentId !== page) editor.reparentShapes([id], page)
    editor.updateShape<TLFrameShape>({ id, type: 'frame', x: bounds.x, y: bounds.y, rotation: 0, props: { w: bounds.w, h: bounds.h } })
  })
}

function boundsInPane(editor: Editor, shape: TLShape, pane: TLFrameShape): Box {
  const group = shape.type === 'group'
  const bounds = group ? editor.getShapePageBounds(shape)! : editor.getShapeGeometry(shape).bounds
  const transform = group ? new Transform() : editor.getShapePageTransform(shape)
  const inverse = editor.getShapePageTransform(pane).invert()
  return Box.fromPoints([
    { x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.minY },
    { x: bounds.minX, y: bounds.maxY }, { x: bounds.maxX, y: bounds.maxY },
  ].map(point => inverse.applyToPoint(transform.applyToPoint(point))))
}

export function finishNodeDrop(editor: Editor, id: TLShapeId) {
  const shape = editor.getShape(id)
  if (!shape || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape)) return
  if (shape.type === 'frame') {
    constrainContextPane(editor, id)
    return
  }
  if (shape.type === 'arrow' || editor.getShape(shape.parentId)?.type === 'group') return

  const bounds = editor.getShapePageBounds(shape)
  const page = editor.getAncestorPageId(shape)
  if (!bounds || !page) return
  const pane = editor.getCurrentPageShapes().find((candidate): candidate is TLFrameShape =>
    candidate.type === 'frame' && candidate.id !== id && !editor.hasAncestor(candidate, id)
      && editor.getAncestorPageId(candidate) === page && !editor.isShapeOrAncestorLocked(candidate)
      && editor.getShapePageBounds(candidate)?.containsPoint(bounds.center) === true)
  const parent = pane?.id ?? page

  editor.run(() => {
    if (shape.parentId !== parent) editor.reparentShapes([id], parent)
    if (!pane) return
    const child = editor.getShape(id)!
    if (child.parentId !== pane.id) return
    const inside = boundsInPane(editor, child, pane)
    const headerOffset = Math.max(0, PANE_HEADER - inside.minY)
    if (headerOffset) editor.updateShape({ id, type: child.type, y: child.y + headerOffset })
    editor.updateShape<TLFrameShape>({
      id: pane.id, type: 'frame',
      props: {
        w: Math.max(MIN_PANE_WIDTH, pane.props.w, inside.maxX + PANE_PADDING),
        h: Math.max(MIN_PANE_HEIGHT, pane.props.h, inside.maxY + headerOffset + PANE_PADDING),
      },
    })
  })
}
