import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { PROJECT_FILE_UPLOAD_LIMIT, type ProjectFilesResponse } from '@canvyard/shared'
import type { AppContext } from '../context'
import { HttpError } from '../errors'
import { parseWith } from '../validation'

const querySchema = z.object({ path: z.string().max(4096).default(''), preview: z.enum(['1']).optional() })

// Browser namespaces only: existing runtime paths must stay unchanged.
function browserPath(relative: string, write = false) {
  const [area, ...parts] = relative.split('/')
  if (area !== 'agent-workspace' && area !== 'library') throw new HttpError(400, 'Choose Agent workspace or Project library')
  if (parts.some(part => !part || part.startsWith('.') || /[\\\x00-\x1f\x7f]/.test(part))) throw new HttpError(400, 'Invalid project file path')
  if (area === 'agent-workspace' && parts[0] === 'library') throw new HttpError(400, 'Open the project library directly')
  if (write && (area !== 'library' || !parts.length)) throw new HttpError(403, 'Agent files and project root folders are protected')
  return { relative: area === 'agent-workspace' ? parts.join('/') : ['library', ...parts].join('/'), readOnly: area === 'agent-workspace' }
}

async function ensureLibrary(root: string) {
  try { await fs.mkdir(path.join(root, 'library')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  // An existing symlink is never accepted as a library.
  const directory = await resolveFile(root, 'library')
  if (!(await fs.stat(directory)).isDirectory()) throw new HttpError(409, 'The library path must be a folder')
}

// Hidden files and symlinks are deliberately excluded from this file browser.
async function resolveFile(root: string, relative: string) {
  const parts = relative.split('/')
  if (relative && parts.some(part => !part || part.startsWith('.') || /[\\\x00-\x1f\x7f]/.test(part))) throw new HttpError(400, 'Invalid project file path')
  const base = await fs.realpath(root)
  let current = base
  for (const part of relative ? parts : []) {
    current = path.join(current, part)
    if ((await fs.lstat(current)).isSymbolicLink()) throw new HttpError(403, 'Symbolic links are not available in the file browser')
  }
  const resolved = await fs.realpath(current)
  if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new HttpError(403, 'File is outside the project')
  return resolved
}

export function registerProjectFileRoutes(app: FastifyInstance, ctx: AppContext) {
  app.register(async routes => {
    routes.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: PROJECT_FILE_UPLOAD_LIMIT }, (_req, body, done) => done(null, body))
    routes.setErrorHandler((error: Error & { code?: string }, _req, reply) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return reply.code(404).send({ error: 'Project file not found' })
      if (error.code === 'EEXIST') return reply.code(409).send({ error: 'A file or folder with this name already exists. Choose a different name.' })
      if (error.code === 'EACCES' || error.code === 'EPERM') return reply.code(403).send({ error: 'Project file access denied' })
      throw error
    })
    routes.get<{ Params: { id: string } }>('/api/workspaces/:id/files', async (req): Promise<ProjectFilesResponse> => {
      const query = parseWith(querySchema, req.query)
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      if (!query.path) return { path: '', readOnly: true, entries: [
        { name: 'Agent workspace', path: 'agent-workspace', directory: true, size: 0, readOnly: true },
        { name: 'Project library', path: 'library', directory: true, size: 0, readOnly: false },
      ] }
      const location = browserPath(query.path)
      let directory: string
      try { directory = await resolveFile(root, location.relative) }
      catch (error) {
        if (query.path === 'library' && (error as NodeJS.ErrnoException).code === 'ENOENT') return { path: query.path, readOnly: false, entries: [] }
        throw error
      }
      const entries = await fs.readdir(directory, { withFileTypes: true })
      const visible = entries.filter(entry => !entry.name.startsWith('.') && (entry.isFile() || entry.isDirectory()) && !(query.path === 'agent-workspace' && entry.name === 'library'))
      return { path: query.path, readOnly: location.readOnly, entries: await Promise.all(visible.map(async entry => {
        const stat = await fs.lstat(path.join(directory, entry.name))
        return { name: entry.name, path: [query.path, entry.name].join('/'), directory: entry.isDirectory(), size: stat.size, readOnly: location.readOnly }
      })).then(entries => entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))) }
    })
    routes.get<{ Params: { id: string } }>('/api/workspaces/:id/files/content', async (req, reply) => {
      const query = parseWith(querySchema, req.query)
      const file = await resolveFile(ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id)), browserPath(query.path).relative)
      const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      const stat = await handle.stat()
      if (!stat.isFile()) { await handle.close(); throw new HttpError(400, 'Choose a regular file') }
      const extension = path.extname(file).toLowerCase()
      const mime = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf' } as Record<string, string>)[extension]
      reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "sandbox; default-src 'none'")
      if (query.preview) {
        const text = /\.(txt|md|json|csv|log|ya?ml|toml|xml|html?|css|[cm]?[jt]sx?|py|sh|sql|svg|ini|rs|go|java|c|cpp|h)$/i.test(file)
        if (!mime && !text) { await handle.close(); throw new HttpError(415, 'Preview is unavailable for this file type. Use Download.') }
        if (stat.size > (mime ? PROJECT_FILE_UPLOAD_LIMIT : 1024 * 1024)) { await handle.close(); throw new HttpError(413, 'File is too large to preview. Use Download.') }
        reply.type(mime ?? 'text/plain; charset=utf-8')
      } else {
        reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`)
      }
      return reply.send(handle.createReadStream())
    })
    routes.post<{ Params: { id: string } }>('/api/workspaces/:id/files', { bodyLimit: PROJECT_FILE_UPLOAD_LIMIT }, async (req, reply) => {
      const query = parseWith(querySchema, req.query)
      const body = req.body
      if (!Buffer.isBuffer(body)) throw new HttpError(400, 'Upload a binary file')
      const location = browserPath(query.path, true)
      const name = query.path.split('/').at(-1)!
      if (!name || name.startsWith('.') || /[\\\x00-\x1f\x7f]/.test(name)) throw new HttpError(400, 'Invalid file name')
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      await ensureLibrary(root)
      const parent = await resolveFile(root, path.posix.dirname(location.relative))
      const file = path.join(parent, name)
      const handle = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try { await handle.writeFile(body) } finally { await handle.close() }
      return reply.code(201).send({ path: query.path })
    })
    routes.post<{ Params: { id: string } }>('/api/workspaces/:id/files/folders', async (req, reply) => {
      const query = parseWith(querySchema, req.query)
      const location = browserPath(query.path, true)
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      await ensureLibrary(root)
      const parent = await resolveFile(root, path.posix.dirname(location.relative))
      await fs.mkdir(path.join(parent, path.posix.basename(location.relative)))
      return reply.code(201).send({ path: query.path })
    })
    routes.delete<{ Params: { id: string } }>('/api/workspaces/:id/files', async (req, reply) => {
      const query = parseWith(querySchema, req.query)
      const location = browserPath(query.path, true)
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      const file = await resolveFile(root, location.relative)
      if ((await fs.lstat(file)).isDirectory()) {
        try { await fs.rmdir(file) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') throw new HttpError(409, 'Only empty folders can be deleted')
          throw error
        }
      } else await fs.unlink(file)
      return reply.code(204).send()
    })
  })
}
