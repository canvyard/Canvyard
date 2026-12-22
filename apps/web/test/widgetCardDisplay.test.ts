import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { widgetCardSize } from '@canvyard/shared'
import { Editor } from '../src/canvas/engine/editor.ts'
import { isWidgetCardCollapsed, toggleWidgetCardDisplay, WIDGET_ICON_SIZE } from '../src/canvas/widgetCardDisplay.ts'
import type { TLShape } from '../src/canvas/engine/model.ts'

const widget = { props: { w: 760, h: 480, widgetId: 'example-widget', title: 'Example chart', icon: '📊' }, meta: { custom: 'retained' } }

describe('widget icons and recoverable dimensions', () => {
  it('restores a custom size and widget identity after collapsing, moving and reloading', () => {
    const editor = new Editor()
    editor.createShape({ id: 'shape:widget', type: 'widget-box', x: 120, y: 80, ...widget })
    const initial = editor.getShape<TLShape<'widget-box'>>('shape:widget')!
    const change = toggleWidgetCardDisplay(initial)!
    editor.updateShape({ id: initial.id, type: initial.type, ...change })
    editor.updateShape({ id: initial.id, type: initial.type, x: 300, y: 200 })
    const loaded = new Editor({ records: JSON.parse(JSON.stringify(editor.store.allRecords())) })
    const collapsed = loaded.getShape<TLShape<'widget-box'>>(initial.id)!
    assert.equal(isWidgetCardCollapsed(collapsed), true)
    assert.deepEqual({ w: collapsed.props.w, h: collapsed.props.h }, { w: WIDGET_ICON_SIZE, h: WIDGET_ICON_SIZE })
    loaded.updateShape({ id: initial.id, type: initial.type, ...toggleWidgetCardDisplay(collapsed)! })
    const expanded = loaded.getShape<TLShape<'widget-box'>>(initial.id)!
    assert.deepEqual(expanded.props, initial.props)
    assert.deepEqual({ x: expanded.x, y: expanded.y }, { x: 300, y: 200 })
    assert.equal(expanded.meta['custom'], 'retained')
    assert.equal(expanded.meta['widgetBoxExpandedSize'], undefined)
  })

  it('remembers the last expanded size and supports undo/redo as one display change', () => {
    const editor = new Editor()
    editor.createShape({ id: 'shape:widget', type: 'widget-box', ...widget })
    editor.markHistoryStoppingPoint('collapse widget')
    const initial = editor.getShape<TLShape<'widget-box'>>('shape:widget')!
    editor.updateShape({ id: initial.id, type: initial.type, ...toggleWidgetCardDisplay(initial)! })
    editor.undo(); assert.deepEqual(editor.getShape(initial.id)!.props, initial.props)
    editor.redo(); assert.equal(isWidgetCardCollapsed(editor.getShape(initial.id)! as TLShape<'widget-box'>), true)
    const collapsed = editor.getShape<TLShape<'widget-box'>>(initial.id)!
    editor.updateShape({ id: initial.id, type: initial.type, ...toggleWidgetCardDisplay(collapsed)! })
    editor.updateShape({ id: initial.id, type: initial.type, props: { w: 900, h: 600 } })
    const resized = editor.getShape<TLShape<'widget-box'>>(initial.id)!
    const again = toggleWidgetCardDisplay(resized)!
    assert.deepEqual(toggleWidgetCardDisplay({ ...resized, ...again })!.props, { w: 900, h: 600 })
  })

  it('repairs historical negative/zero sizes on load and prevents persisting another broken resize', () => {
    const editor = new Editor({ records: [{ id: 'shape:broken', typeName: 'shape', type: 'widget-box', props: { w: -144, h: -114, widgetId: 'example-widget' }, meta: {} }] })
    const shape = editor.getShape<TLShape<'widget-box'>>('shape:broken')!
    assert.equal(shape.props.w, 320); assert.equal(shape.props.h, 180)
    editor.updateShape({ id: shape.id, type: shape.type, props: { w: 0, h: Number.NaN } })
    const stored = editor.store.get(shape.id)!['props'] as { w: number; h: number }
    assert.deepEqual({ w: stored.w, h: stored.h }, { w: 320, h: 180 })
    editor.updateShape({ id: shape.id, type: shape.type, props: { w: 12, h: 5 } })
    assert.equal(editor.getShape<TLShape<'widget-box'>>(shape.id)!.props.w, 240)
    assert.equal(editor.getShape<TLShape<'widget-box'>>(shape.id)!.props.h, 150)
  })

  it('falls back to a usable expanded size when saved metadata is missing or corrupt', () => {
    for (const saved of [null, [], { w: -1, h: 0 }, { w: '700', h: Number.NaN }]) {
      const shape = { ...widget, props: { ...widget.props, w: 56, h: 56 }, meta: { widgetBoxCollapsed: true, widgetBoxExpandedSize: saved } }
      assert.deepEqual(toggleWidgetCardDisplay(shape)!.props, { w: 320, h: 180 })
    }
    assert.deepEqual(widgetCardSize({ w: Number.POSITIVE_INFINITY, h: -3 }), { w: 320, h: 180 })
  })

  it('preserves shape and ancestor locks and readonly mode', () => {
    assert.equal(toggleWidgetCardDisplay({ ...widget, isLocked: true }), undefined)
    const editor = new Editor()
    editor.createShape({ id: 'shape:widget', type: 'widget-box', ...widget })
    editor.createShape({ id: 'shape:parent', type: 'group', isLocked: true })
    editor.reparentShapes(['shape:widget'], 'shape:parent')
    const before = editor.getShape<TLShape<'widget-box'>>('shape:widget')!
    editor.updateShape({ id: before.id, type: before.type, ...toggleWidgetCardDisplay(before)! })
    assert.deepEqual(editor.getShape(before.id), before)
    editor.updateInstanceState({ isReadonly: true })
    editor.updateShape({ id: before.id, type: before.type, ...toggleWidgetCardDisplay(before)! })
    assert.deepEqual(editor.getShape(before.id), before)
  })
})
