export type EditingSurface = 'canvas' | 'dashboard'
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

/** Local editing preferences; live updates from the daemon remain enabled. */
export class EditingLocks {
  private fallback = new Map<string, boolean>()
  private listeners = new Set<() => void>()
  private storage: () => Storage

  constructor(storage: () => Storage = () => window.localStorage) { this.storage = storage }

  get(surface: EditingSurface, id: string): boolean {
    const key = this.key(surface, id)
    if (this.fallback.has(key)) return this.fallback.get(key)!
    try { return this.storage().getItem(key) === 'true' } catch { return false }
  }

  set(surface: EditingSurface, id: string, locked: boolean) {
    const key = this.key(surface, id)
    try {
      this.storage().setItem(key, String(locked))
      this.fallback.delete(key)
    } catch { this.fallback.set(key, locked) }
    this.listeners.forEach(listener => listener())
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private key(surface: EditingSurface, id: string) { return `editing-lock:v1:${surface}:${id}` }
}

export const editingLocks = new EditingLocks()
