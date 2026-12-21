import { CheckCircle2, Clock3, MessageCircleQuestion, XCircle } from 'lucide-react'
import { CLI_PROVIDER_LABELS, type AgentPromptReceipt } from '@canvyard/shared'
import { AgentPromptDetails, approvalScope } from './AgentPromptDetails'

const outcomes = {
  approved: { label: 'Approved', Icon: CheckCircle2, colors: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  rejected: { label: 'Rejected', Icon: XCircle, colors: 'border-rose-200 bg-rose-50 text-rose-800' },
  answered: { label: 'Answered', Icon: MessageCircleQuestion, colors: 'border-indigo-200 bg-indigo-50 text-indigo-800' },
  expired: { label: 'Expired', Icon: Clock3, colors: 'border-slate-200 bg-slate-50 text-slate-700' },
}

export function AgentPromptReceiptCard({ receipt }: { receipt: AgentPromptReceipt }) {
  const { label, Icon, colors } = outcomes[receipt.status]
  return <section data-testid="agent-prompt-receipt" aria-label={`${label}: ${receipt.title}`} className={`min-w-0 space-y-2 rounded-xl border p-3 text-xs ${colors}`}>
    <div className="flex items-center justify-between gap-2">
      <span className="inline-flex items-center gap-1.5 font-semibold"><Icon aria-hidden="true" className="h-4 w-4" />{label}</span>
      <time dateTime={new Date(receipt.resolvedAt).toISOString()} title={new Date(receipt.resolvedAt).toLocaleString()} className="text-[10px]">{new Date(receipt.resolvedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
    </div>
    <p className="font-medium text-slate-900">{receipt.title}</p>
    <p className="text-[11px] text-slate-600">{CLI_PROVIDER_LABELS[receipt.provider]}{receipt.kind === 'permission' && receipt.approveLabel ? ` · Scope: ${approvalScope(receipt.approveLabel)}` : ''}</p>
    {receipt.reason && <p>{receipt.reason}</p>}
    <AgentPromptDetails details={receipt.details} />
  </section>
}
