import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  SESSION_LIFECYCLES,
  PromptResponseSchema,
  type ListSessionsResponse,
  type SessionHistoryResponse,
  type SettleResponse,
  type RestoreSessionResponse,
} from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'

const ListQuerySchema = z.object({ status: z.enum(SESSION_LIFECYCLES).default('settled') })
const SettleBoxBodySchema = z.object({
  title: z.string().max(200).default('Agent'),
  color: z.string().max(64).default('violet'),
})

export function registerSessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.delete<{ Params: { id: string; boxId: string; sessionId: string } }>(
    '/api/workspaces/:id/boxes/:boxId/conversations/:sessionId',
    req => ctx.sessions.deleteConversation(req.params.id, req.params.boxId, req.params.sessionId),
  )

  app.post<{ Params: { id: string } }>('/api/sessions/:id/fork', async req => {
    const { messageId } = parseWith(z.object({ messageId: z.string().min(1).max(256) }).strict(), req.body)
    const { session } = ctx.sessions.history(req.params.id)
    const snapshot = await ctx.sessions.openConversation({ workspaceId: session.workspaceId, boxId: session.boxId,
      title: session.title, color: session.color, newConversation: true, forkFrom: { sessionId: session.id, messageId } })
    ctx.bus.publish({ type: 'session.opened', ...snapshot })
    return snapshot
  })

  app.patch<{ Params: { id: string } }>('/api/sessions/:id', req => {
    const body = parseWith(z.object({ conversationTitle: z.string().trim().min(1).max(80).transform(title => title.replace(/\s+/g, ' ')) }).strict(), req.body)
    return ctx.sessions.renameConversation(req.params.id, body.conversationTitle)
  })

  app.get<{ Params: { id: string } }>('/api/sessions/:id/commands', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.sessions.listCommands(req.params.id)
  })
  app.get<{ Params: { id: string; boxId: string } }>('/api/workspaces/:id/boxes/:boxId/prompts', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.sessions.listPrompts(req.params.id, req.params.boxId)
  })
  app.post<{ Params: { id: string; boxId: string; promptId: string } }>('/api/workspaces/:id/boxes/:boxId/prompts/:promptId', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.sessions.respondPrompt(req.params.id, req.params.boxId, req.params.promptId, parseWith(PromptResponseSchema, req.body))
  })
  app.get<{ Params: { id: string; boxId: string } }>('/api/workspaces/:id/boxes/:boxId/native-controls', req => ctx.sessions.nativeControls(req.params.id, req.params.boxId))
  app.post<{ Params: { id: string; boxId: string } }>('/api/workspaces/:id/boxes/:boxId/native-controls', req => {
    const body = parseWith(z.discriminatedUnion('action', [
      z.object({ action: z.literal('send'), requestId: z.uuid(), text: z.string().trim().min(1).max(20_000) }).strict(),
      z.object({ action: z.literal('stop'), requestId: z.uuid() }).strict(),
    ]), req.body)
    return ctx.sessions.controlNative(req.params.id, req.params.boxId, body)
  })
  app.get<{ Params: { id: string } }>('/api/workspaces/:id/sessions', (req): ListSessionsResponse => {
    ctx.workspaces.require(req.params.id)
    const { status } = parseWith(ListQuerySchema, req.query)
    return { sessions: ctx.sessionRepo.listByWorkspace(req.params.id, status) }
  })

  app.get<{ Params: { id: string } }>('/api/sessions/:id/messages', (req): SessionHistoryResponse =>
    ctx.sessions.history(req.params.id),
  )

  app.post<{ Params: { id: string } }>('/api/sessions/:id/settle', (req): Promise<SettleResponse> =>
    ctx.sessions.settle(req.params.id),
  )

  app.post<{ Params: { id: string } }>('/api/sessions/:id/restore', (req): RestoreSessionResponse =>
    ctx.sessions.restore(req.params.id),
  )

  app.post<{ Params: { id: string; boxId: string } }>(
    '/api/workspaces/:id/boxes/:boxId/settle',
    (req): Promise<SettleResponse> => {
      const body = parseWith(SettleBoxBodySchema, req.body ?? {})
      const { session } = ctx.sessions.open({
        workspaceId: req.params.id,
        boxId: req.params.boxId,
        title: body.title,
        color: body.color,
      })
      return ctx.sessions.settle(session.id)
    },
  )

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', (req, reply) => {
    ctx.sessions.delete(req.params.id)
    void reply.code(204).send()
  })
}
