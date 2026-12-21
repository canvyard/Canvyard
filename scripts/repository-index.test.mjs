import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { inspectRepositoryIndex, repositoryGuardFiles } from './repository-index.mjs'
import { auditRelease, manifests, releaseFiles, repositoryRoot, requiredDocuments } from './release-files.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'canvyard-git-index-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, contents = '') => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), contents)
  }
  for (const file of requiredDocuments) write(file, '# Public fixture\n')
  for (const file of manifests) write(file, '{"license":"MIT"}')
  write('pnpm-lock.yaml')
  write('.gitignore', '.private/\n')
  for (const file of repositoryGuardFiles) {
    write(file)
    copyFileSync(join(repositoryRoot, file), join(root, file))
  }
  chmodSync(join(root, '.githooks/pre-commit'), 0o755)
  write('.private/release-privacy.json', JSON.stringify({ version: 1, forbiddenLiterals: ['DeploymentOrchid'] }))
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] })
  git('init', '--quiet', '--initial-branch=main', '--template=')
  const stage = () => git('add', '--', ...releaseFiles(root))
  stage()
  return { root, write, git, stage }
}

test('accepts a complete public Git index while local private files remain ignored', t => {
  const { root, write } = fixture(t)
  write('.private/deployment/config.yaml', 'DeploymentOrchid')
  assert.deepEqual(inspectRepositoryIndex(root).issues, [])
  assert.ok(inspectRepositoryIndex(root).files.every(file => !file.startsWith('.private/')))
})

test('checks staged content rather than a later clean working-tree edit', t => {
  const { root, write, git } = fixture(t)
  write('apps/web/src/app.ts', '// DeploymentOrchid\n')
  git('add', '--', 'apps/web/src/app.ts')
  write('apps/web/src/app.ts', '// Public source\n')
  assert.deepEqual(auditRelease(root), [])
  const { issues } = inspectRepositoryIndex(root)
  assert.match(issues.join('\n'), /private deployment reference/)
  assert.doesNotMatch(issues.join('\n'), /DeploymentOrchid/)
})

test('rejects forced private paths and unrelated staged files without exposing filenames', t => {
  const { root, write, git } = fixture(t)
  const privateFile = '.private/DeploymentOrchid.yaml'
  const extraFile = 'DeploymentOrchid-notes.md'
  write(privateFile, 'local configuration')
  write(extraFile, 'local notes')
  git('add', '--force', '--', privateFile, extraFile)
  const { issues } = inspectRepositoryIndex(root)
  assert.equal(issues.filter(issue => /outside the audited/.test(issue)).length, 2)
  assert.doesNotMatch(issues.join('\n'), /DeploymentOrchid/)
})

test('inspects staged image metadata and refuses a missing private policy', t => {
  const { root, write, git } = fixture(t)
  write('docs/brand/canvyard-logo.png', Buffer.from('metadata: DeploymentOrchid'))
  git('add', '--', 'docs/brand/canvyard-logo.png')
  write('docs/brand/canvyard-logo.png', Buffer.from('public pixels'))
  assert.match(inspectRepositoryIndex(root).issues.join('\n'), /private deployment reference/)
  git('add', '--', 'docs/brand/canvyard-logo.png')
  rmSync(join(root, '.private/release-privacy.json'))
  assert.match(inspectRepositoryIndex(root).issues.join('\n'), /missing local policy/)
  rmSync(join(root, '.private'), { recursive: true })
  assert.deepEqual(inspectRepositoryIndex(root).issues, [])
})

test('rejects staged symlinks and a nonexecutable privacy hook', t => {
  const { root, git } = fixture(t)
  rmSync(join(root, 'README.md'))
  symlinkSync('LICENSE', join(root, 'README.md'))
  git('add', '--', 'README.md')
  git('update-index', '--chmod=-x', '.githooks/pre-commit')
  const { issues } = inspectRepositoryIndex(root)
  assert.match(issues.join('\n'), /only regular source files/)
  assert.match(issues.join('\n'), /privacy hook must be executable/)
})

test('the installed pre-commit hook blocks a staged token even after its worktree copy is cleaned', t => {
  const { root, write, git } = fixture(t)
  const token = 'ghp_' + 'Ab12'.repeat(9)
  write('apps/web/src/app.ts', `const token = '${token}'\n`)
  git('add', '--', 'apps/web/src/app.ts')
  write('apps/web/src/app.ts', '// Public source\n')
  git('config', 'core.hooksPath', '.githooks')
  const commit = spawnSync('git', ['-c', 'user.name=Public fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Synthetic publication check'], { cwd: root, encoding: 'utf8' })
  assert.notEqual(commit.status, 0)
  assert.match(commit.stdout + commit.stderr, /possible GitHub token/)
  assert.ok(!(commit.stdout + commit.stderr).includes(token))
  assert.notEqual(spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root }).status, 0)
})
