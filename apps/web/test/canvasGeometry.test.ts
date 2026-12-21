import assert from 'node:assert/strict'
import { test } from 'node:test'
import { panesOverlap, PANE_GAP } from '@canvyard/shared'
import { Editor } from '../src/canvas/engine/editor.ts'
import { arrowGeometry, moveArrowMidpoint, constrainContextPane, finishNodeDrop } from '../src/canvas/engine/geometry.ts'
import type { Point, TLArrowShape } from '../src/canvas/engine/model.ts'

function near(actual: Point, expected: Point) {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-8, `x: ${actual.x} instead of ${expected.x}`)
  assert.ok(Math.abs(actual.y - expected.y) < 1e-8, `y: ${actual.y} instead of ${expected.y}`)
}

test('dragging an arrow midpoint bends in either direction and can restore a straight arrow',()=>{
  const editor=new Editor()
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',x:20,y:30,props:{end:{x:200,y:0},color:'blue'}})
  const original=editor.getShape<TLArrowShape>('shape:arrow')!
  moveArrowMidpoint(editor,original.id,{x:120,y:110})
  let shape=editor.getShape<TLArrowShape>(original.id)!,geometry=arrowGeometry(editor,shape)
  assert.equal(shape.props.bend,80);near(geometry.middle,{x:120,y:110})
  near(geometry.start,{x:20,y:30});near(geometry.end,{x:220,y:30})
  assert.deepEqual({...shape.props,bend:0},original.props)
  moveArrowMidpoint(editor,original.id,{x:120,y:-20})
  assert.equal(editor.getShape<TLArrowShape>(original.id)!.props.bend,-50)
  moveArrowMidpoint(editor,original.id,{x:120,y:30})
  shape=editor.getShape<TLArrowShape>(original.id)!;geometry=arrowGeometry(editor,shape)
  assert.equal(shape.props.bend,0);assert.equal(geometry.path,'M 20 30 L 220 30')
})

test('arrow midpoint edits use displayed page geometry through nested rotations',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:group',type:'group',x:200,y:80,rotation:Math.PI/3})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',parentId:'shape:group',x:30,y:20,rotation:-.5,props:{start:{x:20,y:10},end:{x:200,y:40}}})
  const initial=editor.getShape<TLArrowShape>('shape:arrow')!,before=arrowGeometry(editor,initial)
  const dx=before.end.x-before.start.x,dy=before.end.y-before.start.y,length=Math.hypot(dx,dy)
  const point={x:(before.start.x+before.end.x)/2-dy/length*90,y:(before.start.y+before.end.y)/2+dx/length*90}
  moveArrowMidpoint(editor,initial.id,point)
  const changed=editor.getShape<TLArrowShape>(initial.id)!,after=arrowGeometry(editor,changed)
  near(after.middle,point);near(after.start,before.start);near(after.end,before.end)
  assert.ok(Math.abs(changed.props.bend-90)<1e-8)
  assert.equal(changed.parentId,initial.parentId);assert.equal(changed.rotation,initial.rotation)
})

test('bending bound arrows retains bindings and routing, persists, and undoes as one gesture',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:source',type:'agent-box',props:{w:200,h:100}})
  editor.createShape({id:'shape:target',type:'agent-box',x:400,props:{w:200,h:100}})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',props:{arrowheadStart:'triangle',arrowheadEnd:'arrow',start:{x:100,y:50},end:{x:500,y:50}}})
  editor.createBindings([
    {type:'arrow',fromId:'shape:arrow',toId:'shape:source',props:{terminal:'start'}},
    {type:'arrow',fromId:'shape:arrow',toId:'shape:target',props:{terminal:'end'}},
  ])
  const initial=editor.getShape<TLArrowShape>('shape:arrow')!,bindings=editor.getBindingsFromShape(initial,'arrow')
  const before=arrowGeometry(editor,initial)
  editor.beginHistoryGroup('bend arrow')
  moveArrowMidpoint(editor,initial.id,{x:300,y:80})
  moveArrowMidpoint(editor,initial.id,{x:300,y:180})
  editor.endHistoryGroup()
  const bent=editor.getShape<TLArrowShape>(initial.id)!,after=arrowGeometry(editor,bent)
  near(after.start,before.start);near(after.end,before.end);near(after.middle,{x:300,y:180})
  assert.deepEqual(editor.getBindingsFromShape(bent,'arrow'),bindings)
  assert.equal(bent.props.arrowheadStart,'triangle');assert.equal(bent.props.arrowheadEnd,'arrow')
  const reload=new Editor({records:editor.store.allRecords()})
  assert.equal(arrowGeometry(reload,reload.getShape<TLArrowShape>(initial.id)!).path,after.path)
  editor.undo();assert.deepEqual(editor.getShape(initial.id),initial)
  editor.redo();assert.deepEqual(editor.getShape(initial.id),bent)
  editor.updateShape({id:'shape:target',type:'agent-box',x:500,y:30})
  const moved=arrowGeometry(editor,editor.getShape<TLArrowShape>(initial.id)!)
  assert.equal(moved.end.x,500);assert.deepEqual(editor.getBindingsFromShape(initial.id,'arrow'),bindings)
  assert.equal(editor.getShape<TLArrowShape>(initial.id)!.props.bend,bent.props.bend)
})

test('midpoint editing respects readonly, ancestor locks and degenerate arrows',()=>{
  const editor=new Editor()
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow'})
  const initial=editor.getShape<TLArrowShape>('shape:arrow')!
  editor.updateInstanceState({isReadonly:true});moveArrowMidpoint(editor,initial.id,{x:50,y:80})
  assert.deepEqual(editor.getShape(initial.id),initial)
  editor.updateInstanceState({isReadonly:false})
  editor.createShape({id:'shape:locked',type:'group',isLocked:true})
  editor.reparentShapes([initial.id],'shape:locked')
  const locked=editor.getShape(initial.id)!
  moveArrowMidpoint(editor,initial.id,{x:50,y:80});assert.deepEqual(editor.getShape(initial.id),locked)
  editor.createShape<TLArrowShape>({id:'shape:zero',type:'arrow',props:{start:{x:0,y:0},end:{x:0,y:0}}})
  moveArrowMidpoint(editor,'shape:zero',{x:50,y:80})
  assert.equal(editor.getShape<TLArrowShape>('shape:zero')!.props.bend,0)
})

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
