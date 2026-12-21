import type { ChatMessage } from '@canvyard/shared'

export type ReplyPart = { type: 'text' | 'strong' | 'code' | 'link'; text: string; href?: string }
export type ReplyBlock = { type: 'text'; text: string } | { type: 'subagent'; title: string; text: string }

/** Recognize labeled reports in a subagent summary, without treating ordinary lists as agents. */
export function replyBlocks(text: string): ReplyBlock[] {
  const blocks: ReplyBlock[] = []
  const lines = text.split('\n')
  let prose: string[] = []
  let report: Extract<ReplyBlock, { type: 'subagent' }> | null = null
  let reports = false
  let fence: { marker: string; length: number } | null = null
  const flushProse = () => {
    if (prose.length) blocks.push({ type: 'text', text: prose.join('\n') })
    prose = []
  }
  const flushReport = () => {
    if (report) blocks.push({ ...report, text: report.text.trim() })
    report = null
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const delimiter = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (delimiter) {
      if (!fence) fence = { marker: delimiter[0]!, length: delimiter.length }
      else if (delimiter[0] === fence.marker && delimiter.length >= fence.length) fence = null
      if (report) report.text += '\n' + line
      else prose.push(line)
      continue
    }
    if (fence) {
      if (report) report.text += '\n' + line
      else prose.push(line)
      continue
    }
    const label = /^[ \t]{0,3}(?:[-+*]|\d+[.)])[ \t]+(?:\*\*([^*\n]+)\*\*|`([^`\n]+)`)[ \t]*(:)?[ \t]*(.*)$/.exec(line)
    const name = label?.[1] ?? label?.[2] ?? ''
    const intro = prose.join('\n').trim().split(/\n\s*\n/).at(-1) ?? ''
    if (label && name.replace(/:$/, '').trim() && (name.endsWith(':') || label[3]) && (reports || /\bsub[ -]?agents?\b/i.test(intro))) {
      flushReport(); flushProse()
      report = { type: 'subagent', title: name.replace(/:$/, '').trim(), text: label[4]! }
      reports = true
    } else if (report && (line.trim() || /^[ \t]{2,}\S/.test(lines[index + 1] ?? ''))) {
      report.text += '\n' + line
    } else {
      flushReport()
      if (line.trim()) reports = false
      prose.push(line)
    }
  }
  flushReport(); flushProse()
  return blocks
}

export function replyDisplayText(text: string): string {
  return text.replace(/^::browser-complete\{[^\n]*\}\s*$/gm, '').trim()
}

/** React renders every label as text; only explicit HTTP(S) links become anchors. */
export function replyParts(text: string): ReplyPart[] {
  const parts: ReplyPart[] = []
  const pattern = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g
  let end = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) parts.push({ type: 'text', text: text.slice(end, match.index) })
    if (match[1]) parts.push({ type: 'link', text: match[1], href: match[2]! })
    else parts.push({ type: match[3] ? 'strong' : 'code', text: (match[3] ?? match[4])! })
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push({ type: 'text', text: text.slice(end) })
  return parts
}

export function replyPreview(text: string): string {
  return replyParts(replyDisplayText(text)).map(part => part.text).join('').replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ').trim()
}

export function latestAgentReply(messages: ChatMessage[]): string {
  return messages.findLast(message => message.role === 'agent' && replyDisplayText(message.content))?.content ?? ''
}
