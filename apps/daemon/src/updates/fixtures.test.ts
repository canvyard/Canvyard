import assert from 'node:assert/strict'
import { it } from 'node:test'
import { createHash } from 'node:crypto'
import { newerVersion, stableVersion } from '@canvyard/shared'
import { APPLICATION_PACKAGE } from '../config'
import { boundedFetch, discoverRelease, validateManifest } from './releases'
import { unpackRelease } from './archive'
import { availableFixture, emptyReleaseCache, githubFixture, archiveFixture } from './testSupport'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

it('compares stable versions numerically and rejects ambiguous or unsafe versions', () => {
  assert.equal(newerVersion('0.10.0', '0.9.9'), true)
  assert.equal(newerVersion('1.0.0', '0.99.99'), true)
  for (const candidate of ['0.1.0', '0.0.9', 'v0.2.0', '0.2.0-rc.1', '0.2.0+build', '01.2.0', '99999999999999999.0.0']) assert.equal(newerVersion(candidate, '0.1.0'), false, candidate)
  assert.equal(stableVersion('0.0.0')?.length, 3)
})
it('discovers only complete stable releases and validates checksums and runtime requirements', async () => {
  const result = await discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, emptyReleaseCache(), githubFixture())
  assert.equal(result.available?.version, '0.2.0')
  assert.equal(result.etag, '"fixture"')
  for (const change of [{draft: true}, {prerelease: true}, {tag_name: 'v0.2.0-rc.1'}, {tag_name: 'v0.1.0'}]) {
    assert.equal((await discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, emptyReleaseCache(), githubFixture(availableFixture(), change))).available, null)
  }
  await assert.rejects(discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, emptyReleaseCache(), githubFixture(availableFixture(), {assets: []})), /missing/)
  const incompatible = availableFixture(); incompatible.manifest.packageManager = 'pnpm@999.0.0'
  await assert.rejects(discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, emptyReleaseCache(), githubFixture(incompatible)), /manual/)
  assert.throws(() => validateManifest({...availableFixture().manifest, updaterProtocol: 2}, '0.2.0'), /unsupported/)
  assert.throws(() => validateManifest({...availableFixture().manifest, bridgeProtocol: 2}, '0.2.0'), /unsupported/)
  const fetcher = githubFixture()
  await assert.rejects(discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, emptyReleaseCache(), (url, init) => String(url).endsWith('SHA256SUMS') ? Promise.resolve(new Response('bad')) : fetcher(url)), /checksums/)
})
it('handles ETags, no releases, rate limits and transport failures without inventing releases', async () => {
  const cache = {...emptyReleaseCache(), available: availableFixture(), checkedAt: 1, etag: '"fixture"'}
  const notModified = await discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, cache, async (_url, init) => {
    assert.equal((init?.headers as Record<string, string>)['If-None-Match'], '"fixture"')
    return new Response(null, {status: 304})
  })
  assert.deepEqual(notModified.available, cache.available)
  assert.equal((await discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, cache, async () => new Response(null, {status: 404}))).available, null)
  for (const status of [403, 429]) {
    const rateLimited = await discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, cache, async () => new Response(null, {status, headers: {'retry-after': '300'}}))
    assert.ok(rateLimited.retryAfter >= Date.now() + 290_000)
    assert.equal(rateLimited.available?.version, '0.2.0')
  }
  await assert.rejects(discoverRelease('canvyard/Canvyard', '0.1.0', APPLICATION_PACKAGE.packageManager, cache, async () => {throw new Error('offline')}), /offline/)
})
it('bounds downloads and refuses redirects away from GitHub', async () => {
  await assert.rejects(boundedFetch('https://github.com/example', 4, async () => new Response('12345')), /size limit/)
  let calls = 0
  await assert.rejects(boundedFetch('https://github.com/example', 10, async () => {calls++; return new Response(null, {status: 302, headers: {location: 'http://127.0.0.1/internal'}})}), /outside GitHub/)
  assert.equal(calls, 1)
})

it('extracts verified USTAR releases and rejects corrupt, linked, private and traversal entries before writing', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-archive-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const release = availableFixture()
  const compressed = archiveFixture()
  const manifest = {...release.manifest, sha256: createHash('sha256').update(compressed).digest('hex')}
  unpackRelease(compressed, path.join(root, 'valid'), manifest)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'valid/apps/daemon/package.json'), 'utf8')).version, '0.2.0')
  assert.throws(() => unpackRelease(Buffer.from('corrupt'), path.join(root, 'corrupt'), manifest), /checksum/)
  for (const entry of [{name: 'Canvyard/../../outside'}, {name: '/outside'}, {name: 'Canvyard/.private/personal'}, {name: 'Canvyard/link', type: '2'}, {name: 'Canvyard/hardlink', type: '1'}, {name: 'Canvyard/package.json'}]) {
    const tar = archiveFixture([entry]), destination = path.join(root, 'unsafe')
    assert.throws(() => unpackRelease(tar, destination, {...manifest, sha256: createHash('sha256').update(tar).digest('hex')}))
    assert.equal(fs.existsSync(destination), false)
  }
})
