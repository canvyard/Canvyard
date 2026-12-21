import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NativeSubagentEvents, type NativeSubagentEvent } from './nativeSubagents'

describe('native delegation event adapters', () => {
  it('observes four Antigravity children from structured metadata without treating a launch as completion', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('agy', e => events.push(e))
    adapter.parse({ event: 'init', conversation_id: 'root' })
    const subagents = Array.from({ length: 4 }, (_, i) => ({ conversation_id: `child-${i}`, type_name: 'general', role: `Greeter ${i + 1}`, log_uri: `file:///untrusted/${i}`, workspace_uris: [] }))
    const step = { conversation_id: 'root', step_index: 3, state: 'ACTIVE', step_type: 'tool', subagent_info: { subagents } }
    assert.equal(adapter.parse({ event: 'step_update', step_update: step }), false)
    assert.equal(events.length, 4)
    assert.ok(events.every(e => e.provider === 'agy' && e.scope === 'root' && e.status === 'running'))
    assert.equal(events[0]!.title, 'Greeter 1')
    assert.equal(events[0]!.agentId, 'child-0')
    adapter.parse({ event: 'step_update', step_update: { ...step, state: 'DONE' } })
    assert.ok(events.slice(4).every(e => e.status === undefined), 'A finished spawning step does not prove child completion')
    const count = events.length
    adapter.parse({ event: 'step_update', step_update: { ...step, step_index: 2 } })
    adapter.parse({ event: 'step_update', step_update: { ...step, conversation_id: 'foreign' } })
    adapter.parse({ event: 'step_update', step_update: { ...step, step_index: undefined } })
    adapter.parse({ event: 'step_update', step_update: { ...step, subagent_info: { subagents: [null, {}, { conversation_id: 'root' }, { conversation_id: 'x'.repeat(257) }] } } })
    assert.equal(adapter.parse({ event: 'result', result: { status: 'SUCCESS', response: 'All children finished' } }), false)
    adapter.parse({ event: 'step_update', step_update: { ...step, subagent_info: undefined, text_delta: 'Spawned 4 subagents' } })
    assert.equal(events.length, count, 'Do not infer children or final status from parent prose, foreign frames or malformed metadata')
    adapter.parse({ event: 'step_update', step_update: { ...step, step_index: 5 } })
    assert.ok(events.slice(count).every(e => e.status === 'running'), 'A later invocation can reuse the same child')
    adapter.parse({ event: 'init', conversation_id: 'different-root' })
    adapter.parse({ event: 'step_update', step_update: { ...step, conversation_id: 'different-root' } })
    assert.equal(events.at(-1)!.scope, 'different-root')
    assert.equal(events.at(-1)!.status, 'running')
  })

  it('uses Antigravity tool-reported child states, rejects malformed/foreign output, and ignores stale snapshots', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('agy', e => events.push(e))
    adapter.parse({ event: 'init', conversation_id: 'root' })
    const step = { conversation_id: 'root', step_index: 5, step_type: 'tool', state: 'DONE', tool_info: { name: 'manage_subagents', parameters: { Action: 'list' }, output: 'You have 3 active subagent(s):\n' + JSON.stringify([
      { conversationId: 'running', state: 'running' }, { conversationId: 'finished', state: 'idle' }, { conversationId: 'failed', state: 'error', error: 'Permission denied' },
    ]) } }
    adapter.parse({ event: 'step_update', step_update: step })
    assert.deepEqual(events.map(e => [e.id, e.status, e.existingOnly]), [['running', 'running', true], ['finished', 'completed', true], ['failed', 'needs_attention', true]])
    assert.equal(events.at(-1)!.message!.content, 'Permission denied')
    const count = events.length
    for (const patch of [{ state: 'ACTIVE' }, { conversation_id: 'foreign' }, { step_index: 4 }, { tool_info: { ...step.tool_info, name: 'run_command' } }, { tool_info: { ...step.tool_info, error: 'failed' } }, { tool_info: { ...step.tool_info, output: 'You have 1 active subagent(s):\n[broken' } }, { tool_info: { ...step.tool_info, output: 'All children finished' } }]) adapter.parse({ event: 'step_update', step_update: { ...step, ...patch } })
    assert.equal(events.length, count)
    adapter.parse({ event: 'step_update', step_update: { conversation_id: 'root', step_index: 3, subagent_info: { subagents: [{ conversation_id: 'finished' }] } } })
    assert.equal(events.length, count, 'Old spawning metadata must not restart a completed child')
  })

  it('correlates Codex spawn, concurrent receivers, state snapshots and input without inventing success from tool completion', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('codex', e => events.push(e))
    adapter.parse({ type: 'thread.started', thread_id: 'root' })
    const item = { id: 'spawn', type: 'collab_tool_call', tool: 'spawn_agent', sender_thread_id: 'root', receiver_thread_ids: ['child'], prompt: 'Research tasks', status: 'completed', agents_states: { child: { status: 'running', message: null } } }
    adapter.parse({ type: 'item.completed', item })
    assert.equal(events[0]!.status, 'running')
    assert.equal(events[0]!.message!.content, 'Research tasks')
    adapter.parse({ type: 'item.completed', item: { ...item, tool: 'wait', receiver_thread_ids: ['child', 'second'], prompt: null, agents_states: { child: { status: 'completed', message: 'Research complete' }, second: { status: 'errored', message: 'Tool failed' } } } })
    assert.equal(events.find(e => e.id === 'child' && e.message?.role === 'agent')!.message!.content, 'Research complete')
    assert.ok(events.some(e => e.id === 'second' && e.status === 'needs_attention'))
    adapter.parse({ type: 'item.completed', item: { ...item, sender_thread_id: 'child', receiver_thread_ids: ['nested'] } })
    assert.equal(events.at(-1)!.parentId, 'child')
    const count = events.length
    adapter.parse({ type: 'item.completed', item: { type: 'agent_message', text: 'I spawned a subagent named invented' } })
    adapter.parse({ type: 'item.completed', item: { ...item, receiver_thread_ids: [] , agents_states: {} } })
    assert.equal(events.length, count)
  })
  it('routes Claude child deltas and history away from its parent, aliases tasks, and separates background launch from completion', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('claude', e => events.push(e))
    adapter.parse({ type: 'system', subtype: 'init', session_id: 'root' })
    const tool = { type: 'tool_use', id: 'tool1', name: 'Agent', input: { description: 'Task researcher', prompt: 'Research tasks', run_in_background: true } }
    adapter.parse({ type: 'assistant', message: { content: [tool] } })
    adapter.parse({ type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: 'agent1', tool_use_id: 'tool1', description: 'Task researcher' })
    assert.deepEqual(events.at(-1)!.aliases, ['agent1', 'tool1'])
    assert.equal(adapter.parse({ type: 'stream_event', session_id: 'child-session', parent_tool_use_id: 'tool1', event: { delta: { type: 'text_delta', text: 'Finding activities' } } }), true)
    assert.equal(events.at(-1)!.delta, 'Finding activities')
    assert.equal(events.at(-1)!.scope, 'root')
    adapter.parse({ type: 'assistant', parent_tool_use_id: 'tool1', agent_id: 'agent1', message: { id: 'm1', content: [{ type: 'text', text: 'Three activities' }] } })
    assert.equal(events.at(-1)!.message!.content, 'Three activities')
    adapter.parse({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool1', content: 'Background launch acknowledgement' }] } })
    assert.equal(events.at(-1)!.status, undefined)
    adapter.parse({ type: 'system', subtype: 'task_notification', task_id: 'agent1', status: 'completed', summary: 'Activities ready' })
    assert.equal(events.at(-1)!.status, 'completed')
    const count = events.length
    adapter.parse({ type: 'system', subtype: 'task_started', task_type: 'local_bash', task_id: 'bash1', description: 'Build' })
    adapter.parse({ type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: 'ambient1', ambient: true })
    assert.equal(events.length, count)
  })
  it('supports legacy Task, nested delegation, tool errors and unknown task status without creating shell tasks', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('claude', e => events.push(e))
    adapter.parse({ type: 'system', session_id: 'root' })
    adapter.parse({ type: 'assistant', parent_tool_use_id: 'outer', message: { content: [{ type: 'tool_use', id: 'inner', name: 'Task', input: { prompt: 'Nested work' } }] } })
    assert.equal(events.at(-1)!.parentId, 'outer')
    adapter.parse({ type: 'user', parent_tool_use_id: 'outer', message: { content: [{ type: 'tool_result', tool_use_id: 'inner', content: 'Permission denied', is_error: true }] } })
    assert.equal(events.at(-1)!.status, 'needs_attention')
    adapter.parse({ type: 'system', subtype: 'task_notification', task_id: 'old-task', status: 'failed', summary: 'Failed after resume' })
    assert.equal(events.at(-1)!.existingOnly, true)
    assert.equal(events.at(-1)!.id, 'old-task')
  })
  it('confirms Claude follow-up delivery only after a successful tool result', () => {
    const events: NativeSubagentEvent[] = [], adapter = new NativeSubagentEvents('claude', event => events.push(event))
    adapter.parse({ type: 'system', subtype: 'init', session_id: 'root' })
    adapter.parse({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'send1', name: 'SendMessage', input: { to: 'child', message: 'Follow up' } }] } })
    assert.equal(events.length, 0)
    adapter.parse({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'send1', is_error: true, content: 'Recipient unavailable' }] } })
    assert.equal(events.at(-1)!.delivery!.ok, false)
    assert.equal(events.at(-1)!.message, undefined)
    adapter.parse({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'send2', name: 'SendMessage', input: { to: 'child', message: 'Follow up' } }] } })
    adapter.parse({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'send2', content: 'Delivered' }] } })
    assert.equal(events.at(-1)!.delivery!.ok, true)
    assert.equal(events.at(-1)!.existingOnly, true)
  })

})
