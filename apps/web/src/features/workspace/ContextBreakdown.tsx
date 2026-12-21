import type { AgentContextCapture, AgentContextCaptureSummary, EffectiveContext } from '@canvyard/shared'

export const captureLabel = (capture:AgentContextCaptureSummary) => `${new Date(capture.capturedAt).toLocaleString()} · ${capture.provider??'Runtime'}${capture.model?` · ${capture.model}`:''}${capture.reasoningEffort?` · ${capture.reasoningEffort}`:''}`

function MarkdownSource({title,path,content}: {title:string;path?:string|null;content:string}) {
  return <details className="rounded-lg border border-slate-200 bg-white p-3">
    <summary className="cursor-pointer break-words text-xs font-medium text-slate-700">{title}<span className="ml-2 font-normal text-slate-400">{content.length.toLocaleString()} characters</span></summary>
    {path&&<p className="mt-2 break-all font-mono text-[10px] text-slate-400">{path}</p>}
    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{content||'(empty)'}</pre>
  </details>
}

export function ContextBreakdown({context,capture}: {context:EffectiveContext;capture?:AgentContextCapture|null}) {
  const projectFiles=context.projectSources??[{name:'CONTEXT.md',path:context.workspaceContextPath,content:context.workspaceContext}]
  return <div data-testid="context-breakdown" className="space-y-3">
    <p className="break-all text-[11px] text-slate-500">Working folder: <span className="font-mono">{context.workspaceDir}</span></p>
    <section className="space-y-2"><h3 className="text-xs font-semibold text-slate-700">1 · Project context <span className="font-normal text-slate-400">{projectFiles.length} included {projectFiles.length===1?'file':'files'}</span></h3>
      {projectFiles.length?projectFiles.map(file=><MarkdownSource key={file.path} title={file.name} path={file.path} content={file.content}/>):<p className="text-[11px] text-slate-400">No supported Markdown context files were found in this project.</p>}
    </section>
    <section className="space-y-2"><h3 className="text-xs font-semibold text-slate-700">2 · Pane skills & rules</h3>
      {context.frameId?<MarkdownSource title={context.frameName??'Attached pane'} path={context.subcontextPath} content={context.subcontext??''}/>:<p className="text-[11px] text-slate-400">No pane attached. No pane rules are added.</p>}
    </section>
    <section className="space-y-2"><h3 className="text-xs font-semibold text-slate-700">3 · Reusable role</h3>{context.rolePreset ? <MarkdownSource title={`${context.rolePreset.name} · revision ${context.rolePreset.revision}`} content={context.rolePreset.instructions} /> : <p className="text-[11px] text-slate-400">No reusable role assigned.</p>}</section>
    <section className="space-y-2"><h3 className="text-xs font-semibold text-slate-700">4 · {context.agentName}’s SOUL.md</h3><MarkdownSource title="SOUL.md" path={context.agentSoulPath ?? null} content={context.agentRequirements}/></section>
    <MarkdownSource title="Combined inherited Markdown · exact injected text" content={context.combinedMarkdown}/>
    {capture&&<section className="space-y-2 border-t border-slate-200 pt-3"><h3 className="text-xs font-semibold text-slate-700">Request for this turn</h3><pre data-testid="captured-request" className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-3 text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{capture.requestText}</pre>
      {capture.prompt!==null?<><MarkdownSource title="Exact CLI prompt for this attempt" content={capture.prompt}/><p className="text-[11px] text-slate-500">{capture.resuming?'The CLI resumed its existing conversation. Earlier native conversation state is retained by the CLI.':'This prompt includes the recent app conversation supplied to this new CLI session, when available.'}</p></>:<p className="text-[11px] text-slate-500">The inherited context was captured at runtime dispatch. No native CLI prompt was recorded for this attempt.</p>}
    </section>}
    <p className="text-[11px] leading-relaxed text-slate-500">These are the project files, pane rules, role, and agent SOUL.md that Canvyard supplies. The CLI can also load instructions or files itself and retain earlier conversation state.</p>
  </div>
}
