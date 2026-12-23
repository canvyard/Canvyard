import type { RolePresetService } from './services/RolePresetService'
import type { TaskBoardService } from './services/TaskBoardService'
import type { ProjectChatService } from './services/ProjectChatService'
import type { CanvasRepo } from './db/repos/canvas'
import type { SessionRepo } from './db/repos/sessions'
import type { Db } from './db/connection'
import type { EventBus } from './events/bus'
import type { SessionManager } from './runtime/SessionManager'
import type { WorkspaceService } from './services/WorkspaceService'
import type { DaemonConfig } from './config'
import type { QuotaService } from './runtime/quota'
import type { AgentCommunicationService } from './services/AgentCommunicationService'
import type { ContextInspectionService } from './services/ContextInspectionService'
import type { WidgetService } from './services/WidgetService'
import type { WidgetRefreshService } from './services/WidgetRefreshService'
import type { WidgetActionService } from './services/WidgetActionService'
import type { SubagentService } from './services/SubagentService'
import type { MaintenanceGate } from './updates/maintenance'

/** Everything route and gateway handlers need, wired once at startup. */
export interface AppContext {
  maintenance: MaintenanceGate
  roles: RolePresetService
  tasks: TaskBoardService
  config: DaemonConfig
  db: Db
  bus: EventBus
  workspaces: WorkspaceService
  canvas: CanvasRepo
  sessionRepo: SessionRepo
  sessions: SessionManager
  quotas: Pick<QuotaService, 'list'>
  projectChat: ProjectChatService
  communications: AgentCommunicationService
  contextInspection: ContextInspectionService
  widgets: WidgetService
  widgetRefresh: WidgetRefreshService
  widgetActions: WidgetActionService
  subagents: SubagentService
}
