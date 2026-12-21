import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import type { TLRecord, TLShape } from '../src/canvas/engine/model.ts'

test('existing document records and schema survive without rewriting opaque data', () => {
  const schema = { schemaVersion: 2, sequences: { 'com.tldraw.shape.arrow': 5 } }
  const records: TLRecord[] = [
    { id: 'document:document', typeName: 'document', meta: { custom: true } },
    { id: 'page:main', typeName: 'page', index: 'a1' },
    { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Legacy agent' } },
    { id: 'shape:unknown', typeName: 'shape', type: 'custom', parentId: 'page:main', props: { payload: [1, 2, 3] } },
    { id: 'asset:image', typeName: 'asset', type: 'image', props: { src: 'data:image/png;base64,abc' } },
    { id: 'binding:custom', typeName: 'binding', type: 'custom', fromId: 'shape:agent', toId: 'shape:unknown', props: { weight: 1 } },
  ]
  const editor = new Editor({ records, schema })
  assert.deepEqual(editor.store.allRecords(), records)
  assert.deepEqual(editor.store.schema.serialize(), schema)
  assert.equal(editor.getShape<TLShape<'agent-box'>>('shape:agent')?.props.fallbackProvider, '')
})

test('reparenting a locked child preserves the page transform and attached bindings', () => {
  const editor = new Editor()
  const page = editor.getCurrentPageId()
  editor.run(() => {
    editor.createShape({ id: 'shape:frame', type: 'frame', x: 100, y: 120, rotation: Math.PI / 3 })
    editor.createShape({ id: 'shape:child', type: 'agent-box', parentId: 'shape:frame', x: 23, y: 40, rotation: .2, isLocked: true })
    editor.createShape({ id: 'shape:arrow', type: 'arrow' })
    editor.createBindings([{ id: 'binding:child', type: 'arrow', fromId: 'shape:arrow', toId: 'shape:child', props: { terminal: 'end' } }])
  })
  const before = editor.getShapePageTransform('shape:child')
  editor.run(() => {
    editor.reparentShapes(['shape:child'], page)
    editor.deleteShapes(['shape:frame'])
  })
  const after = editor.getShapePageTransform('shape:child')
  assert.deepEqual(after, before)
  assert.equal(editor.getShape('shape:child')?.parentId, page)
  assert.equal(editor.getBindingsFromShape('shape:arrow', 'arrow')[0]?.toId, 'shape:child')
  editor.undo()
  assert.equal(editor.getShape('shape:child')?.parentId, 'shape:frame')
  assert.deepEqual(editor.getShapePageTransform('shape:child'), before)
})

test('local history and diff listeners keep remote status updates independent', () => {
  const editor = new Editor()
  const local: string[][] = []
  editor.store.listen(({ changes }) => {
    local.push([...Object.keys(changes.added), ...Object.keys(changes.updated), ...Object.keys(changes.removed)])
  }, { source: 'user', scope: 'document' })
  editor.run(() => {
    editor.createShape({ id: 'shape:agent', type: 'agent-box' })
    editor.updateShape({ id: 'shape:agent', type: 'agent-box', x: 10 })
  })
  editor.updateShape({ id: 'shape:agent', type: 'agent-box', props: { title: 'Local edit' } })
  editor.store.mergeRemoteChanges(() => {
    const record = editor.getShape('shape:agent')!
    editor.store.put([{ ...record, props: { ...record.props, status: 'running' } }])
  })
  assert.deepEqual(local, [['shape:agent'], ['shape:agent']])
  editor.undo()
  assert.equal(editor.getShape('shape:agent')?.props['title'], 'Agent Session')
  assert.equal(editor.getShape('shape:agent')?.props['status'], 'running')
  editor.updateInstanceState({ isReadonly: true })
  editor.redo().deleteShapes(['shape:agent'])
  assert.equal(editor.getShape('shape:agent')?.props['title'], 'Agent Session')
  editor.updateInstanceState({ isReadonly: false })
  editor.redo()
  assert.equal(editor.getShape('shape:agent')?.props['title'], 'Local edit')
  assert.equal(editor.getShape('shape:agent')?.props['status'], 'running')
})

test('grouping and duplicating preserve hierarchy without copying active agent sessions', () => {
  const editor = new Editor()
  editor.run(() => {
    editor.createShape({ id: 'shape:first', type: 'agent-box', x: 30, y: 80, props: { sessionId: 'live' } })
    editor.createShape({ id: 'shape:second', type: 'widget-box', x: 460, y: 80 })
  })
  const before = editor.getShapePageBounds('shape:first')
  editor.groupShapes(['shape:first', 'shape:second'])
  const group = editor.getSelectedShapeIds()[0]!
  assert.equal(editor.getShape('shape:first')?.parentId, group)
  assert.deepEqual(editor.getShapePageBounds('shape:first'), before)
  editor.duplicateShapes([group])
  const copy = editor.getSelectedShapeIds()[0]!
  const children = editor.getSortedChildIdsForParent(copy)
  assert.equal(children.length, 2)
  assert.equal(editor.getShape(children[0]!)?.props['sessionId'], '')
  editor.ungroupShapes([group])
  assert.equal(editor.getShape('shape:first')?.parentId, editor.getCurrentPageId())
  assert.deepEqual(editor.getShapePageBounds('shape:first'), before)
})

test('camera sessions retain separate page viewports and restore legacy coordinates', () => {
  const editor = new Editor({ records: [
    { id: 'page:main', typeName: 'page', index: 'a1' },
    { id: 'page:other', typeName: 'page', index: 'a2' },
  ] })
  editor.loadSession({
    currentPageId: 'page:other',
    pageStates: [{ pageId: 'page:other', camera: { x: 10, y: 25, z: 2 } }],
  })
  assert.equal(editor.getCurrentPageId(), 'page:other')
  assert.deepEqual(editor.getViewport(), { x: 20, y: 50, zoom: 2 })
  editor.setCurrentPage('page:main').setViewport({ x: 70, y: 80, zoom: 1.5 })
  editor.setCurrentPage('page:other')
  assert.deepEqual(editor.getViewport(), { x: 20, y: 50, zoom: 2 })
  const restored = new Editor({ records: editor.store.allRecords(), schema: editor.store.schema.serialize() })
  restored.loadSession(editor.getSession())
  restored.setCurrentPage('page:main')
  assert.deepEqual(restored.getViewport(), { x: 70, y: 80, zoom: 1.5 })
})

test('gesture history reverses grouped movement and retains an interleaved remote change', () => {
  const editor = new Editor()
  const id = 'shape:agent'
  editor.createShape({ id, type: 'agent-box' })
  editor.beginHistoryGroup('drag')
  editor.updateShape({ id, type: 'agent-box', x: 10, y: 10 })
  editor.store.mergeRemoteChanges(() => {
    const shape = editor.getShape(id)!
    editor.store.put([{ ...shape, x: 100, props: { ...shape.props, status: 'running' } }])
  })
  editor.updateShape({ id, type: 'agent-box', x: 20, y: 20 })
  editor.endHistoryGroup()

  editor.undo()
  assert.equal(editor.getShape(id)?.x, 100)
  assert.equal(editor.getShape(id)?.y, 0)
  assert.equal(editor.getShape(id)?.props['status'], 'running')
  editor.redo()
  assert.equal(editor.getShape(id)?.x, 20)
  assert.equal(editor.getShape(id)?.y, 20)
  editor.undo().undo()
  assert.equal(editor.getShape(id), undefined)
})

test('updates respect both shape and ancestor locks while allowing direct unlocks', () => {
  const editor = new Editor()
  const id = 'shape:locked'
  const parentId = 'shape:frame'
  editor.createShape({ id: parentId, type: 'frame', isLocked: true })
  editor.createShape({ id, type: 'agent-box', parentId, isLocked: true })
  editor.updateShape({ id, type: 'agent-box', x: 10 })
  editor.updateShape({ id, type: 'agent-box', isLocked: false })
  assert.equal(editor.getShape(id)?.x, 0)
  assert.equal(editor.getShape(id)?.isLocked, true)
  editor.updateShape({ id: parentId, type: 'frame', isLocked: false, x: 10 })
  assert.equal(editor.getShape(parentId)?.isLocked, true)
  editor.updateShape({ id: parentId, type: 'frame', isLocked: false })
  editor.updateShape({ id, type: 'agent-box', isLocked: false })
  editor.updateShape({ id, type: 'agent-box', x: 10 })
  assert.equal(editor.getShape(id)?.isLocked, false)
  assert.equal(editor.getShape(id)?.x, 10)
})

test('duplicated panes receive their own context slug and free space', () => {
  const editor = new Editor()
  const id = 'shape:frame'
  editor.createShape({ id, type: 'frame', x: 80, y: 120, meta: { subcontextSlug: 'original-policy' } })
  editor.duplicateShapes([id])
  const copy = editor.getSelectedShapes()[0]!
  assert.equal(copy.type, 'frame')
  assert.match(String(copy.meta['subcontextSlug']), /^pane-/)
  const originalBounds = editor.getShapePageBounds(id)!
  const copiedBounds = editor.getShapePageBounds(copy)!
  assert.ok(copiedBounds.maxX + 16 <= originalBounds.minX || copiedBounds.minX >= originalBounds.maxX + 16
    || copiedBounds.maxY + 16 <= originalBounds.minY || copiedBounds.minY >= originalBounds.maxY + 16)
})
