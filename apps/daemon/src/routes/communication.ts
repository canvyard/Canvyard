import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { AgentActionSchema } from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'
import { notFound } from '../errors'

type Params = { id: string; boxId: string }
export function registerCommunicationRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get<{ Params: { id: string } }>('/api/workspaces/:id/subagents', req => {
    ctx.workspaces.require(req.params.id)
    return ctx.subagents.list(req.params.id)
  })
  app.get<{Params:{id:string}}>('/api/workspaces/:id/communication-activity', req => {
    ctx.workspaces.require(req.params.id)
    return ctx.communications.activity(req.params.id)
  })
  app.get<{Params:{id:string}}>('/api/workspaces/:id/communication-counts', req => {
    ctx.workspaces.require(req.params.id)
    return { counts: ctx.communications.counts(req.params.id) }
  })
  app.get<{Params:Params}>('/api/workspaces/:id/boxes/:boxId/communication', req => ctx.communications.state(req.params.id, req.params.boxId))
  app.get<{Params:Params & {peerBoxId:string}}>('/api/workspaces/:id/boxes/:boxId/conversation/:peerBoxId', req => {
    const {before}=parseWith(z.object({before:z.string().min(1).max(100).optional()}),req.query)
    return ctx.communications.conversation(req.params.id,req.params.boxId,req.params.peerBoxId,before)
  })
  app.post<{Params:Params}>('/api/workspaces/:id/boxes/:boxId/communication', req => {
    const body = parseWith(AgentActionSchema.extend({ requestId: z.string().min(1).max(100) }), req.body)
    return { delivery: ctx.communications.enqueue(req.params.id, req.params.boxId, { to: body.to, kind: body.kind, message: body.message }, 'user', `${req.params.id}:${body.requestId}`) }
  })
  app.post<{Params:Params & {peerBoxId:string}}>('/api/workspaces/:id/boxes/:boxId/conversation/:peerBoxId/cancel', async req => {
    ctx.workspaces.require(req.params.id)
    await ctx.communications.cancelConversation(req.params.id, req.params.boxId, req.params.peerBoxId)
    return { ok: true }
  })
  app.patch<{Params:Params}>('/api/workspaces/:id/boxes/:boxId/inbox', req => {
    ctx.communications.box(req.params.id, req.params.boxId)
    const { paused } = parseWith(z.object({paused:z.boolean()}), req.body)
    ctx.communications.pause(req.params.id, req.params.boxId, paused)
    return { paused }
  })
  app.post<{Params:Params & {deliveryId:string}}>('/api/workspaces/:id/boxes/:boxId/deliveries/:deliveryId', req => {
    const { action } = parseWith(z.object({action:z.enum(['cancel','retry'])}),req.body)
    ctx.communications[action](req.params.id,req.params.boxId,req.params.deliveryId)
    return { ok:true }
  })
  app.get<{Params:Params & {deliveryId:string}}>('/api/workspaces/:id/boxes/:boxId/deliveries/:deliveryId/context',req=>{
    const {id,boxId,deliveryId}=req.params
    ctx.communications.box(id,boxId)
    const delivery=ctx.communications.get(deliveryId)
    if(!delivery||delivery.workspaceId!==id||(delivery.fromBoxId!==boxId&&delivery.toBoxId!==boxId))throw notFound('Delivery')
    return {delivery,...ctx.contextInspection.delivery(id,delivery.fromBoxId,delivery.toBoxId,deliveryId)}
  })
}
