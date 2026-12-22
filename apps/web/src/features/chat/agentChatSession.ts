import type { AgentSession, ChatMessage, ServerMsg } from '@canvyard/shared'

export interface AgentChatSessionState {
  session: AgentSession | null
  conversations: AgentSession[]
  messages: ChatMessage[]
  streamingText: string
  loading: boolean
  error: string | null
}

export const initialAgentChatSession = (): AgentChatSessionState => ({ session: null, conversations: [], messages: [], streamingText: '', loading: true, error: null })

/** Each popup consumes only events for its own agent and project. */
export function updateAgentChatSession(state: AgentChatSessionState, event: ServerMsg, workspaceId: string, boxId: string): AgentChatSessionState {
  switch (event.type) {
    case 'session.opened':
      if (event.session.workspaceId !== workspaceId || event.session.boxId !== boxId) return state
      return { session: event.session, conversations: event.conversations ?? [event.session], messages: [...new Map(event.messages.map(message => [message.id, message])).values()], streamingText: event.streamingText ?? '', loading: false, error: null }
    case 'session.execution':
    case 'session.renamed':
      if (event.session.workspaceId !== workspaceId || event.session.boxId !== boxId) return state
      return { ...state, session: state.session?.id === event.session.id ? event.session : state.session, conversations: state.conversations.map(session => session.id === event.session.id ? event.session : session) }
    case 'chat.delta':
    case 'chat.stream':
      if (event.workspaceId !== workspaceId || event.boxId !== boxId || event.sessionId !== state.session?.id) return state
      return { ...state, streamingText: event.type === 'chat.delta' ? state.streamingText + event.text : event.text }
    case 'chat.message':
      if (event.workspaceId !== workspaceId || event.boxId !== boxId || event.message.sessionId !== state.session?.id) return state
      return { ...state, messages: state.messages.some(message => message.id === event.message.id) ? state.messages : [...state.messages, event.message], streamingText: event.message.role === 'agent' ? '' : state.streamingText }
    case 'error':
      return (event.workspaceId === workspaceId && event.boxId === boxId) || (Boolean(state.session) && event.sessionId === state.session?.id)
        ? { ...state, error: event.message, loading: false } : state
    default:
      return state
  }
}
