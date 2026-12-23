import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { ClientMsgSchema, type ClientMsg, type ServerMsg } from '@canvyard/shared'
import type { AppContext } from '../context'
import { DAEMON_VERSION } from '../config'
import { HttpError } from '../errors'
import { randomUUID } from 'node:crypto'

function send(socket: WebSocket, msg: ServerMsg): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
}

/**
 * Single WebSocket endpoint. Requests are handled per socket; live events
 * from the bus are broadcast to every connected client (the client filters
 * by workspace). The daemon is single-user and loopback-only.
 */
export function registerGateway(app: FastifyInstance, ctx: AppContext): void {
  const clients = new Set<WebSocket>()

  const unsubscribe = ctx.bus.subscribe((event) => {
    const payload = JSON.stringify(event)
    for (const socket of clients) {
      if (socket.readyState === socket.OPEN) socket.send(payload)
    }
  })
  app.addHook('onClose', () => {
    unsubscribe()
    for (const socket of clients) socket.close(1001, 'daemon shutting down')
  })

  const handle = async (socket: WebSocket, msg: ClientMsg): Promise<void> => {
    switch (msg.type) {
      case 'sessions.sync':
        send(socket, { type: 'sessions.synced', workspaceId: msg.workspaceId, states: ctx.sessions.states(msg.workspaceId) })
        return
      case 'session.open': {
        ctx.bus.publish({ type: 'session.opened', ...await ctx.sessions.openConversation(msg) })
        return
      }
      case 'chat.send':
        ctx.sessions.send(msg.sessionId, msg.text)
        return
      case 'session.use-primary':
        ctx.sessions.usePrimary(msg.sessionId)
        return
      case 'chat.stop':
        await ctx.sessions.stop(msg.sessionId)
        return
    }
  }

  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket)
    send(socket, { type: 'hello', version: DAEMON_VERSION })

    socket.on('message', async (raw) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw.toString())
      } catch {
        send(socket, { type: 'error', message: 'Malformed JSON' })
        return
      }
      const result = ClientMsgSchema.safeParse(parsed)
      if (!result.success) {
        send(socket, { type: 'error', message: 'Invalid message' })
        return
      }
      try {
        const operation = `ws:${randomUUID()}`
        ctx.maintenance.admit(operation)
        try {await handle(socket, result.data)} finally {ctx.maintenance.release(operation)}
      } catch (err) {
        const message = err instanceof HttpError ? err.message : 'Internal error'
        if (!(err instanceof HttpError)) app.log.error(err)
        const request = result.data
        const scope = request.type === 'session.open' ? { workspaceId: request.workspaceId, boxId: request.boxId }
          : 'sessionId' in request ? { sessionId: request.sessionId } : { workspaceId: request.workspaceId }
        send(socket, { type: 'error', message, ...scope })
      }
    })
    socket.on('close', () => clients.delete(socket))
  })
}
