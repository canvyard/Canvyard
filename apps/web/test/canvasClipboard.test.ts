import assert from 'node:assert/strict'
import { it } from 'node:test'
import { handleNativeOrMenuCopy, pasteCanvasContent } from '../src/canvas/engine/clipboard.ts'
import { Editor } from '../src/canvas/engine/editor.ts'

it('pastes a canvas selection with new shapes, internal bindings and independent agents', async () => {
  const editor = new Editor()
  const pane = 'shape:pane'
  const agent = 'shape:agent'
  const arrow = 'shape:arrow'
  editor.createShapes([
    { id: pane, type: 'frame', x: 100, y: 120, meta: { subcontextSlug: 'original-pane' } },
    { id: agent, type: 'agent-box', parentId: pane, x: 10, y: 20,
      props: { sessionId: 'live', status: 'working', lastPreview: 'progress' },
      meta: { subagentTaskId: 'task', subagentParentBoxId: 'shape:parent', nativeSubagent: true } },
    { id: arrow, type: 'arrow', parentId: pane },
  ])
  editor.createBindings([{ id: 'binding:original', type: 'arrow', fromId: arrow, toId: agent,
    props: { terminal: 'end', normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false } }])
  editor.select(pane)
  let raw = ''
  editor.getContainerWindow = () => ({ navigator: { clipboard: { writeText: async (value: string) => { raw = value } } } }) as Window

  assert.equal(await handleNativeOrMenuCopy(editor), true)
  assert.equal(pasteCanvasContent(editor, raw, { x: 300, y: 250 }), true)
  const [copy] = editor.getSelectedShapes()
  assert.ok(copy)
  assert.notEqual(copy.id, pane)
  assert.equal(copy.meta['subcontextSlug'], undefined)
  assert.deepEqual([copy.x, copy.y], [300, 250])
  const children = editor.getSortedChildIdsForParent(copy.id).map(id => editor.getShape(id)!)
  const agentCopy = children.find(child => child.type === 'agent-box')
  const arrowCopy = children.find(child => child.type === 'arrow')
  assert.ok(agentCopy && arrowCopy)
  assert.notEqual(agentCopy.id, agent)
  assert.deepEqual([agentCopy.x, agentCopy.y], [10, 20])
  assert.deepEqual([agentCopy.props['sessionId'], agentCopy.props['status'], agentCopy.props['lastPreview']], ['', 'idle', ''])
  assert.deepEqual(agentCopy.meta, {})
  const [binding] = editor.getBindingsFromShape(arrowCopy.id, 'arrow')
  assert.equal(binding?.toId, agentCopy.id)
  assert.notEqual(binding?.id, 'binding:original')
  assert.equal(editor.getShape(agent)?.props['sessionId'], 'live')
})

it('rejects malformed or cyclic clipboard data before changing the canvas', () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:note', type: 'note' })
  const content = editor.getContentFromCurrentPage(['shape:note'])!
  const note = content.shapes[0]!
  assert.equal(pasteCanvasContent(editor, 'ordinary text'), false)
  assert.equal(pasteCanvasContent(editor, JSON.stringify({
    kind: 'agentcanvas', version: 1,
    content: { ...content, shapes: [note, { ...note, id: 'shape:loop', parentId: 'shape:loop' }] },
  })), false)
  assert.equal(editor.getCurrentPageShapes().length, 1)
})

it('reports when writing the selection to the clipboard fails', async () => {
  const editor = new Editor()
  editor.createShape({ id: 'shape:note', type: 'note' })
  editor.select('shape:note')
  editor.getContainerWindow = () => ({ navigator: { clipboard: { writeText: async () => { throw new Error('denied') } } } }) as Window
  assert.equal(await handleNativeOrMenuCopy(editor), false)
})
