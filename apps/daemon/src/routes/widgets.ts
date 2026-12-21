import type { FastifyInstance } from 'fastify'
import { DashboardIdSchema, DEFAULT_DASHBOARD_ID, SaveDashboardBodySchema, ApproveWidgetBodySchema, PatchWidgetStateBodySchema, PinWidgetBodySchema, PutDashboardLayoutBodySchema, PutWidgetCoverBodySchema, RunWidgetActionBodySchema, WidgetActionRequestIdSchema, UpdateWidgetRefreshBodySchema } from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'

export function registerWidgetRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/actions', { bodyLimit: 80 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgetActions.run(req.params.id, req.params.widgetId, parseWith(RunWidgetActionBodySchema, req.body))
  })
  app.get<{ Params: { id: string; widgetId: string; requestId: string } }>('/api/workspaces/:id/widgets/:widgetId/actions/:requestId', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgetActions.get(req.params.id, req.params.widgetId, parseWith(WidgetActionRequestIdSchema, req.params.requestId))
  })
  app.patch<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/actions', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { enabled } = parseWith(UpdateWidgetRefreshBodySchema, req.body)
    return { widget: ctx.widgetActions.setEnabled(req.params.id, req.params.widgetId, enabled) }
  })
  app.put<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/cover', { bodyLimit: 3 * 1024 * 1024 }, (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { pngBase64 } = parseWith(PutWidgetCoverBodySchema, req.body)
    return { widget: ctx.widgets.setCover(req.params.id, req.params.widgetId, pngBase64) }
  })
  app.delete<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/cover', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { widget: ctx.widgets.setCover(req.params.id, req.params.widgetId, null) }
  })
  app.get<{ Params: { id: string; widgetId: string }; Querystring: { v?: string } }>('/api/workspaces/:id/widgets/:widgetId/cover', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
    const cover = ctx.widgets.getCover(req.params.id, req.params.widgetId, req.query.v)
    return reply.type('image/png').send(cover.png)
  })
  app.put<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/dashboard-layout', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { layout, dashboardId } = parseWith(PutDashboardLayoutBodySchema, req.body)
    return ctx.widgets.setDashboardLayout(req.params.id, req.params.widgetId, layout, dashboardId)
  })
  app.get<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/state', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgets.getState(req.params.id, req.params.widgetId)
  })
  app.patch<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/state', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { patch } = parseWith(PatchWidgetStateBodySchema, req.body)
    return ctx.widgets.patchState(req.params.id, req.params.widgetId, patch)
  })
  app.get('/api/dashboards', (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgets.dashboards()
  })
  app.post('/api/dashboards', (req, reply) => {
    reply.code(201)
    return { dashboard: ctx.widgets.createDashboard(parseWith(SaveDashboardBodySchema, req.body).name) }
  })
  app.patch<{ Params: { dashboardId: string } }>('/api/dashboards/:dashboardId', req => ({
    dashboard: ctx.widgets.renameDashboard(req.params.dashboardId, parseWith(SaveDashboardBodySchema, req.body).name),
  }))
  app.delete<{ Params: { dashboardId: string } }>('/api/dashboards/:dashboardId', (req, reply) => {
    ctx.widgets.deleteDashboard(req.params.dashboardId)
    return reply.code(204).send()
  })
  app.get<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/dashboards', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgets.widgetDashboards(req.params.id, req.params.widgetId)
  })
  app.get<{ Querystring: { dashboardId?: string } }>('/api/dashboard/widgets', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return ctx.widgets.dashboard(parseWith(DashboardIdSchema, req.query.dashboardId ?? DEFAULT_DASHBOARD_ID))
  })
  app.patch<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/pin', req => {
    const body = parseWith(PinWidgetBodySchema, req.body)
    return { widget: ctx.widgets.setPinned(req.params.id, req.params.widgetId, body.pinned, undefined, body.dashboardId), ...ctx.widgets.widgetDashboards(req.params.id, req.params.widgetId) }
  })
  app.post<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/refresh', async req => ({
    widget: await ctx.widgetRefresh.refresh(req.params.id, req.params.widgetId),
  }))
  app.patch<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/refresh', req => {
    const body = parseWith(UpdateWidgetRefreshBodySchema, req.body)
    return { widget: ctx.widgetRefresh.setEnabled(req.params.id, req.params.widgetId, body.enabled) }
  })
  app.get<{ Params: { id: string } }>('/api/workspaces/:id/widgets', req => {
    ctx.workspaces.require(req.params.id)
    return ctx.widgets.list(req.params.id)
  })
  app.get<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId', (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { widget: ctx.widgets.get(req.params.id, req.params.widgetId) }
  })
  app.post<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/approve', req => {
    const body = parseWith(ApproveWidgetBodySchema, req.body)
    return ctx.widgets.approve(req.params.id, req.params.widgetId, body.schema)
  })
  app.post<{ Params: { id: string; widgetId: string } }>('/api/workspaces/:id/widgets/:widgetId/dismiss', req => ({
    widget: ctx.widgets.dismiss(req.params.id, req.params.widgetId),
  }))
}
