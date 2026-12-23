import { gzipSync } from 'node:zlib'
import type { AvailableRelease } from '@canvyard/shared'
import { APPLICATION_PACKAGE } from '../config'
import type { ReleaseCache } from './releases'

export const availableFixture = (version = '0.2.0'): AvailableRelease => ({
  version, tag: `v${version}`, url: `https://github.com/canvyard/Canvyard/releases/tag/v${version}`, publishedAt: '2026-01-01T00:00:00Z',
  downloadUrl: `https://github.com/canvyard/Canvyard/releases/download/v${version}/Canvyard-source.tar.gz`,
  manifest: {schemaVersion: 1, version, tag: `v${version}`, commit: 'a'.repeat(40), asset: 'Canvyard-source.tar.gz', sha256: 'b'.repeat(64),
    nodeMajor: 24, packageManager: APPLICATION_PACKAGE.packageManager, updaterProtocol: 1, bridgeProtocol: 1},
})
export const emptyReleaseCache = (): ReleaseCache => ({available: null, checkedAt: null, etag: null, error: null, retryAfter: 0})
export function githubFixture(release = availableFixture(), customize: Record<string, unknown> = {}) {
  const assets = ['Canvyard-source.tar.gz', 'canvyard-release.json', 'SHA256SUMS'].map(name => ({name, state: 'uploaded', browser_download_url: `https://github.com/canvyard/Canvyard/releases/download/${release.tag}/${name}`}))
  const body = {tag_name: release.tag, draft: false, prerelease: false, html_url: release.url, published_at: release.publishedAt, assets, ...customize}
  return async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    if (url.endsWith('canvyard-release.json')) return Response.json(release.manifest)
    if (url.endsWith('SHA256SUMS')) return new Response(`${release.manifest.sha256}  Canvyard-source.tar.gz\n`)
    return Response.json(body, {headers: {etag: '"fixture"'}})
  }
}

export function archiveFixture(extra: {name: string; type?: string; content?: string}[] = []): Buffer {
  const files = ['package.json', 'apps/daemon/package.json', 'apps/web/package.json', 'packages/shared/package.json'].map(name => ({name: `Canvyard/${name}`, content: JSON.stringify({version: '0.2.0', packageManager: APPLICATION_PACKAGE.packageManager}), type: '0'}))
  const blocks: Buffer[] = []
  for (const entry of [...files, ...extra]) {
    const data = Buffer.from(entry.content ?? 'fixture'), header = Buffer.alloc(512)
    header.write(entry.name, 0, 100)
    header.write('0000644\0', 100); header.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    header.fill(32, 148, 156); header.write(entry.type ?? '0', 156); header.write('ustar\0' + '00', 257)
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
