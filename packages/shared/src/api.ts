import { z } from 'zod'
import {
  AgentModelSettingsSchema,
  HermesProfileSchema,
  BackgroundStyleSchema,
  CanvasRecordSchema,
  type AgentSession,
  type CanvasRecord,
  type ChatMessage,
  type EffectiveContext,
  type SubcontextSummary,
  type Workspace,
  type MarkdownContextFile,
} from './domain.ts'

/* ------------------------------------------------------------------ */
/* Request bodies (validated by the daemon)                            */
/* ------------------------------------------------------------------ */

export const CreateWorkspaceBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  projectDir: z.string().trim().min(1).max(4096).nullable().optional(),
})
export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBodySchema>

export const UpdateWorkspaceBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    projectDir: z.string().trim().min(1).max(4096).nullable().optional(),
    background: BackgroundStyleSchema.optional(),
    hermesModel: AgentModelSettingsSchema.shape.model.removeDefault().optional(),
    hermesProfile: HermesProfileSchema.optional(),
    touchOpened: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.projectDir !== undefined || v.background !== undefined || v.hermesModel !== undefined || v.hermesProfile !== undefined || v.touchOpened, {
    message: 'Nothing to update',
  })
export type UpdateWorkspaceBody = z.infer<typeof UpdateWorkspaceBodySchema>

export const CanvasChangesBodySchema = z.object({
  /** Serialized canvas schema associated with the document records. */
  schema: z.record(z.string(), z.unknown()),
  put: z.array(CanvasRecordSchema).max(10_000),
  removed: z.array(z.string().min(1).max(256)).max(10_000),
})
export type CanvasChangesBody = z.infer<typeof CanvasChangesBodySchema>

export const PutContextBodySchema = z.object({
  content: z.string().max(1_000_000),
})
export type PutContextBody = z.infer<typeof PutContextBodySchema>

export const PutProjectEnvBodySchema = z.object({
  content: z.string().max(1_000_000),
})
export type PutProjectEnvBody = z.infer<typeof PutProjectEnvBodySchema>

export const PutSubcontextBodySchema = z.object({
  content: z.string().max(1_000_000),
})
export type PutSubcontextBody = z.infer<typeof PutSubcontextBodySchema>

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

export interface HealthResponse {
  ok: true
  version: string
  dataDir: string
}

export interface ListWorkspacesResponse {
  workspaces: Workspace[]
}

export interface WorkspaceResponse {
  workspace: Workspace
}

export interface CanvasSnapshotResponse {
  /** `null` for a workspace that has never been saved. */
  schema: Record<string, unknown> | null
  records: CanvasRecord[]
}

export interface ContextResponse {
  content: string
  path: string
  projectSources?: MarkdownContextFile[]
}

export interface ProjectEnvResponse {
  content: string
  path: string
  exists: boolean
}

export interface ListSubcontextsResponse {
  workspaceDir: string
  contextPath: string
  subcontextsDir: string
  subcontexts: SubcontextSummary[]
}

export interface SubcontextResponse {
  subcontext: SubcontextSummary
}

export type EffectiveContextResponse = EffectiveContext

export interface ListSessionsResponse {
  sessions: AgentSession[]
}

export interface SessionHistoryResponse {
  session: AgentSession
  messages: ChatMessage[]
}

export interface SettleResponse {
  session: AgentSession
  removedRecordIds: string[]
}

export interface RestoreSessionResponse {
  session: AgentSession
  record: CanvasRecord
}

export interface ApiErrorResponse {
  error: string
  details?: unknown
}
