import { execFileSync } from 'node:child_process'
import { auditRelease, releaseFiles, repositoryRoot } from './release-files.mjs'

export const repositoryGuardFiles = [
  '.githooks/pre-commit', 'scripts/check-repository.mjs', 'scripts/repository-index.mjs',
  'scripts/release-files.mjs', 'scripts/release-privacy.mjs',
]

/** Inspect the actual staged blobs, including files unchanged from HEAD. */
export function inspectRepositoryIndex(root = repositoryRoot) {
  const git = (...args) => execFileSync('git', args, {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  })
  let records
  try {
    records = git('ls-files', '--stage', '-z').toString('utf8').split('\0').filter(Boolean).map(record => {
      const tab = record.indexOf('\t')
      const [mode, oid, stage] = record.slice(0, tab).split(' ')
      return { file: record.slice(tab + 1), mode, oid, stage }
    })
  } catch {
    return { files: [], issues: ['Repository check: no readable Git index. Initialize Git and stage the public source files first.'] }
  }
  const files = records.map(record => record.file)
  if (!files.length) return { files, issues: ['Repository check: the Git index is empty. Stage the public source files first.'] }

  const allowed = new Set(releaseFiles(root))
  const issues = []
  for (const [index, record] of records.entries()) {
    const location = `Git index file #${index + 1}`
    if (!allowed.has(record.file)) issues.push(`${location}: outside the audited public source inventory (path withheld)`)
    if (record.stage !== '0') issues.push(`${location}: unresolved merge entry`)
    if (!['100644', '100755'].includes(record.mode)) issues.push(`${location}: only regular source files are allowed`)
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(record.oid)) issues.push(`${location}: invalid object identifier`)
  }
  for (const file of repositoryGuardFiles) {
    if (!files.includes(file)) issues.push(`Repository check: missing publication guard ${file}`)
  }
  if (records.find(record => record.file === '.githooks/pre-commit')?.mode !== '100755') {
    issues.push('Repository check: the staged privacy hook must be executable')
  }
  // Refuse unknown/private paths before reading or diagnosing their contents.
  if (issues.length) return { files, issues }

  const objects = new Map(records.map(record => [record.file, record.oid]))
  const cache = new Map()
  const readStagedFile = file => {
    if (!cache.has(file)) cache.set(file, git('cat-file', 'blob', objects.get(file)))
    return cache.get(file)
  }
  try { return { files, issues: auditRelease(root, files, readStagedFile) } }
  catch { return { files, issues: ['Repository check: unable to inspect staged contents (details withheld)'] } }
}
