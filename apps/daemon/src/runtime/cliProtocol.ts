import type { CliProvider, EffectiveContext } from '@canvyard/shared'
import type { RuntimeContext } from './AgentRuntime'

/** Only explicit allowance exhaustion; transient throttling, auth and tool failures stay errors. */
export function isQuotaFailure(message: string, code = ''): boolean {
  if (['usage_limit_reached', 'insufficient_quota', 'quota_exceeded', 'usageLimitExceeded', 'gatewaySpendLimitExceeded'].includes(code)) return true
  if (/\b(?:disk|filesystem|storage)\b/i.test(message)) return false
  return /\b(?:quota|usage limit|weekly limit|session limit|5.hour limit)\s+(?:has been\s+)?(?:reached|exceeded|exhausted)|\b(?:hit|reached|exceeded)\s+(?:your|the)\s+(?:usage\s+)?limit\b/i.test(message)
}

/** Fresh context is sent every turn; a new CLI conversation also receives prior app messages. */
export function cliPrompt(ctx: RuntimeContext, context: EffectiveContext, text: string, resuming: boolean): string {
  const history = !resuming ? [...(ctx.getHistory?.() ?? [])] : []
  const current = history.findLastIndex(message => message.role === 'user' && message.content === text)
  if (current >= 0) history.splice(current, 1)
  const recent = history.slice(-40).map(message => ({ role: message.role, content: message.content }))
  while (recent.length > 1 && JSON.stringify(recent).length > 100_000) recent.shift()
  if (recent[0] && recent[0].content.length > 90_000) recent[0].content = `[Earlier content omitted]\n${recent[0].content.slice(-90_000)}`
  return [
    `You are ${context.agentName}, a local CLI agent connected to a Canvyard box.`,
    `Work in this workspace: ${ctx.workspaceDir}`,
    ...(ctx.session.cliProvider === 'hermes' ? ['You are already executing inside the requested Canvyard agent. Complete this task here using your Hermes tools and the Canvyard output protocols below. Do not redispatch this same task through the canvyard plugin or create a replacement agent.'] : []),
    'Canvyard supports your native approval and structured question tools in its chat panel. Use a native question tool when you need a user decision, if available. Wait for the native response; do not assume approval.',
    'The following is the current inherited context for this turn. Scope may have changed since earlier messages; use these current instructions and requirements.',
    '<current_context>', context.combinedMarkdown, '</current_context>',
    ...(ctx.getCommunicationInstructions ? [ctx.getCommunicationInstructions()] : []),
    ...(ctx.getTaskInstructions ? [ctx.getTaskInstructions()] : []),
    ...(ctx.getWidgetInstructions ? [ctx.getWidgetInstructions()] : []),
    ...(ctx.getDelegationInstructions ? [ctx.getDelegationInstructions()] : []),
    ...(ctx.handoff && !resuming ? ['This is a quota fallback handoff. The prior agent may have partially completed this request, including editing files or running commands. Inspect the current workspace and recent conversation, preserve completed work, and continue the unfinished request. Do not blindly repeat actions.'] : []),
    ...(recent.length ? ['Recent conversation before this request:', JSON.stringify(recent)] : []),
    '<user_request>', text, '</user_request>',
  ].join('\n\n')
}


export function cliArguments(provider: CliProvider, resumeId: string | null, settings: { model?: string; reasoningEffort?: string } = {}): string[] {
  const model = settings.model ? ['--model', settings.model] : []
  const effort = settings.reasoningEffort
  if (provider === 'codex') {
    return ['--sandbox', 'workspace-write', ...model, ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []), 'exec', ...(resumeId ? ['resume', resumeId] : []), '--json', '--skip-git-repo-check', '-']
  }
  if (provider === 'agy') {
    return ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--mode', 'accept-edits',
      ...model, ...(effort ? ['--effort', effort] : []), ...(resumeId ? ['--conversation', resumeId] : [])]
  }
  return ['--print', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', ...model, ...(effort ? ['--effort', effort] : []), ...(resumeId ? ['--resume', resumeId] : [])]
}

