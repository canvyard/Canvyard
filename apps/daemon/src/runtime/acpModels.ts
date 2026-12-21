import type { AgentModelInfo } from '@canvyard/shared'
import { hermesAcpLaunch } from './hermesProfiles'
import { JsonLineProcess, object, string, type SpawnJsonCli } from './JsonLineProcess'

/** ACP model discovery creates no prompt, so it incurs no inference and no conversation history. */
export async function discoverHermesModels(executable: string, cwd: string, spawn?: SpawnJsonCli, scope?: {id:string;home:string}): Promise<AgentModelInfo[]> {
  const launch = scope ? hermesAcpLaunch(scope) : {args:['acp'],env:undefined}
  const channel = new JsonLineProcess(executable, launch.args, cwd, 'hermes', event => {
    // Probes never authorize host operations, even if a server unexpectedly requests one.
    if (event.method && event.id !== undefined) channel.write({jsonrpc:'2.0', id:event.id, error:{code:-32601, message:'Model discovery cannot perform host operations.'}})
  }, () => {}, spawn, launch.env)
  try {
    const init = await channel.request('initialize', {protocolVersion:1, clientCapabilities:{}, clientInfo:{name:'Canvyard',version:'0.1.0'}}, 30_000)
    if (init.protocolVersion !== 1) throw new Error('Hermes did not negotiate ACP v1.')
    const session = await channel.request('session/new', {cwd, mcpServers:[]}, 60_000)
    const legacy = object(session.models)
    const entries = Array.isArray(legacy.availableModels) ? legacy.availableModels : []
    const config = Array.isArray(session.configOptions) ? session.configOptions.map(object) : []
    const model = config.find(option => option.category === 'model' || option.id === 'model')
    const options = Array.isArray(model?.options) ? model.options.flatMap(value => Array.isArray(object(value).options) ? object(value).options as unknown[] : [value]) : []
    const models = new Map<string, AgentModelInfo>()
    for (const value of [...entries, ...options]) {
      const entry = object(value), id = string(entry.modelId) || string(entry.value)
      if (!id || id.length > 200) continue
      models.set(id, {id, name:string(entry.name) || id, description:string(entry.description), reasoningEfforts:[]})
    }
    return [...models.values()]
  } finally { await channel.stop() }
}
