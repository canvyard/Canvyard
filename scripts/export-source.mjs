import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { auditRelease, releaseFiles, repositoryRoot } from './release-files.mjs'

function tarHeader(name, size, mode = 0o644) {
  const header = Buffer.alloc(512)
  const split = name.lastIndexOf('/')
  const prefix = Buffer.byteLength(name) > 100 && split !== -1 ? name.slice(0, split) : ''
  const basename = prefix ? name.slice(split + 1) : name
  if (Buffer.byteLength(basename) > 100 || Buffer.byteLength(prefix) > 155) {
    throw new Error(`Archive path exceeds USTAR limits: ${JSON.stringify(name)}`)
  }

  const writeOctal = (value, offset, width) => {
    header.write(value.toString(8).padStart(width - 1, '0'), offset, width - 1, 'ascii')
  }
  header.write(basename, 0, 100)
  writeOctal(mode, 100, 8)
  writeOctal(0, 108, 8)
  writeOctal(0, 116, 8)
  writeOctal(size, 124, 12)
  writeOctal(0, 136, 12)
  header.fill(0x20, 148, 156)
  header.write('0', 156)
  header.write('ustar\0' + '00', 257)
  header.write(prefix, 345, 155)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return header
}

const { values } = parseArgs({ options: { out: { type: 'string' } } })
const output = values.out ? resolve(values.out) : join(repositoryRoot, '.release/Canvyard-source.tar.gz')
const files = releaseFiles()
const issues = auditRelease(undefined, files)

if (issues.length) {
  for (const issue of issues) console.error(issue)
  process.exitCode = 1
} else {
  const blocks = []
  for (const relative of files) {
    const data = readFileSync(join(repositoryRoot, relative))
    const mode = statSync(join(repositoryRoot, relative)).mode & 0o111 ? 0o755 : 0o644
    blocks.push(tarHeader(`Canvyard/${relative}`, data.length, mode), data)
    if (data.length % 512) blocks.push(Buffer.alloc(512 - data.length % 512))
  }
  blocks.push(Buffer.alloc(1024))
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, gzipSync(Buffer.concat(blocks)), { flag: 'wx' })
  console.log(`Exported ${files.length} files to ${output}`)
}
