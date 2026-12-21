import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { ChatMessage } from '@canvyard/shared'
import { latestAgentReply, replyBlocks, replyDisplayText, replyParts, replyPreview } from '../src/features/chat/agentReply.ts'

it('selects only assistant replies across prompts, permissions, and reconnect history', () => {
  const message = (role: ChatMessage['role'], content: string): ChatMessage => ({ id: content, sessionId: 'session', role, content, createdAt: 1 })
  const messages = [message('user', 'Build a widget')]
  assert.equal(latestAgentReply(messages), '')
  messages.push(message('agent', '**Checking** the [weather](https://open-meteo.com).'), message('system', 'Approved this permission request.'), message('user', 'Continue'))
  assert.equal(replyPreview(latestAgentReply(messages)), 'Checking the weather.')
  assert.equal(replyPreview(latestAgentReply(JSON.parse(JSON.stringify(messages)))), 'Checking the weather.')
  messages.push(message('agent', '::browser-complete{title="Checked browser access"}'))
  assert.equal(replyPreview(latestAgentReply(messages)), 'Checking the weather.')
  assert.equal(replyDisplayText('::browser-complete{title="Checked browser access"}\n\nChecking the widget.'), 'Checking the widget.')
})

it('renders inline reply formatting as safe text and HTTP links without enabling HTML or script URLs', () => {
  assert.deepEqual(replyParts('Built **Warsaw** with `widget.html` and [data](https://open-meteo.com).').map(part => [part.type, part.text]), [
    ['text', 'Built '], ['strong', 'Warsaw'], ['text', ' with '], ['code', 'widget.html'], ['text', ' and '], ['link', 'data'], ['text', '.'],
  ])
  assert.ok(replyParts('[click](javascript:alert(1)) <script>alert(1)</script>').every(part => part.type === 'text'))
  assert.equal(replyPreview('## Done\n\n**Seven days** in `°C`.'), 'Done Seven days in °C.')
})

it('separates the four labeled subagent reports while retaining the surrounding reply', () => {
  const intro = 'All 4 subagents have finished their 5-second wait (`idle`) and checked in:'
  const text = `${intro}\n\n- **Greeter 1:** Hello! Greetings from Greeter #1.\n(5-second timer completed.)\n- **Greeter 2:** Hello!\n- **Greeter 3:** Hello from Greeter #3!\n- **Greeter 4:** Hope you are having a wonderful day!\n\nEveryone is ready.`
  const blocks = replyBlocks(text)
  assert.deepEqual(blocks.filter(block => block.type === 'subagent'), [
    { type: 'subagent', title: 'Greeter 1', text: 'Hello! Greetings from Greeter #1.\n(5-second timer completed.)' },
    { type: 'subagent', title: 'Greeter 2', text: 'Hello!' },
    { type: 'subagent', title: 'Greeter 3', text: 'Hello from Greeter #3!' },
    { type: 'subagent', title: 'Greeter 4', text: 'Hope you are having a wonderful day!' },
  ])
  assert.equal(blocks[0]?.text.trim(), intro)
  assert.equal(blocks.at(-1)?.text.trim(), 'Everyone is ready.')
})

it('supports spaced reports, alternate label formatting, and partially streamed summaries', () => {
  const intro = 'Replies from the sub-agents:'
  const text = `${intro}\n1. **Researcher**: Found **sources**.\n\n2. \`Reviewer\`: Checking [details](https://example.com).`
  assert.deepEqual(replyBlocks(text).filter(block => block.type === 'subagent'), [
    { type: 'subagent', title: 'Researcher', text: 'Found **sources**.' },
    { type: 'subagent', title: 'Reviewer', text: 'Checking [details](https://example.com).' },
  ])
  assert.deepEqual(replyBlocks(`${intro}\n- **Researcher:**`).at(-1), { type: 'subagent', title: 'Researcher', text: '' })
  assert.deepEqual(replyBlocks(`${intro}\n- **Resear`), [{ type: 'text', text: `${intro}\n- **Resear` }])
})

it('keeps multiline report details and fenced code in the same card', () => {
  const text = 'Subagent results:\n- **Builder:** Done.\n  Details:\n\n  Two files changed.\n```ts\n- **Example:** not a child\n```\n- **Reviewer:** Looks good.'
  const reports = replyBlocks(text).filter(block => block.type === 'subagent')
  assert.equal(reports.length, 2)
  assert.equal(reports[0]?.text, 'Done.\n  Details:\n\n  Two files changed.\n```ts\n- **Example:** not a child\n```')
  assert.equal(reports[1]?.title, 'Reviewer')
})

it('leaves ordinary lists, HTML, and fenced examples as text', () => {
  for (const text of [
    'Release notes:\n- **Fixed:** A bug.\n- **Added:** A feature.',
    'Subagents are available.\n\nRelease notes:\n- **Fixed:** A bug.',
    'Subagent results:\n- **Incomplete** without a colon',
    'Subagent results:\n```md\n- **Example:** text\n```',
    'Subagent results:\n~~~~md\n- **Example:** text\n~~~\n- **Still an example:** text\n~~~~',
    '<section>Subagent results: <script>alert(1)</script></section>',
  ]) assert.deepEqual(replyBlocks(text), [{ type: 'text', text }])
})
