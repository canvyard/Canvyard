import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ProjectEnvResponse } from '@canvyard/shared'
import { HttpError } from '../errors'

const MAX_ENV_BYTES = 1_000_000

/** Only the selected folder's .env; never follow links to other files. */
export function readProjectEnv(directory: string): ProjectEnvResponse {
  const file = path.join(directory, '.env')
  let descriptor: number | undefined
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const stat = fs.fstatSync(descriptor)
    if (!stat.isFile() || stat.size > MAX_ENV_BYTES) throw new Error('Invalid .env file')
    return { path: file, content: fs.readFileSync(descriptor, 'utf8'), exists: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path: file, content: '', exists: false }
    throw new HttpError(400, 'Cannot read .env. Use a regular file under 1 MB, without symbolic links.')
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
  }
}

export function writeProjectEnv(directory: string, content: string): ProjectEnvResponse {
  if (Buffer.byteLength(content, 'utf8') > MAX_ENV_BYTES) throw new HttpError(400, '.env must be under 1 MB.')
  const { path: file } = readProjectEnv(directory)
  const temporary = path.join(directory, `.env.${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
    return { path: file, content, exists: true }
  } catch {
    throw new HttpError(400, 'Cannot save .env. Check that the project folder is writable.')
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}
