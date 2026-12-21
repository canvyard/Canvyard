import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRightLeft, MessagesSquare, RefreshCw, X } from 'lucide-react'
import { useValue, type Editor, type TLShapeId } from '../../canvas/engine/index.ts'
import { directedAgentLinks, type AgentConversation, type AgentConversationEntry, type CanvasRecord, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { openAgentConversationAtom } from '../../state/appState'
import { AgentConversationComposer } from './AgentConversationComposer'
import { DeliveryContextDetails } from './DeliveryContextDetails'
import { CancelConversationButton } from './CancelConversationButton'

const STATUS = {
  queued: { label: 'Queued', className: 'bg-amber-50 text-amber-700' },
  running: { label: 'Running', className: 'bg-indigo-50 text-indigo-700' },
  delivered: { label: 'Completed', className: 'bg-emerald-50 text-emerald-700' },
  failed: { label: 'Failed', className: 'bg-rose-50 text-rose-700' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-500' },
} as const

function mergeEntries(previous: AgentConversationEntry[], incoming: AgentConversationEntry[]) {
  const entries = new Map(previous.map(entry => [entry.delivery.id, entry]))
  for (const entry of incoming) {
    const existing = entries.get(entry.delivery.id)
    const results = new Map(existing?.results.map(result => [result.id, result]))
    for (const result of entry.results) results.set(result.id, result)
    entries.set(entry.delivery.id, { ...entry, results: [...results.values()].sort((a,b) => a.createdAt-b.createdAt) })
  }
  return [...entries.values()].sort((a,b) => a.sequence-b.sequence)
}

function ConversationPanel({ workspace, boxId, peerBoxId, names, allowedSenders, flush }: {
  workspace: Workspace; boxId: string; peerBoxId: string; names: [string,string]; allowedSenders: string[]; flush: () => Promise<void>
}) {
  const [conversation, setConversation] = useState<AgentConversation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const refreshRef = useRef<() => void>(() => {})
  const olderRequest = useRef(0)
  const viewport = useRef<HTMLDivElement>(null)
  const scrollIntent = useRef<'bottom' | {top:number;height:number} | null>('bottom')
  const followLatest = () => {
    const element = viewport.current
    if (!element || element.scrollHeight-element.scrollTop-element.clientHeight<100) scrollIntent.current='bottom'
  }
  useLayoutEffect(() => {
    const element = viewport.current, intent = scrollIntent.current
    if (!element || !intent) return
    element.scrollTop = intent === 'bottom' ? element.scrollHeight : intent.top+element.scrollHeight-intent.height
    scrollIntent.current=null
  }, [conversation])

  useEffect(() => {
    let active=true, generation=0, timer:ReturnType<typeof setTimeout>|null=null
    const refresh = () => {
      const request=++generation
      void api.agentConversation(workspace.id,boxId,peerBoxId).then(result => {
        if (!active || request!==generation) return
        followLatest(); setError(null)
        setConversation(previous => previous ? { ...result, entries: mergeEntries(previous.entries,result.entries), nextBefore:previous.nextBefore } : result)
      }).catch(err => { if (active && request===generation) setError(err instanceof Error?err.message:'Unable to load conversation') })
    }
    refreshRef.current=refresh
    const matchesPair = (from:string,to:string) => (from===boxId&&to===peerBoxId)||(from===peerBoxId&&to===boxId)
    const off=daemonSocket.subscribe(event => {
      if (event.type==='hello') {
        olderRequest.current++; setLoadingOlder(false); scrollIntent.current='bottom'; setConversation(null)
      } else if (event.type==='agent.delivery' && event.delivery.workspaceId===workspace.id && matchesPair(event.delivery.fromBoxId,event.delivery.toBoxId)) {
        followLatest()
        setConversation(previous => previous ? { ...previous, entries:previous.entries.map(entry=>entry.delivery.id===event.delivery.id?{...entry,delivery:event.delivery}:entry) } : null)
      } else if (event.type==='chat.message' && event.workspaceId===workspace.id && event.message.deliveryId && (event.boxId===boxId||event.boxId===peerBoxId)) {
        if (event.message.role==='agent') {
          followLatest()
          setConversation(previous=>previous?{...previous,entries:previous.entries.map(entry=>entry.delivery.id===event.message.deliveryId&&entry.delivery.toBoxId===event.boxId?{
            ...entry,results:[...entry.results.filter(result=>result.id!==event.message.id),{id:event.message.id,content:event.message.content,createdAt:event.message.createdAt}],
          }:entry)}:null)
        }
      } else return
      generation++
      if (!timer) timer=setTimeout(()=>{timer=null;refresh()},40)
    })
    void flush().then(()=>{if(active)refresh()}).catch(err=>{if(active)setError(err instanceof Error?err.message:'Unable to save connection')})
    return () => {active=false;generation++;olderRequest.current++;off();if(timer)clearTimeout(timer)}
  }, [workspace.id,boxId,peerBoxId,flush])

  const loadOlder = async () => {
    if (!conversation?.nextBefore || loadingOlder) return
    const request=++olderRequest.current
    setLoadingOlder(true); setError(null)
    try {
      const page=await api.agentConversation(workspace.id,boxId,peerBoxId,conversation.nextBefore)
      if (request!==olderRequest.current) return
      const element=viewport.current
      if (element) scrollIntent.current={top:element.scrollTop,height:element.scrollHeight}
      setConversation(previous=>previous?{...previous,entries:mergeEntries(previous.entries,page.entries),nextBefore:page.nextBefore}:page)
    } catch (err) { if (request===olderRequest.current) setError(err instanceof Error?err.message:'Unable to load earlier exchanges') }
    finally { if (request===olderRequest.current) setLoadingOlder(false) }
  }
  const nameOf = (id:string) => id===boxId?names[0]:names[1]
  return <Dialog.Root open onOpenChange={open=>{if(!open)openAgentConversationAtom.set(null)}}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/30 backdrop-blur-xs"/>
    <Dialog.Content data-testid="agent-conversation-dialog" className="fixed left-1/2 top-1/2 z-[510] flex max-h-[88vh] w-[calc(100vw-16px)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0"><Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-800"><MessagesSquare className="h-4 w-4 shrink-0"/>Agent conversation</Dialog.Title>
          <p className="mt-1 flex min-w-0 items-center gap-2 text-xs font-medium text-indigo-700"><span className="truncate">{names[0]}</span><ArrowRightLeft className="h-3 w-3 shrink-0"/><span className="truncate">{names[1]}</span></p>
          <Dialog.Description className="mt-2 text-[11px] leading-relaxed text-slate-500">Messages and handoffs in both directions, with the results of each request.</Dialog.Description>
        </div><Dialog.Close aria-label="Close agent conversation" className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4"/></Dialog.Close>
      </header>
      <CancelConversationButton conversationKey={conversation?.entries.at(-1)?.delivery.id ?? ''} disabled={!conversation} onCancel={async () => { await api.cancelAgentConversation(workspace.id, boxId, peerBoxId); refreshRef.current() }} />
      <div ref={viewport} data-testid="conversation-timeline" className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-4">
        {error&&<div role="alert" className="flex items-center justify-between gap-2 rounded-lg bg-rose-50 p-3 text-xs text-rose-700"><span>{error}</span><button type="button" aria-label="Refresh conversation" onClick={()=>refreshRef.current()} className="shrink-0 cursor-pointer rounded p-1 hover:bg-rose-100"><RefreshCw className="h-4 w-4"/></button></div>}
        {!conversation&&!error?<p className="py-8 text-center text-xs text-slate-400">Loading conversation…</p>:conversation?.entries.length===0?<p className="py-8 text-center text-xs text-slate-400">No messages or handoffs between these agents yet.</p>:null}
        {conversation?.nextBefore&&<div className="text-center"><button type="button" disabled={loadingOlder} onClick={()=>void loadOlder()} className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-indigo-700 disabled:opacity-40">{loadingOlder?'Loading earlier exchanges…':'Load earlier exchanges'}</button></div>}
        {conversation?.entries.map(({delivery,results})=>{
          const status=STATUS[delivery.status]
          return <article key={delivery.id} data-testid="conversation-exchange" data-delivery-id={delivery.id} data-status={delivery.status} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="p-3"><div className="flex flex-wrap items-start justify-between gap-2 text-[10px]"><div className="min-w-0 flex-1"><p className="break-words font-semibold text-slate-700">{nameOf(delivery.fromBoxId)} → {nameOf(delivery.toBoxId)}</p><p className="mt-0.5 text-slate-400">{delivery.kind==='handoff'?'Handoff':'Message'} · <time dateTime={new Date(delivery.createdAt).toISOString()}>{new Date(delivery.createdAt).toLocaleString()}</time>{delivery.origin==='user'?' · sent by you':''}</p></div><span className={`shrink-0 rounded-full px-2 py-0.5 font-medium ${status.className}`}>{status.label}</span></div>
              <p data-testid="conversation-request" className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{delivery.content}</p>
              {delivery.error&&<p className="mt-2 text-[11px] text-rose-600">{delivery.error}</p>}
            </div>
            {results.map(result=><div key={result.id} data-testid="conversation-result" className="border-t border-slate-100 bg-indigo-50/35 p-3"><p className="mb-1 text-[10px] font-semibold text-indigo-700">{nameOf(delivery.toBoxId)} · {delivery.status==='delivered'?'Result':'Output'}<time className="ml-2 font-normal text-slate-400" dateTime={new Date(result.createdAt).toISOString()}>{new Date(result.createdAt).toLocaleTimeString()}</time></p><p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{result.content}</p></div>)}
            {delivery.status==='running'&&<p role="status" className="border-t border-indigo-100 bg-indigo-50/35 px-3 py-2 text-[11px] text-indigo-600">{nameOf(delivery.toBoxId)} is working. Results will appear here.</p>}
            {delivery.status==='delivered'&&!results.length&&<p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-400">No recorded reply is available for this exchange.</p>}
            <DeliveryContextDetails workspaceId={workspace.id} delivery={delivery}/>
          </article>
        })}
      </div>
      <AgentConversationComposer workspaceId={workspace.id} agents={[{boxId,title:names[0]},{boxId:peerBoxId,title:names[1]}]} allowedSenders={allowedSenders} flush={flush} onQueued={() => { scrollIntent.current='bottom'; refreshRef.current() }}/>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}

export function AgentConversationDialog({workspace,editor,flush}: {workspace:Workspace;editor:Editor|null;flush:()=>Promise<void>}) {
  const pair=useValue('open agent conversation',()=>openAgentConversationAtom.get(),[])
  const agents=useValue('conversation participants',()=>{
    if (!editor||!pair) return null
    const first=editor.getShape(pair.boxId as TLShapeId),second=editor.getShape(pair.peerBoxId as TLShapeId)
    return first?.type==='agent-box'&&second?.type==='agent-box'?[String(first.props['title']),String(second.props['title'])] as [string,string]:null
  },[editor,pair])
  const allowedSenders=useValue('conversation outgoing directions',()=>{
    if (!editor||!pair) return []
    return directedAgentLinks(editor.store.allRecords() as unknown as CanvasRecord[])
      .filter(link=>(link.from===pair.boxId&&link.to===pair.peerBoxId)||(link.from===pair.peerBoxId&&link.to===pair.boxId)).map(link=>link.from)
  },[editor,pair])
  if (!pair||!agents) return null
  return <ConversationPanel key={JSON.stringify([workspace.id,pair.boxId,pair.peerBoxId])} workspace={workspace} boxId={pair.boxId} peerBoxId={pair.peerBoxId} names={agents} allowedSenders={allowedSenders} flush={flush}/>
}
