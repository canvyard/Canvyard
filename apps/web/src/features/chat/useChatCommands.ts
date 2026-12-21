import { useEffect, useState } from 'react'
import type { ChatCommandCatalog } from '@canvyard/shared'
import { api } from '../../api/rest'

export function useChatCommands(sessionId: string | undefined, provider: string, active: boolean): { catalog: ChatCommandCatalog; loading: boolean } {
  const [state, setState] = useState<{ key: string; catalog: ChatCommandCatalog; loading: boolean }>({ key: '', catalog: { commands: [] }, loading: false })
  const key = `${sessionId}:${provider}`
  useEffect(() => {
    if (!active || !sessionId) return
    let cancelled = false
    setState({ key, catalog: { commands: [] }, loading: true })
    void api.chatCommands(sessionId).then(catalog => {
      if (!cancelled) setState({ key, catalog, loading: false })
    }).catch(error => {
      if (!cancelled) setState({ key, catalog: { commands: [], warning: error instanceof Error ? error.message : 'Unable to load commands.' }, loading: false })
    })
    return () => { cancelled = true }
  }, [sessionId, provider, key, active])
  return state.key === key ? state : { catalog: { commands: [] }, loading: active }
}
