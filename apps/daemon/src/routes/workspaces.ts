import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  CanvasChangesBodySchema,
  CreateWorkspaceBodySchema,
  PutContextBodySchema,
  PutProjectEnvBodySchema,
  PutSubcontextBodySchema,
  UpdateWorkspaceBodySchema,
  CLI_PROVIDERS,
  HermesProfileSchema,
  type CanvasSnapshotResponse,
  type ContextResponse,
  type EffectiveContextResponse,
  type ListSubcontextsResponse,
  type ListWorkspacesResponse,
  type SubcontextResponse,
  type WorkspaceResponse,
} from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'
import { browseLocalFolder } from '../fs/localProjects'
import { findLocalCli } from '../runtime/localAgents'
import { hermesProfileRegistry, resolveHermesProfile } from '../runtime/hermesProfiles'
import { ModelCatalog } from '../runtime/modelCatalog'

interface IdParams {
  id: string
}

const SubcontextQuerySchema = z.object({
  name: z.string().trim().max(120).optional(),
})

export function registerWorkspaceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const catalogs = new ModelCatalog()
  app.get('/api/agents/hermes/profiles', (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!findLocalCli('hermes')) return {profiles:[], current:'', message:'Hermes is not installed.'}
    const registry = hermesProfileRegistry()
    return {profiles:registry.profiles, current:registry.current}
  })
  app.get<{ Params: { id: string; provider: string } }>('/api/workspaces/:id/agents/:provider/quota', async req => {
    const provider = parseWith(z.enum(CLI_PROVIDERS), req.params.provider)
    const query = parseWith(z.object({ refresh: z.enum(['true', 'false']).optional() }), req.query)
    return ctx.quotas.list(provider, ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id)), query.refresh === 'true')
  })
  app.get<{ Params: { id: string; provider: string } }>('/api/workspaces/:id/agents/:provider/models', async req => {
    const provider = parseWith(z.enum(CLI_PROVIDERS), req.params.provider)
    const query = parseWith(z.object({ refresh: z.enum(['true', 'false']).optional() }), req.query)
    const selection = parseWith(z.object({profile:HermesProfileSchema.optional()}), req.query)
    const workspace = ctx.workspaces.require(req.params.id)
    return catalogs.list(provider, ctx.workspaces.dirFor(workspace), query.refresh === 'true', selection.profile ?? workspace.hermesProfile ?? '')
  })
  app.get('/api/local-folders', req => {
    const query = parseWith(z.object({ path: z.string().trim().min(1).max(4096).optional() }), req.query)
    return browseLocalFolder(query.path)
  })
  app.get('/api/workspaces', (): ListWorkspacesResponse => ({ workspaces: ctx.workspaces.list() }))

  app.post('/api/workspaces', (req, reply): WorkspaceResponse => {
    const body = parseWith(CreateWorkspaceBodySchema, req.body)
    reply.code(201)
    return { workspace: ctx.workspaces.create(body.name, undefined, body.projectDir ?? null) }
  })

  app.delete<{ Params: IdParams }>('/api/workspaces/:id', (req, reply) => {
    const workspace = ctx.workspaces.require(req.params.id)
    ctx.sessions.assertProjectChangeAllowed(workspace.id, 'deleting it')
    ctx.widgetRefresh.projectChanged(workspace.id)
    ctx.widgetActions.projectChanged(workspace.id)
    ctx.communications.projectChanged(workspace.id)
    ctx.sessions.forgetWorkspace(workspace.id)
    ctx.workspaces.delete(workspace.id)
    ctx.bus.publish({ type: 'workspace.deleted', workspaceId: workspace.id })
    ctx.bus.publish({ type: 'dashboard.changed' })
    return reply.code(204).send()
  })

  app.patch<{ Params: IdParams }>('/api/workspaces/:id', (req): WorkspaceResponse => {
    const body = parseWith(UpdateWorkspaceBodySchema, req.body)
    const previous = ctx.workspaces.require(req.params.id)
    if (body.projectDir !== undefined && body.projectDir !== previous.projectDir) ctx.sessions.assertProjectChangeAllowed(previous.id)
    if (body.hermesModel !== undefined && body.hermesModel !== previous.hermesModel) ctx.sessions.assertProjectChangeAllowed(previous.id, 'changing the project Hermes model')
    if (body.hermesProfile !== undefined && body.hermesProfile !== previous.hermesProfile) {
      ctx.sessions.assertProjectChangeAllowed(previous.id, 'changing the project Hermes profile')
      if (body.hermesProfile) resolveHermesProfile(body.hermesProfile)
    }
    const workspace = ctx.workspaces.update(req.params.id, body)
    if (workspace.projectDir !== previous.projectDir) {
      ctx.widgetRefresh.projectChanged(workspace.id)
      ctx.widgetActions.projectChanged(workspace.id)
      ctx.communications.projectChanged(workspace.id)
      ctx.sessions.resetWorkspaceProject(workspace.id)
    }
    if (body.projectDir !== undefined || body.name !== undefined || body.background !== undefined || body.hermesModel !== undefined || body.hermesProfile !== undefined) ctx.bus.publish({ type: 'workspace.updated', workspace })
    return { workspace }
  })

  app.get<{ Params: IdParams }>('/api/workspaces/:id/context', (req): ContextResponse =>
    ctx.workspaces.readContext(req.params.id),
  )

  app.get<{ Params: IdParams }>('/api/workspaces/:id/env', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.workspaces.readEnv(req.params.id)
  })

  app.put<{ Params: IdParams }>('/api/workspaces/:id/env', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const body = parseWith(PutProjectEnvBodySchema, req.body)
    return ctx.workspaces.writeEnv(req.params.id, body.content)
  })

  app.put<{ Params: IdParams }>('/api/workspaces/:id/context', (req): ContextResponse => {
    const body = parseWith(PutContextBodySchema, req.body)
    return ctx.workspaces.writeContext(req.params.id, body.content)
  })

  app.get<{ Params: IdParams }>('/api/workspaces/:id/subcontexts', (req): ListSubcontextsResponse =>
    ctx.workspaces.listSubcontexts(req.params.id),
  )

  app.get<{ Params: { id: string; subSlug: string } }>(
    '/api/workspaces/:id/subcontexts/:subSlug',
    (req): SubcontextResponse => {
      const query = parseWith(SubcontextQuerySchema, req.query)
      return {
        subcontext: ctx.workspaces.readSubcontext(req.params.id, req.params.subSlug, query.name),
      }
    },
  )

  app.put<{ Params: { id: string; subSlug: string } }>(
    '/api/workspaces/:id/subcontexts/:subSlug',
    (req): SubcontextResponse => {
      const body = parseWith(PutSubcontextBodySchema, req.body)
      return {
        subcontext: ctx.workspaces.writeSubcontext(req.params.id, req.params.subSlug, body.content),
      }
    },
  )

  app.get<{ Params: { id: string; boxId: string } }>(
    '/api/workspaces/:id/boxes/:boxId/context',
    (req): EffectiveContextResponse =>
      ctx.workspaces.resolveBoxEffectiveContext(req.params.id, req.params.boxId, ctx.canvas),
  )

  app.get<{ Params: { id: string; boxId: string } }>('/api/workspaces/:id/boxes/:boxId/soul', req =>
    ctx.workspaces.readSoul(req.params.id, req.params.boxId, ctx.canvas),
  )
  app.put<{ Params: { id: string; boxId: string } }>('/api/workspaces/:id/boxes/:boxId/soul', req => {
    const body = parseWith(PutContextBodySchema, req.body)
    return ctx.workspaces.writeSoul(req.params.id, req.params.boxId, body.content, ctx.canvas)
  })

  app.get<{Params:{id:string;boxId:string}}>('/api/workspaces/:id/boxes/:boxId/context-inspection',req=>ctx.contextInspection.inspect(req.params.id,req.params.boxId))
  app.get<{Params:{id:string;boxId:string;captureId:string}}>('/api/workspaces/:id/boxes/:boxId/context-captures/:captureId',req=>ctx.contextInspection.get(req.params.id,req.params.boxId,req.params.captureId))

  app.get<{ Params: IdParams }>('/api/workspaces/:id/canvas', (req): CanvasSnapshotResponse => {
    ctx.workspaces.require(req.params.id)
    const snapshot = ctx.canvas.getSnapshot(req.params.id)
    return { ...snapshot, records: snapshot.records.map(record => ctx.workspaces.withAgentSoul(req.params.id, record, ctx.canvas)) }
  })

  app.post<{ Params: IdParams }>('/api/workspaces/:id/canvas/changes', async (req) => {
    ctx.workspaces.require(req.params.id)
    const body = parseWith(CanvasChangesBodySchema, req.body)
    const widgetMembershipChanged = body.put.some(record => {
      const previous = ctx.canvas.getRecord(req.params.id, record.id)
      return (record['type'] === 'widget-box') !== (previous?.['type'] === 'widget-box')
    }) || body.removed.some(id => ctx.canvas.getRecord(req.params.id, id)?.['type'] === 'widget-box')
    ctx.workspaces.syncAgentSouls(req.params.id, body.put, ctx.canvas)
    const result = ctx.canvas.applyChanges(req.params.id, { ...body, put: body.put.map(record => ctx.widgets.canonicalRecord(req.params.id, record)) })
    ctx.widgetActions.canvasChanged()
    ctx.workspaces.ensurePaneFiles(req.params.id, body.put)
    ctx.sessions.canvasChanged(req.params.id)
    ctx.communications.canvasChanged(req.params.id)
    await ctx.subagents.canvasChanged(req.params.id)
    if (widgetMembershipChanged) ctx.bus.publish({ type: 'dashboard.changed' })
    return result
  })
}
