import { useCallback, useEffect, useRef, useState } from 'react'
import type { CollaborationState } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'

export function useCollaboration(workspaceId: string) {
  const [data, setData] = useState<CollaborationState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0)
  const alive = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++sequence.current
    try {
      const result = await api.collaboration(workspaceId)
      if (alive.current && request === sequence.current) { setData(result); setError(null) }
    } catch (cause) {
      if (alive.current && request === sequence.current) setError(cause instanceof Error ? cause.message : 'Unable to load collaboration data.')
    }
  }, [workspaceId])
  useEffect(() => {
    alive.current = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello' || event.type === 'roles.updated' || event.type === 'collaboration.updated' && event.workspaceId === workspaceId || event.type === 'session.settled' && event.session.workspaceId === workspaceId || event.type === 'session.restored' && event.session.workspaceId === workspaceId) {
        // Invalidate in-flight responses before batching live refreshes.
        sequence.current++
        if (!timer) timer = setTimeout(() => { timer = null; void refresh() }, 60)
      }
    })
    void refresh()
    return () => { alive.current = false; sequence.current++; off(); if (timer) clearTimeout(timer) }
  }, [workspaceId, refresh])
  return { data, error, refresh }
}
