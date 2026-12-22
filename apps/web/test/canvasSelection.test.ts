import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import { Box, type TLArrowShape } from '../src/canvas/engine/model.ts'
import { arrowIntersectsBox, marqueeArrowIds } from '../src/canvas/canvasSelection.ts'

test('marquee selects free arrows and strokes crossing it with both endpoints outside',()=>{
  const editor=new Editor()
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',x:20,y:30,props:{end:{x:200,y:100}}})
  const arrow=editor.getShape<TLArrowShape>('shape:arrow')!
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(10,20,220,120)),true)
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(110,70,20,20)),true)
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(20,100,20,20)),false)
})

test('marquee hits a curved bulge outside endpoint bounds but not empty space inside its bounds',()=>{
  const editor=new Editor()
  editor.createShape<TLArrowShape>({id:'shape:curve',type:'arrow',props:{end:{x:200,y:0},bend:100}})
  const arrow=editor.getShape<TLArrowShape>('shape:curve')!
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(90,95,20,10)),true)
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(90,30,20,10)),false)
  assert.equal(arrowIntersectsBox(editor,arrow,new Box(90,100,20,10)),true)
})

test('straight horizontal, vertical and degenerate arrows have finite marquee intersections',()=>{
  const editor=new Editor()
  for(const [id,end] of [['horizontal',{x:200,y:0}],['vertical',{x:0,y:200}],['point',{x:0,y:0}]] as const){
    editor.createShape<TLArrowShape>({id,type:'arrow',props:{end}})
  }
  const hit=(id:string,box:Box)=>arrowIntersectsBox(editor,editor.getShape<TLArrowShape>(id)!,box)
  assert.equal(hit('horizontal',new Box(90,-5,20,10)),true)
  assert.equal(hit('vertical',new Box(-5,90,10,20)),true)
  assert.equal(hit('point',new Box(-5,-5,10,10)),true)
  assert.equal(hit('point',new Box(90,90,10,10)),false)
})

test('marquee uses displayed bindings rather than selecting every arrow of a selected component',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:source',type:'note',props:{w:100,h:100}})
  editor.createShape({id:'shape:target',type:'note',x:400,props:{w:100,h:100}})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',props:{end:{x:1,y:1}}})
  editor.createBindings([
    {type:'arrow',fromId:'shape:arrow',toId:'shape:source',props:{terminal:'start'}},
    {type:'arrow',fromId:'shape:arrow',toId:'shape:target',props:{terminal:'end'}},
  ])
  assert.deepEqual(marqueeArrowIds(editor,{x:200,y:40,width:20,height:20},{x:0,y:0,zoom:1}),['shape:arrow'])
  assert.deepEqual(marqueeArrowIds(editor,{x:20,y:20,width:20,height:20},{x:0,y:0,zoom:1}),[])
})

test('marquee follows pan, zoom and nested rotations without changing document records',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:group',type:'group',x:300,y:100,rotation:Math.PI/2})
  editor.createShape<TLArrowShape>({id:'shape:arrow',type:'arrow',parentId:'shape:group',props:{end:{x:200,y:0},bend:100}})
  const before=editor.store.allRecords()
  // The rotated midpoint is (200, 200); at zoom 2 and translation (10, -20), it is (410, 380).
  assert.deepEqual(marqueeArrowIds(editor,{x:400,y:370,width:20,height:20},{x:10,y:-20,zoom:2}),['shape:arrow'])
  assert.deepEqual(editor.store.allRecords(),before)
})
