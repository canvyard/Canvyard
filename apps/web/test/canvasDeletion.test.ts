import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Editor, TLContent, TLShape, TLShapeId } from '../src/canvas/engine/index.ts'
import { canvasClipboardContent, installCanvasDeletion, planCanvasDeletion, type CanvasDeletionPlan } from '../src/canvas/canvasDeletion.ts'

const id = (name: string) => `shape:${name}` as TLShapeId
function fixture() {
  const records = new Map<string, TLShape>()
  const add = (name: string, type: string, parentId = 'page:main', locked = false) => {
    records.set(id(name), { id: id(name), type, parentId, x: 20, y: 30, rotation: 0, index: 'a1', isLocked: locked, props: { title: name, name }, meta: {} } as unknown as TLShape)
    return id(name)
  }
  const pane = add('Research', 'frame')
  const agent = add('Writer', 'agent-box', pane)
  const group = add('Reviewers', 'group', pane)
  const groupedAgent = add('Reviewer', 'agent-box', group)
  const lockedAgent = add('Locked', 'agent-box', pane, true)
  const outside = add('Outside', 'agent-box')
  const document = new EventTarget()
  let readonly = false, eraser = false
  let selected = [pane]
  const children = (parent: string) => [...records.values()].filter(shape => shape.parentId === parent).map(shape => shape.id)
  const visit = (parent: TLShapeId, cb: (id: TLShapeId) => void) => { for (const child of children(parent)) { cb(child); visit(child, cb) } }
  const editor = {
    options: { onBeforeCopyToClipboard: ({ content }: { content: TLContent }) => canvasClipboardContent(editor as unknown as Editor, content) },
    getShape: (id: string) => records.get(id),
    getSortedChildIdsForParent: children,
    visitDescendants: visit,
    isShapeOrAncestorLocked: (id: TLShapeId): boolean => {
      const shape = records.get(id)
      return Boolean(shape && (shape.isLocked || editor.isShapeOrAncestorLocked(shape.parentId as TLShapeId)))
    },
    getShapeUtil: () => ({ getText: () => '' }),
    getIsReadonly: () => readonly,
    getInstanceState: () => ({ isFocused: true }),
    getEditingShapeId: () => null,
    menus: { hasAnyOpenMenus: () => false },
    getContainer: () => ({ ownerDocument: document }),
    getContainerWindow: () => ({ navigator: { clipboard: { writeText: async (_text: string) => {} } } }),
    getSelectedShapeIds: () => selected,
    select: (...ids: TLShapeId[]) => { selected = ids },
    resolveAssetsInContent: async (content: TLContent) => content,
    getContentFromCurrentPage: (ids: TLShapeId[]) => {
      const copied = new Set(ids)
      ids.forEach(id => visit(id, child => copied.add(child)))
      return { shapes: [...copied].map(id => records.get(id)), rootShapeIds: ids, bindings: [], assets: [] } as unknown as TLContent
    },
    isIn: (tool: string) => tool === 'eraser' && eraser,
    markHistoryStoppingPoint: () => {},
    run: (fn: () => void) => fn(),
    reparentShapes: (ids: TLShapeId[], parent: string) => {
      for (const id of ids) {
        const shape = records.get(id)!
        const oldParent = records.get(shape.parentId)
        records.set(id, { ...shape, parentId: parent, x: shape.x + (oldParent?.x ?? 0), y: shape.y + (oldParent?.y ?? 0) } as TLShape)
      }
    },
    // Model the upstream cascade that caused the data loss, rather than a flat removal.
    deleteShapes: (ids: TLShapeId[]) => {
      const removed = new Set(ids)
      ids.forEach(id => visit(id, child => removed.add(child)))
      removed.forEach(id => records.delete(id))
      return editor
    },
  }
  let pending: CanvasDeletionPlan | null = null
  const controller = installCanvasDeletion(editor as unknown as Editor, next => { pending = next })
  return { editor, records, pane, agent, group, groupedAgent, lockedAgent, outside, controller, pending: () => pending,
    setReadonly: (value: boolean) => { readonly = value }, setEraser: () => { eraser = true }, document }
}

describe('canvas deletion safety', () => {
  it('keeps agents, nested groups, locked children and other boxes when only a pane is deleted', async () => {
    const f = fixture()
    f.controller.request([f.pane])
    assert.deepEqual(f.pending()?.items.map(item => item.label), ['Context Pane: Research'])
    assert.equal(f.pending()?.preservedCount, 4)
    assert.equal(f.records.size, 6, 'request must not mutate the canvas')
    await f.controller.confirm()
    assert.equal(f.records.has(f.pane), false)
    for (const id of [f.agent, f.group, f.lockedAgent]) {
      assert.equal(f.records.get(id)?.parentId, 'page:main')
      assert.equal(f.records.get(id)?.x, 40)
      assert.equal(f.records.get(id)?.y, 60)
    }
    assert.equal(f.records.get(f.groupedAgent)?.parentId, f.group)
    assert.ok(f.records.has(f.outside))
  })

  it('cancels without removing or reparenting anything', async () => {
    const f = fixture(), before = structuredClone([...f.records])
    f.controller.request([f.pane, f.agent])
    f.controller.cancel()
    await f.controller.confirm()
    assert.deepEqual([...f.records], before)
  })

  it('deletes an explicitly selected agent with its pane while preserving its siblings', async () => {
    const f = fixture()
    f.controller.request([f.pane, f.agent, f.pane])
    assert.equal(f.pending()?.items.length, 2)
    await f.controller.confirm()
    assert.equal(f.records.has(f.agent), false)
    assert.ok(f.records.has(f.groupedAgent))
    assert.ok(f.records.has(f.lockedAgent))
  })

  it('lists every group member that will be removed', async () => {
    const f = fixture()
    f.controller.request([f.group])
    assert.deepEqual(f.pending()?.items.map(item => item.id), [f.group, f.groupedAgent])
    await f.controller.confirm()
    assert.equal(f.records.has(f.groupedAgent), false)
    assert.ok(f.records.has(f.agent))
    assert.ok(f.records.has(f.pane))
  })

  it('ignores locked, missing and readonly deletion requests', () => {
    const f = fixture()
    assert.equal(planCanvasDeletion(f.editor as unknown as Editor, [f.lockedAgent, id('missing')]).items.length, 0)
    f.setReadonly(true)
    f.controller.request([f.pane])
    assert.equal(f.pending(), null)
  })

  it('blocks a pending deletion when editing is locked before confirmation', async () => {
    const f = fixture(), before = structuredClone([...f.records])
    f.controller.request([f.pane, f.agent])
    f.setReadonly(true)
    await f.controller.confirm()
    assert.deepEqual([...f.records], before)
    f.setReadonly(false)
    await f.controller.confirm()
    assert.equal(f.records.has(f.pane), false)
    assert.equal(f.records.has(f.agent), false)
  })

  it('requires review again if a group gains an unreviewed child', async () => {
    const f = fixture()
    f.controller.request([f.group])
    const extra = { ...f.records.get(f.groupedAgent)!, id: id('new-child') }
    f.records.set(extra.id, extra)
    await f.controller.confirm()
    assert.ok(f.records.has(f.group))
    assert.equal(f.pending()?.items.length, 3)
    await f.controller.confirm()
    assert.equal(f.records.has(extra.id), false)
  })

  it('guards eraser calls and accepts only the first pending gesture', async () => {
    const f = fixture()
    f.setEraser()
    f.editor.deleteShapes([f.pane])
    f.editor.deleteShapes([f.outside])
    assert.deepEqual(f.pending()?.requestedIds, [f.pane])
    assert.ok(f.records.has(f.pane))
    await f.controller.confirm()
    assert.ok(f.records.has(f.outside))
    assert.ok(f.records.has(f.agent))
  })

  it('leaves internal shape cleanup synchronous and restores the original method on disposal', () => {
    const f = fixture()
    f.editor.deleteShapes([f.outside])
    assert.equal(f.records.has(f.outside), false)
    assert.equal(f.pending(), null)
    f.controller.dispose()
    f.setEraser()
    f.editor.deleteShapes([f.agent])
    assert.equal(f.records.has(f.agent), false)
  })

  it('keeps canvas items when writing a cut selection to the clipboard fails', async () => {
    const f = fixture()
    f.editor.getContainerWindow = () => ({ navigator: { clipboard: { writeText: async () => { throw new Error('clipboard denied') } } } })
    f.controller.request([f.pane], true)
    await f.controller.confirm()
    assert.ok(f.records.has(f.pane))
    assert.ok(f.records.has(f.agent))
    assert.ok(f.pending(), 'the selection remains available to retry or cancel')
  })

  it('cuts only the approved pane into the clipboard, preserving its contents on the canvas', async () => {
    const f = fixture()
    let copied: TLContent | undefined
    f.editor.options.onBeforeCopyToClipboard = ({ content }) => {
      copied = canvasClipboardContent(f.editor as unknown as Editor, content)
      return copied
    }
    f.controller.request([f.pane], true)
    await f.controller.confirm()
    assert.deepEqual(copied?.shapes.map(shape => shape.id), [f.pane])
    assert.ok(f.records.has(f.agent))
    assert.ok(f.records.has(f.groupedAgent))
    assert.equal(f.records.has(f.pane), false)
  })
})
