import type { ServerMsg } from '@canvyard/shared'

export type BusListener = (event: ServerMsg) => void

/**
 * In-process event bus. Everything that changes live state (session
 * manager today, the MCP server in Phase 2) publishes here; the WebSocket
 * gateway forwards events to connected clients.
 */
export class EventBus {
  private readonly listeners = new Set<BusListener>()

  subscribe(listener: BusListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  publish(event: ServerMsg): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('[bus] listener failed', err)
      }
    }
  }
}
