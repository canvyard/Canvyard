import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useValue, type Editor, type TLShapeId } from '../../canvas/engine/index.ts'
import { agentChatPlacement, constrainChatPopup, resizeChatPopup, type ChatPopupRect, type ChatResizeEdge } from './agentChatPlacement'
import { loadChatPopupLayouts, saveChatPopupLayout } from './chatPopupLayouts'

const RESIZE_HANDLES: { edge: ChatResizeEdge; className: string }[] = [
  { edge: 'n', className: 'inset-x-3 -top-1 h-2 cursor-ns-resize' },
  { edge: 's', className: 'inset-x-3 -bottom-1 h-2 cursor-ns-resize' },
  { edge: 'e', className: 'inset-y-3 -right-1 w-2 cursor-ew-resize' },
  { edge: 'w', className: 'inset-y-3 -left-1 w-2 cursor-ew-resize' },
  { edge: 'ne', className: '-right-1 -top-1 h-4 w-4 cursor-nesw-resize' },
  { edge: 'nw', className: '-left-1 -top-1 h-4 w-4 cursor-nwse-resize' },
  { edge: 'se', className: '-bottom-1 -right-1 h-4 w-4 cursor-nwse-resize' },
  { edge: 'sw', className: '-bottom-1 -left-1 h-4 w-4 cursor-nesw-resize' },
]

interface Gesture {
  pointerId: number
  boxId: string
  x: number
  y: number
  rect: ChatPopupRect
  mode: 'move' | ChatResizeEdge
}

export function AgentChatPopup({ workspaceId, editor, boxId, children, zIndex, onActivate }: {
  workspaceId: string; editor: Editor | null; boxId: string | null; children: ReactNode; zIndex: number; onActivate: () => void
}) {
  const [layouts, setLayouts] = useState(() => loadChatPopupLayouts(workspaceId))
  const latestLayouts = useRef(layouts)
  const gesture = useRef<Gesture | null>(null)
  useEffect(() => {
    // Flush an unfinished gesture as well if the app closes or refreshes mid-drag.
    const persistGesture = () => {
      const active = gesture.current
      const rect = active && latestLayouts.current[active.boxId]
      if (active && rect) saveChatPopupLayout(workspaceId, active.boxId, rect)
    }
    window.addEventListener('pagehide', persistGesture)
    return () => { window.removeEventListener('pagehide', persistGesture); persistGesture() }
  }, [workspaceId])
  const anchor = useValue('agent chat popup position', () => {
    if (!editor || !boxId) return null
    const shape = editor.getShape(boxId as TLShapeId)
    if (!shape || editor.getAncestorPageId(shape) !== editor.getCurrentPageId()) return null
    const bounds = editor.getShapePageBounds(shape)
    if (!bounds) return null
    const viewport = editor.getViewportScreenBounds()
    const start = editor.pageToScreen({ x: bounds.minX, y: bounds.minY })
    const end = editor.pageToScreen({ x: bounds.maxX, y: bounds.maxY })
    return {
      placement: agentChatPlacement({ x: start.x - viewport.x, y: start.y - viewport.y, w: end.x - start.x, h: end.y - start.y }, viewport),
      viewport: { w: viewport.w, h: viewport.h },
    }
  }, [editor, boxId])

  if (!anchor || !boxId) return null
  const { placement, viewport } = anchor
  const { side, ...defaultRect } = placement
  const rect = layouts[boxId] ? constrainChatPopup(layouts[boxId], viewport) : defaultRect
  const save = (next: ChatPopupRect, persist = false) => {
    latestLayouts.current = { ...latestLayouts.current, [boxId]: next }
    setLayouts(latestLayouts.current)
    if (persist) saveChatPopupLayout(workspaceId, boxId, next)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return
    const target = event.target as HTMLElement
    const edge = target.closest<HTMLElement>('[data-chat-resize]')?.dataset.chatResize as ChatResizeEdge | undefined
    const header = target.closest('[data-chat-drag-handle]')
    const control = target.closest('button, input, textarea, select, a, [role="button"]')
    if (!edge && (!header || (control && !control.hasAttribute('data-chat-move-control')))) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.querySelector<HTMLButtonElement>('[data-chat-move-control]')?.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { pointerId: event.pointerId, boxId, x: event.clientX, y: event.clientY, rect, mode: edge ?? 'move' }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId || active.boxId !== boxId) return
    const dx = event.clientX - active.x, dy = event.clientY - active.y
    save(active.mode === 'move'
      ? constrainChatPopup({ ...active.rect, left: active.rect.left + dx, top: active.rect.top + dy }, viewport)
      : resizeChatPopup(active.rect, active.mode, dx, dy, viewport))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target as HTMLElement).hasAttribute('data-chat-move-control')) return
    const step = event.shiftKey ? 50 : 10
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    save(event.altKey
      ? resizeChatPopup(rect, 'se', delta[0]!, delta[1]!, viewport)
      : constrainChatPopup({ ...rect, left: rect.left + delta[0]!, top: rect.top + delta[1]! }, viewport), true)
  }

  const endGesture = (event: PointerEvent<HTMLDivElement>) => {
    const active = gesture.current
    if (active?.pointerId !== event.pointerId) return
    const saved = latestLayouts.current[active.boxId]
    if (saved) saveChatPopupLayout(workspaceId, active.boxId, saved)
    gesture.current = null
  }

  return <div data-testid="agent-chat-popup" data-box-id={boxId} data-side={side} style={{ ...rect, zIndex }} className="pointer-events-auto absolute"
    onPointerDownCapture={onActivate} onFocusCapture={onActivate}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={endGesture} onPointerCancel={endGesture}
    onLostPointerCapture={endGesture} onKeyDown={onKeyDown}>
    {children}
    {RESIZE_HANDLES.map(({ edge, className }) => <div key={edge} data-chat-resize={edge} data-testid={`chat-resize-${edge}`} aria-hidden="true" className={`absolute z-10 touch-none ${className}`} />)}
    <span aria-hidden="true" className="pointer-events-none absolute bottom-1 right-1 h-2 w-2 rounded-br border-b-2 border-r-2 border-slate-400" />
  </div>
}
