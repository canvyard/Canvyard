import { useState } from 'react'
import { Check, GitCompareArrows } from 'lucide-react'
import type { AgentContextInspection, ContextDiffChunk, ContextSourceChange } from '@canvyard/shared'
import { captureLabel } from './ContextBreakdown'

const KIND = {
  added: { label: 'Added', style: 'bg-emerald-50 text-emerald-700' },
  removed: { label: 'Removed', style: 'bg-rose-50 text-rose-700' },
  changed: { label: 'Changed', style: 'bg-amber-50 text-amber-700' },
}
const SCOPE = { role: 'Role', project: 'Project', pane: 'Pane', requirements: 'Agent', combined: 'Merged text' }

function DiffLines({chunks}: {chunks:ContextDiffChunk[]}) {
  const [limit,setLimit]=useState(120)
  const total=chunks.reduce((count,chunk)=>count+(chunk.kind==='omitted'?1:chunk.lines.length),0)
  const rows=[]
  for (const [chunkIndex,chunk] of chunks.entries()) {
    if(rows.length>=limit)break
    if(chunk.kind==='omitted') {
      rows.push(<div key={`skip-${chunkIndex}`} className="bg-slate-100 px-3 py-1 text-[10px] text-slate-400">… {chunk.omitted.toLocaleString()} unchanged lines …</div>)
      continue
    }
    for(let index=0;index<chunk.lines.length&&rows.length<limit;index++) {
      const style=chunk.kind==='added'?'bg-emerald-50 text-emerald-900':chunk.kind==='removed'?'bg-rose-50 text-rose-900':'bg-white text-slate-500'
      rows.push(<div key={`${chunkIndex}-${index}`} data-diff-kind={chunk.kind} className={`grid grid-cols-[2rem_2rem_1rem_minmax(0,1fr)] gap-1 px-2 py-0.5 font-mono text-[10px] leading-relaxed ${style}`}>
        <span aria-hidden="true" className="select-none text-right opacity-45">{chunk.oldLine===null?'':chunk.oldLine+index}</span><span aria-hidden="true" className="select-none text-right opacity-45">{chunk.newLine===null?'':chunk.newLine+index}</span>
        <span className="select-none text-center">{chunk.kind==='added'?'+':chunk.kind==='removed'?'−':' '}</span><span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{chunk.lines[index]||' '}</span>
      </div>)
    }
  }
  return <><div className="overflow-hidden rounded-lg border border-slate-200" aria-label="Line changes; previous and current line numbers">{rows}</div>
    {total>limit&&<button type="button" onClick={()=>setLimit(value=>value+120)} className="mt-2 cursor-pointer text-[11px] font-medium text-indigo-600">Show more changes ({(total-limit).toLocaleString()} lines remaining)</button>}</>
}

function SourceChange({source}: {source:ContextSourceChange}) {
  const kind=KIND[source.kind]
  return <details open data-testid="context-source-change" data-change-kind={source.kind} className="rounded-xl border border-slate-200 bg-white p-3">
    <summary className="cursor-pointer break-words text-xs font-medium text-slate-700"><span className="mr-1 text-slate-400">{SCOPE[source.scope]} ·</span>{source.label}<span className={`ml-2 inline-block rounded-full px-2 py-0.5 text-[10px] ${kind.style}`}>{kind.label}</span><span className="ml-2 inline-flex gap-2 text-[10px]"><span className="text-emerald-700">+{source.addedLines}</span><span className="text-rose-700">−{source.removedLines}</span></span></summary>
    <div className="mt-2 space-y-2">
      {source.previousLabel&&source.previousLabel!==source.label&&<p className="text-[10px] text-slate-500">Previously: {source.previousLabel}</p>}
      {source.previousPath===source.currentPath?source.currentPath&&<p className="break-all font-mono text-[10px] text-slate-400">{source.currentPath}</p>:<div className="space-y-1 break-all font-mono text-[10px]">{source.previousPath&&<p className="text-rose-700">− {source.previousPath}</p>}{source.currentPath&&<p className="text-emerald-700">+ {source.currentPath}</p>}</div>}
      {source.formattingOnly?<p className="text-[11px] text-slate-500">Only line endings or the final newline changed.</p>:source.chunks.length?<><p className="text-[10px] text-slate-400">Previous → current · <span className="text-rose-700">− removed</span> · <span className="text-emerald-700">+ added</span></p>{source.coarse&&<p className="text-[10px] text-slate-500">Large changed block shown as an old/new replacement.</p>}<DiffLines chunks={source.chunks}/></>:<p className="text-[11px] text-slate-500">{source.kind==='changed'?'Text is unchanged; the source name or path changed.':'Empty source file.'}</p>}
    </div>
  </details>
}

export function ContextChangesPanel({comparison}: {comparison:NonNullable<AgentContextInspection['comparison']>}) {
  const {capture,changes}=comparison
  const changed=changes.sources.length>0||changes.metadata.length>0
  return <section data-testid="context-changes" className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/35 p-3">
    <div><h3 className="flex items-center gap-2 text-xs font-semibold text-slate-800"><GitCompareArrows className="h-4 w-4 text-indigo-600"/>Changes since last capture</h3><p className="mt-1 break-words text-[10px] text-slate-500">Compared with {captureLabel(capture)}</p></div>
    {!changed?<p data-testid="context-unchanged" className="flex items-center gap-1.5 text-[11px] text-emerald-700"><Check className="h-3.5 w-3.5"/>No inherited context changes since this capture.</p>:<>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]" role="status"><span className="text-slate-500">Sources:</span>{(['added','removed','changed'] as const).map(kind=><span key={kind} className={KIND[kind].style.split(' ')[1]}>{changes.sources.filter(source=>source.kind===kind).length} {kind}</span>)}<span className="text-slate-500">+{changes.addedLines} / −{changes.removedLines} lines</span></p>
      {!changes.combinedMarkdownChanged&&<p className="text-[11px] text-slate-500">The combined Markdown is unchanged. Source formatting, identity, or attachment details changed.</p>}
      {changes.metadata.map(item=><div key={item.label} data-testid="context-metadata-change" className="rounded-lg border border-slate-200 bg-white p-3 text-[11px]"><p className="mb-1 font-semibold text-slate-700">{item.label}</p><p className="break-all text-rose-700">− {item.before||'(none)'}</p><p className="break-all text-emerald-700">+ {item.after||'(none)'}</p></div>)}
      {changes.sources.map(source=><SourceChange key={`${capture.id}:${source.id}`} source={source}/>)}
    </>}
    <p className="text-[10px] leading-relaxed text-slate-400">This compares inherited context for the next turn. Request text, chat history, and CLI-managed memory are separate. Refresh to reread external file edits.</p>
  </section>
}
