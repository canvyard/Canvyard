import type { Editor } from './engine/editor.ts'
import { createShapeId, type Point, type TLShape } from './engine/model.ts'
import { canvasFontSize } from './canvasStyles.ts'

export function textFor(shape: TLShape): string {
  const read = (value: unknown): string => {
    if (!value || typeof value !== 'object') return ''
    const node=value as {text?: string; content?: unknown[]; type?: string}
    if(typeof node.text==='string')return node.text
    return (Array.isArray(node.content)?node.content:[]).map(read).join(node.type==='doc'?'\n':'')
  }
  return String(shape.props['text']??read(shape.props['richText']))
}

/** Measure the same lines displayed by the editor; manual width enables wrapping. */
export function canvasTextSize(text: string, props: Record<string,unknown>, measure: (line:string)=>number) {
  const fontSize=canvasFontSize(props['size'])
  const lineHeight=fontSize*1.25
  if(props['autoSize']===true){
    const lines=text.split('\n')
    return {w:Math.max(2,Math.ceil(lines.reduce((width,line)=>Math.max(width,measure(line)),0))+2),h:Math.ceil(lines.length*lineHeight)}
  }
  const width=Math.max(24,Number(props['w'])||240)
  let count=0
  for(const paragraph of text.split('\n')){
    let line=''; count++
    // Break at word boundaries, then fall back to characters for long words.
    for(const word of paragraph.match(/\S+\s*|\s+/gu)??[]){
      if(line&&measure(line+word)>width){count++;line=''}
      for(const character of word){
        if(line&&measure(line+character)>width){count++;line=''}
        line+=character
      }
    }
  }
  return {w:width,h:Math.ceil(count*lineHeight)}
}

const sessions=new WeakMap<Editor,string>()
export function beginCanvasText(editor: Editor, id: string, creating = false) {
  if(editor.getIsReadonly()||editor.isShapeOrAncestorLocked(id)||sessions.get(editor)===id)return
  const previous=sessions.get(editor)
  if(previous)finishCanvasText(editor,previous)
  if(!creating)editor.beginHistoryGroup('edit canvas text')
  sessions.set(editor,id)
  editor.setEditingShape(id).select(id)
}
export function createCanvasText(editor: Editor, point: Point) {
  if(editor.getIsReadonly())return
  const previous=sessions.get(editor)
  if(previous)finishCanvasText(editor,previous)
  editor.beginHistoryGroup('add canvas text')
  const id=createShapeId()
  const style=editor.getStyleForNextShape('text')
  const {opacity,...props}=style
  editor.createShape({id,type:'text',...point,opacity,props:{...props,text:'',autoSize:true,w:2,h:canvasFontSize(style.size)*1.25}})
  beginCanvasText(editor,id,true)
  return id
}
export function updateCanvasText(editor: Editor, id: string, text: string, dimensions?: {w:number;h:number}) {
  const shape=editor.getShape(id)
  if(!shape||editor.getIsReadonly()||editor.isShapeOrAncestorLocked(shape))return
  const richText={type:'doc',content:text.split('\n').map(line=>({type:'paragraph',content:line?[{type:'text',text:line}]:[]}))}
  editor.updateShape({id,type:shape.type,props:{text,richText,...dimensions}})
}
export function finishCanvasText(editor: Editor, id: string) {
  if(sessions.get(editor)!==id)return
  const shape=editor.getShape(id)
  if(shape?.type==='text'&&!textFor(shape).trim()&&!editor.getIsReadonly())editor.deleteShapes([id])
  sessions.delete(editor)
  if(shape?.type==='text')editor.select(...editor.getSelectedShapeIds().filter(selected=>selected!==id))
  if(editor.getEditingShapeId()===id)editor.setEditingShape(null)
  editor.endHistoryGroup()
  if(!editor.getIsToolLocked())editor.setCurrentTool('select')
}
