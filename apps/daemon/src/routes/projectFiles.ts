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
      if (error.code === 'EEXIST') return reply.code(409).send({ error: 'A file with this name already exists. Rename it before uploading.' })
      if (error.code === 'EACCES' || error.code === 'EPERM') return reply.code(403).send({ error: 'Project file access denied' })
      throw error
    })
    routes.get<{ Params: { id: string } }>('/api/workspaces/:id/files', async (req): Promise<ProjectFilesResponse> => {
      const query = parseWith(querySchema, req.query)
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      const directory = await resolveFile(root, query.path)
      const entries = await fs.readdir(directory, { withFileTypes: true })
      const visible = entries.filter(entry => !entry.name.startsWith('.') && (entry.isFile() || entry.isDirectory()))
      return { path: query.path, entries: await Promise.all(visible.map(async entry => {
        const stat = await fs.lstat(path.join(directory, entry.name))
        return { name: entry.name, path: [query.path, entry.name].filter(Boolean).join('/'), directory: entry.isDirectory(), size: stat.size }
      })).then(entries => entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))) }
    })
    routes.get<{ Params: { id: string } }>('/api/workspaces/:id/files/content', async (req, reply) => {
      const query = parseWith(querySchema, req.query)
      const file = await resolveFile(ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id)), query.path)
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
      const name = query.path.split('/').at(-1)!
      if (!name || name.startsWith('.') || /[\\\x00-\x1f\x7f]/.test(name)) throw new HttpError(400, 'Invalid file name')
      const root = ctx.workspaces.dirFor(ctx.workspaces.require(req.params.id))
      const parent = await resolveFile(root, query.path.includes('/') ? query.path.slice(0, query.path.lastIndexOf('/')) : '')
      const file = path.join(parent, name)
      const handle = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try { await handle.writeFile(body) } finally { await handle.close() }
      return reply.code(201).send({ path: query.path })
    })
  })
}
