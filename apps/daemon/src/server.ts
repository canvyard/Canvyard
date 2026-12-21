import { RolePresetService } from './services/RolePresetService'
import { TaskBoardService } from './services/TaskBoardService'
import { registerCollaborationRoutes } from './routes/collaboration'
import { ProjectChatService } from './services/ProjectChatService'
import { registerProjectChatRoutes } from './routes/projectChat'
import Fastify, { type FastifyInstance } from 'fastify'
import staticFiles from '@fastify/static'
import websocket from '@fastify/websocket'
import type { ApiErrorResponse, HealthResponse } from '@canvyard/shared'
import { DAEMON_VERSION, type DaemonConfig } from './config'
import type { AppContext } from './context'
import { openDatabase } from './db/connection'
import { CanvasRepo } from './db/repos/canvas'
import { SessionRepo } from './db/repos/sessions'
import { WorkspaceRepo } from './db/repos/workspaces'
import { HttpError } from './errors'
import { EventBus } from './events/bus'
import { WorkspaceFs } from './fs/workspaceFs'
import { registerSessionRoutes } from './routes/sessions'
import { registerWorkspaceRoutes } from './routes/workspaces'
import { registerProjectFileRoutes } from './routes/projectFiles'
import type { AgentRuntimeFactory } from './runtime/AgentRuntime'
import { LocalCliRuntimeFactory } from './runtime/LocalCliRuntime'
import { listLocalAgents } from './runtime/localAgents'
import { SessionManager } from './runtime/SessionManager'
import { QuotaService } from './runtime/quota'
import { WorkspaceService } from './services/WorkspaceService'
import { registerGateway } from './ws/gateway'
import { AgentCommunicationService } from './services/AgentCommunicationService'
import { registerCommunicationRoutes } from './routes/communication'
import { ContextInspectionService } from './services/ContextInspectionService'
import { WidgetService } from './services/WidgetService'
import { registerWidgetRoutes } from './routes/widgets'
import path from 'node:path'
import { WidgetRefreshService, type WidgetRefreshOptions } from './services/WidgetRefreshService'
import { SubagentService } from './services/SubagentService'
import { WidgetActionService, type WidgetActionOptions } from './services/WidgetActionService'
import { registerBridgeRoutes } from './routes/bridge'
import type { CaptureRenderer } from './services/BridgeCaptureService'

export interface CreateAppOptions {
  logger?: boolean
  runtimeFactory?: AgentRuntimeFactory
  quotas?: Pick<QuotaService, 'list'>
  widgetRefresh?: WidgetRefreshOptions
  widgetActions?: WidgetActionOptions
  bridgeCapture?: CaptureRenderer
  webRoot?: string | undefined
  /** Exact HTTPS origin served by a trusted private reverse proxy. */
  allowedOrigin?: string | undefined
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

function configuredOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('CANVYARD_ALLOWED_ORIGIN must be an HTTPS origin without credentials, path, query or fragment.')
  }
  return url.origin
}

/** Preserve loopback access and allow only the explicitly configured proxy origin. */
function isAllowedOrigin(origin: string | undefined, allowedOrigin: string | undefined): boolean {
  if (!origin) return true // curl, tests, same-origin GETs
  try {
    const url = new URL(origin)
    return origin === url.origin && ['http:', 'https:'].includes(url.protocol)
      && (LOCAL_HOSTNAMES.has(url.hostname) || origin === allowedOrigin)
  } catch {
    return false
  }
}

export function createContext(config: DaemonConfig, options: CreateAppOptions = {}): AppContext {
  const db = openDatabase(config.dbPath)
  const bus = new EventBus()
  const canvas = new CanvasRepo(db)
  const roles = new RolePresetService(db, canvas, bus)
  const tasks = new TaskBoardService(db, canvas, bus)
  const workspaces = new WorkspaceService(new WorkspaceRepo(db), new WorkspaceFs(config.workspacesDir), (workspaceId,boxId) => roles.forBox(workspaceId,boxId))
  const sessionRepo = new SessionRepo(db)
  const quotas = options.quotas ?? new QuotaService()
  const communications = new AgentCommunicationService(db, canvas, bus)
  const contextInspection = new ContextInspectionService(db, workspaces, canvas, bus)
  const widgets = new WidgetService(db, canvas, bus, workspaces)
  const subagents = new SubagentService(db, canvas, sessionRepo, communications, bus, workspaces, roles)
  const widgetRefresh = new WidgetRefreshService(db, widgets, workspaces, canvas, bus, path.join(config.dataDir, 'widget-runners'), options.widgetRefresh)
  const widgetActions = new WidgetActionService(db, widgets, workspaces, canvas, bus, path.join(config.dataDir, 'widget-runners'), options.widgetActions)
  const sessions = new SessionManager({
    tasks,
    db,
    bus,
    canvas,
    sessions: sessionRepo,
    workspaces,
    runtimeFactory: options.runtimeFactory ?? new LocalCliRuntimeFactory(),
    quotas,
    communications,
    contextInspection,
    widgets,
    widgetApiOrigin: `http://${config.host}:${config.port}`,
    subagents,
  })
  const projectChat = new ProjectChatService(db, canvas, bus, communications, sessions)
  communications.attach(sessions)
  subagents.attach(sessions)
  return { roles, tasks, projectChat, config, db, bus, workspaces, canvas, sessionRepo, sessions, quotas, communications, contextInspection, widgets, widgetRefresh, widgetActions, subagents }
}

export async function createApp(
  config: DaemonConfig,
  options: CreateAppOptions = {},
): Promise<{ app: FastifyInstance; ctx: AppContext }> {
  const allowedOrigin = configuredOrigin(options.allowedOrigin)
  const ctx = createContext(config, options)
  ctx.workspaces.ensureDefault()

  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 32 * 1024 * 1024 })

  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedOrigin(req.headers.origin, allowedOrigin)) {
      await reply.code(403).send({ error: 'Origin not allowed' } satisfies ApiErrorResponse)
    }
  })

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      const body: ApiErrorResponse = { error: err.message }
      if (err.details !== undefined) body.details = err.details
      return reply.code(err.statusCode).send(body)
    }
    const status = typeof (err as { statusCode?: unknown }).statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : 500
    if (status >= 500) app.log.error(err)
    const message = status >= 500 ? 'Internal error' : err instanceof Error ? err.message : 'Error'
    return reply.code(status).send({ error: message } satisfies ApiErrorResponse)
  })

  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } })

  app.get('/api/health', (): HealthResponse => ({ ok: true, version: DAEMON_VERSION, dataDir: config.dataDir }))
  app.get('/api/agents', () => ({ agents: listLocalAgents() }))
  registerWorkspaceRoutes(app, ctx)
  registerProjectFileRoutes(app, ctx)
  registerSessionRoutes(app, ctx)
  registerGateway(app, ctx)
  registerCommunicationRoutes(app, ctx)
  registerProjectChatRoutes(app, ctx)
  registerCollaborationRoutes(app, ctx)
  registerWidgetRoutes(app, ctx)
  registerBridgeRoutes(app, ctx, options.bridgeCapture)
  if(options.webRoot){
    await app.register(staticFiles,{root:path.resolve(options.webRoot),wildcard:false})
    for(const route of ['/w/:slug','/dashboard'])app.get(route,(_req,reply)=>reply.header('Cache-Control','no-store').sendFile('index.html'))
  }
  ctx.subagents.start()
  ctx.communications.start()
  ctx.widgetRefresh.start()

  // Stop writes before Fastify waits for the action HTTP responses to drain.
  app.addHook('preClose', async () => { await ctx.widgetActions.stop() })
  app.addHook('onClose', async () => {
    ctx.subagents.stop()
    ctx.communications.stop()
    await ctx.widgetRefresh.stop()
    await ctx.sessions.stopAll()
    ctx.projectChat.stop()
    ctx.db.close()
  })

  return { app, ctx }
}
