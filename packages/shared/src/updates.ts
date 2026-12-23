/** Stable application releases deliberately exclude prereleases and build metadata. */
export function stableVersion(value: string): number[] | null {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null
  const parts = value.split('.').map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}

export function newerVersion(candidate: string, installed: string): boolean {
  const next = stableVersion(candidate), current = stableVersion(installed)
  if (!next || !current) return false
  for (let i = 0; i < 3; i++) {
    if (next[i] !== current[i]) return next[i]! > current[i]!
  }
  return false
}

export interface ReleaseManifest {
  schemaVersion: 1
  version: string
  tag: string
  commit: string
  asset: 'Canvyard-source.tar.gz'
  sha256: string
  nodeMajor: 24
  packageManager: string
  updaterProtocol: 1
  bridgeProtocol: 1
}
export interface AvailableRelease {
  version: string
  tag: string
  url: string
  publishedAt: string
  manifest: ReleaseManifest
  downloadUrl: string
}
export type UpdatePhase = 'queued' | 'downloading' | 'verifying' | 'installing' | 'building' | 'prepared'
  | 'backing-up' | 'switching' | 'restarting' | 'checking' | 'complete' | 'rolling-back' | 'rolled-back' | 'failed' | 'cancelled'
export interface UpdateJob {
  id: string
  requestId: string
  version: string
  phase: UpdatePhase
  updatedAt: number
  message: string | null
}
export const terminalUpdate = (phase: UpdatePhase): boolean => ['complete', 'rolled-back', 'failed', 'cancelled'].includes(phase)
export const activatingUpdate = (phase: UpdatePhase): boolean => ['backing-up', 'switching', 'restarting', 'checking', 'rolling-back'].includes(phase)
export interface UpdateStatus {
  installed: string
  commit: string | null
  enabled: boolean
  unavailableReason: string | null
  available: AvailableRelease | null
  checkedAt: number | null
  checkError: string | null
  checking: boolean
  maintenance: boolean
  busyReason: string | null
  job: UpdateJob | null
}
