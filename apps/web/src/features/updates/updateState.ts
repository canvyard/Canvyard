import { terminalUpdate, activatingUpdate, type UpdateStatus } from '@canvyard/shared'

export const updateLabels = {
  queued: 'Preparing update', downloading: 'Downloading release', verifying: 'Verifying archive', installing: 'Installing dependencies', building: 'Building application',
  prepared: 'Ready to activate', 'backing-up': 'Backing up database', switching: 'Switching release', restarting: 'Restarting Canvyard', checking: 'Verifying startup',
  complete: 'Update complete', 'rolling-back': 'Restoring previous version', 'rolled-back': 'Previous version restored', failed: 'Update failed', cancelled: 'Update cancelled',
} as const
export function updatePollingDelay(status: UpdateStatus | null, open: boolean, failures: number): number {
  if (failures) return Math.min(15_000, 1000 * 2 ** Math.min(failures, 4))
  return open || status?.maintenance || status?.job && !terminalUpdate(status.job.phase) ? 2000 : 60_000
}
export function shouldReloadForUpdate(status: UpdateStatus, browserVersion: string, wasInMaintenance = false): boolean {
  return !status.maintenance && (wasInMaintenance && !!status.job && ['complete', 'rolled-back'].includes(status.job.phase)
    || status.job?.phase === 'complete' && status.job.version === status.installed && status.installed !== browserVersion)
}
export function canCancelUpdate(status: UpdateStatus): boolean {
  return !status.maintenance && status.job !== null && !terminalUpdate(status.job.phase) && !activatingUpdate(status.job.phase)
}
