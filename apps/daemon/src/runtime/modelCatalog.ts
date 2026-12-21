import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentModelCatalog, AgentModelInfo, CliProvider } from '@canvyard/shared'
import { HttpError } from '../errors'
import { findLocalCli } from './localAgents'
import { queryCli } from './cliQuery'
import { resolveHermesProfile } from './hermesProfiles'
import { discoverHermesModels } from './acpModels'

const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : []

export function parseCodexModels(input: unknown, cached = false): AgentModelInfo[] {
  return arr(input).filter(value => { const m = obj(value); return cached ? m['visibility'] === 'list' : !m['hidden'] }).map(value => {
    const m = obj(value)
    return {
      id: str(m[cached ? 'slug' : 'model']), name: str(m[cached ? 'display_name' : 'displayName']), description: str(m['description']),
      defaultReasoningEffort: str(m[cached ? 'default_reasoning_level' : 'defaultReasoningEffort']),
      reasoningEfforts: arr(m[cached ? 'supported_reasoning_levels' : 'supportedReasoningEfforts']).map(value => {
        const effort = obj(value)
        return { id: str(effort[cached ? 'effort' : 'reasoningEffort']), description: str(effort['description']) }
      }).filter(effort => effort.id),
    }
  }).filter(model => model.id && model.name)
}

export function parseClaudeModels(input: unknown): AgentModelInfo[] {
  return arr(input).map(value => {
    const model = obj(value)
    return { id: str(model['value']), name: str(model['displayName']), description: str(model['description']),
      reasoningEfforts: model['supportsEffort'] ? arr(model['supportedEffortLevels']).filter((id): id is string => typeof id === 'string').map(id => ({ id, description: '' })) : [],
    }
  }).filter(model => model.id && model.name)
}

/** Antigravity advertises effort-specific model IDs; keep the exact ID behind each level. */
export function parseAgyModels(output: string): AgentModelInfo[] {
  const grouped = new Map<string, AgentModelInfo>()
  for (const line of output.split('\n')) {
    const [id, name] = line.trim().split('\t')
    if (!id || !name) continue
    const effort = /-(none|low|medium|high|xhigh|max)$/.exec(id)?.[1]
    const label = effort && new RegExp(`\\s*\\(${effort}\\)$`, 'i').test(name) ? name.replace(/\s*\([^)]*\)$/, '') : name
    const key = label === name ? id : id.slice(0, -effort!.length - 1)
    let model = grouped.get(key)
    if (!model) {
      model = { id, name: label, description: '', reasoningEfforts: [], ...(label !== name && effort ? { defaultReasoningEffort: effort } : {}) }
      grouped.set(key, model)
    }
    if (label !== name && effort) model.reasoningEfforts.push({ id: effort, description: '', modelId: id })
  }
  return [...grouped.values()]
}

/** Short-lived, prompt-free discovery subprocess. Never exposes accounts, credentials, or tools to the client. */
async function discover(provider: CliProvider, executable: string, cwd: string, profile?: ReturnType<typeof resolveHermesProfile>): Promise<AgentModelInfo[]> {
  if (provider === 'hermes') return discoverHermesModels(executable, cwd, undefined, profile)
  const models: AgentModelInfo[] = []
  let requestId = 2
  const result = await queryCli<AgentModelInfo[]>({
    executable, cwd,
    args: provider === 'codex' ? ['app-server', '--stdio'] : provider === 'claude'
      ? ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['models'],
    ...(provider === 'agy' ? { onText: parseAgyModels } : {
      initialMessages: [provider === 'codex'
        ? { id: 1, method: 'initialize', params: { clientInfo: { name: 'canvyard', version: '0.1.0' }, capabilities: null } }
        : { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }],
      onEvent: (event, send) => {
        if (provider === 'codex') {
          if (event['error']) throw new Error('Codex could not list models. Check its configuration and sign-in.')
          const list = (cursor?: unknown) => send({ id: requestId, method: 'model/list', params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) } })
          if (event['id'] === 1) { send({ method: 'initialized' }); list() }
          else if (event['id'] === requestId) {
            const result = obj(event['result'])
            models.push(...parseCodexModels(result['data']))
            if (result['nextCursor'] && models.length < 1000) { requestId++; list(result['nextCursor']) }
            else return models
          }
        } else if (event['type'] === 'control_response') return parseClaudeModels(obj(obj(event['response'])['response'])['models'])
        return undefined
      },
    }),
  })
  if (!result.length) throw new Error('The CLI returned no model options.')
  return result
}

export class ModelCatalog {
  private readonly cache = new Map<string, { expiresAt: number; promise: Promise<AgentModelCatalog> }>()
  async list(provider: CliProvider, cwd: string, refresh = false, profile = ''): Promise<AgentModelCatalog> {
    const scope = provider === 'hermes' ? resolveHermesProfile(profile) : undefined
    const key = `${provider}:${cwd}:${scope?.key ?? ''}`
    const previous = this.cache.get(key)
    if (!refresh && previous && previous.expiresAt > Date.now()) return previous.promise
    const executable = findLocalCli(provider)
    if (!executable) throw new HttpError(400, 'This CLI is not installed or is not on the daemon PATH.')
    const promise = discover(provider, executable, cwd, scope).then(models => ({ provider, models })).catch((error: unknown) => {
      this.cache.delete(key)
      if (provider === 'codex') {
        try {
          const file = path.join(process.env['CODEX_HOME'] ?? path.join(os.homedir(), '.codex'), 'models_cache.json')
          const models = parseCodexModels(obj(JSON.parse(fs.readFileSync(file, 'utf8')))['models'], true)
          if (models.length) return { provider, models, warning: 'Using the local Codex model cache. Refresh to retry live discovery.' }
        } catch { /* Report the discovery failure below. */ }
      }
      throw new HttpError(503, error instanceof Error ? error.message : 'Model discovery failed.')
    })
    this.cache.set(key, { expiresAt: Date.now() + 5 * 60_000, promise })
    return promise
  }
}
