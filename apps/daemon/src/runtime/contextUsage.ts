import type { AgentContextUsage } from '@canvyard/shared'

const object = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function contextUsage(usedTokens: unknown, maxTokens: unknown): AgentContextUsage | null {
  return count(usedTokens) && count(maxTokens) && maxTokens > 0 ? { usedTokens, maxTokens } : null
}

/** Codex exec billing totals do not describe occupancy. Its native token_count does. */
export function codexContextUsage(event: unknown): AgentContextUsage | null {
  const record = object(event)
  const payload = record['type'] === 'event_msg' ? object(record['payload']) : record
  if (payload['type'] !== 'token_count') return null
  const info = object(payload['info'])
  return contextUsage(object(info['last_token_usage'])['total_tokens'], info['model_context_window'])
}

/** Claude's per-message input includes cache reads/writes; modelUsage totals are billing. */
export function claudeContextTokens(usage: unknown): number | null {
  const value = object(usage)
  if (!count(value['input_tokens'])) return null
  const parts = [value['input_tokens'], value['cache_read_input_tokens'] ?? 0, value['cache_creation_input_tokens'] ?? 0]
  return parts.every(count) ? (parts as number[]).reduce((sum, part) => sum + part, 0) : null
}
