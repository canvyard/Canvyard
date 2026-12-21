import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useState } from 'react'
import type { AgentContextCapture, AgentDelivery, DeliveryContextInspection } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { ContextBreakdown, captureLabel } from '../workspace/ContextBreakdown'

export function DeliveryContextDetails({workspaceId,delivery}: {workspaceId:string;delivery:AgentDelivery}) {
  const [open,setOpen]=useState(false)
  const [inspection,setInspection]=useState<DeliveryContextInspection|null>(null)
  const [selected,setSelected]=useState('')
  const [capture,setCapture]=useState<AgentContextCapture|null>(null)
  const [error,setError]=useState<string|null>(null)
  useEffect(()=>{
    if(!open)return
    let active=true,generation=0,timer:ReturnType<typeof setTimeout>|null=null
    const refresh=async()=>{
      const request=++generation
      try {
        const result=await api.deliveryContext(workspaceId,delivery.fromBoxId,delivery.id)
        if(!active||request!==generation)return
        setInspection(result);setError(null)
        setSelected(previous=>[result.senderCapture,...result.recipientCaptures].some(item=>item?.id===previous)?previous:result.recipientCaptures.at(-1)?.id??'')
      }catch(err){if(active&&request===generation)setError(err instanceof Error?err.message:'Unable to inspect handoff')}
    }
    void refresh()
    const off=daemonSocket.subscribe(event=>{
      if(event.type==='hello'||event.type==='context.captured'&&event.workspaceId===workspaceId&&(event.boxId===delivery.fromBoxId||event.boxId===delivery.toBoxId)) {
        generation++
        if(!timer)timer=setTimeout(()=>{timer=null;void refresh()},40)
      }
    })
    return()=>{active=false;generation++;off();if(timer)clearTimeout(timer)}
  },[workspaceId,delivery.id,delivery.fromBoxId,delivery.toBoxId,delivery.status,open])
  useEffect(()=>{
    setCapture(null)
    if(!open||!selected||!inspection)return
    const boxId=inspection.senderCapture?.id===selected?delivery.fromBoxId:delivery.toBoxId
    let active=true
    void api.contextCapture(workspaceId,boxId,selected).then(result=>{if(active)setCapture(result)}).catch(err=>{if(active)setError(err instanceof Error?err.message:'Unable to load saved context')})
    return()=>{active=false}
  },[workspaceId,delivery.fromBoxId,delivery.toBoxId,open,selected,inspection])
  const senderSelected=selected!==''&&selected===inspection?.senderCapture?.id
  return <details data-testid="delivery-context-details" className="border-t border-slate-100 bg-slate-50/60 p-3" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-[11px] font-medium text-indigo-700">Inspect shared content & context</summary>
    {open&&<div className="mt-3 space-y-3">
      <section className="space-y-2"><h3 className="text-xs font-semibold text-slate-700">Shared from {delivery.fromTitle} to {delivery.toTitle}</h3>
        <p className="text-[11px] text-slate-500">{delivery.kind==='handoff'?'Handoff':'Message'} · Sender identity and delivery metadata accompany this exact text.</p>
        <pre data-testid="handoff-shared-content" className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-indigo-100 bg-white p-3 text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{delivery.content}</pre>
        <p className="text-[11px] leading-relaxed text-slate-500">The sender’s pane, SOUL.md, and full chat are not automatically attached. Anything the sender includes in the message text is shared. The recipient uses its own project context, pane rules, and SOUL.md.</p>
      </section>
      {error&&<p role="alert" className="text-[11px] text-rose-600">{error}</p>}
      {!inspection?<p className="text-[11px] text-slate-400">Loading context captures…</p>:<>
        {delivery.status==='queued'&&<p className="text-[11px] text-amber-700">Queued. The recipient’s context is resolved when this turn starts.</p>}
        {!inspection.recipientCaptures.length&&delivery.status!=='queued'&&<p className="text-[11px] text-slate-500">No recipient context capture was recorded for this exchange. Current files cannot establish what an older turn received.</p>}
        {!inspection.senderCapture&&<p className="text-[11px] text-slate-500">{delivery.origin==='user'?'Sent by you using the selected sender identity. The sender was not run to compose this message.':'No sender context capture is available for this exchange.'}</p>}
        {(inspection.senderCapture||inspection.recipientCaptures.length>0)&&<label className="block text-[10px] font-medium text-slate-500">Saved context<AppSelect aria-label="Handoff context capture" value={selected} onValueChange={setSelected} className="mt-1 w-full" options={[
          { value: '', label: 'Choose a captured turn…' },
          ...inspection.recipientCaptures.map(item => ({ value: item.id, label: `Recipient · ${captureLabel(item)}` })),
          ...(inspection.senderCapture ? [{ value: inspection.senderCapture.id, label: `Sender · ${captureLabel(inspection.senderCapture)} · not automatically shared` }] : []),
        ]} /></label>}
        {selected&&(capture?.id===selected?<section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3"><h3 className="text-xs font-semibold text-slate-700">{senderSelected?'Sender’s captured context · not automatically shared':'Recipient’s captured context for this request'}</h3><ContextBreakdown context={capture.context} capture={capture}/></section>:<p className="text-[11px] text-slate-400">Loading saved context…</p>)}
      </>}
    </div>}
  </details>
}
