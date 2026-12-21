import { HermesProfileSchema, AgentModelSettingsSchema, CLI_PROVIDERS, executionKey, type AgentExecutionSettings, type CliProvider } from '@canvyard/shared'
import { parseWith } from '../validation'

export function boxExecutionConfig(record: unknown, overrideProvider?: CliProvider, hermesModel = '', hermesProfile = '') {
  const props = (record as { props?: Record<string, unknown> } | null)?.props ?? {}
  const read = (prefix: '' | 'fallback'): AgentExecutionSettings => {
    const raw = props[prefix ? 'fallbackProvider' : 'provider']
    const hermesProfile = parseWith(HermesProfileSchema, props[prefix ? 'fallbackHermesProfile' : 'hermesProfile'] ?? '')
    return { ...(raw === 'hermes' && hermesProfile ? {hermesProfile} : {}), provider: CLI_PROVIDERS.includes(raw as CliProvider) ? raw as CliProvider : '', ...parseWith(AgentModelSettingsSchema, {
      model: props[prefix ? 'fallbackModel' : 'model'], reasoningEffort: props[prefix ? 'fallbackReasoningEffort' : 'reasoningEffort'],
    }) }
  }
  const primary = read('')
  if (overrideProvider) primary.provider = overrideProvider
  const saved = read('fallback')
  for (const settings of [primary, saved]) if (settings.provider === 'hermes') {
    if (!settings.model) settings.model = hermesModel
    if (!settings.hermesProfile) settings.hermesProfile = hermesProfile
  }
  const fallback = saved.provider && (saved.provider !== primary.provider || saved.model !== primary.model || (saved.provider === 'hermes' && saved.hermesProfile !== primary.hermesProfile)) ? saved : null
  return { primary, fallback, key: JSON.stringify([executionKey(primary), executionKey(saved)]) }
}
