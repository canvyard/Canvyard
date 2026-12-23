import { newerVersion, stableVersion, type AvailableRelease, type ReleaseManifest } from '@canvyard/shared'

export type Fetcher = typeof fetch
export const DEFAULT_REPOSITORY = 'canvyard/Canvyard'
export function repositoryName(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)) throw new Error('Invalid release repository.')
  return value
}
const hosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'])
export async function boundedFetch(url: string, limit: number, fetcher: Fetcher = fetch, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<{response: Response; data: Buffer}> {
  const signal = AbortSignal.timeout(timeoutMs)
  for (let redirects = 0; redirects < 6; redirects++) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || !hosts.has(parsed.hostname) || parsed.username || parsed.password || parsed.port) throw new Error('Release URL is outside GitHub.')
    const response = await fetcher(url, {headers: {'User-Agent': 'Canvyard-updater', ...headers}, redirect: 'manual', signal})
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      url = new URL(response.headers.get('location') ?? '', url).href
      continue
    }
    if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Release response exceeds its size limit.') }
    const parts: Uint8Array[] = []
    let bytes = 0
    const reader = response.body?.getReader()
    if (reader) {
      try {
        while (true) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.byteLength
          if (bytes > limit) throw new Error('Release response exceeds its size limit.')
          parts.push(part.value)
        }
      } finally { await reader.cancel() }
    }
    return {response, data: Buffer.concat(parts)}
  }
  throw new Error('Too many release redirects.')
}

export function validateManifest(value: unknown, version: string): ReleaseManifest {
  const item = value as ReleaseManifest
  if (!item || item.schemaVersion !== 1 || item.updaterProtocol !== 1 || item.bridgeProtocol !== 1
    || item.version !== version || item.tag !== `v${version}` || !stableVersion(version)
    || !/^[a-f0-9]{40}$/.test(item.commit) || !/^[a-f0-9]{64}$/.test(item.sha256)
    || item.asset !== 'Canvyard-source.tar.gz' || item.nodeMajor !== 24 || !/^pnpm@\d+\.\d+\.\d+$/.test(item.packageManager)) throw new Error('Release manifest or update protocol is unsupported.')
  return item
}

export interface ReleaseCache { available: AvailableRelease | null; checkedAt: number | null; etag: string | null; error: string | null; retryAfter: number }
export async function discoverRelease(repository: string, installed: string, packageManager: string, cache: ReleaseCache, fetcher: Fetcher = fetch, tag?: string): Promise<ReleaseCache> {
  repositoryName(repository)
  const suffix = tag ? `tags/${encodeURIComponent(tag)}` : 'latest'
  const {response, data} = await boundedFetch(`https://api.github.com/repos/${repository}/releases/${suffix}`, 2 * 1024 * 1024, fetcher,
    {'Accept': 'application/vnd.github+json', ...(cache.etag && !tag ? {'If-None-Match': cache.etag} : {})})
  const now = Date.now()
  if (response.status === 304 && cache.checkedAt !== null) return {...cache, checkedAt: now, error: null}
  if (response.status === 404) return {available: null, checkedAt: now, etag: null, error: null, retryAfter: 0}
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
    const delay = Number(response.headers.get('retry-after')) * 1000
    return {...cache, error: 'GitHub rate limit reached. Try again later.', retryAfter: Math.min(now + 6 * 3600_000, Math.max(now + 60_000, reset || now + delay || now + 60_000))}
  }
  if (!response.ok) throw new Error('GitHub release check failed.')
  const release = JSON.parse(data.toString('utf8')) as {tag_name: string; draft: boolean; prerelease: boolean; html_url: string; published_at: string; assets: {name: string; browser_download_url: string; state: string}[]}
  if (typeof release.tag_name !== 'string' || typeof release.draft !== 'boolean' || typeof release.prerelease !== 'boolean' || !Array.isArray(release.assets)) throw new Error('Invalid GitHub release response.')
  const version = release.tag_name.replace(/^v/, '')
  if (release.draft || release.prerelease || release.tag_name !== `v${version}` || !stableVersion(version) || !newerVersion(version, installed)) {
    return {available: null, checkedAt: now, etag: response.headers.get('etag'), error: null, retryAfter: 0}
  }
  if (tag && release.tag_name !== tag) throw new Error('The accepted release has changed.')
  const base = `https://github.com/${repository}/releases/download/${release.tag_name}/`
  const asset = (name: string) => {
    const matches = release.assets.filter(item => item.name === name && item.state === 'uploaded')
    if (matches.length !== 1 || matches[0]!.browser_download_url !== base + name) throw new Error('Release assets are missing or invalid.')
    return matches[0]!.browser_download_url
  }
  const manifestResponse = await boundedFetch(asset('canvyard-release.json'), 16_384, fetcher)
  if (!manifestResponse.response.ok) throw new Error('Cannot read release manifest.')
  const manifest = validateManifest(JSON.parse(manifestResponse.data.toString('utf8')), version)
  if (manifest.packageManager !== packageManager) throw new Error('This release requires a manual package-manager upgrade.')
  const checksums = await boundedFetch(asset('SHA256SUMS'), 4096, fetcher)
  if (!checksums.response.ok || checksums.data.toString('utf8') !== `${manifest.sha256}  ${manifest.asset}\n`) throw new Error('Release checksums do not match the manifest.')
  if (release.html_url !== `https://github.com/${repository}/releases/tag/${release.tag_name}` || !Number.isFinite(Date.parse(release.published_at))) throw new Error('Invalid release metadata.')
  return {available: {version, tag: release.tag_name, url: release.html_url, publishedAt: release.published_at, manifest, downloadUrl: asset(manifest.asset)}, checkedAt: now, etag: response.headers.get('etag'), error: null, retryAfter: 0}
}
