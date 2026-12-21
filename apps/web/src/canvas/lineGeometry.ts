import { Box, Transform, type Point, type TLShape } from './engine/model.ts'
import type { Editor } from './engine/editor.ts'
import { drawingPaths } from './legacyDrawing.ts'

interface Segment { start:Point; end:Point; c1?:Point; c2?:Point }
export interface LineHandle { point:Point; index:number; insert:boolean }
const middle=(a:Point,b:Point):Point=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2})

function segmentsFor(points:Point[],curved:boolean):Segment[] {
  if(curved&&points.length===3){
    const [a,m,b]=points as [Point,Point,Point]
    const control={x:2*m.x-(a.x+b.x)/2,y:2*m.y-(a.y+b.y)/2}
    return [{start:a,end:b,c1:{x:a.x+(control.x-a.x)*2/3,y:a.y+(control.y-a.y)*2/3},c2:{x:b.x+(control.x-b.x)*2/3,y:b.y+(control.y-b.y)*2/3}}]
  }
  return points.slice(1).map((end,index)=>{
    const start=points[index]!
    if(!curved)return {start,end}
    const previous=points[index-1]??start,next=points[index+2]??end
    return {start,end,c1:{x:start.x+(end.x-previous.x)/6,y:start.y+(end.y-previous.y)/6},c2:{x:end.x-(next.x-start.x)/6,y:end.y-(next.y-start.y)/6}}
  })
}
function onSegment(segment:Segment,t:number):Point {
  const {start:a,end:b,c1,c2}=segment
  if(!c1||!c2)return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t}
  const u=1-t
  return {x:u**3*a.x+3*u*u*t*c1.x+3*u*t*t*c2.x+t**3*b.x,y:u**3*a.y+3*u*u*t*c1.y+3*u*t*t*c2.y+t**3*b.y}
}
function segmentBounds(segment:Segment):Point[] {
  const {start,end,c1,c2}=segment
  const points=[start,end]
  if(!c1||!c2)return points
  for(const axis of ['x','y'] as const){
    const a=-start[axis]+3*c1[axis]-3*c2[axis]+end[axis]
    const b=2*(start[axis]-2*c1[axis]+c2[axis])
    const c=c1[axis]-start[axis]
    const discriminant=b*b-4*a*c
    const roots=Math.abs(a)<1e-10?(Math.abs(b)<1e-10?[]:[-c/b]):discriminant<0?[]:[(-b+Math.sqrt(discriminant))/(2*a),(-b-Math.sqrt(discriminant))/(2*a)]
    for(const t of roots)if(t>0&&t<1)points.push(onSegment(segment,t))
  }
  return points
}

export function lineGeometry(shape:Pick<TLShape,'type'|'props'>) {
  const raw=drawingPaths(shape)[0]??[]
  const width=Math.max(1,Number(shape.props['w'])||240),height=Math.max(1,Number(shape.props['h'])||200)
  const scaleX=width/(Number(shape.props['drawWidth'])||width),scaleY=height/(Number(shape.props['drawHeight'])||height)
  const points=raw.map(point=>({x:point.x*scaleX,y:point.y*scaleY}))
  const curved=shape.props['spline']==='cubic'
  const segments=segmentsFor(points,curved)
  const bounds=Box.fromPoints(points.length?[...points,...segments.flatMap(segmentBounds)]:[{x:0,y:0}])
  const first=points[0]
  const path=first?`M ${first.x} ${first.y}`+segments.map(segment=>segment.c1&&segment.c2?` C ${segment.c1.x} ${segment.c1.y} ${segment.c2.x} ${segment.c2.y} ${segment.end.x} ${segment.end.y}`:` L ${segment.end.x} ${segment.end.y}`).join(''):''
  const handles:LineHandle[]=points.map((point,index)=>({point,index,insert:false}))
  if(points.length===2)handles.splice(1,0,{point:middle(points[0]!,points[1]!),index:1,insert:true})
  else if(points.length>3||points.length===3&&!curved){
    for(let index=0;index<segments.length;index++)handles.push({point:onSegment(segments[index]!,.5),index:index+1,insert:true})
  }
  return {points,path,bounds,handles,curved}
}

/** Rebase edited points while preserving every other point's page position. */
export function moveLineHandle(editor:Editor,initial:TLShape,handle:LineHandle,pagePoint:Point) {
  const current=editor.getShape(initial.id)
  if(!current||current.parentId!==initial.parentId||editor.getIsReadonly()||editor.isShapeOrAncestorLocked(current))return
  const geometry=lineGeometry(initial)
  const point=editor.getShapePageTransform(initial).invert().applyToPoint(pagePoint)
  const points=geometry.points.map(point=>({...point}))
  if(handle.insert)points.splice(handle.index,0,point)
  else points[handle.index]=point
  const spline=handle.insert?'cubic':initial.props['spline']??'line'
  const bounds=Box.fromPoints([...points,...segmentsFor(points,spline==='cubic').flatMap(segmentBounds)])
  const offset=new Transform(0,0,initial.rotation).applyToPoint({x:bounds.x,y:bounds.y})
  const width=Math.max(1,bounds.w),height=Math.max(1,bounds.h)
  editor.updateShape({id:initial.id,type:'line',x:initial.x+offset.x,y:initial.y+offset.y,props:{points:points.map(point=>({x:point.x-bounds.x,y:point.y-bounds.y})),spline,w:width,h:height,drawWidth:width,drawHeight:height}})
}
