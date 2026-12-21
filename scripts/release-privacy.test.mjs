import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { auditPrivacy } from './release-privacy.mjs'
import { auditRelease, manifests, releaseFiles, repositoryRoot, requiredDocuments } from './release-files.mjs'

const policy = (forbiddenLiterals = ['DeploymentOrchid']) => JSON.stringify({ version: 1, forbiddenLiterals })
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'canvyard-privacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, value = '') => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), value)
  }
  for (const file of requiredDocuments) write(file, '# Fixture\n')
  for (const file of manifests) write(file, '{"license":"MIT"}')
  write('pnpm-lock.yaml')
  return { root, write }
}

test('private policy blocks identifiers in source, filenames and image metadata without revealing values', (t) => {
  const { root, write } = fixture(t)
  write('.private/release-privacy.json', policy())
  write('apps/web/src/app.ts', '// dePLOYmentORCHID\n')
  write('apps/web/src/DeploymentOrchid.ts', '// generic\n')
  write('docs/brand/canvyard-logo.png', Buffer.from('metadata: DeploymentOrchid'))
  const issues = auditPrivacy(root, releaseFiles(root), {})
  assert.equal(issues.length, 3)
  assert.ok(issues.every((issue) => /private deployment reference/.test(issue)))
  assert.ok(issues.every((issue) => !/DeploymentOrchid/i.test(issue)))
})

test('local policy is required for private checkouts and invalid policies fail closed', (t) => {
  const { root, write } = fixture(t)
  mkdirSync(join(root, '.private'))
  assert.match(auditPrivacy(root, releaseFiles(root), {})[0], /missing local policy/)
  for (const invalid of ['{', '{}', policy([]), policy(['']), policy(['abc']), policy([' xxxxx']), policy([null])]) {
    write('.private/release-privacy.json', invalid)
    assert.deepEqual(auditPrivacy(root, releaseFiles(root), {}), [
      'Release privacy policy: invalid local policy (details withheld)',
    ])
  }
  write('.private/release-privacy.json', policy())
  assert.deepEqual(auditPrivacy(root, releaseFiles(root), {}), [])
})

test('privacy failure prevents other diagnostics from disclosing a protected filename', (t) => {
  const { root, write } = fixture(t)
  write('.private/release-privacy.json', policy())
  write('apps/web/src/DeploymentOrchid.ts', 'ghp_' + 'Ab12'.repeat(9))
  const issues = auditRelease(root)
  assert.equal(issues.length, 1)
  assert.match(issues[0], /private deployment reference in filename/)
  assert.doesNotMatch(issues.join('\n'), /DeploymentOrchid|ghp_/)
})

test('CI policy adds to local rules and malformed CI configuration cannot disable them', (t) => {
  const { root, write } = fixture(t)
  write('.private/release-privacy.json', policy(['LocalDeployment']))
  write('apps/web/src/app.ts', '// LocalDeployment\n// RemoteDeployment\n')
  const issues = auditPrivacy(root, releaseFiles(root), { CANVYARD_RELEASE_PRIVACY_POLICY: policy(['RemoteDeployment']) })
  assert.equal(issues.length, 2)
  assert.deepEqual(auditPrivacy(root, releaseFiles(root), { CANVYARD_RELEASE_PRIVACY_POLICY: '' }), [
    'Release privacy policy: invalid CI policy (details withheld)',
  ])
})

test('generic guard catches personal hostnames and paths while allowing public placeholders', (t) => {
  const { root, write } = fixture(t)
  const references = [
    ['https://', 'node', '.', 'tailnet', '.', 'ts', '.', 'net'].join(''),
    ['100', '90', '12', '34'].join('.'),
    ['', 'Users', 'fixture-person', 'project'].join('/'),
    ['', 'home', 'fixture-person', 'project'].join('/'),
  ]
  write('apps/web/src/app.ts', references.join('\n'))
  const issues = auditPrivacy(root, releaseFiles(root), {})
  assert.equal(issues.length, references.length)
  assert.ok(issues.every((issue) => references.every((reference) => !issue.includes(reference))))
  write('apps/web/src/app.ts', [
    'https://private-node.example.ts.net:8443', 'https://YOUR-VPS.YOUR-TAILNET.ts.net:8443',
    '/home/USER/project', '/Users/USERNAME/project', 'http://127.0.0.1:4317',
    'Hermes tools, charts, project discovery, CPU and RAM metrics',
  ].join('\n'))
  assert.deepEqual(auditPrivacy(root, releaseFiles(root), {}), [])
})

test('public checkout works without private data and never includes the local policy', (t) => {
  const { root, write } = fixture(t)
  assert.deepEqual(auditPrivacy(root, releaseFiles(root), {}), [])
  write('.private/release-privacy.json', policy())
  assert.ok(releaseFiles(root).every((file) => !file.startsWith('.private/')))
})

test('both release check and source export refuse a leaked identifier before creating an archive', (t) => {
  const { root, write } = fixture(t)
  for (const script of ['release-files.mjs', 'release-privacy.mjs', 'check-release.mjs', 'export-source.mjs']) {
    write(`scripts/${script}`)
    copyFileSync(join(repositoryRoot, 'scripts', script), join(root, 'scripts', script))
  }
  write('.private/release-privacy.json', policy())
  write('apps/web/src/app.ts', '// DeploymentOrchid\n')
  const output = join(root, 'source.tar.gz')
  for (const args of [['scripts/check-release.mjs'], ['scripts/export-source.mjs', '--out', output]]) {
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /private deployment reference/)
    assert.doesNotMatch(result.stderr + result.stdout, /DeploymentOrchid/)
    assert.equal(existsSync(output), false)
  }
})
