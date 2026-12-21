import { z } from 'zod'

export interface AgentQuestion {
  id: string
  header: string
  question: string
  options: { label: string; description: string }[]
  multiSelect: boolean
  allowOther: boolean
  secret: boolean
}
export interface AgentPrompt {
  id: string; workspaceId: string; boxId: string; sessionId: string; ownerBoxId: string
  provider: 'codex' | 'claude' | 'agy' | 'hermes'; kind: 'permission' | 'question'; title: string
  details: string; questions: AgentQuestion[]; canApprove: boolean; approveLabel: string
  status: 'pending' | 'approved' | 'rejected' | 'answered' | 'expired'
  createdAt: number; expiresAt: number; reason?: string
}
export const PromptResponseSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve') }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z.object({ action: z.literal('reply'), answers: z.record(z.string().min(1).max(200), z.array(z.string().min(1).max(20_000).refine(value => Boolean(value.trim()))).min(1).max(30)) }).strict(),
])
export type PromptResponse = z.infer<typeof PromptResponseSchema>
export interface AgentPromptsResponse { prompts: AgentPrompt[] }

/** Reviewable history only; never includes question answers or runtime response handles. */
export interface AgentPromptReceipt {
  id: string
  provider: AgentPrompt['provider']
  kind: AgentPrompt['kind']
  title: string
  details: string
  approveLabel: string
  status: Exclude<AgentPrompt['status'], 'pending'>
  resolvedAt: number
  reason?: string
}
