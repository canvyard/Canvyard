import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import { CanvasMoveGesture, normalizeStroke, snapCanvasMove } from '../src/canvas/canvasGestures.ts'
import { arrowGeometry } from '../src/canvas/engine/geometry.ts'
import type { TLArrowShape } from '../src/canvas/engine/model.ts'
import { shiftWheelDelta } from '../src/canvas/canvasPan.ts'

test('drawing tools return to selection by default, with continuous drawing available explicitly', () => {
  const editor = new Editor()
  assert.equal(editor.getIsToolLocked(),false)
  editor.setToolLocked(true)
  editor.setCurrentTool('arrow')
  assert.equal(editor.getIsToolLocked(),true)
})

test('Shift wheel supports pixels, lines and pages without remapping native horizontal or Ctrl zoom events',()=>{
  const wheel={shiftKey:true,ctrlKey:false,deltaX:0,deltaY:3,deltaMode:0}
  assert.equal(shiftWheelDelta(wheel,1000),3)
  assert.equal(shiftWheelDelta({...wheel,deltaMode:1},1000),60)
  assert.equal(shiftWheelDelta({...wheel,deltaY:-1,deltaMode:2},1000),-1000)
  assert.equal(shiftWheelDelta({...wheel,deltaX:3,deltaY:0},1000),null)
  assert.equal(shiftWheelDelta({...wheel,ctrlKey:true},1000),null)
  assert.equal(shiftWheelDelta({...wheel,shiftKey:false},1000),null)
})

test('panning updates the renderer and saved viewport without changing shapes or zoom', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:card',type:'note',x:200,y:300})
  editor.setViewport({x:10,y:-20,zoom:2})
  const rendered: unknown[] = []
  editor.setViewportHandler(viewport => { rendered.push(viewport) })
  editor.updateInstanceState({isReadonly:true})
  editor.panTo({x:160,y:-80})
  assert.deepEqual(rendered,[{x:160,y:-80,zoom:2}])
  assert.deepEqual(editor.getViewport(),{x:160,y:-80,zoom:2})
  assert.equal(editor.getShape('shape:card')!.x,200)
  assert.equal(editor.getShape('shape:card')!.y,300)
  // Renderer observations update the model without requesting another render.
  editor.setViewport({x:161,y:-80,zoom:2})
  assert.equal(rendered.length,1)
})

test('alignment snaps edges and centers with a screen-space tolerance', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:move',type:'note',x:0,y:0,props:{w:100,h:100}})
  editor.createShape({id:'shape:peer',type:'note',x:300,y:200,props:{w:100,h:100}})
  const snapped = snapCanvasMove(editor,'shape:move',{x:197,y:204},['shape:move'],1)
  assert.equal(snapped.dx,3)
  assert.equal(snapped.dy,-4)
  assert.deepEqual(snapped.guides.map(guide=>[guide.axis,guide.value]),[['x',300],['y',200]])
  assert.equal(snapCanvasMove(editor,'shape:move',{x:197,y:204},['shape:move'],4).guides.length,0)
  assert.equal(snapCanvasMove(editor,'shape:move',{x:190,y:204},['shape:move'],.5).dx,10)
})

test('multi-selection snaps its union and excludes its own members and containers', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:pane',type:'frame',props:{w:600,h:500}})
  editor.createShape({id:'shape:a',type:'note',parentId:'shape:pane',x:20,y:80,props:{w:100,h:100}})
  editor.createShape({id:'shape:b',type:'note',parentId:'shape:pane',x:170,y:80,props:{w:100,h:100}})
  assert.equal(snapCanvasMove(editor,'shape:a',{x:22,y:82},['shape:a','shape:b'],1).guides.length,0)
  editor.createShape({id:'shape:peer',type:'note',x:500,y:300,props:{w:100,h:100}})
  assert.equal(snapCanvasMove(editor,'shape:a',{x:247,y:80},['shape:a','shape:b'],1).dx,3)
})

test('strokes retain their page origin with normalized local points for persistence', () => {
  assert.deepEqual(normalizeStroke([{x:-20,y:40},{x:30,y:-10},{x:70,y:20}]),{x:-20,y:-10,w:90,h:50,points:[{x:0,y:50},{x:50,y:0},{x:90,y:30}]})
})


test('new straight and curved arrows move immediately as one undoable gesture at any zoom', () => {
  for (const zoom of [.5, 1, 2]) for (const bend of [0, 60]) {
    const editor = new Editor()
    editor.setViewport({x:30,y:-20,zoom})
    editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',x:10,y:20,props:{end:{x:-200,y:130},bend}})
    editor.select('shape:arrow')
    const initial = editor.getShape<TLArrowShape>('shape:arrow')!
    const before = arrowGeometry(editor, initial)
    const move = new CanvasMoveGesture(editor)
    assert.equal(move.begin(initial.id,{pointerId:1,clientX:100,clientY:100}),true)
    move.move({pointerId:2,clientX:200,clientY:200})
    assert.deepEqual(editor.getShape(initial.id),initial)
    move.move({pointerId:1,clientX:120,clientY:130})
    move.move({pointerId:1,clientX:160,clientY:180})
    assert.equal(editor.inputs.isDragging,true)
    assert.equal(move.end(1),true)
    assert.equal(editor.inputs.isDragging,false)
    const moved = editor.getShape<TLArrowShape>(initial.id)!
    const after = arrowGeometry(editor,moved)
    for (const key of ['start','end','middle'] as const) {
      assert.ok(Math.abs(after[key].x-before[key].x-60/zoom)<1e-8)
      assert.ok(Math.abs(after[key].y-before[key].y-80/zoom)<1e-8)
    }
    assert.deepEqual(moved.props,initial.props)
    editor.undo();assert.deepEqual(editor.getShape(initial.id),initial)
    editor.redo();assert.deepEqual(editor.getShape(initial.id),moved)
  }
})

test('clicks do not detach bound arrows, while a body drag preserves their displayed curve and restores bindings on undo', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:target',type:'note',x:200,y:100,props:{w:100,h:100}})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',x:30,y:50,props:{end:{x:220,y:100},bend:-40}})
  editor.createBindings([{id:'binding:end',type:'arrow',fromId:'shape:arrow',toId:'shape:target',props:{terminal:'end'}}])
  const initial = editor.getShape<TLArrowShape>('shape:arrow')!
  const before = arrowGeometry(editor,initial), bindings = editor.getBindingsFromShape(initial,'arrow')
  const move = new CanvasMoveGesture(editor)
  move.begin(initial.id,{pointerId:1,clientX:50,clientY:50})
  move.move({pointerId:1,clientX:51,clientY:51})
  assert.equal(move.end(1),false)
  assert.deepEqual(editor.getBindingsFromShape(initial,'arrow'),bindings)
  assert.deepEqual(editor.getShape(initial.id),initial)
  move.begin(initial.id,{pointerId:1,clientX:50,clientY:50})
  move.move({pointerId:1,clientX:80,clientY:70});move.end(1)
  const after = arrowGeometry(editor,editor.getShape<TLArrowShape>(initial.id)!)
  for (const key of ['start','end','middle'] as const) {
    assert.ok(Math.abs(after[key].x-before[key].x-30)<1e-8)
    assert.ok(Math.abs(after[key].y-before[key].y-20)<1e-8)
  }
  assert.equal(editor.getBindingsFromShape(initial,'arrow').length,0)
  editor.undo()
  assert.deepEqual(editor.getShape(initial.id),initial)
  assert.deepEqual(editor.getBindingsFromShape(initial,'arrow'),bindings)
})

test('dragging a mixed selection retains bindings to moving targets and translates nested shapes once', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:group',type:'group',x:200,y:100,rotation:Math.PI/2})
  editor.createShape({id:'shape:target',type:'note',parentId:'shape:group',x:20,y:30})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',x:50,y:80,props:{end:{x:200,y:100}}})
  editor.createBindings([{type:'arrow',fromId:'shape:arrow',toId:'shape:target',props:{terminal:'end'}}])
  editor.select('shape:arrow','shape:group','shape:target')
  const before = arrowGeometry(editor,editor.getShape<TLArrowShape>('shape:arrow')!)
  const child = editor.getShape('shape:target')!
  const move = new CanvasMoveGesture(editor)
  move.begin('shape:arrow',{pointerId:1,clientX:100,clientY:100})
  move.move({pointerId:1,clientX:140,clientY:120});move.end(1)
  const after = arrowGeometry(editor,editor.getShape<TLArrowShape>('shape:arrow')!)
  assert.equal(editor.getBindingsFromShape('shape:arrow','arrow').length,1)
  assert.deepEqual(editor.getShape(child.id),child)
  for (const key of ['start','end'] as const) {
    assert.ok(Math.abs(after[key].x-before[key].x-40)<1e-8)
    assert.ok(Math.abs(after[key].y-before[key].y-20)<1e-8)
  }
})

test('body drags respect rotated parents, locks and read-only canvases', () => {
  const editor = new Editor()
  editor.createShape({id:'shape:group',type:'group',x:200,y:100,rotation:Math.PI/2})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',parentId:'shape:group',x:20,y:30})
  const initial = editor.getShape<TLArrowShape>('shape:arrow')!
  const before = arrowGeometry(editor,initial)
  const move = new CanvasMoveGesture(editor)
  move.begin(initial.id,{pointerId:1,clientX:100,clientY:100})
  move.move({pointerId:1,clientX:140,clientY:120});move.end(1)
  const after = arrowGeometry(editor,editor.getShape<TLArrowShape>(initial.id)!)
  assert.ok(Math.abs(after.start.x-before.start.x-40)<1e-8)
  assert.ok(Math.abs(after.start.y-before.start.y-20)<1e-8)
  editor.updateShape({id:'shape:group',type:'group',isLocked:true})
  assert.equal(move.begin(initial.id,{pointerId:1,clientX:0,clientY:0}),false)
  editor.updateShape({id:'shape:group',type:'group',isLocked:false})
  editor.updateInstanceState({isReadonly:true})
  assert.equal(move.begin(initial.id,{pointerId:1,clientX:0,clientY:0}),false)
})
