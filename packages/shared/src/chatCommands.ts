export interface ChatCommand {
  name: string
  description: string
  kind: 'builtin' | 'skill'
  /** Prefix advertised by the provider. Skills also accept the other prefix. */
  prefix: '/' | '$'
  argumentHint?: string
}

export interface ChatCommandCatalog {
  commands: ChatCommand[]
  warning?: string
}

/** Only a command at the start of a message; paths and shell expressions stay text. */
export function parseChatCommand(text: string): { prefix: '/' | '$'; name: string; args: string } | null {
  const match = /^([/$])([a-zA-Z_][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { prefix: match[1] as '/' | '$', name: match[2]!, args: match[3]?.trim() ?? '' } : null
}

export function findChatCommand(commands: ChatCommand[], command: NonNullable<ReturnType<typeof parseChatCommand>>): ChatCommand | undefined {
  return commands.find(item => item.name === command.name && (item.prefix === command.prefix || item.kind === 'skill'))
}
