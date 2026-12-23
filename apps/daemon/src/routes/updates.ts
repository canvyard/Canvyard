import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { HttpError } from '../errors'
import { parseWith } from '../validation'
import type { UpdateService } from '../updates/UpdateService'

const id = z.string().uuid()
const requestSchema = z.object({version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/), requestId: id}).strict()
const allowedLocalHost = (host: string | undefined) => {
  try {return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(`http://${host}`).hostname)} catch {return false}
}
function authorizeMutation(req: FastifyRequest, allowedOrigin: string | undefined): void {
  const origin = req.headers.origin
  if (req.headers['x-canvyard-update'] !== '1' || !req.headers['content-type']?.startsWith('application/json') || req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Update requests require the application UI headers.')
  if (origin && origin === allowedOrigin) return
  if (!allowedLocalHost(req.headers.host)) throw new HttpError(403, 'Update host is not allowed.')
}
export function registerUpdateRoutes(app: FastifyInstance, service: UpdateService, allowedOrigin?: string): void {
  app.get('/api/updates', (_req, reply) => {
    // Cached status is cheap; only the service's TTL can initiate a remote check.
    void service.check().catch(() => {})
    return reply.header('Cache-Control', 'no-store').send(service.status())
  })
  app.post('/api/updates/check', async req => {
    authorizeMutation(req, allowedOrigin)
    parseWith(z.object({}).strict(), req.body)
    await service.check(true)
    return service.status()
  })
  app.post('/api/updates', async (req, reply) => {
    authorizeMutation(req, allowedOrigin)
    const body = parseWith(requestSchema, req.body)
    return reply.code(202).send({job: await service.request(body.version, body.requestId)})
  })
  app.post<{Params: {id: string}}>('/api/updates/:id/activate', async (req, reply) => {
    authorizeMutation(req, allowedOrigin)
    parseWith(z.object({}).strict(), req.body)
    return reply.code(202).send({job: await service.activate(parseWith(id, req.params.id))})
  })
  app.post<{Params: {id: string}}>('/api/updates/:id/cancel', req => {
    authorizeMutation(req, allowedOrigin)
    parseWith(z.object({}).strict(), req.body)
    return {job: service.cancel(parseWith(id, req.params.id))}
  })
  app.post<{Params: {id: string}}>('/api/updates/:id/control', req => {
    // No browser origin is accepted by the local worker control API.
    if (req.headers.origin || !allowedLocalHost(req.headers.host)) throw new HttpError(403, 'Worker controls are local only.')
    const body = parseWith(z.object({action: z.enum(['enter', 'commit', 'resume'])}).strict(), req.body)
    service.control(parseWith(id, req.params.id), String(req.headers['x-canvyard-worker'] ?? ''), body.action)
    return {ok: true}
  })
}
