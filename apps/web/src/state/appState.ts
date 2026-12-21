import { atom } from './reactive'
import type { AgentActivity, AgentModelCatalog, AgentRouteActivity, AgentSession, BackgroundStyle, LocalAgentInfo, SubcontextSummary, Workspace } from '@canvyard/shared'
import type { SubagentTask, WidgetSummary } from '@canvyard/shared'
import { updateOpenAgentChats } from '../features/chat/openAgentChats'

export type SaveStatus = 'saved' | 'saving' | 'error'

/** Active workspace background read by the canvas `Background` and `Grid` components. */
export const activeBackgroundAtom = atom<BackgroundStyle>('activeBackground', {
  pattern: 'dots',
  color: '#f8f9fa',
})

export const activeWorkspaceAtom = atom<Workspace | null>('activeWorkspace', null)
export const saveStatusAtom = atom<SaveStatus>('saveStatus', 'saved')
// Transport state is read from the WebSocket client, never copied into these atoms.
export const localAgentsAtom = atom<LocalAgentInfo[] | null>('localAgents', null)
export const modelCatalogsAtom = atom<Record<string, AgentModelCatalog>>('modelCatalogs', {})

/** Latest message preview per Agent card id (`shape:...`) for live rendering inside the card. */
export const boxActivityAtom = atom<Record<string, AgentActivity>>('boxActivity', {})
export const boxPreviewAtom = atom<Record<string, string>>('boxPreview', {})
/** Effective execution stays separate from the box's configured primary and fallback choices. */
export const boxExecutionAtom = atom<Record<string, AgentSession>>('boxExecution', {})
export const projectChatWorkspaceAtom = atom<string | null>('projectChatWorkspace', null)
export const openCommunicationBoxIdAtom = atom<string | null>('communicationBox', null)
export const openAgentConversationAtom = atom<{boxId:string;peerBoxId:string} | null>('agentConversation', null)
export const boxInboxCountsAtom = atom<Record<string, number>>('boxInboxCounts', {})
export const agentRouteActivityAtom = atom<Record<string, AgentRouteActivity>>('agentRouteActivity', {})
export const widgetsAtom = atom<WidgetSummary[]>('widgets', [])
export const subagentsAtom = atom<SubagentTask[]>('subagents', [])
export const openWidgetIdAtom = atom<string | null>('openWidgetId', null)

/** Box ids currently settling so the Settle button disables cleanly while in flight. */
export const settlingBoxesAtom = atom<Record<string, boolean>>('settlingBoxes', {})

/** Callback registered by the workspace shell to settle an Agent card from inside its shape card. */
type SettleHandler = (input: {
  boxId: string
  sessionId: string
  title: string
  color: string
}) => void

let settleHandler: SettleHandler | null = null

export function registerSettleHandler(handler: SettleHandler | null): void {
  settleHandler = handler
}

export function triggerSettleFromShape(input: {
  boxId: string
  sessionId: string
  title: string
  color: string
}): void {
  settleHandler?.(input)
}

/** Callback registered by the active canvas to spawn an Agent card in the viewport center. */
let spawnBoxHandler: ((paneId?: string) => void) | null = null

export function registerSpawnBoxHandler(handler: ((paneId?: string) => void) | null): void {
  spawnBoxHandler = handler
}

export function triggerSpawnAgentCard(paneId?: string): void {
  spawnBoxHandler?.(paneId)
}

export const openPaneContextIdAtom = atom<string | null>('openPaneContextId', null)
export const inspectContextBoxIdAtom = atom<string | null>('inspectContextBoxId', null)
export const openAgentEditorAtom = atom<{ boxId: string; field: 'title' | 'requirements' } | null>('openAgentEditor', null)
export const paneContextsAtom = atom<Record<string, SubcontextSummary>>('paneContexts', {})

/** Open local chats, ordered from back to front. */
export const openChatBoxIdsAtom = atom<string[]>('openChatBoxIds', [])

export function openChatForBox(boxId: string): void {
  openChatBoxIdsAtom.update(ids => updateOpenAgentChats(ids, { type: 'open', boxId }))
}

export function focusChatForBox(boxId: string): void {
  openChatBoxIdsAtom.update(ids => updateOpenAgentChats(ids, { type: 'focus', boxId }))
}

export function toggleChatForBox(boxId: string): void {
  openChatBoxIdsAtom.update(ids => updateOpenAgentChats(ids, { type: 'toggle', boxId }))
}

export function closeChatForBox(boxId: string): void {
  openChatBoxIdsAtom.update(ids => updateOpenAgentChats(ids, { type: 'close', boxId }))
}

export function closeAllAgentChats(): void {
  openChatBoxIdsAtom.update(ids => updateOpenAgentChats(ids, { type: 'clear' }))
}
