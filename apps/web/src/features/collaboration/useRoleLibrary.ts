import { useCallback, useEffect, useRef, useState } from 'react'
import type { RolePreset } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'

/** An omitted project selects the global library, even when no projects exist. */
export function useRoleLibrary(workspaceId?: string) {
  const [roles, setRoles] = useState<RolePreset[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0)
  const alive = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++sequence.current
    try {
      const result = await api.listRoles(workspaceId)
      if (alive.current && request === sequence.current) { setRoles(result.roles); setError(null) }
    } catch (cause) {
      if (alive.current && request === sequence.current) setError(cause instanceof Error ? cause.message : 'Unable to load role library.')
    }
  }, [workspaceId])
  useEffect(() => {
    alive.current = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello' || event.type === 'roles.updated') {
        sequence.current++
        if (!timer) timer = setTimeout(() => { timer = null; void refresh() }, 60)
      }
    })
    void refresh()
    return () => { alive.current = false; sequence.current++; off(); if (timer) clearTimeout(timer) }
  }, [refresh])
  return { roles, error, refresh }
}
