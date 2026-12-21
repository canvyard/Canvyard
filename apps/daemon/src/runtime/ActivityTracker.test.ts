import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeActivity, type ActivityUpdate } from '@canvyard/shared'
import { ActivityTracker, claudeActivity, codexActivity } from './ActivityTracker'
import { NativeSubagentEvents, type NativeSubagentEvent } from './nativeSubagents'

describe('live CLI activity', () => {
  it('tracks parallel tools without flicker, ignores repeated/late events, and clears tools between turns', () => {
    const events: ActivityUpdate[] = [], tracker = new ActivityTracker(activity => events.push(activity))
    tracker.start(); tracker.work(); assert.equal(events.length, 1)
    tracker.begin('a', 'Read'); tracker.begin('b', 'Search'); tracker.begin('b', 'Search')
    assert.deepEqual(events.at(-1), { phase: 'running_tools', tool: 'Search', toolCount: 2, steps: [
      { id: 'a', tool: 'Read', summary: 'Read', state: 'running' }, { id: 'b', tool: 'Search', summary: 'Search', state: 'running' },
    ] })
    const count = events.length; tracker.work(); assert.equal(events.length, count)
    tracker.end('a'); assert.equal(events.at(-1)!.toolCount, 1)
    tracker.end('b'); assert.equal(events.at(-1)!.phase, 'thinking')
    tracker.begin('b', 'Search'); assert.equal(events.at(-1)!.phase, 'thinking')
    tracker.end('missing'); tracker.begin('missing', 'Late heartbeat'); assert.equal(events.at(-1)!.phase, 'thinking')
    tracker.begin('c', 'Shell'); tracker.finish(); assert.equal(events.at(-1)!.phase, 'idle')
    tracker.start(); tracker.begin('b', 'Read'); assert.equal(events.at(-1)!.phase, 'running_tools')
    tracker.finish('needs_attention'); assert.deepEqual(events.at(-1), { phase: 'needs_attention', steps: [{ id: 'b', tool: 'Read', summary: 'Read', state: 'interrupted' }] })
  })
  it('retains user attention until the corresponding input result, even while other tools progress', () => {
    const events: ActivityUpdate[] = [], tracker = new ActivityTracker(activity => events.push(activity))
    tracker.start()
    claudeActivity(tracker, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'question', name: 'AskUserQuestion', input: { question: 'PRIVATE QUESTION' } }] } })
    tracker.begin('other', 'Read'); tracker.work()
    assert.equal(events.at(-1)!.phase, 'needs_attention')
    claudeActivity(tracker, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'question' }] } })
    assert.equal(events.at(-1)!.phase, 'running_tools')
    tracker.end('other'); assert.equal(events.at(-1)!.phase, 'thinking')
    assert.equal(JSON.stringify(events).includes('PRIVATE QUESTION'), false)
  })
  it('uses Codex item lifecycle and safe tool names, without emitting command arguments or reasoning text', () => {
    const events: ActivityUpdate[] = [], tracker = new ActivityTracker(activity => events.push(activity))
    codexActivity(tracker, 'started', { id: 'shell', type: 'commandExecution', command: 'secret=PRIVATE run' })
    assert.deepEqual(events.at(-1), { phase: 'running_tools', tool: 'Shell', toolCount: 1, steps: [{ id: 'shell', tool: 'Shell', summary: 'Running a shell command', state: 'running' }] })
    codexActivity(tracker, 'started', { id: 'mcp', type: 'mcp_tool_call', tool: 'search', arguments: { secret: 'PRIVATE' } })
    codexActivity(tracker, 'completed', { id: 'shell', type: 'commandExecution' })
    assert.equal(events.at(-1)!.tool, 'search')
    codexActivity(tracker, 'started', { id: 'thought', type: 'reasoning', text: 'PRIVATE' })
    assert.equal(events.at(-1)!.phase, 'running_tools')
    codexActivity(tracker, 'completed', { id: 'mcp', type: 'mcp_tool_call' })
    assert.equal(events.at(-1)!.phase, 'thinking')
    assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
  })
  it('routes Claude child tools, progress, and permission attention by child identity', () => {
    const events: NativeSubagentEvent[] = [], native = new NativeSubagentEvents('claude', event => events.push(event))
    native.parse({ type: 'system', subtype: 'init', session_id: 'root' })
    native.parse({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'delegate', name: 'Agent', input: { description: 'Child', prompt: 'Task' } }] } })
    native.parse({ type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: 'agent', tool_use_id: 'delegate' })
    native.parse({ type: 'assistant', parent_tool_use_id: 'delegate', agent_id: 'agent', message: { content: [{ type: 'tool_use', id: 'child-read', name: 'Read', input: { file_path: 'PRIVATE' } }] } })
    assert.equal(events.at(-1)!.activity!.phase, 'running_tools')
    assert.equal(events.at(-1)!.id, 'delegate')
    native.parse({ type: 'tool_progress', parent_tool_use_id: null, task_id: 'agent', tool_use_id: 'child-read', tool_name: 'Read' })
    assert.equal(native.permissionActivity({ tool_use_id: 'child-read' }), true)
    assert.equal(events.at(-1)!.activity!.phase, 'needs_attention')
    native.parse({ type: 'user', parent_tool_use_id: 'delegate', message: { content: [{ type: 'tool_result', tool_use_id: 'child-read' }] } })
    assert.equal(events.at(-1)!.activity!.phase, 'thinking')
    assert.equal(events.filter(event => event.activity).some(event => event.id === 'root'), false)
    assert.equal(JSON.stringify(events.filter(event => event.activity)).includes('PRIVATE'), false)
  })
  it('bounds labels and counts, strips controls, and excludes irrelevant activity metadata', () => {
    assert.deepEqual(normalizeActivity({ phase: 'running_tools', tool: 'Read\n\u0000' + 'x'.repeat(100), toolCount: NaN }, 42), { phase: 'running_tools', tool: 'Read' + 'x'.repeat(76), toolCount: 1, updatedAt: 42 })
    assert.deepEqual(normalizeActivity({ phase: 'idle', tool: 'stale', toolCount: 2, detail: 'stale' }, 43), { phase: 'idle', updatedAt: 43 })
  })

  it('shows useful file and data tasks and their outcomes without leaking arguments or output', () => {
    const events: ActivityUpdate[] = [], tracker = new ActivityTracker(activity => events.push(activity))
    codexActivity(tracker, 'started', { id: 'read', type: 'commandExecution', command: 'cat widget.json', commandActions: [{ type: 'read', path: '/private/work/widget.json', name: 'widget.json', command: 'PRIVATE' }] })
    codexActivity(tracker, 'completed', { id: 'read', type: 'commandExecution', exitCode: 0, aggregatedOutput: 'PRIVATE' })
    codexActivity(tracker, 'started', { id: 'check', type: 'commandExecution', command: 'node check-widget.mjs --token PRIVATE' })
    codexActivity(tracker, 'completed', { id: 'check', type: 'commandExecution', exitCode: 1 })
    codexActivity(tracker, 'started', { id: 'fetch', type: 'commandExecution', command: 'curl https://archive-api.open-meteo.com/v1/archive?key=PRIVATE' })
    codexActivity(tracker, 'completed', { id: 'fetch', type: 'commandExecution', exitCode: 0 })
    codexActivity(tracker, 'started', { id: 'edit', type: 'fileChange', changes: [{ path: '/private/work/widget.html', diff: 'PRIVATE' }] })
    codexActivity(tracker, 'completed', { id: 'edit', type: 'fileChange', status: 'completed' })
    assert.deepEqual(events.at(-1)!.steps!.map(step => [step.summary, step.state]), [
      ['Reading widget.json', 'completed'], ['Running check-widget.mjs', 'failed'], ['Fetching data from archive-api.open-meteo.com', 'completed'], ['Editing widget.html', 'completed'],
    ])
    assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
    tracker.finish()
    assert.equal(events.at(-1)!.steps!.length, 4)
    tracker.start()
    assert.equal(events.at(-1)!.steps, undefined)
  })
})
