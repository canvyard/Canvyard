import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { codexPrompt, claudePrompt, antigravityPrompt } from './promptAdapters'
import { NativeSubagentEvents, type NativeSubagentEvent } from './nativeSubagents'
import { RuntimePrompts, rejectRuntimePrompt } from './RuntimePrompt'
import { PromptResponseSchema } from '@canvyard/shared'

describe('native approval protocol adapters', () => {
  it('writes a refused request before a concurrent stop acknowledgement cancels its pending callback', async () => {
    const sent: Record<string, unknown>[] = []
    const prompts = new RuntimePrompts(rejectRuntimePrompt, () => {}, () => {})
    prompts.add(codexPrompt({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId: 'stopped-child', command: 'echo hello' } }, 'root', frame => sent.push(frame))!)
    prompts.cancelAll('Task stopped')
    await Promise.resolve()
    assert.deepEqual(sent, [{ id: 7, result: { decision: 'decline' } }])
  })
  const command = { id: 8, method: 'item/commandExecution/requestApproval', params: { threadId: 'root', turnId: 'turn', command: 'echo hello', availableDecisions: ['accept', 'acceptForSession', 'decline'] } }
  it('grants only the displayed Codex command decision or requested turn-scoped permissions', () => {
    const sent: Record<string, unknown>[] = []
    const request = codexPrompt(command, 'root', frame => sent.push(frame))!
    assert.equal(request.canApprove, true); assert.equal(request.approveLabel, 'Approve once')
    request.respond({ action: 'approve' }); assert.deepEqual(sent.pop(), { id: 8, result: { decision: 'accept' } })
    request.respond({ action: 'reject' }); assert.deepEqual(sent.pop(), { id: 8, result: { decision: 'decline' } })
    const permissions = { network: { enabled: true }, fileSystem: null }
    const grant = codexPrompt({ id: 'grant', method: 'item/permissions/requestApproval', params: { threadId: 'child', permissions } }, 'root', frame => sent.push(frame))!
    assert.deepEqual(grant.target, { scope: 'root', id: 'child' })
    grant.respond({ action: 'approve' }); assert.deepEqual(sent.pop(), { id: 'grant', result: { permissions: { network: { enabled: true } }, scope: 'turn' } })
    grant.respond({ action: 'reject' }); assert.deepEqual(sent.pop(), { id: 'grant', result: { permissions: {}, scope: 'turn' } })
  })
  it('disables incomplete, oversized, or session-only command approvals and includes concrete file changes', () => {
    assert.equal(codexPrompt({ ...command, params: { ...command.params, availableDecisions: ['acceptForSession', 'cancel'] } }, 'root', () => {})!.canApprove, false)
    assert.equal(codexPrompt({ ...command, params: { threadId: 'root' } }, 'root', () => {})!.canApprove, false)
    assert.equal(codexPrompt({ ...command, params: { ...command.params, command: 'x'.repeat(65_000) } }, 'root', () => {})!.canApprove, false)
    const event = { id: 'edit', method: 'item/fileChange/requestApproval', params: { threadId: 'root' } }
    assert.equal(codexPrompt(event, 'root', () => {})!.canApprove, false)
    const edit = codexPrompt(event, 'root', () => {}, { changes: [{ path: '/project/task.md', diff: '+Today’s task' }] })!
    assert.equal(edit.canApprove, true); assert.match(edit.details, /task.md/)
    const access = codexPrompt({ ...event, params: { threadId: 'root', grantRoot: '/other/project' } }, 'root', () => {})!
    assert.match(access.approveLabel, /session/); assert.match(access.details, /Remainder of this CLI session/)
    assert.equal(codexPrompt({ id: 1, method: 'unknown', params: { threadId: 'root' } }, 'root', () => {}), null)
  })
  it('rejects unrepresentable question payloads and malformed permission requests', () => {
    const request = { id: 1, method: 'item/tool/requestUserInput', params: { threadId: 'root', questions: [] } }
    assert.throws(() => codexPrompt(request, 'root', () => {}), /cannot be represented/)
    assert.equal(claudePrompt({ type: 'control_request', request_id: 'p', request: { subtype: 'can_use_tool', input: {} } }, 'root', null, () => {}), null)
    assert.equal(PromptResponseSchema.safeParse({ action: 'approve', updatedPermissions: ['bypass'] }).success, false)
    assert.equal(PromptResponseSchema.safeParse({ action: 'reply', answers: { q: ['   '] } }).success, false)
    assert.deepEqual(PromptResponseSchema.parse({ action: 'reply', answers: { q: [' secret '] } }), { action: 'reply', answers: { q: [' secret '] } })
  })
  it('keeps truncated ACP tool details unapprovable after the internal marker rename', () => {
    const sent: Record<string, unknown>[] = []
    const event = { id: 'permission', method: 'session/request_permission', params: {
      sessionId: 'root', toolCall: { toolCallId: 'tool', title: 'Run command' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    } }
    const details = { toolCallId: 'tool', rawInput: { command: 'echo hello' } }
    assert.equal(antigravityPrompt(event, 'root', frame => sent.push(frame), details)!.canApprove, true)
    const truncated = antigravityPrompt(event, 'root', frame => sent.push(frame), { ...details, _canvyardTruncated: true })!
    assert.equal(truncated.canApprove, false)
    truncated.respond({ action: 'approve' })
    assert.deepEqual(sent.pop(), { jsonrpc: '2.0', id: 'permission', result: { outcome: { outcome: 'cancelled' } } })
    truncated.respond({ action: 'reject' })
    assert.deepEqual(sent.pop(), { jsonrpc: '2.0', id: 'permission', result: { outcome: { outcome: 'selected', optionId: 'deny' } } })
  })
  it('holds Claude child attention through progress until its actual prompt is resolved', () => {
    const events: NativeSubagentEvent[] = [], native = new NativeSubagentEvents('claude', event => events.push(event))
    native.parse({ type: 'system', subtype: 'init', session_id: 'root' })
    native.parse({ type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: 'child', tool_use_id: 'delegate' })
    native.promptActivity('child', 'request', true, 'Permission needed')
    native.parse({ type: 'tool_progress', task_id: 'child', tool_use_id: 'read', tool_name: 'Read' })
    assert.equal(events.at(-1)!.activity!.phase, 'needs_attention')
    native.promptActivity('child', 'request', false, '')
    assert.equal(events.at(-1)!.activity!.phase, 'running_tools')
    assert.equal(events.at(-1)!.id, 'delegate')
  })
  it('removes native requests on cancellation and never writes a stale response to the CLI', async () => {
    let response: Parameters<RuntimePrompts['add']>[0] | undefined
    const sent: Record<string, unknown>[] = [], cancelled: string[] = []
    const prompts = new RuntimePrompts(request => { response = request }, key => cancelled.push(key), () => {})
    const request = codexPrompt(command, 'root', frame => sent.push(frame))!
    prompts.add(request); prompts.add(request)
    prompts.cancelAll('CLI stopped waiting')
    await assert.rejects(response!.respond({ action: 'approve' }) as Promise<void>, /no longer waiting/)
    assert.equal(sent.length, 0); assert.deepEqual(cancelled, ['number:8'])
  })
})
