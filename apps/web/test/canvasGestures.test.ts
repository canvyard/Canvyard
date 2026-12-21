import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import { normalizeStroke, snapCanvasMove } from '../src/canvas/canvasGestures.ts'
import { shiftWheelDelta } from '../src/canvas/canvasPan.ts'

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
