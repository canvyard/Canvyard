import { useCallback, useEffect, useRef, useState } from 'react'
import type { NativeControls } from '@canvyard/shared'
import { api, ApiClientError } from '../../api/rest'
import { daemonSocket } from '../../api/socket'

export function useNativeControls(workspaceId: string, boxId: string | null, enabled: boolean) {
  const [controls, setControls] = useState<NativeControls | null>(null)
  const request = useRef<{ action: 'send' | 'stop'; text?: string; requestId: string } | null>(null)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    if (!enabled || !boxId) return
    const current = generation.current
    try { const result = await api.nativeControls(workspaceId, boxId); if (current === generation.current) setControls(result) }
    catch (error) { if (current === generation.current) setControls({ sendMode: null, canStop: false, reason: error instanceof Error ? error.message : 'Native controls are unavailable.' }) }
  }, [workspaceId, boxId, enabled])
  useEffect(() => {
    ++generation.current; request.current = null; setControls(null)
    if (!enabled || !boxId) return
    void refresh()
    const timer = setInterval(() => { void refresh() }, 2000)
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello' || (event.type === 'subagent.updated' && event.task.workspaceId === workspaceId && event.task.childBoxId === boxId)) void refresh()
    })
    return () => { ++generation.current; clearInterval(timer); off() }
  }, [workspaceId, boxId, enabled, refresh])
  const act = useCallback(async (action: 'send' | 'stop', text?: string) => {
    if (!enabled || !boxId) throw new Error('Open a native child chat first.')
    if (request.current?.action !== action || request.current.text !== text) request.current = { action, ...(text !== undefined ? { text } : {}), requestId: crypto.randomUUID() }
    const current = generation.current
    try {
      await api.controlNative(workspaceId, boxId, request.current)
      if (current === generation.current) request.current = null
    } catch (error) {
      if (current === generation.current && error instanceof ApiClientError) request.current = null
      throw error
    } finally { if (current === generation.current) await refresh() }
  }, [workspaceId, boxId, enabled, refresh])
  return { controls, send: useCallback((text: string) => act('send', text), [act]), stop: useCallback(() => act('stop'), [act]) }
}
