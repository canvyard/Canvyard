import type { ClientMsg, ServerMsg } from '@canvyard/shared'

export type SocketConnectionState = 'connecting' | 'connected' | 'disconnected'
export type ServerMsgListener = (msg: ServerMsg) => void
export type ConnectionListener = (state: SocketConnectionState) => void

/**
 * Reconnecting WebSocket client for `/ws`. Buffers outgoing messages sent while
 * connecting so clicking a Canvyard right as the page loads never drops `session.open`.
 */
export class DaemonSocket {
  private ws: WebSocket | null = null
  private state: SocketConnectionState = 'disconnected'
  private reconnectTimer: number | null = null
  private connectTimer: number | null = null
  private closedExplicitly = false
  private attempt = 0
  private readonly outbox: string[] = []
  private readonly msgListeners = new Set<ServerMsgListener>()
  private readonly stateListeners = new Set<ConnectionListener>()

  getState(): SocketConnectionState {
    return this.state
  }

  connect(): void {
    this.closedExplicitly = false
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.setState('connecting')
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`)
    this.ws = ws
    // A proxy/daemon restart can leave an upgrade pending without a close event.
    // Retire that attempt so CONNECTING cannot suppress every subsequent retry.
    this.connectTimer = window.setTimeout(() => this.connectionLost(ws, true), 10_000)

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.clearConnectTimer()
      this.attempt = 0
      this.setState('connected')
      while (this.outbox.length > 0) {
        const next = this.outbox.shift()
        if (next !== undefined) ws.send(next)
      }
    })

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      if (typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data) as ServerMsg
        for (const listener of this.msgListeners) listener(msg)
      } catch {
        // ignore malformed frame
      }
    })

    ws.addEventListener('close', () => {
      this.connectionLost(ws)
    })

    ws.addEventListener('error', () => {
      this.connectionLost(ws, true)
    })
  }

  disconnect(): void {
    this.closedExplicitly = true
    this.clearConnectTimer()
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.ws?.close()
    this.ws = null
    this.setState('disconnected')
  }

  send(msg: ClientMsg): void {
    const payload = JSON.stringify(msg)
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(payload)
      return
    }
    if (this.outbox.length < 64) this.outbox.push(payload)
    if (!this.closedExplicitly) this.connect()
  }

  subscribe(listener: ServerMsgListener): () => void {
    this.msgListeners.add(listener)
    return () => this.msgListeners.delete(listener)
  }

  onStateChange(listener: ConnectionListener): () => void {
    this.stateListeners.add(listener)
    listener(this.state)
    return () => this.stateListeners.delete(listener)
  }

  private setState(next: SocketConnectionState): void {
    if (this.state === next) return
    this.state = next
    for (const listener of this.stateListeners) listener(next)
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer)
    this.connectTimer = null
  }

  private connectionLost(ws: WebSocket, close = false): void {
    if (this.ws !== ws) return
    this.ws = null
    this.clearConnectTimer()
    this.setState('disconnected')
    if (close) ws.close()
    if (!this.closedExplicitly) this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return
    const delay = Math.min(4000, 350 * 2 ** this.attempt++)
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }
}

// Keep the one page-owned connection when Vite replaces its importing modules.
export const daemonSocket: DaemonSocket = import.meta.hot?.data.daemonSocket ?? new DaemonSocket()
if (import.meta.hot) import.meta.hot.data.daemonSocket = daemonSocket
