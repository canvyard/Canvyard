import { useEffect, useRef } from 'react'
import { useEditor, useValue, type TLShape } from './engine/index.ts'
import { canvasInk, canvasStrokeWidth } from './canvasStyles.ts'
import { lineGeometry, moveLineHandle, type LineHandle } from './lineGeometry.ts'

export function CanvasLine({shape,selected}:{shape:TLShape;selected:boolean}) {
  const editor=useEditor()
  const locked=useValue('line locked',()=>editor.getIsReadonly()||editor.isShapeOrAncestorLocked(shape),[editor,shape])
  const zoom=useValue('line handle zoom',()=>editor.getZoomLevel(),[editor])
  const geometry=lineGeometry(shape)
  const drag=useRef<{pointer:number;initial:TLShape;handle:LineHandle}|null>(null)
  const finish=()=>{if(drag.current){drag.current=null;editor.setInputState({isDragging:false});editor.endHistoryGroup()}}
  useEffect(()=>()=>finish(),[editor])
  useEffect(()=>{if(!selected||locked)finish()},[selected,locked])
  const strokeWidth=canvasStrokeWidth(shape.props['size'])
  return <>
    <svg viewBox={`0 0 ${Math.max(1,Number(shape.props['w'])||240)} ${Math.max(1,Number(shape.props['h'])||200)}`} preserveAspectRatio="none" className="canvas-line-svg h-full w-full overflow-visible" aria-label="Canvas line">
      <path d={geometry.path} fill="none" stroke="transparent" strokeWidth={Math.max(strokeWidth,14/zoom)} style={{pointerEvents:'stroke'}}/>
      <path data-testid="canvas-line-path" className="canvas-line-ink" d={geometry.path} fill="none" stroke={selected?'#6366f1':canvasInk(String(shape.props['color']??'black'))} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" style={{pointerEvents:'stroke'}}/>
    </svg>
    {selected&&!locked&&geometry.handles.map(handle=>{
      const midpoint=handle.insert||geometry.points.length===3&&geometry.curved&&handle.index===1
      const label=midpoint?'Bend line midpoint':handle.index===0?'Move line start':handle.index===geometry.points.length-1?'Move line end':`Move line point ${handle.index+1}`
      const key=midpoint&&(geometry.points.length===2||geometry.points.length===3&&geometry.curved)?'midpoint':!handle.insert&&handle.index===0?'start':!handle.insert&&handle.index===geometry.points.length-1?'end':`${handle.insert?'insert':'point'}-${handle.index}`
      return <button key={key} type="button" data-canvas-point-handle aria-label={label} title={label}
        className={`canvas-line-handle nodrag nopan absolute z-10 rounded-full ${midpoint?'canvas-line-midpoint':''}`}
        style={{left:handle.point.x,top:handle.point.y,width:10/zoom,height:10/zoom,borderWidth:1/zoom,transform:'translate(-50%, -50%)'}}
        onPointerDown={event=>{
          event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId)
          drag.current={pointer:event.pointerId,initial:shape,handle}
          editor.beginHistoryGroup(midpoint?'bend line':'move line endpoint');editor.setInputState({isDragging:true})
        }}
        onPointerMove={event=>{
          event.stopPropagation();const current=drag.current
          if(current?.pointer===event.pointerId)moveLineHandle(editor,current.initial,current.handle,editor.screenToPage({x:event.clientX,y:event.clientY}))
        }}
        onPointerUp={event=>{event.stopPropagation();finish();if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)}}
        onPointerCancel={finish} onLostPointerCapture={finish} onClick={event=>event.stopPropagation()}
        onKeyDown={event=>{
          if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return
          event.preventDefault();event.stopPropagation()
          const step=(event.shiftKey?10:1)/zoom
          const point={x:handle.point.x+(event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0),y:handle.point.y+(event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0)}
          editor.markHistoryStoppingPoint(midpoint?'bend line':'move line endpoint')
          moveLineHandle(editor,shape,handle,editor.getShapePageTransform(shape).applyToPoint(point))
        }}/>
    })}
  </>
}
