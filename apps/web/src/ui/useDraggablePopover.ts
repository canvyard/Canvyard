import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

const MARGIN = 8
const MIN_SIZE = 320
type Position = { left: number; top: number }
type Size = { width: number; height: number }
type Layout = Position & Partial<Size>
type Gesture = Position & Size & { pointerId: number; x: number; y: number; mode: 'move' | 'resize' }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

/** Move and resize the content while preserving Radix positioning and dismissal. */
export function useDraggablePopover(storageKey?: string) {
  const [content, ref] = useState<HTMLDivElement | null>(null)
  const position = useRef<Layout | null>(null)
  const savedPosition = useRef<Layout | null>(null)
  const offset = useRef({ x: 0, y: 0 })
  const placedPosition = useRef<Position | null>(null)
  const gesture = useRef<Gesture | null>(null)

  const place = (requested: Layout) => {
    if (!content) return
    const viewport = content.ownerDocument.documentElement
    if (requested.width !== undefined && requested.height !== undefined) {
      const maxWidth = Math.max(0, viewport.clientWidth - MARGIN * 2)
      const maxHeight = Math.max(0, viewport.clientHeight - MARGIN * 2)
      content.style.minWidth = '0'
      content.style.maxHeight = 'calc(100dvh - 16px)'
      content.style.width = `${clamp(requested.width, Math.min(MIN_SIZE, maxWidth), maxWidth)}px`
      content.style.height = `${clamp(requested.height, Math.min(MIN_SIZE, maxHeight), maxHeight)}px`
    }
    const bounds = content.getBoundingClientRect()
    const left = Math.max(MARGIN, Math.min(requested.left, viewport.clientWidth - bounds.width - MARGIN))
    const top = Math.max(MARGIN, Math.min(requested.top, viewport.clientHeight - bounds.height - MARGIN))
    offset.current = { x: offset.current.x + left - bounds.left, y: offset.current.y + top - bounds.top }
    // Preserve the requested position while Radix measures the opening popup.
    position.current = requested
    placedPosition.current = { left, top }
    content.style.translate = `${offset.current.x}px ${offset.current.y}px`
  }

  const remember = () => {
    if (!position.current || !content) return
    // Closing during a gesture can detach the element before effect cleanup.
    const bounds = content.isConnected ? content.getBoundingClientRect() : placedPosition.current
    if (!bounds) return
    savedPosition.current = position.current = { ...position.current, left: bounds.left, top: bounds.top }
    if (storageKey) {
      try { content.ownerDocument.defaultView!.localStorage.setItem(storageKey, JSON.stringify(savedPosition.current)) }
      catch { /* Keep the position in memory when browser storage is unavailable. */ }
    }
  }

  useLayoutEffect(() => {
    position.current = savedPosition.current
    placedPosition.current = null
    offset.current = { x: 0, y: 0 }
    gesture.current = null
    if (!content) return
    const ownerWindow = content.ownerDocument.defaultView!
    if (storageKey) {
      try {
        const saved: unknown = JSON.parse(ownerWindow.localStorage.getItem(storageKey) ?? 'null')
        if (saved && typeof saved === 'object' && 'left' in saved && 'top' in saved
          && typeof saved.left === 'number' && Number.isFinite(saved.left)
          && typeof saved.top === 'number' && Number.isFinite(saved.top)) {
          savedPosition.current = position.current = { left: saved.left, top: saved.top }
          if ('width' in saved && typeof saved.width === 'number' && Number.isFinite(saved.width) && saved.width > 0
            && 'height' in saved && typeof saved.height === 'number' && Number.isFinite(saved.height) && saved.height > 0) {
            position.current.width = saved.width
            position.current.height = saved.height
          }
        }
      } catch { /* Ignore malformed data or blocked browser storage. */ }
    }
    if (position.current) place(position.current)
    let frame = 0
    const update = () => {
      ownerWindow.cancelAnimationFrame(frame)
      frame = ownerWindow.requestAnimationFrame(() => { if (position.current) place(position.current) })
    }
    // Keep a moved popup in place when Radix repositions its anchor or its size changes.
    const resize = new ResizeObserver(update)
    resize.observe(content)
    const anchor = new MutationObserver(() => { if (position.current) place(position.current) })
    if (content.parentElement) anchor.observe(content.parentElement, { attributes: true, attributeFilter: ['style'] })
    ownerWindow.addEventListener('resize', update)
    const persistGesture = () => { if (gesture.current) remember() }
    ownerWindow.addEventListener('pagehide', persistGesture)
    update()
    return () => {
      ownerWindow.cancelAnimationFrame(frame)
      resize.disconnect()
      anchor.disconnect()
      ownerWindow.removeEventListener('resize', update)
      ownerWindow.removeEventListener('pagehide', persistGesture)
      persistGesture()
      gesture.current = null
    }
  }, [content, storageKey])

  const resizeTo = (bounds: Position & Size, dx: number, dy: number) => {
    if (!content) return
    const viewport = content.ownerDocument.documentElement
    const maxWidth = Math.max(0, viewport.clientWidth - bounds.left - MARGIN)
    const maxHeight = Math.max(0, viewport.clientHeight - bounds.top - MARGIN)
    place({ left: bounds.left, top: bounds.top,
      width: clamp(bounds.width + dx, Math.min(MIN_SIZE, maxWidth), maxWidth),
      height: clamp(bounds.height + dy, Math.min(MIN_SIZE, maxHeight), maxHeight) })
  }

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!content || event.button !== 0 || !event.isPrimary || gesture.current) return
    const control = (event.target as Element).closest('button, input, textarea, select, a, [role="button"]')
    const resizing = event.currentTarget.hasAttribute('data-popover-resize')
    if (control && !control.hasAttribute('data-popover-move') && !resizing) return
    event.preventDefault()
    event.stopPropagation()
    const bounds = content.getBoundingClientRect()
    gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, mode: resizing ? 'resize' : 'move' }
    if (resizing) event.currentTarget.focus({ preventScroll: true })
    else event.currentTarget.querySelector<HTMLButtonElement>('[data-popover-move]')?.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const active = gesture.current
    if (!active || active.pointerId !== event.pointerId) return
    event.stopPropagation()
    const dx = event.clientX - active.x, dy = event.clientY - active.y
    if (active.mode === 'resize') resizeTo(active, dx, dy)
    else place({ ...position.current, left: active.left + dx, top: active.top + dy })
  }

  const endGesture = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId !== event.pointerId) return
    remember()
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const resizing = (event.target as Element).hasAttribute('data-popover-resize')
    if (!content || (!resizing && !(event.target as Element).hasAttribute('data-popover-move'))) return
    const step = event.shiftKey ? 50 : 10
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    const bounds = content.getBoundingClientRect()
    if (resizing) resizeTo({ left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }, delta[0]!, delta[1]!)
    else place({ ...position.current, left: bounds.left + delta[0]!, top: bounds.top + delta[1]! })
    remember()
  }

  return { ref, handleProps: { onPointerDown, onPointerMove, onPointerUp: endGesture, onPointerCancel: endGesture, onLostPointerCapture: endGesture, onKeyDown } }
}
