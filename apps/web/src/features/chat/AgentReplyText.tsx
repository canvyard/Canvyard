import { Bot } from 'lucide-react'
import { replyBlocks, replyDisplayText, replyParts } from './agentReply'

function InlineReply({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{replyParts(text).map((part, index) => part.type === 'link'
    ? <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline underline-offset-2">{part.text}</a>
    : part.type === 'strong' ? <strong key={index}>{part.text}</strong>
      : part.type === 'code' ? <code key={index} className="rounded bg-slate-100 px-1 font-mono text-[11px]">{part.text}</code> : part.text)}</p>
}

export function AgentReplyText({ text }: { text: string }) {
  return <div className="space-y-2">{replyBlocks(replyDisplayText(text)).map((block, index) => block.type === 'subagent'
    ? <section key={index} data-testid="subagent-reply" aria-label={`Reply from ${block.title}`} className="min-w-0 overflow-hidden rounded-lg border border-indigo-200 bg-white">
      <header className="flex items-start gap-1.5 border-b border-indigo-100 bg-indigo-50 px-3 py-2 text-indigo-900">
        <Bot aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 break-words text-xs font-semibold [overflow-wrap:anywhere]">{block.title}</span>
        <span className="shrink-0 text-[10px] text-indigo-600">Subagent</span>
      </header>
      <div className="px-3 py-2"><InlineReply text={block.text} /></div>
    </section>
    : block.text.trim() ? <InlineReply key={index} text={block.text.trim()} /> : null)}</div>
}
