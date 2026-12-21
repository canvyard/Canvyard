import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LocalFolderResponse, MarkdownContextFile } from '@canvyard/shared'
import { HttpError } from '../errors'

export const PROJECT_CONTEXT_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CONTEXT.md'] as const
const MAX_CONTEXT_BYTES = 1_000_000

/** Resolve a user-selected folder without creating or changing anything inside it. */
export function resolveProjectDirectory(input: string): string {
  const expanded = input === '~' ? os.homedir() : input.startsWith('~/') ? path.join(os.homedir(), input.slice(2)) : input
  if (!path.isAbsolute(expanded) || expanded.includes('\0')) throw new HttpError(400, 'Enter an absolute project folder path or a path starting with ~/.')
  try {
    const directory = fs.realpathSync(expanded)
    if (!fs.statSync(directory).isDirectory()) throw new Error('not a directory')
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.X_OK)
    return directory
  } catch { throw new HttpError(400, 'Project folder does not exist or cannot be accessed.') }
}

export function projectContextPath(directory: string, name: string): string {
  const file = path.join(directory, name)
  if (!fs.existsSync(file)) return file
  const resolved = fs.realpathSync(file)
  const relative = path.relative(directory, resolved)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new HttpError(400, `Context file ${name} points outside the selected project.`)
  }
  return resolved
}

export function readProjectContext(directory: string): MarkdownContextFile[] {
  return PROJECT_CONTEXT_FILES.flatMap(name => {
    const file = projectContextPath(directory, name)
    if (!fs.existsSync(file)) return []
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > MAX_CONTEXT_BYTES) throw new Error('invalid size or type')
      return [{ name, path: file, content: fs.readFileSync(file, 'utf8') }]
    } catch { throw new HttpError(400, `Cannot read ${name}. Context files must be readable Markdown files under 1 MB.`) }
  })
}

export function browseLocalFolder(input = os.homedir()): LocalFolderResponse {
  const directory = resolveProjectDirectory(input)
  try {
    const folders = fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500)
      .map(entry => ({ name: entry.name, path: path.join(directory, entry.name) }))
    return {
      path: directory, parent: path.dirname(directory) === directory ? null : path.dirname(directory), folders,
      contextFiles: PROJECT_CONTEXT_FILES.filter(name => fs.existsSync(path.join(directory, name))),
    }
  } catch { throw new HttpError(400, 'Cannot list this folder. Enter another project path.') }
}
