import { useEffect, useRef } from 'react'
import { useEditor, useValue, type Point, type TLArrowShape } from './engine/index.ts'
import { arrowGeometry, moveArrowMidpoint } from './engine/geometry.ts'

export function ArrowBendHandle({arrow,point}:{arrow:TLArrowShape;point:Point}) {
  const editor=useEditor()
  const zoom=useValue('arrow midpoint zoom',()=>editor.getZoomLevel(),[editor])
  const drag=useRef<{pointer:number;offset:Point}|null>(null)
  const finish=()=>{
    if(!drag.current)return
    drag.current=null;editor.setInputState({isDragging:false});editor.endHistoryGroup()
  }
  useEffect(()=>()=>finish(),[editor])
  return <button type="button" data-canvas-point-handle aria-label="Bend arrow midpoint" title="Drag to bend arrow"
    className="canvas-arrow-midpoint nodrag nopan absolute rounded-full"
    style={{width:10/zoom,height:10/zoom,transform:`translate(-50%, -50%) translate(${point.x}px,${point.y}px)`,pointerEvents:'all'}}
    onPointerDown={event=>{
      event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId)
      const pointer=editor.screenToPage({x:event.clientX,y:event.clientY})
      drag.current={pointer:event.pointerId,offset:{x:pointer.x-point.x,y:pointer.y-point.y}}
      editor.beginHistoryGroup('bend arrow');editor.setInputState({isDragging:true})
    }}
    onPointerMove={event=>{
      event.stopPropagation();const current=drag.current
      if(current?.pointer!==event.pointerId)return
      const pointer=editor.screenToPage({x:event.clientX,y:event.clientY})
      moveArrowMidpoint(editor,arrow.id,{x:pointer.x-current.offset.x,y:pointer.y-current.offset.y})
    }}
    onPointerUp={event=>{event.stopPropagation();finish();if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)}}
    onPointerCancel={finish} onLostPointerCapture={finish} onClick={event=>event.stopPropagation()}
    onKeyDown={event=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return
      event.preventDefault();event.stopPropagation()
      const current=editor.getShape<TLArrowShape>(arrow.id)
      if(!current)return
      const {middle}=arrowGeometry(editor,current),step=(event.shiftKey?10:1)/zoom
      editor.markHistoryStoppingPoint('bend arrow')
      moveArrowMidpoint(editor,arrow.id,{x:middle.x+(event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0),y:middle.y+(event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0)})
    }}/>
}
