import { ArrowUpRight, Bot, Eraser, Hand, MousePointer2, StickyNote, Type, Frame, Lock, Unlock, Copy, Group, Ungroup } from 'lucide-react'
import { useEditor, useValue, type TLArrowShape } from '../engine/index.ts'
import { useEffect, useRef } from 'react'
import './SelectionStylePanel.css'
import { requestCanvasDeletion } from '../canvasDeletion'
import { Trash2 } from 'lucide-react'

const TOOLS = [
  { id: 'select', label: 'Select', key: 'V', Icon: MousePointer2 },
  { id: 'hand', label: 'Hand', key: 'H', Icon: Hand },
  { id: 'agent-box', label: 'Agent card', key: 'B', Icon: Bot },
  { id: 'note', label: 'Sticky Note', key: 'N', Icon: StickyNote },
  { id: 'text', label: 'Text', key: 'T', Icon: Type },
  { id: 'frame', label: 'Context Pane', key: 'F', Icon: Frame },
  { id: 'arrow', label: 'Arrow', key: 'A', Icon: ArrowUpRight },
  { id: 'eraser', label: 'Eraser', key: 'E', Icon: Eraser },
] as const
const COLORS = {
  black: '#111827',
  grey: '#6b7280',
  white: '#ffffff',
  'light-violet': '#c084fc',
  violet: '#7c3aed',
  blue: '#2563eb',
  'light-blue': '#38bdf8',
  yellow: '#facc15',
  orange: '#f97316',
  green: '#16a34a',
  'light-green': '#a3e635',
  'light-red': '#fb7185',
  red: '#dc2626',
}
const ARROWHEADS = ['none', 'arrow', 'triangle', 'dot', 'diamond', 'bar']

export function CanvasToolbar() {
  const editor = useEditor()
  const tool = useValue('canvas tool', () => editor.getCurrentToolId(), [editor])
  const locked = useValue('canvas locked', () => editor.getIsReadonly(), [editor])
  return <div role="toolbar" aria-label="Canvas tools" className="canvas-tools pointer-events-auto absolute bottom-5 left-1/2 z-[310] flex -translate-x-1/2 gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lg" onPointerDown={e => e.stopPropagation()}>
    {TOOLS.map(({ id, label, key, Icon }) => <button key={id} type="button" aria-label={label} aria-pressed={tool === id} title={`${label} · ${key}`} disabled={locked && !['select', 'hand'].includes(id)}
      onClick={() => editor.setCurrentTool(id)} className="canvas-icon-button h-10 w-10 aria-pressed:bg-indigo-100 aria-pressed:text-indigo-700"><Icon size={19} /></button>)}
  </div>
}

export function SelectionOnlyStylePanel() {
  const editor = useEditor()
  const shapes = useValue('selected canvas shapes', () => editor.getSelectedShapes(), [editor])
  const locked = useValue('styles editing locked', () => editor.getIsReadonly(), [editor])
  const tool = useValue('style panel tool', () => editor.getCurrentToolId(), [editor])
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
        {Object.entries(COLORS).map(([color, hex]) => <button key={color} type="button" aria-label={`Color ${color}`} aria-pressed={sharedColor === color} title={color} onClick={() => setProps({ color })}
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
      {arrow && <>
        <label className="selection-style-field">Start
          <select aria-label="Arrow start" value={arrow.props.arrowheadStart} onChange={e => setProps({ arrowheadStart: e.target.value })}>{ARROWHEADS.map(head => <option key={head}>{head}</option>)}</select>
        </label>
        <label className="selection-style-field">End
          <select aria-label="Arrow end" value={arrow.props.arrowheadEnd} onChange={e => setProps({ arrowheadEnd: e.target.value })}>{ARROWHEADS.map(head => <option key={head}>{head}</option>)}</select>
        </label>
        <label className="selection-style-field">Curve
          <input type="range" aria-label="Arrow curve" min="-240" max="240" value={arrow.props.bend ?? 0} onChange={e => setProps({ bend: Number(e.target.value) })} />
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
