import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentPrompt, PromptResponse } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { useDaemonConnection } from '../../api/useDaemonConnection'

export function useAgentPrompts(workspaceId: string, boxId: string | null, enabled: boolean) {
  const [prompts, setPrompts] = useState<AgentPrompt[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const connected = useDaemonConnection() === 'connected'
  const generation = useRef(0)
  const revision = useRef(0)
  const update = useCallback((prompt: AgentPrompt) => {
    ++revision.current
    setPrompts(previous => prompt.status === 'pending' ? [...previous.filter(p => p.id !== prompt.id), prompt].sort((a, b) => a.createdAt - b.createdAt) : previous.filter(p => p.id !== prompt.id))
    if (prompt.status === 'expired') setNotice(prompt.reason || 'The agent stopped waiting for this request.')
  }, [])
  useEffect(() => {
    ++generation.current; ++revision.current; setPrompts([]); setError(null); setNotice(null)
    if (!enabled || !boxId) return
    const current = generation.current
    let loading = false, reload = false
    const refresh = async () => {
      if (loading) { reload = true; return }
      loading = true
      const version = revision.current
      try {
        const result = await api.agentPrompts(workspaceId, boxId)
        if (current === generation.current) {
          if (version === revision.current) { setPrompts(result.prompts); setError(null) }
          else reload = true
        }
      } catch (error) { if (current === generation.current) setError(error instanceof Error ? error.message : 'Unable to load agent requests.') }
      finally { loading = false; if (reload && current === generation.current) { reload = false; void refresh() } }
    }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello') { ++revision.current; void refresh() }
      if (event.type === 'agent.prompt.updated' && event.prompt.workspaceId === workspaceId && event.prompt.boxId === boxId) update(event.prompt)
    })
    void refresh()
    return () => { ++generation.current; off() }
  }, [workspaceId, boxId, enabled, update])
  const respond = useCallback(async (id: string, response: PromptResponse) => {
    if (!enabled || !boxId || daemonSocket.getState() !== 'connected') throw new Error('Reconnect to the agent before responding.')
    const current = generation.current
    const result = await api.respondToAgent(workspaceId, boxId, id, response)
    if (current === generation.current) update(result)
  }, [workspaceId, boxId, enabled, update])
  return { prompts, error, notice, connected, respond }
}
