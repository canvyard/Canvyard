interface Rect { x: number; y: number; w: number; h: number }
export interface ChatPopupRect { left: number; top: number; width: number; height: number }
export interface ChatPopupAnchor { left: number; top: number; zoom: number }
interface Viewport { w: number; h: number }
export type ChatResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MARGIN = 12
const MIN_WIDTH = 320
const MIN_HEIGHT = 400
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

/** Layouts use canvas units relative to the agent; gestures use screen pixels. */
export function chatPopupToScreen(rect: ChatPopupRect, anchor: ChatPopupAnchor): ChatPopupRect {
  return { left: anchor.left + rect.left * anchor.zoom, top: anchor.top + rect.top * anchor.zoom, width: rect.width * anchor.zoom, height: rect.height * anchor.zoom }
}

export function chatPopupFromScreen(rect: ChatPopupRect, anchor: ChatPopupAnchor): ChatPopupRect {
  return { left: (rect.left - anchor.left) / anchor.zoom, top: (rect.top - anchor.top) / anchor.zoom, width: rect.width / anchor.zoom, height: rect.height / anchor.zoom }
}

export function constrainChatPopup(rect: ChatPopupRect, viewport: Viewport, zoom = 1): ChatPopupRect {
  const maxWidth = Math.max(0, viewport.w - MARGIN * 2)
  const maxHeight = Math.max(0, viewport.h - MARGIN * 2)
  const width = clamp(rect.width, Math.min(MIN_WIDTH * zoom, maxWidth), maxWidth)
  const height = clamp(rect.height, Math.min(MIN_HEIGHT * zoom, maxHeight), maxHeight)
  return {
    left: clamp(rect.left, MARGIN, viewport.w - width - MARGIN),
    top: clamp(rect.top, MARGIN, viewport.h - height - MARGIN),
    width,
    height,
  }
}

/** Resize from the grabbed edge, keeping the opposite edge fixed. */
export function resizeChatPopup(rect: ChatPopupRect, edge: ChatResizeEdge, dx: number, dy: number, viewport: Viewport, zoom = 1): ChatPopupRect {
  const base = constrainChatPopup(rect, viewport, zoom)
  const minWidth = Math.min(MIN_WIDTH * zoom, base.width)
  const minHeight = Math.min(MIN_HEIGHT * zoom, base.height)
  let { left, top } = base
  let right = left + base.width, bottom = top + base.height
  if (edge.includes('e')) right = clamp(right + dx, left + minWidth, viewport.w - MARGIN)
  if (edge.includes('s')) bottom = clamp(bottom + dy, top + minHeight, viewport.h - MARGIN)
  if (edge.includes('w')) left = clamp(left + dx, MARGIN, right - minWidth)
  if (edge.includes('n')) top = clamp(top + dy, MARGIN, bottom - minHeight)
  return { left, top, width: right - left, height: bottom - top }
}

/** Initially fit the chat beside its agent, at the same canvas scale. */
export function agentChatPlacement(anchor: Rect, viewport: Viewport, zoom = 1) {
  const margin = MARGIN, gap = 16 * zoom
  const width = Math.min(420 * zoom, Math.max(0, viewport.w - margin * 2))
  const height = Math.min(600 * zoom, Math.max(0, viewport.h - margin * 2))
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
