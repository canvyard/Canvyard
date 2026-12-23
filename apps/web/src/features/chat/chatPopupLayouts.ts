import type { ChatPopupRect } from './agentChatPlacement'

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>
// v2 stores canvas offsets from the agent, rather than absolute screen pixels.
const storageKey = (workspaceId: string) => `agent-chat-layouts:v2:${workspaceId}`

function parseRect(value: unknown): ChatPopupRect | null {
  if (!value || typeof value !== 'object') return null
  const { left, top, width, height } = value as ChatPopupRect
  if (![left, top, width, height].every(number => typeof number === 'number' && Number.isFinite(number)) || width <= 0 || height <= 0) return null
  return { left, top, width, height }
}

function readLayouts(key: string, storage?: LayoutStorage): Record<string, ChatPopupRect> {
  try {
    const saved: unknown = JSON.parse((storage ?? window.localStorage).getItem(key) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved).flatMap(([boxId, value]) => {
      const rect = parseRect(value)
      return rect ? [[boxId, rect]] : []
    }))
  } catch { return {} }
}

export function loadChatPopupLayouts(workspaceId: string, storage?: LayoutStorage): Record<string, ChatPopupRect> {
  return readLayouts(storageKey(workspaceId), storage)
}

/** Converted once the agent's screen position and zoom are known. */
export function loadLegacyChatPopupLayouts(workspaceId: string, storage?: LayoutStorage): Record<string, ChatPopupRect> {
  return readLayouts(`agent-chat-layouts:v1:${workspaceId}`, storage)
}

export function saveChatPopupLayout(workspaceId: string, boxId: string, rect: ChatPopupRect, storage?: LayoutStorage): void {
  try {
    const target = storage ?? window.localStorage
    // Merge the latest saved data so another tab's agents are preserved.
    target.setItem(storageKey(workspaceId), JSON.stringify({ ...loadChatPopupLayouts(workspaceId, target), [boxId]: rect }))
  } catch { /* The component keeps its in-memory layout when storage is unavailable. */ }
}
