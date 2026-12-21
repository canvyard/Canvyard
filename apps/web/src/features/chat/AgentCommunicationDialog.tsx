import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, Link2, MessagesSquare, Unlink, X } from 'lucide-react'
import { createBindingId, createShapeId, useValue, type Editor, type TLArrowBinding, type TLArrowShape, type TLShapeId } from '../../canvas/engine/index.ts'
import { CLI_PROVIDER_LABELS, type AgentCommunicationState, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { openCommunicationBoxIdAtom } from '../../state/appState'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import { disconnectAgents } from '../../canvas/agentConnections'

export function AgentCommunicationDialog({workspace,editor,flush}: {workspace:Workspace;editor:Editor|null;flush:()=>Promise<void>}) {
  const boxId = useValue('communication box',()=>openCommunicationBoxIdAtom.get(),[])
  const boxes = useValue('communication peers',()=>editor?.getCurrentPageShapes().filter((shape):shape is AgentCardShape=>shape.type==='agent-box')??[],[editor])
  const box = boxes.find(shape=>shape.id===boxId)
  const [loaded,setLoaded]=useState<{boxId:string;value:AgentCommunicationState}|null>(null)
  const state=loaded?.boxId===boxId?loaded.value:null
  const [target,setTarget]=useState(''), [connectTarget,setConnectTarget]=useState('')
  const [kind,setKind]=useState<'message'|'handoff'>('message'), [text,setText]=useState('')
  const [busy,setBusy]=useState(false), [error,setError]=useState<string|null>(null), [notice,setNotice]=useState('')
  const request = useRef(0)
  const scope = useRef(boxId)
  scope.current = boxId
  const submission = useRef<{key:string;id:string}|null>(null)
  const close=()=>openCommunicationBoxIdAtom.set(null)
  const refresh = async () => {
    if (!boxId || scope.current !== boxId) return
    const id=++request.current
    const result=await api.communication(workspace.id,boxId)
    if (request.current!==id || scope.current !== boxId) return
    setLoaded({boxId,value:result})
    setTarget(previous=>result.outgoing.some(peer=>peer.boxId===previous)?previous:result.outgoing[0]?.boxId??'')
  }
  useEffect(()=>{
    setLoaded(null);setText('');setBusy(false);setError(null);setNotice('');setConnectTarget('');submission.current=null
    if (!boxId) return
    let active=true, timer:ReturnType<typeof setTimeout>|null=null
    void flush().then(()=>{if(active)return refresh()}).catch(err=>{if(active)setError(err instanceof Error?err.message:'Unable to load inbox')})
    const off=daemonSocket.subscribe(event=>{
      const relevant=event.type==='agent.delivery'?event.delivery.workspaceId===workspace.id&&(event.delivery.fromBoxId===boxId||event.delivery.toBoxId===boxId):event.type==='agent.inbox'&&event.workspaceId===workspace.id
      if (relevant&&!timer) timer=setTimeout(()=>{timer=null;void refresh().catch(()=>{})},30)
    })
    return ()=>{active=false;request.current++;off();if(timer)clearTimeout(timer)}
  },[workspace.id,boxId,flush])
  const perform=async(action:()=>Promise<void>)=>{
    const source=boxId
    setBusy(true);setError(null)
    try {await action();await refresh()} catch(err){if(scope.current===source)setError(err instanceof Error?err.message:'Unable to update communication')}
    finally{if(scope.current===source)setBusy(false)}
  }
  const connect=()=>perform(async()=>{
    if (!editor||!boxId||!connectTarget) return
    const from=editor.getShapePageBounds(boxId as TLShapeId), to=editor.getShapePageBounds(connectTarget as TLShapeId)
    if(!from||!to)throw new Error('Both boxes must be on this canvas.')
    const id=createShapeId()
    editor.run(()=>{
      editor.createShape<TLArrowShape>({id,type:'arrow',parentId:editor.getCurrentPageId(),x:from.center.x,y:from.center.y,props:{start:{x:0,y:0},end:{x:to.center.x-from.center.x,y:to.center.y-from.center.y},arrowheadStart:'none',arrowheadEnd:'arrow',color:'violet'}})
      editor.createBindings<TLArrowBinding>([
        {id:createBindingId(),type:'arrow',fromId:id,toId:boxId as TLShapeId,props:{terminal:'start',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true,snap:'none'}},
        {id:createBindingId(),type:'arrow',fromId:id,toId:connectTarget as TLShapeId,props:{terminal:'end',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true,snap:'none'}},
      ])
    })
    await flush();if(scope.current===boxId){setTarget(connectTarget);setConnectTarget('');setNotice('Connection created. Its arrow permits messages in this direction.')}
  })
  const send=()=>perform(async()=>{
    if(!boxId||!text.trim()||!target)return
    const action={to:target,kind,message:text.trim()}, key=JSON.stringify(action)
    if(submission.current?.key!==key)submission.current={key,id:crypto.randomUUID()}
    const id=submission.current.id
    await flush()
    await api.sendToAgent(workspace.id,boxId,action,id)
    if(scope.current===boxId){setText('');submission.current=null;setNotice('Queued. The recipient will use its own context and SOUL.md.')}
  })
  const disconnect=(peerId:string)=>perform(async()=>{
    if(!editor||!boxId)return
    disconnectAgents(editor,boxId as TLShapeId,peerId as TLShapeId)
    await flush()
    if(scope.current===boxId)setNotice('Disconnected. Queued messages on this route are cancelled. Running work can finish.')
  })
  return <Dialog.Root open={Boolean(boxId&&box)} onOpenChange={open=>{if(!open)close()}}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/30 backdrop-blur-xs"/>
    <Dialog.Content data-testid="agent-communication-dialog" aria-describedby="communication-policy" className="fixed left-1/2 top-1/2 z-[510] flex max-h-[88vh] w-[calc(100vw-16px)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-5 py-4"><div className="min-w-0"><Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-800"><MessagesSquare className="h-4 w-4"/>Connections & inbox</Dialog.Title><p className="mt-1 truncate text-xs text-slate-500">{box?.props.title}</p></div><Dialog.Close aria-label="Close connections and inbox" className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4"/></Dialog.Close></div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <p id="communication-policy" className="text-[11px] leading-relaxed text-slate-500">Arrows permit delivery toward their arrowheads. Busy recipients finish their current turn first. Every recipient keeps its own context and SOUL.md.</p>
        <section className="space-y-2 rounded-xl border border-slate-200 p-3"><h3 className="text-xs font-medium text-slate-700">Outgoing connections</h3>
          {state?.outgoing.length?<div className="space-y-2">{state.outgoing.map(peer=>{
            const recipient=boxes.find(shape=>shape.id===peer.boxId)
            const provider=recipient?.props.provider
            const model=provider?`${CLI_PROVIDER_LABELS[provider]} · ${recipient?.props.model||'CLI default'}`:'Choose a CLI on the recipient; messages will wait.'
            return <div key={peer.boxId} className="flex flex-wrap items-center gap-2 rounded-lg bg-indigo-50 px-2.5 py-2">
              <div className="min-w-0 flex-1"><span className="flex items-center gap-1 text-xs text-indigo-700"><ArrowRight className="h-3 w-3 shrink-0"/>{peer.title}</span><p className="mt-0.5 break-words text-[10px] text-slate-500">{model}{recipient?.props.reasoningEffort?` · ${recipient.props.reasoningEffort}`:''}</p>{peer.inboxPaused&&<p className="mt-0.5 text-[10px] text-amber-700">Recipient inbox paused. Queued messages will wait until resumed.</p>}</div>
              {peer.inboxPaused&&<button type="button" disabled={busy} onClick={()=>void perform(async()=>{await flush();await api.pauseInbox(workspace.id,peer.boxId,false)})} className="cursor-pointer text-[11px] text-indigo-600 disabled:opacity-40">Resume recipient inbox</button>}
              <button type="button" aria-label={`Disconnect from ${peer.title}`} disabled={busy||!editor} onClick={()=>void disconnect(peer.boxId)} className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50 disabled:opacity-40"><Unlink className="h-3 w-3"/>Disconnect</button>
            </div>
          })}</div>:<p className="text-[11px] text-slate-400">No outgoing routes. Connect a box below or bind an arrow between two boxes.</p>}
          <div className="flex gap-2"><AppSelect aria-label="Box to connect" value={connectTarget} onValueChange={setConnectTarget} className="flex-1" options={[{ value: '', label: 'Choose a box…' }, ...boxes.filter(peer => peer.id !== boxId && !state?.outgoing.some(link => link.boxId === peer.id)).map(peer => ({ value: peer.id, label: peer.props.title }))]} /><button type="button" disabled={busy||!connectTarget||Boolean(box?.isLocked)} onClick={()=>void connect()} className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs text-white disabled:opacity-40"><Link2 className="h-3 w-3"/>Connect</button></div>
          {Boolean(state?.incoming.length)&&<p className="text-[10px] text-slate-400">Incoming: {state?.incoming.map(peer=>peer.title).join(', ')}</p>}
        </section>
        <section className="space-y-2"><div className="flex flex-wrap gap-2"><AppSelect aria-label="Recipient agent" value={target} disabled={busy||!state?.outgoing.length} onValueChange={setTarget} className="flex-1" options={[{ value: '', label: 'Choose a connected recipient…' }, ...(state?.outgoing ?? []).map(peer => ({ value: peer.boxId, label: peer.title }))]} /><AppSelect aria-label="Delivery type" value={kind} onValueChange={value => setKind(value as typeof kind)} options={[{ value: 'message', label: 'Message' }, { value: 'handoff', label: 'Hand off work' }]} /></div><textarea aria-label="Message to connected agent" maxLength={20000} value={text} onChange={event=>setText(event.target.value)} rows={3} placeholder="Share information or describe the work to hand off…" className="w-full resize-y rounded-xl border border-slate-200 px-3 py-2 text-xs leading-relaxed outline-none focus:border-indigo-400"/><div className="flex justify-end"><button type="button" onClick={()=>void send()} disabled={busy||!state||!target||!text.trim()} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white disabled:opacity-40">{kind==='handoff'?'Hand off work':'Send message'}</button></div></section>
        {error&&<p role="alert" className="text-xs text-rose-600">{error}</p>}{notice&&<p role="status" className="text-[11px] text-emerald-700">{notice}</p>}
        <section className="space-y-2 border-t border-slate-100 pt-3"><div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold text-slate-700">Activity & inbox {state?.paused?'· Paused':''}</h3><button type="button" disabled={busy||!state} onClick={()=>void perform(async()=>{if(boxId&&state)await api.pauseInbox(workspace.id,boxId,!state.paused)})} className="cursor-pointer text-[11px] text-indigo-600 disabled:opacity-40">{state?.paused?'Resume inbox':'Pause inbox'}</button></div>
          {!state?<p className="text-xs text-slate-400">Loading connections…</p>:!state.deliveries.length?<p className="text-xs text-slate-400">No messages or handoffs yet.</p>:state.deliveries.map(delivery=><div key={delivery.id} data-testid="agent-delivery" data-status={delivery.status} className="rounded-xl border border-slate-200 bg-slate-50 p-3"><div className="flex flex-wrap items-center justify-between gap-1 text-[10px]"><span className="font-medium text-slate-600">{delivery.fromTitle} → {delivery.toTitle} · {delivery.kind==='handoff'?'Handoff':'Message'}{delivery.origin==='user'?' · sent by you':''}</span><span className="capitalize text-slate-500">{delivery.status}</span></div><p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">{delivery.content}</p>{delivery.error&&<p className="mt-1 text-[10px] text-rose-600">{delivery.error}</p>}<div className="mt-1 flex justify-end">{delivery.status==='queued'&&<button type="button" disabled={busy} onClick={()=>void perform(async()=>{if(boxId)await api.deliveryAction(workspace.id,boxId,delivery.id,'cancel')})} className="cursor-pointer text-[10px] text-rose-600">Cancel queued message</button>}{delivery.status==='failed'&&<button type="button" disabled={busy} onClick={()=>void perform(async()=>{if(boxId){await flush();await api.deliveryAction(workspace.id,boxId,delivery.id,'retry')}})} className="cursor-pointer text-[10px] text-indigo-600">Retry after reviewing work</button>}</div></div>)}
        </section>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
