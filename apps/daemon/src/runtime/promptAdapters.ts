import type { AgentQuestion, PromptResponse } from '@canvyard/shared'
import { object, string } from './JsonLineProcess'
import type { RuntimePrompt } from './RuntimePrompt'
import { promptKey } from './RuntimePrompt'

const review = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
function boundedQuestions(questions: AgentQuestion[]): AgentQuestion[] {
  if (JSON.stringify(questions).length > 64_000) throw new Error('The CLI questions are too large to review in this panel.')
  if (!questions.length || questions.length > 16 || questions.some(q => !q.id || q.id.length > 200 || q.header.length > 300 || !q.question || q.question.length > 8000 || q.options.length > 30 || new Set(q.options.map(o => o.label)).size !== q.options.length || q.options.some(o => !o.label || o.label.length > 500 || o.description.length > 2000)) || new Set(questions.map(q => q.id)).size !== questions.length) throw new Error('The CLI question cannot be represented safely in this panel.')
  return questions
}
function displayDetails(data: unknown): { details: string; canApprove: boolean } {
  const text = review(typeof data === 'string' ? data : JSON.stringify(data, null, 2))
  return { details: text.length > 64_000 ? text.slice(0, 64_000) + '\n[Too large to review completely. Approval is disabled.]' : text, canApprove: text.length <= 64_000 }
}
type Send = (frame: Record<string, unknown>) => void
export function codexPrompt(event: Record<string, unknown>, root: string, send: Send, item?: Record<string, unknown>): RuntimePrompt | null {
  if (!(typeof event.id === 'string' && event.id.length > 0) && !(typeof event.id === 'number' && Number.isFinite(event.id))) return null
  const method = string(event.method), params = object(event.params), threadId = string(params.threadId)
  if (!threadId || !['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput'].includes(method)) return null
  const key = promptKey(event.id), target = threadId !== root ? { scope: root, id: threadId } : undefined
  const base = { key, provider: 'codex' as const, group: threadId, ...(target ? { target } : {}), ...(string(params.turnId) ? { turnId: string(params.turnId) } : {}) }
  if (method === 'item/tool/requestUserInput') {
    const raw = Array.isArray(params.questions) ? params.questions.map(object) : []
    const questions = boundedQuestions(raw.map(q => ({ id: string(q.id), header: string(q.header), question: string(q.question), options: Array.isArray(q.options) ? q.options.map(o => ({ label: string(object(o).label), description: string(object(o).description) })) : [], multiSelect: false, allowOther: q.isOther !== false || !Array.isArray(q.options) || !q.options.length, secret: q.isSecret === true })))
    return { ...base, kind: 'question', title: 'The agent has a question', details: '', questions, canApprove: false, approveLabel: '', respond: response => {
      if (response.action === 'reply') send({ id: event.id, result: { answers: Object.fromEntries(questions.map(q => [q.id, { answers: response.answers[q.id]! }])) } })
      else send({ id: event.id, error: { code: -32000, message: 'The user declined to answer this question.' } })
    } }
  }
  const permissions = object(params.permissions)
  const permissionGrant = method === 'item/permissions/requestApproval'
  const decisions = Array.isArray(params.availableDecisions) ? params.availableDecisions : null
  const info = displayDetails(permissionGrant ? { reason: params.reason, cwd: params.cwd, permissions } : {
    reason: params.reason, command: params.command ?? item?.command, cwd: params.cwd,
    ...(params.networkApprovalContext ? { network: params.networkApprovalContext } : {}),
    ...(params.additionalPermissions ? { additionalPermissions: params.additionalPermissions } : {}),
    ...(params.grantRoot ? { requestedWriteRoot: params.grantRoot } : {}),
    ...(params.grantRoot ? { requestedWriteAccessScope: 'Remainder of this CLI session' } : {}),
    ...(item?.changes ? { changes: item.changes } : {}),
  })
  const reviewable = permissionGrant || (method.includes('fileChange') ? Boolean(item?.changes || params.grantRoot) : Boolean(params.command || item?.command || params.networkApprovalContext))
  return { ...base, kind: 'permission', title: permissionGrant ? 'Allow requested permissions for this turn?' : params.networkApprovalContext ? 'Allow this network request?' : method.includes('fileChange') ? 'Allow these file changes?' : 'Allow this command?', ...info, details: info.details + (reviewable ? '' : '\nThe CLI did not provide the requested operation. Approval is disabled.'), canApprove: info.canApprove && reviewable && (!decisions || decisions.includes('accept')), questions: [], approveLabel: permissionGrant ? 'Approve for this turn' : params.grantRoot ? 'Approve session write access' : 'Approve once', respond: response => {
    const approved = response.action === 'approve'
    if (permissionGrant) send({ id: event.id, result: { permissions: approved ? Object.fromEntries(Object.entries(permissions).filter(([, value]) => value !== null)) : {}, scope: 'turn' } })
    else send({ id: event.id, result: { decision: approved ? 'accept' : decisions && !decisions.includes('decline') ? 'cancel' : 'decline' } })
  } }
}
export function claudePrompt(event: Record<string, unknown>, root: string, targetId: string | null, send: Send): RuntimePrompt | null {
  const request = object(event.request)
  if (event.type !== 'control_request' || request.subtype !== 'can_use_tool' || !string(event.request_id) || !string(request.tool_name) || !request.input || typeof request.input !== 'object' || Array.isArray(request.input)) return null
  const input = object(request.input), tool = string(request.tool_name)
  const target = targetId && targetId !== root ? { scope: root, id: targetId } : undefined
  const raw = Array.isArray(input.questions) ? input.questions.map(object) : []
  const questions = tool === 'AskUserQuestion' ? boundedQuestions(raw.map((q, index) => ({ id: `question-${index}`, header: string(q.header), question: string(q.question), options: Array.isArray(q.options) ? q.options.map(o => ({ label: string(object(o).label), description: string(object(o).description) })) : [], multiSelect: q.multiSelect === true, allowOther: true, secret: q.isSecret === true }))) : []
  if (new Set(questions.map(q => q.question)).size !== questions.length) throw new Error('Claude supplied duplicate question labels.')
  const info = tool === 'AskUserQuestion' ? { details: '', canApprove: false } : displayDetails({ tool, input, ...(request.blocked_path ? { blockedPath: request.blocked_path } : {}) })
  return { key: promptKey(event.request_id), provider: 'claude', group: targetId || root, ...(target ? { target } : {}), kind: questions.length ? 'question' : 'permission', title: questions.length ? 'The agent has a question' : `Allow ${tool || 'this tool'}?`, ...info, questions, approveLabel: 'Approve once', respond: (response: PromptResponse) => {
    const updatedInput = response.action === 'reply' ? { ...input, answers: Object.fromEntries(questions.map(q => [q.question, response.answers[q.id]!.join(', ')])) } : input
    const answer = response.action === 'reject' ? { behavior: 'deny', message: 'The user rejected this request.' } : { behavior: 'allow', updatedInput }
    send({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: answer } })
  } }
}

/** ACP v1 offers explicit option IDs. Never turn a one-shot approval into an allow-always rule. */
export function antigravityPrompt(event: Record<string, unknown>, root: string, send: Send, previousTool?: Record<string, unknown>, provider: 'agy' | 'hermes' = 'agy'): RuntimePrompt | null {
  if (event.method !== 'session/request_permission' || !((typeof event.id === 'string' && event.id.length > 0) || (typeof event.id === 'number' && Number.isFinite(event.id)))) return null
  const params = object(event.params), sessionId = string(params.sessionId)
  if (!sessionId) return null
  const patch = object(params.toolCall)
  const tool = { ...previousTool, ...Object.fromEntries(Object.entries(patch).filter(([,value]) => value != null)) }
  const options = Array.isArray(params.options) ? params.options.map(object) : []
  const uniqueIds = options.every(option => string(option.optionId)) && new Set(options.map(option => option.optionId)).size === options.length
  const allow = uniqueIds ? options.find(option => option.kind === 'allow_once') : undefined
  const deny = uniqueIds ? options.find(option => option.kind === 'reject_once') : undefined
  const info = displayDetails({ title:tool.title, kind:tool.kind, rawInput:tool.rawInput, locations:tool.locations, content:tool.content })
  const reviewable = (typeof tool.rawInput === 'string' && Boolean(tool.rawInput.trim())) || (tool.rawInput && typeof tool.rawInput === 'object' && Object.keys(tool.rawInput).length > 0) || (Array.isArray(tool.content) && tool.content.length > 0)
  return {key:promptKey(event.id),provider,group:sessionId,...(sessionId !== root ? {target:{scope:root,id:sessionId}} : {}),kind:'permission',title:`Allow ${string(tool.title).slice(0,200) || (provider === 'hermes' ? 'this Hermes tool' : 'this Antigravity tool')}?`,
    details:info.details + (!reviewable ? '\nThe CLI did not provide the requested operation. Approval is disabled.' : !allow ? '\nNo one-time approval option was provided. Approval is disabled.' : ''),
    canApprove:info.canApprove && !previousTool?.['_canvyardTruncated'] && Boolean(reviewable) && Boolean(allow),approveLabel:'Approve once',questions:[],respond:response => {
      const option = response.action === 'approve' && info.canApprove && !previousTool?.['_canvyardTruncated'] && reviewable ? allow : response.action === 'reject' ? deny : undefined
      send({jsonrpc:'2.0',id:event.id,result:{outcome:option ? {outcome:'selected',optionId:option.optionId} : {outcome:'cancelled'}}})
    } }
}
