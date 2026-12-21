import type { ActivityUpdate, AgentContextUsage, AgentSession, AgentStatus, ChatMessage, EffectiveContext } from '@canvyard/shared'

import type { RuntimePrompt } from './RuntimePrompt'
import type { NativeController } from './NativeControl'
import type { NativeSubagentEvent } from './nativeSubagents'

/** Callbacks a runtime uses to report back to the session manager. */
export interface RuntimeSink {
  prompt?(request: RuntimePrompt): void
  promptCancelled?(key: string, reason: string): void
  activity?(activity: ActivityUpdate): void
  message(content: string, metadata?: { phase?: 'commentary' | 'final' }): void
  status(status: AgentStatus): void
  delta?(text: string, metadata?: { phase?: 'commentary' | 'final' }): void
  error?(message: string, kind?: 'quota' | 'other'): void
  resumeId?(id: string): void
  nativeSubagent?(event: NativeSubagentEvent): void
  nativeControlResult?(requestId: string, delivered: boolean, error?: string): void
  contextUsage?(usage: AgentContextUsage): void
}

export interface RuntimeContext {
  session: AgentSession
  /** Absolute path of the workspace directory (cwd for real CLI agents). */
  workspaceDir: string
  /** Resolves live inherited Markdown (`CONTEXT.md` + parent Frame `subcontexts/<slug>.md`). */
  getEffectiveContext: () => EffectiveContext
  hermesScope?: { id: string; home: string; key: string }
  resumeId?: string | null
  getHistory?: () => ChatMessage[]
  /** A different native conversation may have already made changes for this request. */
  handoff?: boolean
  getCommunicationInstructions?: () => string
  getTaskInstructions?: () => string
  getWidgetInstructions?: () => string
  /** Application-owned nonce, shared by all completion attempts in this user turn. */
  getWidgetRequestId?: () => string
  getDelegationInstructions?: () => string
  capturePrompt?: (prompt: string, resuming: boolean) => void
}

export interface StopResult {
  /** CLI-specific resume handle, e.g. for `claude --resume <id>`. */
  resumeId: string | null
}

export interface RuntimeSendOptions {
  /** Forwarded peer tasks are text, not user-issued native controls. */
  nativeCommands?: boolean
}

/**
 * One isolated CLI conversation behind an Agent card.
 */
export interface AgentRuntime extends Partial<NativeController> {
  listCommands?(): Promise<import('@canvyard/shared').ChatCommandCatalog>
  readonly provider: string | null
  readonly nativePersistent?: boolean
  readonly nativeConnected?: boolean
  send(text: string, context: EffectiveContext, options?: RuntimeSendOptions): void
  stop(): Promise<StopResult>
}

export interface AgentRuntimeFactory {
  create(ctx: RuntimeContext, sink: RuntimeSink): AgentRuntime
}
