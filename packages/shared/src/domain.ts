import { z } from 'zod'

/* ------------------------------------------------------------------ */
/* Canvas background                                                   */
/* ------------------------------------------------------------------ */

export const BACKGROUND_PATTERNS = ['dots', 'lines', 'blank'] as const
export type BackgroundPattern = (typeof BACKGROUND_PATTERNS)[number]

export const BackgroundStyleSchema = z.object({
  pattern: z.enum(BACKGROUND_PATTERNS),
  /** Any CSS color, e.g. `#f8f9fa`. */
  color: z.string().min(1).max(64),
})
export type BackgroundStyle = z.infer<typeof BackgroundStyleSchema>

export const DEFAULT_BACKGROUND: BackgroundStyle = { pattern: 'dots', color: '#f8f9fa' }

/* ------------------------------------------------------------------ */
/* Workspaces                                                          */
/* ------------------------------------------------------------------ */

export interface Workspace {
  id: string
  slug: string
  name: string
  /** Canonical local code directory; null keeps the managed workspace directory. */
  projectDir: string | null
  background: BackgroundStyle
  /** Empty inherits the model configured in Hermes; affects only Hermes agents. */
  hermesModel?: string
  hermesProfile?: string
  createdAt: number
  updatedAt: number
  lastOpenedAt: number | null
}

/* ------------------------------------------------------------------ */
/* Agent sessions                                                      */
/* ------------------------------------------------------------------ */

/** Live activity of an agent, shown as the badge on an Agent card. */
export const AGENT_STATUSES = ['idle', 'working', 'needs_attention'] as const
export type AgentStatus = (typeof AGENT_STATUSES)[number]

export const CLI_PROVIDERS = ['codex', 'claude', 'agy', 'hermes'] as const
export type CliProvider = (typeof CLI_PROVIDERS)[number]
export const CLI_PROVIDER_LABELS: Record<CliProvider, string> = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', hermes: 'Hermes' }
export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
export interface AgentExecutionSettings { provider: CliProvider | ''; model: string; reasoningEffort: string; hermesProfile?: string }
export const EMPTY_EXECUTION_SETTINGS: AgentExecutionSettings = { provider: '', model: '', reasoningEffort: '' }
export function executionKey(settings: AgentExecutionSettings): string {
  return JSON.stringify([settings.provider, settings.model, settings.reasoningEffort, ...(settings.provider === 'hermes' && settings.hermesProfile ? [settings.hermesProfile] : [])])
}
export const AgentModelSettingsSchema = z.object({
  model: z.string().max(200).regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]*)?$/).default(''),
  reasoningEffort: z.union([z.literal(''), z.enum(REASONING_EFFORTS)]).default(''),
})
export const HermesProfileSchema = z.string().trim().toLowerCase().max(64).regex(/^(?:[a-z0-9][a-z0-9_-]*)?$/)
export interface HermesProfileInfo { id: string; name: string; current: boolean }

export interface AgentModelInfo {
  id: string
  name: string
  description: string
  reasoningEfforts: { id: string; description: string; modelId?: string }[]
  defaultReasoningEffort?: string
}
export interface AgentModelCatalog {
  provider: CliProvider
  models: AgentModelInfo[]
  warning?: string
}
export interface CliQuotaWindow {
  id: string
  label: string
  remainingPercent: number | null
  /** Epoch milliseconds, or null when the CLI does not report a reset. */
  resetsAt: number | null
  unlimited?: boolean
}
export interface CliQuotaGroup {
  id: string
  label: string
  windows: CliQuotaWindow[]
  blocked?: boolean
}
export interface CliQuotaSnapshot {
  provider: CliProvider
  status: 'available' | 'unavailable' | 'error'
  groups: CliQuotaGroup[]
  checkedAt: number
  message?: string
}
export interface LocalAgentInfo {
  id: CliProvider
  name: string
  installed: boolean
}

/** Lifecycle of a session row in the database. */
export const SESSION_LIFECYCLES = ['active', 'settled'] as const
export type SessionLifecycle = (typeof SESSION_LIFECYCLES)[number]

export interface AgentSession {
  id: string
  /** Conversation label, independent of the agent's name. */
  conversationTitle?: string
  /** The conversation currently selected for this box. */
  selected?: boolean
  workspaceId: string
  /** Canvas shape id of the Agent card (e.g. `shape:abc123`). */
  boxId: string
  title: string
  color: string
  /** No CLI selected yet for this box. */
  cliProvider: string | null
  model?: string
  reasoningEffort?: string
  hermesProfile?: string
  usingFallback?: boolean
  /** Child session managed by a parent agent; omitted from the settled agent card list. */
  isSubagent?: boolean
  contextUsage?: AgentContextUsage
  lifecycle: SessionLifecycle
  createdAt: number
  settledAt: number | null
  messageCount: number
}

/** Latest native context occupancy, never cumulative billing token totals. */
export interface AgentContextUsage {
  usedTokens: number
  maxTokens: number
}

export const MESSAGE_ROLES = ['user', 'agent', 'system'] as const
export type MessageRole = (typeof MESSAGE_ROLES)[number]

export interface ChatMessage {
  id: string
  sessionId: string
  role: MessageRole
  content: string
  createdAt: number
  peer?: PeerMessageOrigin
  deliveryId?: string
  promptReceipt?: import('./prompts.ts').AgentPromptReceipt
}

/** UI text stays separate from the complete native request used for context and audit. */
export function chatMessageText(message: ChatMessage): string {
  return message.role === 'user' ? message.peer?.projectChat?.text ?? message.content : message.content
}

export interface PeerMessageOrigin {
  projectChat?: { id: string; text: string }
  deliveryId: string
  fromBoxId: string
  fromTitle: string
  kind: 'message' | 'handoff'
}
export interface AgentDelivery {
  projectChatId?: string
  id: string
  workspaceId: string
  fromBoxId: string
  toBoxId: string
  fromTitle: string
  toTitle: string
  kind: 'message' | 'handoff'
  content: string
  origin: 'user' | 'agent'
  status: 'queued' | 'running' | 'delivered' | 'failed' | 'cancelled'
  chainId: string
  hop: number
  createdAt: number
  updatedAt: number
  error: string | null
}
export interface AgentConnection { boxId: string; title: string; inboxPaused?: boolean }
/** Arrow summaries omit message bodies and private agent context. */
export type AgentDeliverySummary = Pick<AgentDelivery, 'id' | 'fromBoxId' | 'toBoxId' | 'fromTitle' | 'toTitle' | 'kind' | 'status' | 'createdAt' | 'updatedAt'>
export interface AgentRouteActivity {
  fromBoxId: string
  toBoxId: string
  queued: number
  running: number
  latest: AgentDeliverySummary
  active: AgentDeliverySummary | null
}
export interface AgentCommunicationState {
  outgoing: AgentConnection[]
  incoming: AgentConnection[]
  deliveries: AgentDelivery[]
  paused: boolean
}
export interface AgentConversationEntry {
  delivery: AgentDelivery
  sequence: number
  results: { id: string; content: string; createdAt: number }[]
}
export interface AgentConversation {
  agents: [AgentConnection, AgentConnection]
  entries: AgentConversationEntry[]
  nextBefore: string | null
}
export const AgentActionSchema = z.object({
  to: z.string().min(1).max(256),
  kind: z.enum(['message', 'handoff']),
  message: z.string().trim().min(1).max(20_000),
}).strict()
export type AgentAction = z.infer<typeof AgentActionSchema>

/* ------------------------------------------------------------------ */
/* Sub-contexts (Frame-scoped Markdown skills & rules)                 */
/* ------------------------------------------------------------------ */

export interface SubcontextSummary {
  slug: string
  path: string
  content: string
  hasContent: boolean
  updatedAt: number | null
}

export interface EffectiveContext {
  rolePreset?: Pick<import('./collaboration.ts').RolePreset, 'id' | 'name' | 'instructions' | 'revision'>
  projectSources?: MarkdownContextFile[]
  agentName: string
  /** Per-agent SOUL.md content; the legacy key is retained for saved captures. */
  agentRequirements: string
  agentSoulPath?: string
  workspaceDir: string
  workspaceContextPath: string
  workspaceContext: string
  frameId: string | null
  frameName: string | null
  subcontextSlug: string | null
  subcontextPath: string | null
  subcontext: string | null
  combinedMarkdown: string
}

export interface MarkdownContextFile {
  name: string
  path: string
  content: string
}

export interface AgentContextCaptureSummary {
  hermesProfile?: string
  id: string
  boxId: string
  requestId: string
  deliveryId: string | null
  provider: string | null
  model: string
  reasoningEffort: string
  capturedAt: number
  hasPrompt: boolean
}
export interface AgentContextCapture extends AgentContextCaptureSummary {
  context: EffectiveContext
  requestText: string
  prompt: string | null
  resuming: boolean | null
}
export interface AgentContextInspection {
  current: EffectiveContext | null
  currentError: string | null
  captures: AgentContextCaptureSummary[]
  comparison: { capture: AgentContextCaptureSummary; changes: import('./contextChanges.ts').ContextChanges } | null
}
export interface DeliveryContextInspection {
  delivery: AgentDelivery
  senderCapture: AgentContextCaptureSummary | null
  recipientCaptures: AgentContextCaptureSummary[]
}

export interface LocalFolderResponse {
  path: string
  parent: string | null
  folders: { name: string; path: string }[]
  contextFiles: string[]
}

/* ------------------------------------------------------------------ */
/* Canvas records                                                      */
/* ------------------------------------------------------------------ */

/**
 * A serialized canvas document record (compatible with existing saved boards). The daemon treats it as an opaque
 * JSON object and only inspects `id`, `typeName` and (for shapes) `type`.
 */
export const CanvasRecordSchema = z.looseObject({
  id: z.string().min(1).max(256),
  typeName: z.string().min(1).max(64),
})
export type CanvasRecord = z.infer<typeof CanvasRecordSchema>
