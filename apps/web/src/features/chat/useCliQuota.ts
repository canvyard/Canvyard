import { useSyncExternalStore } from 'react'
import type { CliProvider } from '@canvyard/shared'
import { api } from '../../api/rest'
import { QuotaResource } from './quotaResource'

const resources = new Map<string, QuotaResource>()

export function cliQuotaResource(workspaceId: string, projectDir: string | null, provider: CliProvider) {
  const key = JSON.stringify([workspaceId, projectDir, provider])
  let resource = resources.get(key)
  if (!resource) {
    resource = new QuotaResource(refresh => api.getQuota(workspaceId, provider, refresh))
    resources.set(key, resource)
  }
  return resource
}

export function useCliQuota(workspaceId: string, projectDir: string | null, provider: CliProvider) {
  const resource = cliQuotaResource(workspaceId, projectDir, provider)
  const state = useSyncExternalStore(resource.subscribe, resource.getSnapshot)
  return { ...state, refresh: resource.refresh }
}
