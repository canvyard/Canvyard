import { useEffect, useRef, useState } from 'react'
import { useValue, type Editor, type TLShapeId } from '../../canvas/engine/index.ts'
import { AtSign, Bot, Loader2, MessagesSquare, Send, Square, X } from 'lucide-react'
import { projectChatAgents, resolveProjectChatRecipients, type ProjectChatSend, type Workspace } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { boxActivityAtom, openChatForBox } from '../../state/appState'
import { useProjectChat } from './useProjectChat'
import { CancelConversationButton } from './CancelConversationButton'
import { getBoxPalette } from '../../lib/palette'
import { MessageActions } from './MessageActions'
import { AgentReplyText } from './AgentReplyText'

function loadDraft(workspaceId: string): {text:string;recipients:string[];bindings:ProjectChatSend['bindings']} {
  try {
    const value = JSON.parse(sessionStorage.getItem(`project-chat-draft:v1:${workspaceId}`) ?? '{}')
    return {text:typeof value.text === 'string' ? value.text : '',recipients:Array.isArray(value.recipients) ? value.recipients.filter((id:unknown) => typeof id === 'string') : [],bindings:Array.isArray(value.bindings) ? value.bindings.filter((item:unknown) => item && typeof item === 'object' && typeof (item as {handle?:unknown}).handle === 'string' && typeof (item as {boxId?:unknown}).boxId === 'string') : []}
  } catch { return {text:'',recipients:[],bindings:[]} }
}

function loadSubmission(workspaceId: string): {key:string;id:string} | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(`project-chat-submission:v1:${workspaceId}`) ?? 'null')
    return value && typeof value.key === 'string' && typeof value.id === 'string' ? value : null
  } catch { return null }
}

export function ProjectChatPanel({workspace,open,editor,flush,onClose,hasAgentChat}: {
  workspace: Workspace; open: boolean; editor: Editor | null; flush: () => Promise<void>; onClose: () => void; hasAgentChat: boolean
}) {
  const {history,error,loading,loadingOlder,loadOlder,refresh,addEntry} = useProjectChat(workspace.id,open)
  const agents = useValue('project chat agents', () => projectChatAgents(editor?.store.allRecords() ?? []), [editor])
  const activities = useValue('project chat activity', () => boxActivityAtom.get(), [])
  const [draft,setDraft] = useState(() => loadDraft(workspace.id))
  const [busy,setBusy] = useState(false)
  const [sendError,setSendError] = useState<string | null>(null)
  const [query,setQuery] = useState<{start:number;end:number;text:string} | null>(null)
  const [choice,setChoice] = useState(0)
  const [width,setWidth] = useState(460)
  const sending = useRef(false)
  const submission = useRef<{key:string;id:string} | null | undefined>(undefined)
  if (submission.current === undefined) submission.current = loadSubmission(workspace.id)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const timeline = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const drag = useRef<{x:number;width:number} | null>(null)
  useEffect(() => { try { sessionStorage.setItem(`project-chat-draft:v1:${workspace.id}`,JSON.stringify(draft)) } catch { /* Draft remains in memory when storage is unavailable. */ } }, [workspace.id,draft])
  useEffect(() => { if (open && stickToBottom.current && timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight }, [open,history.entries])
  useEffect(() => { if (open) textarea.current?.focus() }, [open])
  let recipients: string[] = [], routingError: string | null = null
  try { recipients = resolveProjectChatRecipients(draft.text,agents,draft.recipients,draft.bindings) }
  catch (err) { routingError = err instanceof Error ? err.message : 'Choose recipients.' }
  const options = [{boxId:'all',title:'Everyone in this project',handle:'all',color:'violet',configured:true},...agents].filter(agent => !query || agent.handle.includes(query.text.toLowerCase()) || agent.title.toLowerCase().includes(query.text.toLowerCase())).sort((a,b) => {
    if (!query?.text) return 0
    const value=query.text.toLowerCase()
    const rank=(agent: {handle:string}) => agent.handle === value ? 0 : agent.handle === 'all' ? 3 : agent.handle.startsWith(value) ? 1 : 2
    return rank(a)-rank(b)
  })
  const mention = (value: string, caret: number) => {
    const match = value.slice(0,caret).match(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u)
    setQuery(match ? {start:caret-match[1]!.length-1,end:caret,text:match[1]!} : null)
    setChoice(0)
  }
  const pick = (agent: typeof options[number]) => {
    const start = query?.start ?? draft.text.length, end = query?.end ?? draft.text.length
    const token = `@${agent.handle} `
    setDraft(previous => ({...previous,text:previous.text.slice(0,start)+token+previous.text.slice(end),bindings:agent.boxId === 'all' ? previous.bindings : [...previous.bindings.filter(binding => binding.handle !== agent.handle),{handle:agent.handle,boxId:agent.boxId}]}))
    setQuery(null); setSendError(null)
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start+token.length,start+token.length) })
  }
  const send = async () => {
    if (sending.current || !draft.text.trim() || routingError) return
    sending.current = true; setBusy(true); setSendError(null); setQuery(null)
    const body = {text:draft.text.trim(),recipients:draft.recipients,bindings:draft.bindings}
    const key = JSON.stringify(body)
    if (submission.current?.key !== key) submission.current = {key,id:crypto.randomUUID()}
    try { sessionStorage.setItem(`project-chat-submission:v1:${workspace.id}`,JSON.stringify(submission.current)) } catch { /* In-memory retries still reuse this ID. */ }
    try {
      await flush()
      const {entry} = await api.sendProjectChat(workspace.id,{...body,requestId:submission.current.id})
      addEntry(entry); stickToBottom.current = true
      const nextDraft = {text:'',recipients:entry.recipients.map(recipient => recipient.boxId),bindings:[]}
      try {
        sessionStorage.setItem(`project-chat-draft:v1:${workspace.id}`,JSON.stringify(nextDraft))
        sessionStorage.removeItem(`project-chat-submission:v1:${workspace.id}`)
      } catch { /* Preserve the receipt if saving the cleared draft failed. */ }
      setDraft(nextDraft); submission.current = null
    } catch (err) { setSendError(err instanceof Error ? err.message : 'Unable to send. Your draft is preserved.') }
    finally { sending.current = false; setBusy(false); requestAnimationFrame(() => textarea.current?.focus()) }
  }
  const deliveryAction = async (boxId: string, deliveryId: string, action: 'cancel' | 'retry') => {
    try { await api.deliveryAction(workspace.id,boxId,deliveryId,action); await refresh() }
    catch (err) { setSendError(err instanceof Error ? err.message : 'Unable to update delivery.') }
  }
  const openAgent = (boxId: string) => {
    const shape = editor?.getShape(boxId as TLShapeId)
    if (!editor || !shape) { setSendError('This agent is no longer on the canvas.'); return }
    const page = editor.getAncestorPageId(shape)
    if (page) editor.setCurrentPage(page)
    editor.select(shape.id)
    editor.zoomToSelection({ animation: { duration: 200 } })
    openChatForBox(boxId)
  }
  if (!open) return null
  return <section role="region" aria-label="Project Chat" data-testid="project-chat-panel" data-chat-surface style={{width,maxWidth:'100%'}} className="pointer-events-auto absolute inset-y-0 right-0 z-[360] flex min-w-0 flex-col border-l border-slate-200 bg-white shadow-2xl" onKeyDown={event => { if (event.key === 'Escape' && !query) onClose() }}>
    <div role="separator" aria-label="Resize project chat" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={320} aria-valuemax={900} tabIndex={0} className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none focus:bg-indigo-200"
      onPointerDown={event => { drag.current = {x:event.clientX,width}; event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={event => { if (drag.current) setWidth(Math.max(320,Math.min(900,drag.current.width+drag.current.x-event.clientX))) }}
      onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
      onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setWidth(value => Math.max(320,Math.min(900,value+(event.key === 'ArrowLeft' ? 20 : -20)))) } }} />
    <header className="flex shrink-0 items-center gap-2 border-b border-indigo-100 bg-indigo-50/60 px-4 py-3">
      <MessagesSquare className="h-5 w-5 shrink-0 text-indigo-600" />
      <div className="min-w-0 flex-1"><h2 className="text-sm font-semibold text-slate-800">Project Chat</h2><p className="truncate text-xs text-slate-500">{workspace.name} · Shared project discussion</p></div>
      {hasAgentChat && <button type="button" onClick={onClose} className="cursor-pointer rounded-lg px-2 py-1 text-xs text-indigo-700 hover:bg-indigo-100">Agent chat</button>}
      <button type="button" aria-label="Close project chat" onClick={onClose} className="cursor-pointer rounded-lg p-1.5 hover:bg-indigo-100"><X className="h-4 w-4" /></button>
    </header>
    <CancelConversationButton key={workspace.id} conversationKey={history.entries.at(-1)?.id ?? ''} disabled={busy || loading} onCancel={async () => { await api.cancelProjectConversation(workspace.id); await refresh() }} />
    <div ref={timeline} data-testid="project-chat-timeline" className="min-h-0 flex-1 space-y-5 overflow-y-auto bg-slate-50/50 p-4" onScroll={event => { const el=event.currentTarget; stickToBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight < 80 }}>
      {history.nextBefore && <button type="button" disabled={loadingOlder} onClick={() => { stickToBottom.current=false; void loadOlder() }} className="w-full cursor-pointer text-xs text-indigo-600 disabled:opacity-50">{loadingOlder ? 'Loading…' : 'Load earlier messages'}</button>}
      {loading && <p role="status" className="text-center text-xs text-slate-500">Loading project chat…</p>}
      {!loading && !history.entries.length && <div className="py-12 text-center"><MessagesSquare className="mx-auto mb-3 h-9 w-9 text-indigo-300" /><h3 className="text-sm font-semibold text-slate-700">Bring your agents into the conversation</h3><p className="mx-auto mt-2 max-w-xs text-xs leading-relaxed text-slate-500">Use @name to address one agent, or @all to hear from everyone. Replies stay here when you return.</p></div>}
      {history.entries.map(entry => <article key={entry.id} data-testid="project-chat-entry" className="space-y-3">
        <div className="rounded-xl bg-indigo-600 px-3 py-2.5 text-white"><div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-indigo-100"><span>You → {entry.recipients.map(recipient => recipient.title).join(', ')}</span></div><p className="whitespace-pre-wrap break-words text-xs leading-relaxed [overflow-wrap:anywhere]">{entry.text}</p><MessageActions text={entry.text} createdAt={entry.createdAt} /></div>
        <div className="ml-3 space-y-2 border-l-2 border-indigo-100 pl-3">{entry.deliveries.map(item => {
          const delivery = item.delivery
          const currentAgent = agents.find(agent => agent.boxId === delivery.toBoxId)
          const color = currentAgent?.color ?? entry.recipients.find(recipient => recipient.boxId === delivery.toBoxId)?.color ?? 'violet'
          const palette = getBoxPalette(color)
          const phase = activities[delivery.toBoxId]?.phase
          const paused = history.agents.find(agent => agent.boxId === delivery.toBoxId)?.paused
          const status = delivery.status === 'delivered' ? 'Completed' : delivery.status === 'running' ? phase === 'needs_attention' ? 'Needs attention' : phase === 'running_tools' ? 'Running tools' : 'Thinking…' : delivery.status === 'queued' ? !currentAgent ? 'Agent unavailable' : !currentAgent.configured ? 'Waiting for CLI setup' : paused ? 'Queued · Inbox paused' : 'Queued' : delivery.status === 'failed' ? 'Needs attention' : 'Cancelled'
          return <div key={delivery.id} data-testid="project-chat-agent-reply" data-status={delivery.status} data-agent-color={color} style={{borderColor:palette.border,backgroundColor:palette.cardBg}} className="overflow-hidden rounded-xl border p-3">
            <div style={{backgroundColor:palette.headerBg}} className="-mx-3 -mt-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2"><button type="button" onClick={() => openAgent(delivery.toBoxId)} style={{color:palette.headerText}} className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs font-semibold hover:opacity-80"><span style={{backgroundColor:palette.dot}} className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-white"><Bot className="h-3.5 w-3.5" /></span><span className="truncate">{currentAgent?.title ?? delivery.toTitle}</span></button><span role="status" className={`flex items-center gap-1 rounded-full bg-white px-1.5 py-0.5 text-[10px] ${delivery.status === 'failed' ? 'text-rose-600' : delivery.status === 'delivered' ? 'text-emerald-600' : 'text-slate-500'}`}>{delivery.status === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}{status}</span></div>
            {item.replies.map(reply => <div key={reply.id} className="mt-2 text-xs leading-relaxed text-slate-700"><AgentReplyText text={reply.content} /><MessageActions text={reply.content} createdAt={reply.createdAt}
              forkDisabled={busy || loading || Boolean(editor?.getIsReadonly()) || delivery.status === 'running'}
              onFork={reply.sessionId && currentAgent ? async () => {
                setBusy(true)
                try { await flush(); await api.forkConversation(reply.sessionId!, reply.id); openAgent(delivery.toBoxId) }
                finally { setBusy(false) }
              } : undefined} /></div>)}
            {item.streamingText && delivery.status === 'running' && <div data-testid="project-chat-stream" className="mt-2 text-xs leading-relaxed text-slate-700"><AgentReplyText text={item.streamingText} /><span className="ml-1 inline-block h-3 w-1 bg-indigo-400 motion-safe:animate-pulse" /></div>}
            {delivery.error && <p className="mt-2 text-[11px] text-rose-600">{delivery.error}</p>}
            {delivery.status === 'delivered' && !item.replies.length && <p className="mt-2 text-xs text-slate-400">Completed without a text reply.</p>}
            <div className="mt-2 flex flex-wrap justify-end gap-3 text-[10px] text-indigo-600">
              {delivery.status === 'queued' && <button type="button" onClick={() => void deliveryAction(delivery.toBoxId,delivery.id,'cancel')} className="cursor-pointer">Cancel</button>}
              {delivery.status === 'queued' && paused && <button type="button" onClick={() => { void api.pauseInbox(workspace.id,delivery.toBoxId,false).then(refresh).catch(err => setSendError(String(err))) }} className="cursor-pointer">Resume inbox</button>}
              {delivery.status === 'running' && item.sessionId && <button type="button" onClick={() => daemonSocket.send({type:'chat.stop',sessionId:item.sessionId!})} className="flex cursor-pointer items-center gap-1 text-rose-600"><Square className="h-3 w-3" />Stop</button>}
              {delivery.status === 'failed' && <button type="button" onClick={() => void deliveryAction(delivery.toBoxId,delivery.id,'retry')} className="cursor-pointer">Retry</button>}
              {(delivery.status === 'failed' || (delivery.status === 'running' && phase === 'needs_attention')) && <button type="button" onClick={() => openAgent(delivery.toBoxId)} className="cursor-pointer">Open agent chat</button>}
            </div>
          </div>
        })}</div>
      </article>)}
    </div>
    {error && <div role="alert" className="flex shrink-0 justify-between gap-2 bg-amber-50 px-4 py-2 text-xs text-amber-800">{error}<button type="button" onClick={() => void refresh()} className="cursor-pointer underline">Retry</button></div>}
    <form className="relative shrink-0 space-y-2 border-t border-slate-200 bg-white p-3" onSubmit={event => { event.preventDefault(); void send() }}>
      {query && <div role="listbox" id="project-chat-mentions" aria-label="Mention an agent" className="absolute inset-x-3 bottom-full mb-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
        {options.length ? options.map((agent,index) => <button key={agent.boxId} type="button" role="option" id={`project-mention-${index}`} aria-selected={choice === index} onMouseDown={event => event.preventDefault()} onClick={() => pick(agent)} className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs ${choice === index ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-50'}`}><span className="flex min-w-0 items-center gap-2 font-medium"><span aria-hidden="true" style={{backgroundColor:getBoxPalette(agent.color ?? 'violet').dot}} className="h-2.5 w-2.5 shrink-0 rounded-full" /><span className="truncate">@{agent.handle}</span></span><span className="truncate text-[10px] text-slate-500">{agent.boxId === 'all' ? `${agents.length} agents` : agent.title}</span></button>) : <p className="p-3 text-xs text-slate-500">No matching agents</p>}
      </div>}
      <div className="flex items-start gap-2"><span className="shrink-0 py-1 text-[10px] text-slate-500">To</span><div aria-label="Message recipients" className="flex min-w-0 flex-1 flex-wrap gap-1">{recipients.length ? recipients.map(id => {
        const agent = agents.find(agent => agent.boxId === id)
        const palette = getBoxPalette(agent?.color ?? 'violet')
        return <span key={id} data-agent-color={agent?.color ?? 'violet'} style={{backgroundColor:palette.headerBg,color:palette.headerText,borderColor:palette.border}} className="max-w-full truncate rounded-md border px-2 py-1 text-[10px] font-medium">{agent?.title}</span>
      }) : <span className="py-1 text-[10px] text-slate-400">Choose agents with @name or @all</span>}</div><button type="button" disabled={busy} aria-label="Choose message recipients" onClick={() => { const caret=textarea.current?.selectionStart ?? draft.text.length; const prefix=draft.text.slice(0,caret); const addition=prefix && !/\s$/.test(prefix) ? ' @' : '@'; const next=prefix+addition+draft.text.slice(caret); setDraft(previous => ({...previous,text:next})); mention(next,caret+addition.length); textarea.current?.focus() }} className="cursor-pointer rounded-lg p-1 text-indigo-600 hover:bg-indigo-50"><AtSign className="h-4 w-4" /></button></div>
      <textarea ref={textarea} aria-label="Project chat message" role="combobox" aria-expanded={Boolean(query)} aria-controls="project-chat-mentions" aria-autocomplete="list" aria-activedescendant={query && options[choice] ? `project-mention-${choice}` : undefined} value={draft.text} disabled={busy} maxLength={20_000} rows={3} placeholder="Message @name or @all…" className="block max-h-40 w-full resize-y rounded-xl border border-slate-200 px-3 py-2 text-xs leading-relaxed outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:opacity-50"
        onChange={event => { setDraft(previous => ({...previous,text:event.target.value})); setSendError(null); mention(event.target.value,event.target.selectionStart) }}
        onClick={event => mention(event.currentTarget.value,event.currentTarget.selectionStart)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (query && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setQuery(null); return }
          if (query && options.length && ['ArrowDown','ArrowUp'].includes(event.key)) { event.preventDefault(); setChoice(value => (value+(event.key === 'ArrowDown' ? 1 : options.length-1)) % options.length); return }
          if (query && options[choice] && ['Enter','Tab'].includes(event.key)) { event.preventDefault(); pick(options[choice]!); return }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit() }
        }} />
      {sendError && <p role="alert" className="text-xs text-rose-600">{sendError}</p>}
      {routingError && !query && draft.text.trim() && <p role="status" className="text-[10px] text-amber-700">{routingError}</p>}
      <div className="flex items-center justify-between gap-3"><p className="text-[10px] leading-relaxed text-slate-400">Addressed agents receive this room’s recent discussion.<br />Shift+Enter for a new line.</p><button type="submit" disabled={busy || !draft.text.trim() || Boolean(routingError)} className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-default disabled:opacity-40"><Send className="h-3 w-3" />{busy ? 'Sending…' : 'Send'}</button></div>
    </form>
  </section>
}
