import { findChatCommand, type ChatCommand } from '@canvyard/shared'
import { HttpError } from '../errors'
import { object, string } from './JsonLineProcess'

export interface NativeChatCommand extends ChatCommand { path?: string }
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const validName = (name: string) => /^[a-zA-Z_][\w:.-]{0,199}$/.test(name)

export const commonCommands: ChatCommand[] = [
  { name: 'help', prefix: '/', kind: 'builtin', description: 'List commands available in this chat' },
  { name: 'skills', prefix: '/', kind: 'builtin', description: 'List available skills' },
]
export const codexCommands: ChatCommand[] = [
  ...commonCommands,
  { name: 'compact', prefix: '/', kind: 'builtin', description: 'Compact this native conversation' },
  { name: 'review', prefix: '/', kind: 'builtin', description: 'Review uncommitted changes, or supply review instructions', argumentHint: '[instructions]' },
]

export function codexSkills(result: unknown): NativeChatCommand[] {
  return array(object(result).data).flatMap(entry => array(object(entry).skills)).map(object)
    .filter(skill => skill.enabled === true && validName(string(skill.name)) && string(skill.path))
    .map(skill => ({ name: string(skill.name), description: string(skill.shortDescription) || string(skill.description), prefix: '$', kind: 'skill', path: string(skill.path) }))
}

export function claudeCommands(result: unknown): NativeChatCommand[] {
  return array(object(result).commands).map(object).filter(command => validName(string(command.name)))
    .map(command => ({ name: string(command.name), description: string(command.description), prefix: '/', kind: 'skill', argumentHint: string(command.argumentHint) }))
}

export function acpCommands(value: unknown): NativeChatCommand[] {
  return array(value).map(object).filter(command => validName(string(command.name)))
    .map(command => ({ name: string(command.name), description: string(command.description), prefix: '/', kind: 'builtin', argumentHint: string(object(command.input).hint) }))
}

export function requireChatCommand(commands: NativeChatCommand[], command: NonNullable<Parameters<typeof findChatCommand>[1]>): NativeChatCommand {
  const found = findChatCommand(commands, command)
  if (!found) throw new HttpError(400, `Unknown or unsupported command ${command.prefix}${command.name}. Use /help for commands available in this chat. Use the model picker to change models.`)
  if (found.kind === 'builtin' && ['help', 'skills', 'compact'].includes(found.name) && command.args) throw new HttpError(400, `/${found.name} does not accept arguments.`)
  return found
}

export function commandHelp(commands: ChatCommand[], skillsOnly: boolean): string {
  const selected = commands.filter(command => !skillsOnly || command.kind === 'skill')
  const summary = (description: string) => {
    const line = description.replace(/\s+/g, ' ').trim()
    return line.length > 160 ? `${line.slice(0, 157)}…` : line
  }
  return selected.length ? selected.map(command => `${command.prefix}${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ''} — ${summary(command.description)}`).join('\n') : 'No skills are available for this agent in this workspace.'
}
