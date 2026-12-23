import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentSession } from '@canvyard/shared'
import { groupSettledAgents } from '../src/features/archive/settledAgents.ts'

const session = (id: string, overrides: Partial<AgentSession> = {}): AgentSession => ({
  id, workspaceId: 'project', boxId: 'shape:agent', title: 'Developer', color: 'violet',
  cliProvider: null, lifecycle: 'settled', createdAt: 1, settledAt: 2, messageCount: 0,
  ...overrides,
})

test('groups conversations by agent identity rather than name, with newest sessions first', () => {
  const older = session('older', { title: 'Previous name', settledAt: 5 })
  const newer = session('newer', { settledAt: 10 })
  const sameName = session('other-agent', { boxId: 'shape:other', settledAt: 8 })
  const otherProject = session('other-project', { workspaceId: 'another-project', settledAt: 7 })
  const input = [older, sameName, otherProject, newer]
  const agents = groupSettledAgents(input)
  assert.equal(agents.length, 3, 'the outer count measures agents, not sessions')
  assert.equal(agents[0]!.title, 'Developer', 'uses the most recently archived agent name')
  assert.deepEqual(agents.map(agent => agent.sessions.map(item => item.id)), [
    ['newer', 'older'], ['other-agent'], ['other-project'],
  ])
  assert.equal(new Set(agents.map(agent => agent.key)).size, 3)
  assert.deepEqual(input.map(item => item.id), ['older', 'other-agent', 'other-project', 'newer'])
})

test('keeps only archived main-agent sessions and removes a group after its last session is restored or deleted', () => {
  const archived = session('archived')
  const child = session('child', { isSubagent: true })
  const active = session('active', { lifecycle: 'active', settledAt: null })
  assert.deepEqual(groupSettledAgents([archived, child, active]).map(agent => agent.sessions), [[archived]])
  assert.deepEqual(groupSettledAgents([child, active]), [])
  assert.deepEqual(groupSettledAgents([]), [])
})
