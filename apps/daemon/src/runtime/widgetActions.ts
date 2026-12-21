import { WidgetActionSchema, WidgetProposalSchema, type WidgetProposal } from '@canvyard/shared'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

const fileActionSchema = z.strictObject({ requestId: z.string().min(1), path: z.string().min(1).max(1024) })
const maxFileBytes = 2_000_000

/** Load data only; scripts still require the normal explicit widget approval. */
function readProposal(directory: string, file: string): WidgetProposal {
  if (path.isAbsolute(file) || !/\.json$/i.test(file)) throw new Error('Invalid manifest path')
  const root = fs.realpathSync(directory), candidate = path.resolve(root, file)
  const relative = path.relative(root, fs.realpathSync(candidate))
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || fs.lstatSync(candidate).isSymbolicLink()) throw new Error('Manifest outside project')
  const fd = fs.openSync(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > maxFileBytes) throw new Error('Invalid manifest file')
    const buffer = Buffer.alloc(maxFileBytes + 1)
    let bytes = 0, count: number
    while ((count = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null)) > 0) {
      bytes += count
      if (bytes > maxFileBytes) throw new Error('Manifest too large')
    }
    // The fresh envelope binds the submission to the current turn. An optional
    // requestId in a saved manifest is data, not a replayed executable action.
    return WidgetProposalSchema.parse(JSON.parse(buffer.subarray(0, bytes).toString('utf8')))
  } finally { fs.closeSync(fd) }
}

/** A proposal is data, never approval. Only this turn's complete action is accepted. */
export function parseWidgetActions(output: string, requestId: string, directory?: string): { text: string; proposal: WidgetProposal | null; errors: string[] } {
  const proposals: WidgetProposal[] = [], errors: string[] = []
  let text = output.replace(/^```agentcanvas-widget(-file)?[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm, (_block, fromFile: string | undefined, json: string) => {
    try {
      if (fromFile) {
        const action = fileActionSchema.parse(JSON.parse(json))
        if (!directory || !requestId || action.requestId !== requestId) throw new Error('Stale action')
        proposals.push(readProposal(directory, action.path))
        return ''
      }
      const { requestId: actual, ...proposal } = WidgetActionSchema.parse(JSON.parse(json))
      if (!requestId || actual !== requestId) throw new Error('Stale action')
      proposals.push(proposal)
    } catch { errors.push(fromFile
      ? 'Invalid or stale widget file preview. Use this turn’s requestId and a regular .json file inside this project, at most 2 MB, containing a complete widget proposal.'
      : 'Invalid or stale widget preview. Use this turn’s requestId, title, icon, and html (up to 500,000 characters).') }
    return ''
  }).trim()
  if (/^```agentcanvas-widget\b/m.test(text)) {
    errors.push('Incomplete widget preview action.')
    text = text.replace(/^```agentcanvas-widget[^\n]*\n[\s\S]*$/m, '').trimEnd()
  }
  if (proposals.length > 1) errors.push('Submit one widget preview per reply.')
  return { text, proposal: proposals.length === 1 ? proposals[0]! : null, errors }
}
