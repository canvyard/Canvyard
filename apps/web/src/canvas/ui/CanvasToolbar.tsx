import { ArrowUpRight, Bot, Eraser, Hand, MousePointer2, StickyNote, Type, Frame, Lock, Unlock, Copy, Group, Ungroup, Pencil, Highlighter, Minus } from 'lucide-react'
import { useEditor, useValue, type TLArrowShape } from '../engine/index.ts'
import { useEffect, useRef } from 'react'
import './SelectionStylePanel.css'
import { requestCanvasDeletion } from '../canvasDeletion'
import { Trash2 } from 'lucide-react'
import { CANVAS_COLORS, STYLED_TOOLS, type CanvasToolStyle } from '../canvasStyles.ts'

const TOOLS = [
  { id: 'select', label: 'Select', key: 'V', Icon: MousePointer2 },
  { id: 'hand', label: 'Hand', key: 'H', Icon: Hand },
  { id: 'agent-box', label: 'Agent card', key: 'B', Icon: Bot },
  { id: 'note', label: 'Sticky Note', key: 'N', Icon: StickyNote },
  { id: 'text', label: 'Text', key: 'T', Icon: Type },
  { id: 'frame', label: 'Context Pane', key: 'F', Icon: Frame },
  { id: 'arrow', label: 'Arrow', key: 'A', Icon: ArrowUpRight },
  { id: 'draw', label: 'Draw', key: 'D', Icon: Pencil },
  { id: 'line', label: 'Line', key: 'L', Icon: Minus },
  { id: 'highlight', label: 'Highlight', key: 'P', Icon: Highlighter },
  { id: 'eraser', label: 'Eraser', key: 'E', Icon: Eraser },
] as const
const ARROWHEADS = ['none', 'arrow', 'triangle', 'dot', 'diamond', 'bar']

export function CanvasToolbar() {
  const editor = useEditor()
  const tool = useValue('canvas tool', () => editor.getCurrentToolId(), [editor])
  const locked = useValue('canvas locked', () => editor.getIsReadonly(), [editor])
  const keepTool = useValue('keep drawing tool', () => editor.getIsToolLocked(), [editor])
  return <div role="toolbar" aria-label="Canvas tools" className="canvas-tools pointer-events-auto absolute bottom-5 left-1/2 z-[310] flex -translate-x-1/2 gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lg" onPointerDown={e => e.stopPropagation()}>
    <button type="button" aria-label="Keep drawing tool active" aria-pressed={keepTool} title="Keep drawing tool active · Esc returns to Select" onClick={() => editor.setToolLocked(!keepTool)} className="canvas-icon-button h-10 w-10 aria-pressed:bg-indigo-100 aria-pressed:text-indigo-700">{keepTool?<Lock size={17}/>:<Unlock size={17}/>}</button>
    {TOOLS.map(({ id, label, key, Icon }) => <button key={id} type="button" aria-label={label} aria-pressed={tool === id} title={`${label} · ${key}`} disabled={locked && !['select', 'hand'].includes(id)}
      onClick={() => editor.setCurrentTool(id)} className="canvas-icon-button h-10 w-10 aria-pressed:bg-indigo-100 aria-pressed:text-indigo-700"><Icon size={19} /></button>)}
  </div>
}

export function SelectionOnlyStylePanel() {
  const editor = useEditor()
  const shapes = useValue('selected canvas shapes', () => editor.getSelectedShapes(), [editor])
  const locked = useValue('styles editing locked', () => editor.getIsReadonly(), [editor])
  const tool = useValue('style panel tool', () => editor.getCurrentToolId(), [editor])
  const nextStyle = useValue('next shape style', () => editor.getStyleForNextShape(tool), [editor,tool])
  const preset = STYLED_TOOLS.includes(tool) && !locked
  const visible = shapes.length > 0 && !locked && tool === 'select'
  const allLocked = shapes.every(shape => shape.isLocked)
  const editable = shapes.filter(shape => !editor.isShapeOrAncestorLocked(shape))
  const canEdit = visible && editable.length > 0
  const opacityPointer = useRef<number | null>(null)

  useEffect(() => {
    if (!canEdit) return
    return () => {
      if (opacityPointer.current === null) return
      opacityPointer.current = null
      editor.endHistoryGroup()
    }
  }, [canEdit, editor])

  if (preset) return <DrawingStylePanel tool={tool} style={nextStyle} onChange={style=>{
    editor.setStyleForNextShape(style)
    const editing=editor.getEditingShapeId()??(['text','note'].includes(tool)&&shapes.length===1&&shapes[0]?.type===tool?shapes[0].id:null)
    const shape=editing?editor.getShape(editing):undefined
    if(shape){const {opacity,...props}=style;editor.updateShape({id:shape.id,type:shape.type,props,...(opacity===undefined?{}:{opacity})})}
  }} />
  if (!visible) return null

  const activeColor = editable[0]?.props['color']
  const sharedColor = editable.every(shape => shape.props['color'] === activeColor) ? activeColor : null
  const opacity = Math.round((shapes[0]?.opacity ?? 1) * 100)
  const arrow = shapes.length === 1 && shapes[0]?.type === 'arrow' ? shapes[0] as TLArrowShape : null
  const setProps = (props: Record<string, unknown>) => {
    editor.markHistoryStoppingPoint('style selection')
    editor.updateShapes(editable.map(shape => ({ id: shape.id, type: shape.type, props })))
  }
  const endOpacityDrag = (pointerId?: number) => {
    if (opacityPointer.current === null || (pointerId !== undefined && opacityPointer.current !== pointerId)) return
    opacityPointer.current = null
    editor.endHistoryGroup()
  }

  return <div role="toolbar" aria-label="Selection style" className="canvas-style-panel" onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <div className="selection-style-header">
      <span>{shapes.length} selected</span>
      <button type="button" aria-label={allLocked ? 'Unlock selected items' : 'Lock selected items'} title={allLocked ? 'Unlock selection' : 'Lock selection'} className="canvas-icon-button" onClick={() => {
        editor.markHistoryStoppingPoint('lock selection')
        editor.updateShapes(shapes.map(shape => ({ id: shape.id, type: shape.type, isLocked: !allLocked })))
      }}>{allLocked ? <Unlock size={16} /> : <Lock size={16} />}</button>
    </div>
    {canEdit && <>
      <div className="selection-style-colors" role="group" aria-label="Selection color">
        {Object.entries(CANVAS_COLORS).map(([color, hex]) => <button key={color} type="button" aria-label={`Color ${color}`} aria-pressed={sharedColor === color} title={color} onClick={() => setProps({ color })}
          className="selection-style-swatch" style={{ backgroundColor: hex }} />)}
      </div>
      <label className="selection-style-field">
        Opacity
        <input aria-label="Selection opacity" aria-valuetext={`${opacity}%`} type="range" min="10" max="100" value={opacity}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            opacityPointer.current = event.pointerId
            editor.beginHistoryGroup('change selection opacity')
          }}
          onPointerUp={event => endOpacityDrag(event.pointerId)}
          onPointerCancel={event => endOpacityDrag(event.pointerId)}
          onLostPointerCapture={event => endOpacityDrag(event.pointerId)}
          onBlur={() => endOpacityDrag()}
          onChange={event => {
            if (opacityPointer.current === null) editor.markHistoryStoppingPoint('change selection opacity')
            const opacity = Number(event.currentTarget.value) / 100
            editor.updateShapes(editable.map(shape => ({ id: shape.id, type: shape.type, opacity })))
          }} />
      </label>
      {shapes.some(shape => ['note', 'text', 'geo'].includes(shape.type)) && <label className="selection-style-field">
        Text size
        <select value={String(shapes[0]?.props['size'] ?? 'm')} onChange={e => setProps({ size: e.target.value })}>
          <option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option><option value="xl">Extra large</option>
        </select>
      </label>}
      {shapes.some(shape=>['text','note','geo'].includes(shape.type))&&<TextStyleFields style={editable[0]?.props??{}} onChange={setProps}/> }
      {shapes.length===1&&shapes[0]?.type==='text'&&<button type="button" aria-label="Auto-size text width" aria-pressed={shapes[0].props['autoSize']===true} className="rounded border border-slate-200 px-2 py-1 text-xs" onClick={()=>setProps({autoSize:shapes[0]!.props['autoSize']!==true,w:Math.max(240,Number(shapes[0]!.props['w']))})}>Auto width</button>}
      {shapes.some(shape=>['draw','line','highlight','arrow'].includes(shape.type))&&<SizeField value={String(shapes[0]?.props['size']??'m')} onChange={size=>setProps({size})} label="Stroke width"/>}
      {arrow && <>
        <label className="selection-style-field">Start
          <select aria-label="Arrow start" value={arrow.props.arrowheadStart} onChange={e => setProps({ arrowheadStart: e.target.value })}>{ARROWHEADS.map(head => <option key={head}>{head}</option>)}</select>
        </label>
        <label className="selection-style-field">End
          <select aria-label="Arrow end" value={arrow.props.arrowheadEnd} onChange={e => setProps({ arrowheadEnd: e.target.value })}>{ARROWHEADS.map(head => <option key={head}>{head}</option>)}</select>
        </label>
        <label className="selection-style-field">Curve
          <input type="range" aria-label="Arrow curve" min={Math.min(-240,Math.floor(arrow.props.bend??0))} max={Math.max(240,Math.ceil(arrow.props.bend??0))} value={arrow.props.bend ?? 0} onChange={e => setProps({ bend: Number(e.target.value) })} />
        </label>
      </>}
      <div className="selection-style-actions">
        <button type="button" aria-label="Duplicate selection" title="Duplicate · Ctrl/⌘ D" className="canvas-icon-button" onClick={() => editor.duplicateShapes(editor.getSelectedShapeIds())}><Copy size={16} /></button>
        <button type="button" aria-label="Group selection" title="Group · Ctrl/⌘ G" disabled={shapes.length < 2} className="canvas-icon-button" onClick={() => editor.groupShapes(editor.getSelectedShapeIds())}><Group size={16} /></button>
        <button type="button" aria-label="Ungroup selection" title="Ungroup" disabled={!shapes.some(shape => shape.type === 'group')} className="canvas-icon-button" onClick={() => editor.ungroupShapes(editor.getSelectedShapeIds())}><Ungroup size={16} /></button>
        <button type="button" aria-label="Delete selection" title="Delete selection" className="canvas-icon-button selection-style-delete" onClick={() => requestCanvasDeletion(editor, editor.getSelectedShapeIds())}><Trash2 size={16} /></button>
      </div>
    </>}
  </div>
}

function SizeField({value,onChange,label='Text size'}:{value:string;onChange:(value:string)=>void;label?:string}) {
  return <label className="selection-style-field">{label}<select aria-label={label} value={value} onChange={event=>onChange(event.target.value)}><option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option><option value="xl">Extra large</option></select></label>
}
function TextStyleFields({style,onChange}:{style:Record<string,unknown>;onChange:(style:Record<string,unknown>)=>void}) {
  return <>
    <label className="selection-style-field">Font<select aria-label="Text font" value={String(style['font']??'draw')} onChange={event=>onChange({font:event.target.value})}><option value="draw">Handwritten</option><option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option></select></label>
    <label className="selection-style-field">Align<select aria-label="Text alignment" value={String(style['textAlign']??'start')} onChange={event=>onChange({textAlign:event.target.value})}><option value="start">Left</option><option value="center">Center</option><option value="end">Right</option></select></label>
  </>
}
function DrawingStylePanel({tool,style,onChange}:{tool:string;style:CanvasToolStyle;onChange:(style:Partial<CanvasToolStyle>)=>void}) {
  return <div role="toolbar" aria-label="Drawing style" className="canvas-style-panel" onPointerDown={event=>{event.stopPropagation();if(event.target instanceof Element&&event.target.closest("button"))event.preventDefault()}} onKeyDown={event=>event.stopPropagation()}>
    <div className="selection-style-header">{tool[0]!.toUpperCase()+tool.slice(1)} style</div>
    <div className="selection-style-colors" role="group" aria-label="Drawing color">{Object.entries(CANVAS_COLORS).map(([color,hex])=><button key={color} type="button" aria-label={`Drawing color ${color}`} aria-pressed={style.color===color} title={color} style={{backgroundColor:hex}} className="selection-style-swatch" onClick={()=>onChange({color})}/>)}</div>
    <label className="selection-style-field">Opacity<input type="range" aria-label="Drawing opacity" min="10" max="100" value={Math.round(style.opacity*100)} onChange={event=>onChange({opacity:Number(event.target.value)/100})}/></label>
    <SizeField label={['text','note'].includes(tool)?'Text size':'Stroke width'} value={style.size} onChange={size=>onChange({size})}/>
    {['text','note'].includes(tool)&&<TextStyleFields style={{...style}} onChange={onChange}/>}
    <p className="text-[10px] leading-4 text-slate-500">Applies to new items · Esc / V to select</p>
  </div>
}
