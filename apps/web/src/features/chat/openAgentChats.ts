export type ChatWindowAction = { type: 'open' | 'focus' | 'toggle' | 'close'; boxId: string } | { type: 'clear' }

/** IDs are ordered from back to front; opening an existing chat only raises it. */
export function updateOpenAgentChats(ids: string[], action: ChatWindowAction): string[] {
  if (action.type === 'clear') return ids.length ? [] : ids
  const exists = ids.includes(action.boxId)
  if (action.type === 'close' || (action.type === 'toggle' && exists)) {
    return exists ? ids.filter(id => id !== action.boxId) : ids
  }
  if (action.type === 'focus' && !exists) return ids
  if (ids.at(-1) === action.boxId) return ids
  return [...ids.filter(id => id !== action.boxId), action.boxId]
}
