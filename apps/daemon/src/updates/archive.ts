import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import type { ReleaseManifest } from '@canvyard/shared'

/** Accept only the regular-file USTAR format produced by our audited exporter. */
export function unpackRelease(compressed: Buffer, destination: string, manifest: ReleaseManifest): void {
  if (compressed.length > 128 * 1024 * 1024 || createHash('sha256').update(compressed).digest('hex') !== manifest.sha256) throw new Error('Release archive checksum mismatch.')
  const archive = gunzipSync(compressed, {maxOutputLength: 512 * 1024 * 1024})
  const entries: {name: string; data: Buffer; executable: boolean}[] = [], seen = new Set<string>()
  const field = (buffer: Buffer, start: number, size: number) => buffer.subarray(start, start + size).toString('utf8').replace(/\0.*$/s, '')
  const octal = (buffer: Buffer, start: number, size: number): number => {
    const value = field(buffer, start, size).trim()
    if (!/^[0-7]+$/.test(value)) throw new Error('Invalid USTAR number.')
    const number = Number.parseInt(value, 8)
    if (!Number.isSafeInteger(number)) throw new Error('Invalid USTAR size.')
    return number
  }
  let offset = 0
  while (offset + 512 <= archive.length && !archive.subarray(offset, offset + 512).every(byte => byte === 0)) {
    const header = archive.subarray(offset, offset + 512)
    const checksum = octal(header, 148, 8)
    const actual = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0)
    if (actual !== checksum || field(header, 257, 6) !== 'ustar' || ![0, 48].includes(header[156]!)) throw new Error('Unsupported or invalid release archive entry.')
    const prefix = field(header, 345, 155), basename = field(header, 0, 100)
    const name = (prefix ? `${prefix}/` : '') + basename
    const pieces = name.split('/')
    if (pieces.shift() !== 'Canvyard' || !pieces.length || pieces.some(piece => !piece || piece === '.' || piece === '..' || ['.private', '.git', 'node_modules'].includes(piece))
      || /[\\\x00-\x1f\x7f]/.test(name) || seen.has(name)) throw new Error('Unsafe or duplicate release archive path.')
    seen.add(name)
    const size = octal(header, 124, 12)
    offset += 512
    if (offset + size > archive.length || entries.length >= 10_000) throw new Error('Truncated or oversized release archive.')
    entries.push({name: pieces.join('/'), data: archive.subarray(offset, offset + size), executable: Boolean(octal(header, 100, 8) & 0o111)})
    offset += Math.ceil(size / 512) * 512
  }
  if (archive.length - offset < 1024 || !archive.subarray(offset).every(byte => byte === 0)) throw new Error('Invalid release archive trailer.')
  for (const file of ['package.json', 'apps/daemon/package.json', 'apps/web/package.json', 'packages/shared/package.json']) {
    const entry = entries.find(item => item.name === file)
    if (!entry || JSON.parse(entry.data.toString('utf8')).version !== manifest.version) throw new Error('Archive package versions do not match the release.')
  }
  const root = JSON.parse(entries.find(item => item.name === 'package.json')!.data.toString('utf8')) as {packageManager: string}
  if (root.packageManager !== manifest.packageManager) throw new Error('Archive runtime requirements do not match the release.')
  // Validate everything before creating files; links and directory headers are rejected.
  fs.mkdirSync(destination, {mode: 0o700})
  for (const entry of entries) {
    const target = path.join(destination, entry.name)
    fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700})
    fs.writeFileSync(target, entry.data, {flag: 'wx', mode: entry.executable ? 0o755 : 0o644})
  }
}
