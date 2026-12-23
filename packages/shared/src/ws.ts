import type { AgentPrompt } from './prompts.ts'
import type { AgentActivity } from './activity.ts'
import { z } from 'zod'
import type { AgentDelivery, AgentSession, AgentStatus, ChatMessage, Workspace } from './domain.ts'
import { CLI_PROVIDERS } from './domain.ts'
import type { CanvasRecord } from './domain.ts'
import type { WidgetSummary } from './widgets.ts'
import type { DashboardPlacement } from './dashboard.ts'
import type { SubagentTask } from './subagents.ts'

/* ------------------------------------------------------------------ */
/* Client -> daemon                                                    */
/* ------------------------------------------------------------------ */

export const ClientMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('sessions.sync'), workspaceId: z.string().min(1) }),
  z.object({
    type: z.literal('session.open'),
    workspaceId: z.string().min(1),
    boxId: z.string().min(1),
    title: z.string().max(200),
    color: z.string().max(64),
    provider: z.enum(CLI_PROVIDERS).optional(),
    sessionId: z.string().min(1).optional(),
    newConversation: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('session.use-primary'),
    sessionId: z.string().min(1),
  }),
  z.object({
    type: z.literal('chat.stop'),
    sessionId: z.string().min(1),
  }),
  z.object({
    type: z.literal('chat.send'),
    sessionId: z.string().min(1),
    text: z.string().trim().min(1).max(100_000),
  }),
])
export type ClientMsg = z.infer<typeof ClientMsgSchema>

/* ------------------------------------------------------------------ */
/* Daemon -> client                                                    */
/* ------------------------------------------------------------------ */

export type ServerMsg =
  | { type: 'canvas.changed'; workspaceId: string; records: CanvasRecord[] }
  | { type: 'roles.updated' }
  | { type: 'collaboration.updated'; workspaceId: string }
  | { type: 'hello'; version: string }
  | { type: 'daemon.maintenance'; active: boolean }
  | { type: 'project.chat.updated'; workspaceId: string }
  | { type: 'workspace.updated'; workspace: Workspace }
  | { type: 'workspace.deleted'; workspaceId: string }
  | { type: 'widget.updated'; widget: WidgetSummary; record?: CanvasRecord }
  | { type: 'subagent.updated'; task: SubagentTask; records?: CanvasRecord[]; removedRecordIds?: string[] }
  | { type: 'widget.state.updated'; workspaceId: string; widgetId: string; revision: number }
  | { type: 'dashboard.changed' }
  | { type: 'dashboard.deleted'; dashboardId: string }
  | ({ type: 'dashboard.layout.updated'; dashboardId: string; workspaceId: string; widgetId: string } & DashboardPlacement)
  | { type: 'sessions.synced'; workspaceId: string; states: { boxId: string; status: AgentStatus; activity?: AgentActivity; lastReply?: string; execution?: AgentSession }[] }
  | { type: 'agent.prompt.updated'; prompt: AgentPrompt }
  | { type: 'agent.task.completed'; id: string; workspaceId: string; boxId: string; sessionId: string; title: string; completedAt: number }
  | { type: 'session.activity'; sessionId: string; workspaceId: string; boxId: string; activity: AgentActivity }
  | { type: 'session.execution'; session: AgentSession }
  | { type: 'session.renamed'; session: AgentSession }
  | { type: 'agent.delivery'; delivery: AgentDelivery }
  | { type: 'agent.inbox'; workspaceId: string; boxId: string; paused: boolean }
  | { type: 'context.captured'; workspaceId: string; boxId: string; captureId: string }
  | { type: 'session.opened'; session: AgentSession; conversations?: AgentSession[]; messages: ChatMessage[]; status?: AgentStatus; activity?: AgentActivity; streamingText?: string }
  | { type: 'chat.delta'; sessionId: string; workspaceId: string; boxId: string; text: string }
  | { type: 'chat.stream'; deliveryId?: string; sessionId: string; workspaceId: string; boxId: string; text: string }
  | { type: 'chat.message'; message: ChatMessage; workspaceId: string; boxId: string }
  | {
      type: 'session.status'
      sessionId: string
      workspaceId: string
      boxId: string
      status: AgentStatus
    }
  | { type: 'session.settled'; session: AgentSession; removedRecordIds: string[] }
  | { type: 'session.restored'; session: AgentSession; record: CanvasRecord }
  | { type: 'session.deleted'; sessionId: string; workspaceId: string }
  | { type: 'error'; message: string; workspaceId?: string; boxId?: string; sessionId?: string }

export type ServerMsgType = ServerMsg['type']
