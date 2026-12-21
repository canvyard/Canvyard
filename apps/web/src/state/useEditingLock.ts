import { useSyncExternalStore } from 'react'
import { editingLocks, type EditingSurface } from './editingLocks'

export function subscribeEditingLocks(listener: () => void) {
  const unsubscribe = editingLocks.subscribe(listener)
  window.addEventListener('storage', listener)
  return () => { unsubscribe(); window.removeEventListener('storage', listener) }
}

export function useEditingLock(surface: EditingSurface, id: string) {
  const locked = useSyncExternalStore(subscribeEditingLocks, () => editingLocks.get(surface, id))
  return [locked, (value: boolean) => editingLocks.set(surface, id, value)] as const
}
