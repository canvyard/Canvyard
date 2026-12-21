import { AppSelect } from '../../ui/AppSelect'
import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Layers, RefreshCw, X } from 'lucide-react'
import type { AgentContextCapture, AgentContextInspection } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { inspectContextBoxIdAtom, openPaneContextIdAtom } from '../../state/appState'
import { ContextBreakdown, captureLabel } from './ContextBreakdown'
import { ContextChangesPanel } from './ContextChangesPanel'

export function AgentContextInspectorDialog({workspaceId,boxId,flush}: {workspaceId:string;boxId:string;flush:()=>Promise<void>}) {
  const [inspection,setInspection]=useState<AgentContextInspection|null>(null)
  const [selected,setSelected]=useState('current')
  const [capture,setCapture]=useState<AgentContextCapture|null>(null)
  const [error,setError]=useState<string|null>(null)
  const [loading,setLoading]=useState(false)
  const [revision,setRevision]=useState(0)
  const sequence=useRef(0)
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>|null=null
    const load=async()=>{
      const request=++sequence.current
      setLoading(true);setError(null)
      try {await flush();const result=await api.inspectAgentContext(workspaceId,boxId);if(active&&request===sequence.current)setInspection(result)}
      catch(err){if(active&&request===sequence.current)setError(err instanceof Error?err.message:'Unable to inspect context')}
      finally{if(active&&request===sequence.current)setLoading(false)}
    }
    void load()
    const off=daemonSocket.subscribe(event=>{
      if(event.type==='hello'||event.type==='roles.updated'||event.type==='collaboration.updated'&&event.workspaceId===workspaceId||event.type==='context.captured'&&event.workspaceId===workspaceId&&event.boxId===boxId) {
        sequence.current++
        if(!timer)timer=setTimeout(()=>{timer=null;void load()},40)
      }
    })
    return()=>{active=false;sequence.current++;off();if(timer)clearTimeout(timer)}
  },[workspaceId,boxId,flush,revision])
  useEffect(()=>{
    setCapture(null)
    if(selected==='current')return
    let active=true
    void api.contextCapture(workspaceId,boxId,selected).then(result=>{if(active)setCapture(result)}).catch(err=>{if(active)setError(err instanceof Error?err.message:'Unable to load capture')})
    return()=>{active=false}
  },[workspaceId,boxId,selected,inspection])
  const context=selected==='current'?inspection?.current:capture?.context
  const changed=capture&&inspection?.current&&(capture.context.combinedMarkdown!==inspection.current.combinedMarkdown||capture.context.workspaceDir!==inspection.current.workspaceDir)
  const close=()=>{inspectContextBoxIdAtom.set(null);openPaneContextIdAtom.set(null)}
  return <Dialog.Root open onOpenChange={open=>{if(!open)close()}}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs"/>
    <Dialog.Content data-testid="agent-context-inspector" className="fixed left-1/2 top-1/2 z-[510] flex max-h-[90vh] w-[calc(100vw-16px)] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4"><div><Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Layers className="h-4 w-4 text-indigo-600"/>Agent context · {context?.agentName??inspection?.current?.agentName??'Agent card'}</Dialog.Title><Dialog.Description className="mt-1 text-[11px] text-slate-500">Inspect each source and the exact combined context, or review a saved turn.</Dialog.Description></div><Dialog.Close aria-label="Close context" className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4"/></Dialog.Close></header>
      <div className="flex shrink-0 items-end gap-2 border-b border-slate-100 px-4 py-3"><label className="min-w-0 flex-1 text-[10px] font-medium text-slate-500">Context version<AppSelect aria-label="Context version" value={selected} onValueChange={setSelected} className="mt-1 w-full" options={[{ value: 'current', label: 'Current files · preview for the next turn' }, ...(inspection?.captures ?? []).map(item => ({ value: item.id, label: captureLabel(item) }))]} /></label><button aria-label="Refresh agent context" type="button" disabled={loading} onClick={()=>setRevision(value=>value+1)} className="cursor-pointer rounded-lg border border-slate-200 p-2 text-slate-500 disabled:opacity-40"><RefreshCw className="h-4 w-4"/></button></div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50/50 p-4">
        {selected==='current'?<p className="text-[11px] text-indigo-600">Current files are resolved again when the next turn starts.{inspection?.captures.length===0?' No saved context captures yet; older turns cannot be reconstructed.':''}</p>:<p className="text-[11px] text-indigo-600">Saved context at runtime dispatch. Later file edits do not change this capture.{changed?' Current context has changed since this turn.':''}</p>}
        {error&&<p role="alert" className="text-xs text-rose-600">{error}</p>}
        {selected==='current'&&inspection?.comparison&&<ContextChangesPanel comparison={inspection.comparison}/>}
        {selected==='current'&&inspection?.currentError?<p role="alert" className="text-xs text-rose-600">{inspection.currentError} Select a saved turn to review its captured context.</p>:context?<ContextBreakdown context={context} capture={selected==='current'?null:capture}/>:<p className="py-8 text-center text-xs text-slate-400">Loading context…</p>}
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
