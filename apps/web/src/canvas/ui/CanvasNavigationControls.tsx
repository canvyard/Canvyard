import { Maximize, Minus, Plus, Redo2, Undo2 } from 'lucide-react'
import { useEditor, useValue } from '../engine/index.ts'

export function CanvasNavigationControls() {
  const editor = useEditor()
  const zoom = useValue('canvas zoom', () => editor.getZoomLevel(), [editor])
  const locked = useValue('navigation lock', () => editor.getIsReadonly(), [editor])
  return <div className="pointer-events-auto ml-3 mb-2 flex items-center rounded-xl border border-slate-200 bg-white p-1 shadow-sm" onPointerDown={event => event.stopPropagation()}>
    <button type="button" title="Undo · Ctrl/⌘ Z" aria-label="Undo" disabled={locked} onClick={() => editor.undo()} className="canvas-icon-button"><Undo2 size={16} /></button>
    <button type="button" title="Redo · Ctrl/⌘ Shift Z" aria-label="Redo" disabled={locked} onClick={() => editor.redo()} className="canvas-icon-button"><Redo2 size={16} /></button>
    <span className="mx-1 h-4 border-l border-slate-200" />
    <button type="button" aria-label="Zoom out" onClick={() => editor.zoomOut()} className="canvas-icon-button"><Minus size={16} /></button>
    <button type="button" aria-label="Reset zoom" title="Scroll to pan · Shift + scroll to pan horizontally · Ctrl + scroll to zoom" onClick={() => editor.resetZoom()} className="min-w-12 cursor-pointer px-1 text-xs text-slate-600">{Math.round(zoom * 100)}%</button>
    <button type="button" aria-label="Zoom in" onClick={() => editor.zoomIn()} className="canvas-icon-button"><Plus size={16} /></button>
    <button type="button" aria-label="Fit canvas" onClick={() => editor.zoomToFit()} className="canvas-icon-button"><Maximize size={16} /></button>
  </div>
}
