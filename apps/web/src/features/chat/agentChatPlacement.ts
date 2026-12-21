interface Rect { x: number; y: number; w: number; h: number }
export interface ChatPopupRect { left: number; top: number; width: number; height: number }
interface Viewport { w: number; h: number }
export type ChatResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MARGIN = 12
const MIN_WIDTH = 320
const MIN_HEIGHT = 400
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

export function constrainChatPopup(rect: ChatPopupRect, viewport: Viewport): ChatPopupRect {
  const maxWidth = Math.max(0, viewport.w - MARGIN * 2)
  const maxHeight = Math.max(0, viewport.h - MARGIN * 2)
  const width = clamp(rect.width, Math.min(MIN_WIDTH, maxWidth), maxWidth)
  const height = clamp(rect.height, Math.min(MIN_HEIGHT, maxHeight), maxHeight)
  return {
    left: clamp(rect.left, MARGIN, viewport.w - width - MARGIN),
    top: clamp(rect.top, MARGIN, viewport.h - height - MARGIN),
    width,
    height,
  }
}

/** Resize from the grabbed edge, keeping the opposite edge fixed. */
export function resizeChatPopup(rect: ChatPopupRect, edge: ChatResizeEdge, dx: number, dy: number, viewport: Viewport): ChatPopupRect {
  const base = constrainChatPopup(rect, viewport)
  const minWidth = Math.min(MIN_WIDTH, base.width)
  const minHeight = Math.min(MIN_HEIGHT, base.height)
  let { left, top } = base
  let right = left + base.width, bottom = top + base.height
  if (edge.includes('e')) right = clamp(right + dx, left + minWidth, viewport.w - MARGIN)
  if (edge.includes('s')) bottom = clamp(bottom + dy, top + minHeight, viewport.h - MARGIN)
  if (edge.includes('w')) left = clamp(left + dx, MARGIN, right - minWidth)
  if (edge.includes('n')) top = clamp(top + dy, MARGIN, bottom - minHeight)
  return { left, top, width: right - left, height: bottom - top }
}

/** Screen-sized chat beside an agent, kept inside the canvas on smaller screens. */
export function agentChatPlacement(anchor: Rect, viewport: { w: number; h: number }) {
  const margin = 12, gap = 16
  const width = Math.min(420, Math.max(0, viewport.w - margin * 2))
  const height = Math.min(600, Math.max(0, viewport.h - margin * 2))
  const right = anchor.x + anchor.w + gap
  const left = anchor.x - gap - width
  const side = right + width <= viewport.w - margin || (left < margin && viewport.w - right >= anchor.x - gap)
    ? 'right' : 'left'
  return {
    left: Math.max(margin, Math.min(side === 'right' ? right : left, viewport.w - width - margin)),
    top: Math.max(margin, Math.min(anchor.y, viewport.h - height - margin)),
    width,
    height,
    side,
  } as const
}
