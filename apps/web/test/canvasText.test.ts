import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import { beginCanvasText, canvasTextSize, createCanvasText, finishCanvasText, textFor, updateCanvasText } from '../src/canvas/canvasText.ts'
import { canvasInk } from '../src/canvas/canvasStyles.ts'
import { CanvasPanGesture } from '../src/canvas/canvasPan.ts'

test('new text persists while typing and creation plus all edits undo as one operation',()=>{
  const editor=new Editor()
  editor.setStyleForNextShape({color:'blue',font:'mono',size:'l'},'text')
  const id=createCanvasText(editor,{x:40,y:80})!
  updateCanvasText(editor,id,'First line\nSecond line',{w:200,h:70})
  const reload=new Editor({records:editor.store.allRecords()})
  assert.equal(textFor(reload.getShape(id)!),'First line\nSecond line')
  assert.equal(reload.getShape(id)!.props['font'],'mono')
  assert.equal(reload.getShape(id)!.props['color'],'blue')
  updateCanvasText(editor,id,'Final text')
  finishCanvasText(editor,id)
  assert.equal(editor.getEditingShapeId(),null)
  assert.deepEqual(editor.getSelectedShapeIds(),[])
  editor.select(id)
  assert.equal(editor.getEditingShapeId(),null)
  assert.deepEqual(editor.getSelectedShapeIds(),[id])
  editor.undo();assert.equal(editor.getShape(id),undefined)
  editor.redo();assert.equal(textFor(editor.getShape(id)!),'Final text')
})

test('finishing an empty draft removes it and switching text sessions commits the first',()=>{
  const editor=new Editor()
  const empty=createCanvasText(editor,{x:0,y:0})!
  finishCanvasText(editor,empty);assert.equal(editor.getShape(empty),undefined)
  const first=createCanvasText(editor,{x:0,y:0})!
  updateCanvasText(editor,first,'Keep me')
  const second=createCanvasText(editor,{x:100,y:100})!
  assert.equal(textFor(editor.getShape(first)!),'Keep me')
  updateCanvasText(editor,second,'   ');finishCanvasText(editor,second)
  assert.equal(editor.getShape(second),undefined)
  beginCanvasText(editor,first)
  updateCanvasText(editor,first,'Changed');finishCanvasText(editor,first)
  editor.undo();assert.equal(textFor(editor.getShape(first)!),'Keep me')
})

test('text dimensions fit content and explicit wrapping retains existing widths',()=>{
  const measure=(text:string)=>text.length*10
  assert.deepEqual(canvasTextSize('abc\nx',{size:'m',autoSize:true},measure),{w:32,h:50})
  assert.deepEqual(canvasTextSize('a\n',{size:'m',autoSize:true},measure),{w:12,h:50})
  assert.deepEqual(canvasTextSize('abc def',{size:'m',autoSize:false,w:40},measure),{w:40,h:50})
  assert.equal(canvasTextSize('Old saved text',{size:'m',w:200},measure).w,200)
  assert.equal(canvasTextSize('longword',{size:'l',autoSize:false,w:40},measure).h,70)
})

test('readonly and shape locks reject text edits and drawing defaults stay out of document history',()=>{
  const editor=new Editor()
  const id=createCanvasText(editor,{x:0,y:0})!
  updateCanvasText(editor,id,'Original');finishCanvasText(editor,id)
  editor.updateShape({id,type:'text',isLocked:true})
  beginCanvasText(editor,id);updateCanvasText(editor,id,'No')
  assert.equal(textFor(editor.getShape(id)!),'Original')
  assert.equal(editor.getEditingShapeId(),null)
  const saved=editor.store.allRecords()
  editor.setStyleForNextShape({color:'red',opacity:.5},'draw')
  editor.setToolLocked(false)
  assert.deepEqual(editor.store.allRecords(),saved)
  assert.equal(editor.getStyleForNextShape('draw').color,'red')
  assert.equal(editor.getStyleForNextShape('arrow').color,'black')
  editor.updateInstanceState({isReadonly:true})
  assert.equal(createCanvasText(editor,{x:0,y:0}),undefined)
  editor.setStyleForNextShape({color:'blue'},'draw')
  assert.equal(editor.getStyleForNextShape('draw').color,'red')
  assert.equal(canvasInk('black'),'#1e293b')
  assert.equal(canvasInk('white'),'#ffffff')
})

test('Ctrl pan handles both macOS button mappings, pointer capture cancellation and readonly mode',()=>{
  for(const button of [0,2]){
    const editor=new Editor()
    editor.setViewport({x:20,y:-10,zoom:2})
    editor.updateInstanceState({isReadonly:true})
    editor.createShape({id:'shape:card',type:'note'})
    const rendered: unknown[]=[]
    editor.setViewportHandler(viewport=>{rendered.push(viewport)})
    const pan=new CanvasPanGesture(editor)
    assert.equal(pan.begin({pointerId:1,clientX:400,clientY:200,button,ctrlKey:false}),false)
    assert.equal(pan.begin({pointerId:1,clientX:400,clientY:200,button,ctrlKey:true}),true)
    assert.equal(pan.move({pointerId:2,clientX:550,clientY:250}),false)
    assert.equal(pan.move({pointerId:1,clientX:550,clientY:250}),true)
    assert.deepEqual(rendered,[{x:170,y:40,zoom:2}])
    assert.equal(pan.end(1),true)
    assert.equal(editor.inputs.isPanning,false)
    assert.equal(pan.move({pointerId:1,clientX:600,clientY:250}),false)
    pan.begin({pointerId:3,clientX:0,clientY:0,button,ctrlKey:true});pan.cancel()
    assert.equal(pan.pointerId,undefined)
    assert.equal(editor.inputs.isPanning,false)
  }
})
