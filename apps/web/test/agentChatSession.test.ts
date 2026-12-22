import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentSession, ChatMessage, ServerMsg } from '@canvyard/shared'
import { initialAgentChatSession, updateAgentChatSession } from '../src/features/chat/agentChatSession.ts'

const session = (boxId: string, workspaceId = 'project'): AgentSession => ({ id: `session:${workspaceId}:${boxId}`, boxId, workspaceId, title: boxId, color: 'violet', cliProvider: 'codex', lifecycle: 'active', createdAt: 1, settledAt: null, messageCount: 0 })
const message = (agent: AgentSession, id: string, content: string): ChatMessage => ({ id, sessionId: agent.id, role: 'agent', content, createdAt: 1 })

describe('independent agent chat sessions', () => {
  it('routes interleaved snapshots, streams, and replies to the correct popup', () => {
    const planner = session('planner'), reviewer = session('reviewer')
    let first = initialAgentChatSession(), second = initialAgentChatSession()
    const receive = (event: ServerMsg) => {
      first = updateAgentChatSession(first, event, 'project', 'planner')
      second = updateAgentChatSession(second, event, 'project', 'reviewer')
    }
    receive({ type: 'session.opened', session: reviewer, messages: [message(reviewer, 'old-review', 'Review history')] })
    receive({ type: 'session.opened', session: planner, messages: [message(planner, 'old-plan', 'Planning history')] })
    receive({ type: 'chat.delta', workspaceId: 'project', boxId: 'planner', sessionId: planner.id, text: 'Plan ' })
    receive({ type: 'chat.stream', workspaceId: 'project', boxId: 'reviewer', sessionId: reviewer.id, text: 'Review in progress' })
    receive({ type: 'chat.delta', workspaceId: 'project', boxId: 'planner', sessionId: planner.id, text: 'in progress' })
    assert.equal(first.streamingText, 'Plan in progress')
    assert.equal(second.streamingText, 'Review in progress')
    const reply = message(planner, 'new-plan', 'Finished planning')
    receive({ type: 'chat.message', workspaceId: 'project', boxId: 'planner', message: reply })
    receive({ type: 'chat.message', workspaceId: 'project', boxId: 'planner', message: reply })
    assert.deepEqual(first.messages.map(item => item.content), ['Planning history', 'Finished planning'])
    assert.equal(first.streamingText, '')
    assert.deepEqual(second.messages.map(item => item.content), ['Review history'])
    assert.equal(second.streamingText, 'Review in progress')
  })

  it('restores each popup independently on reconnect and ignores stale sessions or other projects', () => {
    const planner = session('planner')
    const state = updateAgentChatSession(initialAgentChatSession(), { type: 'session.opened', session: planner, messages: [], streamingText: 'Resumed output' }, 'project', 'planner')
    assert.equal(state.loading, false)
    assert.equal(state.streamingText, 'Resumed output')
    for (const event of [
      { type: 'session.opened', session: session('planner', 'other-project'), messages: [] },
      { type: 'chat.delta', workspaceId: 'other-project', boxId: 'planner', sessionId: planner.id, text: 'wrong project' },
      { type: 'chat.delta', workspaceId: 'project', boxId: 'planner', sessionId: 'stale-session', text: 'stale output' },
      { type: 'chat.message', workspaceId: 'project', boxId: 'planner', message: { ...message(planner, 'stale', 'stale reply'), sessionId: 'stale-session' } },
    ] satisfies ServerMsg[]) assert.equal(updateAgentChatSession(state, event, 'project', 'planner'), state)
  })

  it('shows a request error only in its owning popup', () => {
    const planner = session('planner'), reviewer = session('reviewer')
    const first = { ...initialAgentChatSession(), session: planner }
    const second = { ...initialAgentChatSession(), session: reviewer }
    const error: ServerMsg = { type: 'error', sessionId: planner.id, message: 'Planner failed' }
    assert.equal(updateAgentChatSession(first, error, 'project', 'planner').error, 'Planner failed')
    assert.equal(updateAgentChatSession(second, error, 'project', 'reviewer'), second)
    assert.equal(updateAgentChatSession(first, { type: 'error', workspaceId: 'project', boxId: 'planner', message: 'Cannot open planner' }, 'project', 'planner').loading, false)
    assert.equal(updateAgentChatSession(first, { type: 'error', message: 'Unscoped connection error' }, 'project', 'planner'), first)
  })

  it('does not erase an in-progress assistant reply when an approval notice arrives', () => {
    const agent = session('planner')
    const state = { ...initialAgentChatSession(), session: agent, streamingText: 'Checking the weather response' }
    const notice: ServerMsg = { type: 'chat.message', workspaceId: 'project', boxId: 'planner', message: { ...message(agent, 'approval', 'Approved this permission request.'), role: 'system' } }
    assert.equal(updateAgentChatSession(state, notice, 'project', 'planner').streamingText, state.streamingText)
  })

  it('switches histories within a box and ignores delayed events from its previous conversation', () => {
    const first = session('planner'), second = { ...first, id: 'second-conversation', conversationTitle: 'Review' }
    let state = updateAgentChatSession(initialAgentChatSession(), { type: 'session.opened', session: first, conversations: [first, second], messages: [message(first, 'first-reply', 'First history')], streamingText: 'old stream' }, 'project', 'planner')
    state = updateAgentChatSession(state, { type: 'session.opened', session: second, conversations: [first, second], messages: [message(second, 'second-reply', 'Second history')] }, 'project', 'planner')
    assert.equal(state.session?.id, second.id)
    assert.equal(state.conversations.length, 2)
    assert.equal(state.streamingText, '')
    for (const event of [
      { type: 'chat.stream', workspaceId: 'project', boxId: 'planner', sessionId: first.id, text: 'Late stream' },
      { type: 'chat.message', workspaceId: 'project', boxId: 'planner', message: message(first, 'late-reply', 'Late reply') },
    ] satisfies ServerMsg[]) assert.equal(updateAgentChatSession(state, event, 'project', 'planner'), state)
    state = updateAgentChatSession(state, { type: 'session.execution', session: { ...first, model: 'old-model' } }, 'project', 'planner')
    assert.equal(state.session?.id, second.id)
    assert.deepEqual(state.messages.map(item => item.content), ['Second history'])
    state = updateAgentChatSession(state, { type: 'session.renamed', session: { ...first, conversationTitle: 'Renamed inactive conversation' } }, 'project', 'planner')
    assert.equal(state.session?.id, second.id)
    assert.equal(state.conversations[0]!.conversationTitle, 'Renamed inactive conversation')
    state = updateAgentChatSession(state, { type: 'session.renamed', session: { ...second, conversationTitle: 'Updated title' } }, 'project', 'planner')
    assert.equal(state.conversations[1]!.conversationTitle, 'Updated title')
    assert.equal(state.session?.conversationTitle, 'Updated title')
    assert.deepEqual(state.messages.map(item => item.content), ['Second history'])
  })
})
