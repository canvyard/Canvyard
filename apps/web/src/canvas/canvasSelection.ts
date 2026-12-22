import type { Editor, Viewport } from './engine/editor.ts'
import { Box, type Point, type TLArrowShape } from './engine/model.ts'
import { arrowGeometry } from './engine/geometry.ts'

/** Test the displayed curve, including portions outside its endpoint rectangle. */
export function arrowIntersectsBox(editor: Editor, arrow: TLArrowShape, box: Box) {
  const {start,control,end}=arrowGeometry(editor,arrow)
  if(box.containsPoint(start)||box.containsPoint(end))return true
  const coordinate=(axis:keyof Point,t:number)=>(1-t)**2*start[axis]+2*(1-t)*t*control[axis]+t*t*end[axis]
  const crosses=(axis:keyof Point,value:number,min:number,max:number)=>{
    const a=start[axis]-2*control[axis]+end[axis],b=2*(control[axis]-start[axis]),c=start[axis]-value
    const roots:number[]=[]
    if(Math.abs(a)<1e-8){
      if(Math.abs(b)>1e-8)roots.push(-c/b)
    }else{
      const discriminant=b*b-4*a*c
      if(discriminant>=0){const d=Math.sqrt(discriminant);roots.push((-b-d)/(2*a),(-b+d)/(2*a))}
    }
    return roots.some(t=>{
      if(t<0||t>1)return false
      const other=coordinate(axis==='x'?'y':'x',t)
      return other>=min-1e-8&&other<=max+1e-8
    })
  }
  return crosses('x',box.minX,box.minY,box.maxY)||crosses('x',box.maxX,box.minY,box.maxY)
    ||crosses('y',box.minY,box.minX,box.maxX)||crosses('y',box.maxY,box.minX,box.maxX)
}

export function marqueeArrowIds(editor: Editor, rect: {x:number;y:number;width:number;height:number}, viewport: Viewport) {
  const box=new Box((rect.x-viewport.x)/viewport.zoom,(rect.y-viewport.y)/viewport.zoom,rect.width/viewport.zoom,rect.height/viewport.zoom)
  return editor.getCurrentPageShapes().filter((shape):shape is TLArrowShape=>shape.type==='arrow')
    .filter(arrow=>arrowIntersectsBox(editor,arrow,box)).map(arrow=>arrow.id)
}
