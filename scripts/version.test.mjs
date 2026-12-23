import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { versionCommand, versionManifests } from './version.mjs'
import { releaseManifest } from './release-manifest.mjs'

test('version command keeps every package synchronized without creating tags or changing other manifest values', t => {
  const root = mkdtempSync(join(tmpdir(), 'canvyard-version-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const file of versionManifests) {mkdirSync(dirname(join(root, file)), {recursive: true}); writeFileSync(join(root, file), JSON.stringify({name: file, version: '0.1.0', license: 'MIT', packageManager: 'pnpm@11.25.0'}))}
  for (const value of ['1.2', 'v1.2.3', '1.2.3-rc.1', '01.2.3']) assert.throws(() => versionCommand(root, value))
  versionCommand(root, '0.10.0')
  for (const file of versionManifests) assert.deepEqual(JSON.parse(readFileSync(join(root, file))), {name: file, version: '0.10.0', license: 'MIT', packageManager: 'pnpm@11.25.0'})
  versionCommand(root, '0.10.0', true)
  assert.throws(() => versionCommand(root, '0.10.1', true), /match/)
  const archive = join(root, 'Canvyard-source.tar.gz')
  writeFileSync(archive, 'fixture archive')
  const manifest = releaseManifest(root, archive, 'v0.10.0', 'a'.repeat(40))
  assert.equal(manifest.sha256, createHash('sha256').update('fixture archive').digest('hex'))
  assert.equal(readFileSync(join(root, 'SHA256SUMS'), 'utf8'), `${manifest.sha256}  Canvyard-source.tar.gz\n`)
  assert.equal(JSON.parse(readFileSync(join(root, 'canvyard-release.json'))).tag, 'v0.10.0')
  assert.throws(() => releaseManifest(root, archive, 'v0.10.1', 'a'.repeat(40)), /match/)
  assert.throws(() => releaseManifest(root, archive, 'v0.10.0', 'invalid'), /Invalid/)
})
