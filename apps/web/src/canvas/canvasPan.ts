import type { Editor, Viewport } from './engine/editor.ts'

interface Pointer { pointerId:number; clientX:number; clientY:number }

/** Some macOS wheel drivers leave Shift-scroll on deltaY; others map it to deltaX. */
export function shiftWheelDelta(event: {shiftKey:boolean;ctrlKey:boolean;deltaX:number;deltaY:number;deltaMode:number}, pageWidth: number) {
  if(!event.shiftKey||event.ctrlKey||event.deltaX!==0||event.deltaY===0)return null
  return event.deltaY*(event.deltaMode===1?20:event.deltaMode===2?pageWidth:1)
}

/** macOS may report Control-click as either a primary or secondary press. */
export class CanvasPanGesture {
  private origin: (Pointer & {viewport:Viewport}) | null = null
  private editor: Editor
  constructor(editor: Editor) { this.editor=editor }
  get pointerId() { return this.origin?.pointerId }
  begin(event: Pointer & {ctrlKey:boolean;button:number}) {
    if(!event.ctrlKey||![0,2].includes(event.button))return false
    this.origin={pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY,viewport:{...this.editor.getViewport()}}
    this.editor.setInputState({isPanning:true})
    return true
  }
  move(event: Pointer) {
    if(!this.origin||event.pointerId!==this.origin.pointerId)return false
    this.editor.panTo({x:this.origin.viewport.x+event.clientX-this.origin.clientX,y:this.origin.viewport.y+event.clientY-this.origin.clientY})
    return true
  }
  end(pointerId: number) {
    if(this.origin?.pointerId!==pointerId)return false
    this.cancel()
    return true
  }
  cancel() { this.origin=null;this.editor.setInputState({isPanning:false}) }
}
