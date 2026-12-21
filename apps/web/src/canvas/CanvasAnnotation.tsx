import { useLayoutEffect, useRef, useState } from 'react'
import { useEditor, useValue, type TLShape } from './engine/index.ts'
import { getBoxPalette } from '../lib/palette.ts'
import { drawingPaths } from './legacyDrawing.ts'
import { beginCanvasText, canvasTextSize, finishCanvasText, textFor, updateCanvasText } from './canvasText.ts'
import { canvasFont, canvasFontSize, canvasInk, canvasStrokeWidth } from './canvasStyles.ts'

export function CanvasAnnotation({ shape }: { shape: TLShape }) {
  const editor=useEditor()
  const editing=useValue('editing annotation',()=>editor.getEditingShapeId()===shape.id,[editor,shape.id])
  const locked=useValue('annotation lock',()=>editor.getIsReadonly()||editor.isShapeOrAncestorLocked(shape),[editor,shape])
  const textarea=useRef<HTMLTextAreaElement>(null)
  const measurement=useRef<HTMLSpanElement>(null)
  const [fontRevision,setFontRevision]=useState(0)
  const plain=shape.type==='text'
  const text=textFor(shape)
  const fontSize=canvasFontSize(shape.props['size'])
  const fontFamily=canvasFont(shape.props['font'])
  const palette=getBoxPalette(String(shape.props['color']??'black'))
  const ink=canvasInk(String(shape.props['color']??'black'))

  useLayoutEffect(()=>{
    if(!plain)return
    let active=true
    void document.fonts.ready.then(()=>{if(active)setFontRevision(value=>value+1)})
    return()=>{active=false}
  },[plain,fontFamily])
  useLayoutEffect(()=>{
    if(!plain||locked)return
    const context=document.createElement('canvas').getContext('2d')
    if(!context)return
    context.font=`${fontSize}px ${fontFamily}`
    const dimensions=canvasTextSize(text,shape.props,line=>context.measureText(line).width)
    // Measure rendered wrapping, including a final empty line, in local pixels.
    if(measurement.current)dimensions.h=measurement.current.scrollHeight
    if(Math.abs(Number(shape.props['w'])-dimensions.w)>.5||Math.abs(Number(shape.props['h'])-dimensions.h)>.5){
      editor.run(()=>editor.updateShape({id:shape.id,type:shape.type,props:dimensions}),editing?{}:{history:'ignore'})
    }
  },[plain,locked,text,fontSize,fontFamily,shape.props['autoSize'],shape.props['w'],editing,fontRevision])
  useLayoutEffect(()=>{
    if(!editing)return
    if(locked){finishCanvasText(editor,shape.id);return}
    textarea.current?.focus({preventScroll:true})
    textarea.current?.setSelectionRange(text.length,text.length)
  },[editing,locked])

  const asset=shape.props['assetId']?editor.store.get(String(shape.props['assetId'])):undefined
  const assetProps=asset?.['props'] as Record<string,unknown>|undefined
  if(shape.type==='image'&&typeof assetProps?.['src']==='string')return <img alt={String(assetProps['name']??'Canvas image')} src={assetProps['src']} className="h-full w-full object-contain" draggable={false}/>
  if(shape.type==='video'&&typeof assetProps?.['src']==='string')return <video src={assetProps['src']} controls className="nodrag nowheel h-full w-full"/>
  if(['draw','line','highlight'].includes(shape.type))return <svg viewBox={`0 0 ${Number(shape.props['drawWidth'])||Number(shape.props['w'])||240} ${Number(shape.props['drawHeight'])||Number(shape.props['h'])||200}`} preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-label="Canvas drawing">
    {drawingPaths(shape).map((points,index)=><polyline key={index} points={points.map(point=>`${point.x},${point.y}`).join(' ')} fill={shape.props['isClosed']&&shape.props['fill']!=='none'?palette.headerBg:'none'} stroke={ink} strokeWidth={canvasStrokeWidth(shape.props['size'],shape.type==='highlight')} strokeLinecap="round" strokeLinejoin="round" opacity={shape.type==='highlight'?.4:1}/>)}
  </svg>
  const note=shape.type==='note', geometric=shape.type==='geo'
  const ellipse=shape.props['geo']==='ellipse'||shape.props['geo']==='oval'
  const edit=()=>{if(!locked)beginCanvasText(editor,shape.id)}
  return <div onDoubleClick={event=>{event.stopPropagation();edit()}}
    onClick={event=>{
      if(editing){event.stopPropagation();return}
      if(plain&&editor.getSelectedShapeIds().includes(shape.id)){event.stopPropagation();edit()}
    }} className={`canvas-annotation ${plain?'canvas-text':'flex items-center justify-center p-3'} h-full w-full whitespace-pre-wrap ${note?'rounded-sm shadow-md':geometric?'border-2':''}`}
    style={{color:note?palette.headerText:ink,backgroundColor:note?palette.headerBg:geometric&&shape.props['fill']!=='none'?palette.headerBg:'transparent',borderColor:palette.dot,borderRadius:ellipse?'50%':undefined,fontSize,fontFamily,lineHeight:1.25,textAlign:String(shape.props['textAlign']??'start') as 'start',whiteSpace:plain&&shape.props['autoSize']===true?'pre':'pre-wrap',overflowWrap:plain&&shape.props['autoSize']===true?'normal':'anywhere'}}>
    {plain&&<span ref={measurement} aria-hidden="true" style={{position:'absolute',visibility:'hidden',pointerEvents:'none',display:'block',height:'auto',width:shape.props['autoSize']===true?'max-content':'100%',whiteSpace:'inherit',overflowWrap:'inherit'}}>{text+'\u200b'}</span>}
    {editing?<textarea ref={textarea} autoFocus spellCheck={false} aria-label="Edit canvas text" className="canvas-text-editor nodrag nopan nowheel" value={text}
      style={{whiteSpace:plain&&shape.props['autoSize']===true?'pre':'pre-wrap'}} wrap={plain&&shape.props['autoSize']===true?'off':'soft'}
      onChange={event=>updateCanvasText(editor,shape.id,event.target.value)} onBlur={()=>finishCanvasText(editor,shape.id)}
      onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}
      onKeyDown={event=>{event.stopPropagation();if(event.nativeEvent.isComposing)return;if(event.key==='Escape'||event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();finishCanvasText(editor,shape.id)}}}/>
      :text||(shape.type==='bookmark'||shape.type==='embed'?String(shape.props['url']??'Saved link'):plain?'':<span className="text-slate-400">{locked?'':'Double-click to edit'}</span>)}
  </div>
}
