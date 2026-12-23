import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { auditRelease, releaseFiles, repositoryRoot } from './release-files.mjs'

const directory = mkdtempSync(join(tmpdir(), 'canvyard-export-audit-'))
try {
  const files = releaseFiles()
  const listing = execFileSync('tar', ['-tzf', process.argv[2]], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024}).trim().split('\n')
  if (JSON.stringify(listing) !== JSON.stringify(files.map(file => `Canvyard/${file}`))) throw new Error('Export inventory mismatch.')
  execFileSync('tar', ['-xzf', process.argv[2], '-C', directory])
  const issues = auditRelease(repositoryRoot, files, file => readFileSync(join(directory, 'Canvyard', file)))
  if (issues.length) throw new Error(issues.join('\n'))
  console.log(`Inspected exported archive: ${files.length} audited public files.`)
} finally { rmSync(directory, {recursive: true, force: true}) }
