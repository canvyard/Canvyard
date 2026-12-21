import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { auditRelease, manifests, releaseFiles, repositoryRoot, requiredDocuments } from './release-files.mjs'

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'canvyard-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function writeFixture(root, relative, contents = '') {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

test('source inventory includes documentation images and brand assets and excludes local artifacts and links', (t) => {
  const root = tempRoot(t)
  const brandAssets = [
    'apps/web/public/brand/apple-touch-icon.png',
    'apps/web/public/brand/favicon-32.png',
    'apps/web/public/brand/canvyard-icon-512.png',
    'apps/web/public/brand/canvyard-logo-96.png',
    'docs/brand/canvyard-logo.png',
    'docs/images/agentboxes.jpg',
    'docs/images/dashboard.jpg',
    'apps/web/public/fonts/ShantellSans.ttf',
    'apps/web/public/fonts/OFL.txt',
  ]
  for (const relative of brandAssets) writeFixture(root, relative)
  writeFixture(root, 'apps/web/src/app.ts')
  for (const relative of [
    '.backups/bundle.ts', '.gstack/qa.ts', 'PRD.md', '.env', 'docs/REACT_FLOW_MIGRATION.md',
    'apps/web/src/.env.example', 'apps/web/src/qa/sessions.json', 'apps/web/src/screenshot.png',
    'apps/web/src/workspace.sqlite3', 'apps/web/src/local.key', 'apps/web/src/debug.log',
    '.private/integration/profiles/example.md',
    '.private/integration/widget.html',
    '.private/integration/fetcher.mjs',
  ]) writeFixture(root, relative)
  symlinkSync(join(root, 'PRD.md'), join(root, 'apps/web/src/internal.md'))
  assert.deepEqual(releaseFiles(root), [...brandAssets, 'apps/web/src/app.ts'].sort())
})

test('release audit reports only locations and categories for detected credentials', (t) => {
  const root = tempRoot(t)
  for (const relative of requiredDocuments) writeFixture(root, relative, '# Fixture\n')
  for (const relative of manifests) writeFixture(root, relative, '{"license":"MIT"}')
  writeFixture(root, 'pnpm-lock.yaml', '  vite@7.0.0:\n      lightningcss: ^1.0.0\n  graceful-fs@1.2.3:\n')
  const token = 'ghp_' + 'Ab12'.repeat(9)
  writeFixture(root, 'apps/web/src/app.ts', `// fixture\nconst token = '${token}'\n`)
  const issues = auditRelease(root)
  assert.deepEqual(issues, [
    '"apps/web/src/app.ts":2: possible GitHub token',
    'pnpm-lock.yaml:3: excluded dependency',
  ])
  assert.ok(issues.every((issue) => !issue.includes(token)))
})

test('release audit refuses private deployment files even in an explicit inventory', (t) => {
  const root = tempRoot(t)
  for (const relative of requiredDocuments) writeFixture(root, relative, '# Fixture\n')
  for (const relative of manifests) writeFixture(root, relative, '{"license":"MIT"}')
  writeFixture(root, 'pnpm-lock.yaml', '')
  const privateFile = '.private/integration/profile.md'
  writeFixture(root, privateFile, 'Local deployment configuration')
  writeFixture(root, '.private/release-privacy.json', JSON.stringify({ version: 1, forbiddenLiterals: ['SyntheticDeployment'] }))
  assert.deepEqual(auditRelease(root, [...releaseFiles(root), privateFile]), [
    `Release file #${releaseFiles(root).length + 1}: private deployment files cannot be released (path withheld)`,
  ])
})

test('source export is deterministic and contains the audited inventory', (t) => {
  const root = tempRoot(t)
  const outputs = ['first.tar.gz', 'second.tar.gz'].map((name) => join(root, name))
  for (const output of outputs) {
    const exported = spawnSync(process.execPath, ['scripts/export-source.mjs', '--out', output], {
      cwd: repositoryRoot, encoding: 'utf8',
    })
    assert.equal(exported.status, 0, exported.stderr)
  }
  assert.deepEqual(readFileSync(outputs[0]), readFileSync(outputs[1]))
  const listing = spawnSync('tar', ['-tzf', outputs[0]], { encoding: 'utf8' })
  assert.equal(listing.status, 0, listing.stderr)
  assert.deepEqual(listing.stdout.trim().split('\n'), releaseFiles().map((file) => `Canvyard/${file}`))
  const extracted = join(root, 'extracted')
  mkdirSync(extracted)
  const unpacked = spawnSync('tar', ['-xzf', outputs[0], '-C', extracted], { encoding: 'utf8' })
  assert.equal(unpacked.status, 0, unpacked.stderr)
  assert.ok(statSync(join(extracted, 'Canvyard/.githooks/pre-commit')).mode & 0o111)

})

test('credential-like filenames are rejected without printing their contents or names', t => {
  const root = tempRoot(t)
  for (const relative of requiredDocuments) writeFixture(root, relative, '# Fixture\n')
  for (const relative of manifests) writeFixture(root, relative, '{"license":"MIT"}')
  writeFixture(root, 'pnpm-lock.yaml', '')
  const token = 'ghp_' + 'Ab12'.repeat(9)
  writeFixture(root, `apps/web/src/${token}.ts`, token)
  const issues = auditRelease(root)
  assert.equal(issues.length, 1)
  assert.match(issues[0], /possible GitHub token in filename/)
  assert.ok(!issues[0].includes(token))
})
