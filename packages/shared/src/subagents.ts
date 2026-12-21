import type { AgentActivity } from './activity.ts'
import { z } from 'zod'
import type { CanvasRecord } from './domain.ts'

export const DelegationSchema = z.object({
  key: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(120),
  task: z.string().trim().min(1).max(20_000),
}).strict()
export type Delegation = z.infer<typeof DelegationSchema>
export const DelegationActionSchema = DelegationSchema.extend({ requestId: z.string().min(1) })
export type SubagentStatus = 'queued' | 'running' | 'completed' | 'needs_attention' | 'cancelled' | 'unknown'
export type NativeSubagentProvider = 'codex' | 'claude' | 'agy' | 'hermes'
export interface SubagentTask {
  id: string; workspaceId: string; parentBoxId: string; childBoxId: string; rootBoxId: string
  title: string; task: string; depth: number; status: SubagentStatus
  deliveryId: string | null; resultDeliveryId: string | null; createdAt: number; error: string | null
  activity?: AgentActivity
  nativeProvider?: NativeSubagentProvider
  streamingText?: string
  preview: string
}
export interface SubagentsResponse { tasks: SubagentTask[]; records: CanvasRecord[] }

export interface NativeControls {
  sendMode: 'direct' | 'via_parent' | null
  canStop: boolean
  reason?: string
  pending?: { action: 'send' | 'stop'; state: string }
}
export interface NativeControlResponse { state: string }
