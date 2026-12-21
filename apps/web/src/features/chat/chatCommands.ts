import type { ChatCommand } from '@canvyard/shared'

export function commandQuery(draft: string): { prefix: '/' | '$'; search: string } | null {
  const match = /^([/$])([\w:.-]*)$/.exec(draft)
  return match ? { prefix: match[1] as '/' | '$', search: match[2]!.toLowerCase() } : null
}

export function commandSuggestions(commands: ChatCommand[], draft: string): ChatCommand[] {
  const query = commandQuery(draft)
  if (!query) return []
  // Builtins win slash-name collisions; $ still addresses a skill with that name.
  const seen = new Set<string>()
  return commands.filter(command => {
    if (command.prefix !== query.prefix && command.kind !== 'skill' || !command.name.toLowerCase().includes(query.search) || seen.has(command.name)) return false
    seen.add(command.name); return true
  })
}
