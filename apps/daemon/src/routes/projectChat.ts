import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ProjectChatSendSchema } from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'

export function registerProjectChatRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get<{Params:{id:string}}>('/api/workspaces/:id/project-chat', req => {
    ctx.workspaces.require(req.params.id)
    const {before} = parseWith(z.object({before:z.string().min(1).max(100).optional()}), req.query)
    return ctx.projectChat.history(req.params.id,before)
  })
  app.post<{Params:{id:string}}>('/api/workspaces/:id/project-chat', req => {
    ctx.workspaces.require(req.params.id)
    return { entry: ctx.projectChat.send(req.params.id,parseWith(ProjectChatSendSchema,req.body)) }
  })
  app.post<{Params:{id:string}}>('/api/workspaces/:id/project-chat/cancel', async req => {
    ctx.workspaces.require(req.params.id)
    await ctx.communications.cancelProjectConversation(req.params.id)
    return { ok: true }
  })
}
