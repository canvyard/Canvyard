import { FileText, FolderOpen, Globe, ShieldCheck, Terminal } from 'lucide-react'

const labels: Record<string, string> = {
  reason: 'Why the agent is asking', command: 'Command', cwd: 'Working directory',
  tool: 'Tool', input: 'Tool input', rawInput: 'Tool input', network: 'Network access',
  permissions: 'Requested permissions', additionalPermissions: 'Additional permissions',
  requestedWriteRoot: 'Write access to', requestedWriteAccessScope: 'Access duration',
  blockedPath: 'Blocked path', changes: 'File changes', locations: 'Files and locations',
  fileSystem: 'File access', read: 'Read access', write: 'Write access',
}

export function approvalScope(label: string) {
  if (label === 'Approve once') return 'Once'
  if (label === 'Approve for this turn') return 'This turn'
  if (label === 'Approve session write access') return 'Write access for this CLI session'
  return label
}

function fieldLabel(key: string) {
  return typeof labels[key] === 'string' ? labels[key] : key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, c => c.toUpperCase())
}

function DetailValue({ value, field = '', depth = 0 }: { value: unknown; field?: string; depth?: number }) {
  if (value === null) return <span className="text-slate-500">Not specified</span>
  if (typeof value !== 'object') {
    const text = typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value)
    return field === 'command' || field === 'diff' || field === 'content' || field === 'patch'
      ? <pre className="overflow-x-auto rounded-md bg-slate-900 p-2.5 font-mono text-[11px] whitespace-pre-wrap break-words text-slate-100">{text}</pre>
      : <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</p>
  }
  // Keep unusually deep or empty payloads fully reviewable without an unbounded DOM tree.
  if (depth >= 6 || Object.keys(value).length === 0) return <pre className="overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>
  if (Array.isArray(value)) return <ul className="space-y-2 border-l-2 border-slate-200 pl-2.5">{value.map((item, index) => <li key={index}><DetailValue value={item} field={field} depth={depth + 1} /></li>)}</ul>
  return <dl className="space-y-2">{Object.entries(value).map(([key, item]) => <div key={key} className="min-w-0">
    <dt className="mb-1 text-[10px] font-semibold text-slate-500">{fieldLabel(key)}</dt>
    <dd><DetailValue value={item} field={key} depth={depth + 1} /></dd>
  </div>)}</dl>
}

export function AgentPromptDetails({ details }: { details: string }) {
  if (!details) return null
  let parsed: unknown
  let warning = ''
  try { parsed = JSON.parse(details) } catch {
    // Adapters may append an explanation after an otherwise complete JSON request.
    const end = details.lastIndexOf('}')
    try { parsed = JSON.parse(details.slice(0, end + 1)); warning = details.slice(end + 1).trim() } catch { /* Plain CLI explanations remain readable. */ }
  }
  const fields = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : null
  return <div data-testid="agent-prompt-details" className="min-w-0 space-y-2 text-xs leading-relaxed text-slate-700">
    {fields ? fields.map(([key, value]) => {
      const Icon = key === 'command' || key === 'tool' ? Terminal : key === 'cwd' || key === 'requestedWriteRoot' ? FolderOpen : key === 'network' ? Globe : key.toLowerCase().includes('permission') ? ShieldCheck : FileText
      return <div key={key} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600"><Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />{fieldLabel(key)}</div>
        <DetailValue value={value} field={key} />
      </div>
    }) : <p className="rounded-lg bg-slate-50 p-2.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{details}</p>}
    {fields && warning && <p className="whitespace-pre-wrap text-amber-800">{warning}</p>}
    {fields && <details className="text-[11px] text-slate-500"><summary className="cursor-pointer py-1">View original request</summary><pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-slate-50 p-2 whitespace-pre-wrap break-words">{details}</pre></details>}
  </div>
}
