import type { ZodType } from 'zod'
import { HttpError } from './errors'

export function parseWith<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new HttpError(400, 'Invalid request', result.error.issues)
  }
  return result.data
}
