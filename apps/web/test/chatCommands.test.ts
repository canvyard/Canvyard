import assert from 'node:assert/strict'
import { it } from 'node:test'
import { parseChatCommand, findChatCommand, type ChatCommand } from '../../../packages/shared/src/chatCommands.ts'
import { commandQuery, commandSuggestions } from '../src/features/chat/chatCommands.ts'

const commands: ChatCommand[] = [
  { name: 'review', prefix: '/', kind: 'builtin', description: 'Native review' },
  { name: 'review', prefix: '$', kind: 'skill', description: 'Review skill' },
  { name: 'team:fix', prefix: '/', kind: 'skill', description: 'Plugin skill' },
]

it('parses prefixed requests with arguments, leaving paths, prose and shell expressions alone', () => {
  assert.deepEqual(parseChatCommand(' /team:fix first\nsecond '), { prefix: '/', name: 'team:fix', args: 'first\nsecond' })
  assert.deepEqual(parseChatCommand('$review'), { prefix: '$', name: 'review', args: '' })
  for (const text of ['/tmp/file.ts', '$HOME/path', '$100', 'Use /review', '$(pwd)', '/']) assert.equal(parseChatCommand(text), null, text)
})

it('offers skill aliases for both prefixes while reserving slash builtins', () => {
  assert.equal(findChatCommand(commands, parseChatCommand('/review')!)?.kind, 'builtin')
  assert.equal(findChatCommand(commands, parseChatCommand('$review')!)?.kind, 'skill')
  assert.deepEqual(commandSuggestions(commands, '/').map(item => item.description), ['Native review', 'Plugin skill'])
  assert.deepEqual(commandSuggestions(commands, '$').map(item => item.description), ['Review skill', 'Plugin skill'])
  assert.equal(commandSuggestions(commands, '$FIX')[0]?.name, 'team:fix')
  assert.equal(commandQuery('/review args'), null)
  assert.equal(commandQuery('text $'), null)
  assert.deepEqual(commandSuggestions(commands, '/unknown'), [])
})
