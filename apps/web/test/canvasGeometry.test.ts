import assert from 'node:assert/strict'
import { test } from 'node:test'
import { panesOverlap, PANE_GAP } from '@canvyard/shared'
import { Editor } from '../src/canvas/engine/editor.ts'
import { arrowGeometry, constrainContextPane, finishNodeDrop } from '../src/canvas/engine/geometry.ts'
import type { Point, TLArrowShape } from '../src/canvas/engine/model.ts'

function near(actual: Point, expected: Point) {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-8, `x: ${actual.x} instead of ${expected.x}`)
  assert.ok(Math.abs(actual.y - expected.y) < 1e-8, `y: ${actual.y} instead of ${expected.y}`)
}

test('rotated targets attach on the visible box boundaries facing the other endpoint', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:rotated', type: 'agent-box', rotation: Math.PI / 2, props: { w: 200, h: 100 } })
  editor.createShape({ id: 'shape:target', type: 'agent-box', x: 300, y: 50, props: { w: 100, h: 100 } })
  editor.createShape({ id: 'shape:arrow', type: 'arrow' })
  editor.createBindings([
    { type: 'arrow', fromId: 'shape:arrow', toId: 'shape:rotated', props: { terminal: 'start' } },
    { type: 'arrow', fromId: 'shape:arrow', toId: 'shape:target', props: { terminal: 'end' } },
  ])
  const { start, end } = arrowGeometry(editor, editor.getShape<TLArrowShape>('shape:arrow')!)
  near(start, { x: 0, y: 100 })
  near(end, { x: 300, y: 100 })
})

test('an exact normalized binding stays inside its target and a free endpoint inherits parent rotation', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:target', type: 'agent-box', x: 300, y: 50, props: { w: 200, h: 100 } })
  editor.createShape({ id: 'shape:parent', type: 'group', x: 20, y: 50, rotation: Math.PI / 2 })
  editor.createShape({ id: 'shape:arrow', type: 'arrow', parentId: 'shape:parent', x: 10, y: 5, props: { end: { x: 20, y: 30 } } })
  editor.createBindings([
    { type: 'arrow', fromId: 'shape:arrow', toId: 'shape:target', props: { terminal: 'start', isExact: true, normalizedAnchor: { x: .25, y: .75 } } },
  ])
  const { start, end } = arrowGeometry(editor, editor.getShape<TLArrowShape>('shape:arrow')!)
  near(start, { x: 350, y: 125 })
  near(end, { x: -15, y: 80 })
})

test('group bindings use child extents and bend displaces the actual curve midpoint', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:group', type: 'group' })
  editor.createShape({ id: 'shape:member', type: 'agent-box', parentId: 'shape:group', x: 200, y: 100, props: { w: 100, h: 100 } })
  editor.createShape({ id: 'shape:arrow', type: 'arrow', props: { start: { x: 0, y: 150 }, bend: 30 } })
  editor.createBindings([{ type: 'arrow', fromId: 'shape:arrow', toId: 'shape:group', props: { terminal: 'end' } }])
  const result = arrowGeometry(editor, editor.getShape<TLArrowShape>('shape:arrow')!)
  near(result.end, { x: 200, y: 150 })
  near(result.control, { x: 100, y: 210 })
  near(result.middle, { x: 100, y: 180 })
  assert.equal(result.path, 'M 0 150 Q 100 210 200 150')
})

test('dropping a group child into a pane preserves its parent and page coordinates', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:pane', type: 'frame' })
  editor.createShape({ id: 'shape:group', type: 'group', x: 100, y: 80 })
  editor.createShape({ id: 'shape:child', type: 'agent-box', parentId: 'shape:group', x: 10, y: 20 })
  const before = editor.getShapePageTransform('shape:child')
  finishNodeDrop(editor, 'shape:child')
  assert.equal(editor.getShape('shape:child')?.parentId, 'shape:group')
  assert.deepEqual(editor.getShapePageTransform('shape:child'), before)
})

test('pane drops make space for the heading and grow around their new children', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:pane', type: 'frame', x: 100, y: 200, props: { w: 240, h: 180 } })
  editor.createShape({ id: 'shape:note', type: 'note', x: 270, y: 220, props: { w: 100, h: 110 } })
  finishNodeDrop(editor, 'shape:note')
  const note = editor.getShape('shape:note')!
  assert.equal(note.parentId, 'shape:pane')
  near(note, { x: 170, y: 88 })
  const pane = editor.getShape('shape:pane')!
  assert.equal(pane.props['w'], 290)
  assert.equal(pane.props['h'], 218)
})

test('pane constraints keep identity, minimum dimensions, and a gap from locked peers', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:existing', type: 'frame', isLocked: true, props: { w: 300, h: 200 } })
  editor.createShape({ id: 'shape:moved', type: 'frame', x: 150, y: 50, props: { w: 120, h: 80 }, meta: { subcontextSlug: 'design-rules' } })
  constrainContextPane(editor, 'shape:moved')
  const moved = editor.getShape('shape:moved')!
  assert.equal(moved.meta['subcontextSlug'], 'design-rules')
  assert.equal(moved.props['w'], 240)
  assert.equal(moved.props['h'], 180)
  assert.equal(panesOverlap(editor.getShapePageBounds('shape:existing')!, editor.getShapePageBounds(moved)!, PANE_GAP), false)
})
