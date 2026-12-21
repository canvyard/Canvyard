import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Editor } from '../src/canvas/engine/editor.ts'
import { lineGeometry, moveLineHandle } from '../src/canvas/lineGeometry.ts'
import type { Point, TLShape } from '../src/canvas/engine/model.ts'

function near(actual:Point,expected:Point){assert.ok(Math.hypot(actual.x-expected.x,actual.y-expected.y)<1e-7,`${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)}
function pagePoints(editor:Editor,shape:TLShape){return lineGeometry(shape).points.map(point=>editor.getShapePageTransform(shape).applyToPoint(point))}
const makeLine=(editor:Editor)=>{editor.createShape({id:'shape:line',type:'line',x:20,y:30,props:{w:100,h:80,drawWidth:100,drawHeight:80,points:[{x:0,y:80},{x:100,y:0}],color:'green'}});return editor.getShape('shape:line')!}

test('straight lines expose both endpoints and an insertable midpoint on the stroke',()=>{
  const editor=new Editor(),line=makeLine(editor)
  const geometry=lineGeometry(line)
  assert.equal(geometry.path,'M 0 80 L 100 0')
  assert.deepEqual(geometry.handles,[{point:{x:0,y:80},index:0,insert:false},{point:{x:50,y:40},index:1,insert:true},{point:{x:100,y:0},index:1,insert:false}])
})

test('bending preserves endpoints through parent rotation and groups all pointer moves into one undo',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:group',type:'group',x:200,y:80,rotation:Math.PI/4})
  const original=makeLine(editor)
  editor.updateShape({id:original.id,type:'line',parentId:'shape:group',rotation:-.2})
  const initial=editor.getShape(original.id)!,before=pagePoints(editor,initial)
  const handle=lineGeometry(initial).handles[1]!
  const target=editor.getShapePageTransform(initial).applyToPoint({x:100,y:100})
  editor.beginHistoryGroup('bend line')
  moveLineHandle(editor,initial,handle,{x:target.x+30,y:target.y+20})
  moveLineHandle(editor,initial,handle,target)
  editor.endHistoryGroup()
  const bent=editor.getShape(initial.id)!,after=pagePoints(editor,bent)
  assert.equal(after.length,3);near(after[0]!,before[0]!);near(after[2]!,before[1]!);near(after[1]!,target)
  assert.ok(lineGeometry(bent).path.includes(' C '))
  const reloaded=new Editor({records:editor.store.allRecords()})
  pagePoints(reloaded,reloaded.getShape(initial.id)!).forEach((point,index)=>near(point,after[index]!))
  editor.undo();assert.deepEqual(editor.getShape(initial.id),initial)
  editor.redo();assert.deepEqual(editor.getShape(initial.id),bent)
})

test('the curve passes exactly through the dragged midpoint and its bounds include overshoot',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:curve',type:'line',props:{w:200,h:100,spline:'cubic',points:[{x:0,y:0},{x:180,y:80},{x:100,y:0}]}})
  const shape=editor.getShape('shape:curve')!,geometry=lineGeometry(shape)
  const [ax,ay,cx,cy,dx,dy,bx,by]=geometry.path.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)!.map(Number) as [number,number,number,number,number,number,number,number]
  near({x:(ax+3*cx+3*dx+bx)/8,y:(ay+3*cy+3*dy+by)/8},geometry.points[1]!)
  assert.ok(geometry.bounds.maxX>180)
  for(let i=0;i<=100;i++){
    const t=i/100,u=1-t
    const point={x:u**3*ax+3*u*u*t*cx+3*u*t*t*dx+t**3*bx,y:u**3*ay+3*u*u*t*cy+3*u*t*t*dy+t**3*by}
    assert.ok(point.x>=geometry.bounds.minX-1e-7&&point.x<=geometry.bounds.maxX+1e-7)
    assert.ok(point.y>=geometry.bounds.minY-1e-7&&point.y<=geometry.bounds.maxY+1e-7)
  }
  assert.deepEqual(editor.getShapeGeometry(shape).bounds,geometry.bounds)
})

test('editing resized legacy points keeps the other endpoint fixed and retains saved metadata',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:legacy',type:'line',x:10,y:20,meta:{example:'legacy'},props:{w:200,h:100,drawWidth:100,drawHeight:50,handles:{a:{index:'a1',x:0,y:50},b:{index:'a2',x:100,y:0}}}})
  const initial=editor.getShape('shape:legacy')!,before=pagePoints(editor,initial)
  near(before[0]!,{x:10,y:120});near(before[1]!,{x:210,y:20})
  moveLineHandle(editor,initial,lineGeometry(initial).handles[0]!,{x:-40,y:180})
  const edited=editor.getShape(initial.id)!,after=pagePoints(editor,edited)
  near(after[0]!,{x:-40,y:180});near(after[1]!,before[1]!)
  assert.deepEqual(edited.meta,initial.meta)
})

test('multi-point saved lines retain all intermediate vertices when moving an endpoint',()=>{
  const editor=new Editor()
  editor.createShape({id:'shape:multi',type:'line',props:{w:200,h:100,points:[{x:0,y:0},{x:50,y:100},{x:100,y:50},{x:200,y:0}]}})
  const initial=editor.getShape('shape:multi')!,before=pagePoints(editor,initial)
  moveLineHandle(editor,initial,lineGeometry(initial).handles[0]!,{x:-50,y:-50})
  const after=pagePoints(editor,editor.getShape(initial.id)!)
  assert.equal(after.length,4);after.slice(1).forEach((point,index)=>near(point,before[index+1]!))
})

test('line edits respect readonly and ancestor locks',()=>{
  const editor=new Editor(),initial=makeLine(editor),handle=lineGeometry(initial).handles[1]!
  editor.updateInstanceState({isReadonly:true})
  moveLineHandle(editor,initial,handle,{x:300,y:300});assert.deepEqual(editor.getShape(initial.id),initial)
  editor.updateInstanceState({isReadonly:false})
  editor.createShape({id:'shape:locked',type:'group',isLocked:true})
  editor.reparentShapes([initial.id],'shape:locked')
  const locked=editor.getShape(initial.id)!
  moveLineHandle(editor,locked,lineGeometry(locked).handles[1]!,{x:300,y:300})
  assert.deepEqual(editor.getShape(initial.id),locked)
})
