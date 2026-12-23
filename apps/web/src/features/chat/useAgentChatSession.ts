import { useEffect, useRef, useState } from 'react'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import { daemonSocket } from '../../api/socket'
import { api } from '../../api/rest'
import { initialAgentChatSession, updateAgentChatSession } from './agentChatSession'

export function useAgentChatSession(workspaceId: string, box: AgentCardShape, flush: () => Promise<void>, projectSettingsKey = '') {
  const [state, setState] = useState(initialAgentChatSession)
  const boxRef = useRef(box)
  boxRef.current = box
  const { provider, model, reasoningEffort, hermesProfile, fallbackHermesProfile, fallbackProvider, fallbackModel, fallbackReasoningEffort } = box.props

  useEffect(() => {
    let active = true
    const open = async () => {
      try {
        await flush()
        if (!active) return
        const current = boxRef.current
        daemonSocket.send({ type: 'session.open', workspaceId, boxId: current.id, title: current.props.title, color: current.props.color, ...(current.props.provider ? { provider: current.props.provider } : {}) })
      } catch (error) {
        if (active) setState(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Unable to save agent context' }))
      }
    }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello') void open()
      else setState(previous => updateAgentChatSession(previous, event, workspaceId, box.id))
    })
    setState(initialAgentChatSession())
    void open()
    return () => { active = false; off() }
  }, [workspaceId, box.id, provider, model, reasoningEffort, fallbackProvider, fallbackModel, fallbackReasoningEffort, hermesProfile, fallbackHermesProfile, projectSettingsKey, flush])

  useEffect(() => {
    if (!state.session || (state.session.title === box.props.title && state.session.color === box.props.color)) return
    daemonSocket.send({ type: 'session.open', workspaceId, boxId: box.id, title: box.props.title, color: box.props.color })
  }, [workspaceId, box.id, box.props.title, box.props.color, state.session])

  const changeConversation = async (sessionId?: string) => {
    setState(previous => ({ ...previous, loading: true, error: null }))
    try {
      await flush()
      const current = boxRef.current
      daemonSocket.send({ type: 'session.open', workspaceId, boxId: current.id, title: current.props.title, color: current.props.color,
        ...(sessionId ? { sessionId } : { newConversation: true }) })
    } catch (error) {
      setState(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Unable to open conversation' }))
    }
  }

  const renameConversation = async (sessionId: string, title: string) => {
    const { session } = await api.renameConversation(sessionId, title)
    setState(previous => updateAgentChatSession(previous, { type: 'session.renamed', session }, workspaceId, box.id))
  }

  const deleteConversation = async (sessionId: string) => {
    setState(previous => ({ ...previous, loading: true, error: null }))
    try {
      await flush()
      const snapshot = await api.deleteConversation(workspaceId, box.id, sessionId)
      setState(previous => updateAgentChatSession(previous, { type: 'session.opened', ...snapshot }, workspaceId, box.id))
    } finally {
      setState(previous => ({ ...previous, loading: false }))
    }
  }

  const forkConversation = async (messageId: string) => {
    if (!state.session) throw new Error('Wait for the session to connect.')
    await flush()
    const snapshot = await api.forkConversation(state.session.id, messageId)
    setState(previous => updateAgentChatSession(previous, { type: 'session.opened', ...snapshot }, workspaceId, box.id))
  }

  return { ...state, forkConversation, selectConversation: (sessionId: string) => changeConversation(sessionId), newConversation: () => changeConversation(), renameConversation, deleteConversation }
}
