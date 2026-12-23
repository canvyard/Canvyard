import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentDelivery, ProjectChatEntry, ProjectChatHistory } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'

export function useProjectChat(workspaceId: string, open: boolean) {
  const [history, setHistory] = useState<ProjectChatHistory>({ entries: [], agents: [], nextBefore: null })
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const streams = useRef(new Map<string, {text:string;sessionId:string}>())
  const liveDeliveries = useRef(new Map<string, AgentDelivery>())
  const loadedEntries = useRef<ProjectChatEntry[]>([])
  useEffect(() => { loadedEntries.current = history.entries }, [history.entries])
  const generation = useRef(0)
  const alive = useRef(true)
  const merge = useCallback((entries: ProjectChatEntry[], previous: ProjectChatEntry[]) => {
    const byId = new Map(previous.map(entry => [entry.id, entry]))
    for (const entry of entries) byId.set(entry.id, { ...entry, deliveries: entry.deliveries.map(item => {
      const live = liveDeliveries.current.get(item.delivery.id)
      const delivery = live && live.updatedAt >= item.delivery.updatedAt ? live : item.delivery
      const stream = streams.current.get(delivery.id)
      const current = {...item,delivery}
      return stream && delivery.status === 'running' ? {...current,streamingText:stream.text,sessionId:stream.sessionId} : current
    }) })
    return [...byId.values()].sort((a,b) => a.sequence-b.sequence)
  }, [])
  const refresh = useCallback(async () => {
    const attempt = ++generation.current
    try {
      const result = await api.projectChat(workspaceId)
      const oldest = loadedEntries.current[0]?.sequence
      // Reconcile loaded older requests too after a reconnect or a closed panel.
      while (oldest !== undefined && result.nextBefore && result.entries[0]!.sequence > oldest) {
        const page = await api.projectChat(workspaceId,result.nextBefore)
        if (!alive.current || attempt !== generation.current) return
        result.entries = [...page.entries,...result.entries]
        result.nextBefore = page.nextBefore
      }
      if (!alive.current || attempt !== generation.current) return
      setHistory(previous => ({...result,entries:merge(result.entries,previous.entries),nextBefore:result.nextBefore}))
      setError(null); setLoading(false)
    } catch (err) {
      if (alive.current && attempt === generation.current) { setError(err instanceof Error ? err.message : 'Unable to load project chat.'); setLoading(false) }
    }
  }, [workspaceId,merge])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; generation.current++ }
  }, [])
  useEffect(() => {
    if (!open) return
    streams.current.clear(); liveDeliveries.current.clear()
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; void refresh() }, 100) }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello') { streams.current.clear(); liveDeliveries.current.clear(); schedule(); return }
      if (event.type === 'chat.stream' && event.workspaceId === workspaceId && event.deliveryId) {
        const deliveryId = event.deliveryId
        streams.current.set(deliveryId,{text:event.text,sessionId:event.sessionId})
        setHistory(previous => ({...previous,entries:previous.entries.map(entry => ({...entry,deliveries:entry.deliveries.map(item => item.delivery.id === deliveryId ? {...item,streamingText:event.text,sessionId:event.sessionId} : item)}))}))
      }
      if (event.type === 'agent.delivery' && event.delivery.workspaceId === workspaceId && event.delivery.projectChatId) {
        liveDeliveries.current.set(event.delivery.id,event.delivery)
        if (event.delivery.status !== 'running') streams.current.delete(event.delivery.id)
        setHistory(previous => ({...previous,entries:previous.entries.map(entry => ({...entry,deliveries:entry.deliveries.map(item => item.delivery.id === event.delivery.id ? {...item,delivery:event.delivery,streamingText:event.delivery.status === 'running' ? item.streamingText : ''} : item)}))}))
        schedule()
      }
      if (event.type === 'chat.message' && event.workspaceId === workspaceId && event.message.deliveryId) { streams.current.delete(event.message.deliveryId); schedule() }
      if ((event.type === 'project.chat.updated' || event.type === 'agent.inbox') && event.workspaceId === workspaceId) schedule()
      if (event.type === 'session.deleted' && event.workspaceId === workspaceId) schedule()
      if ((event.type === 'session.opened' || event.type === 'session.settled' || event.type === 'session.restored') && event.session.workspaceId === workspaceId) schedule()
    })
    void refresh()
    return () => { off(); if (timer) clearTimeout(timer); generation.current++ }
  }, [open,workspaceId,refresh])
  const loadOlder = async () => {
    if (!history.nextBefore || loadingOlder) return
    setLoadingOlder(true)
    try {
      const result = await api.projectChat(workspaceId,history.nextBefore)
      if (alive.current) setHistory(previous => ({...previous,entries:merge(result.entries,previous.entries),nextBefore:result.nextBefore}))
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Unable to load earlier messages.') }
    finally { if (alive.current) setLoadingOlder(false) }
  }
  const addEntry = (entry: ProjectChatEntry) => { setHistory(previous => ({...previous,entries:merge([entry],previous.entries)})); void refresh() }
  return {history,error,loading,loadingOlder,loadOlder,refresh,addEntry}
}
