import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectNeedsAttention, updateProjectAttention, type ProjectAttention } from '../src/features/workspace/projectAttentionState.ts'

test('sync finds attention in unopened projects and replaces stale state on reconnect', () => {
  let state: ProjectAttention = {}
  state = updateProjectAttention(state, { type: 'sessions.synced', workspaceId: 'project-a', states: [
    { boxId: 'agent-a', status: 'working', activity: { phase: 'needs_attention', updatedAt: 1 } },
  ] })
  state = updateProjectAttention(state, { type: 'sessions.synced', workspaceId: 'project-b', states: [{ boxId: 'agent-b', status: 'idle' }] })
  assert.equal(projectNeedsAttention(state['project-a']), true)
  assert.equal(projectNeedsAttention(state['project-b']), false)
  state = updateProjectAttention(state, { type: 'sessions.synced', workspaceId: 'project-a', states: [] })
  assert.equal(projectNeedsAttention(state['project-a']), false)
})

test('star stays while another agent still needs attention and clears when the last agent resumes', () => {
  let state: ProjectAttention = {}
  for (const boxId of ['agent-a', 'agent-b']) state = updateProjectAttention(state, {
    type: 'session.status', workspaceId: 'project-a', boxId, sessionId: boxId, status: 'needs_attention',
  })
  state = updateProjectAttention(state, { type: 'session.status', workspaceId: 'project-a', boxId: 'agent-a', sessionId: 'agent-a', status: 'working' })
  assert.equal(projectNeedsAttention(state['project-a']), true)
  state = updateProjectAttention(state, { type: 'session.status', workspaceId: 'project-a', boxId: 'agent-b', sessionId: 'agent-b', status: 'idle' })
  assert.equal(projectNeedsAttention(state['project-a']), false)
})

test('live activity requests and clears attention without changing the execution status', () => {
  let state: ProjectAttention = { 'project-a': { 'agent-a': { status: 'working' } } }
  state = updateProjectAttention(state, { type: 'session.activity', workspaceId: 'project-a', boxId: 'agent-a', sessionId: 'session-a', activity: { phase: 'needs_attention', updatedAt: 1 } })
  assert.equal(projectNeedsAttention(state['project-a']), true)
  state = updateProjectAttention(state, { type: 'session.activity', workspaceId: 'project-a', boxId: 'agent-a', sessionId: 'session-a', activity: { phase: 'thinking', updatedAt: 2 } })
  assert.equal(projectNeedsAttention(state['project-a']), false)
})

test('deleting a project removes its attention without affecting other projects', () => {
  const state = updateProjectAttention({ 'project-a': { 'agent-a': { status: 'needs_attention' } }, 'project-b': { 'agent-b': { status: 'needs_attention' } } }, { type: 'workspace.deleted', workspaceId: 'project-a' })
  assert.equal(projectNeedsAttention(state['project-a']), false)
  assert.equal(projectNeedsAttention(state['project-b']), true)
})
