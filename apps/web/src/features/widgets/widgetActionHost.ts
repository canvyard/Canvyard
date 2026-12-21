import { RunWidgetActionBodySchema, WidgetActionRequestIdSchema, type RunWidgetActionBody, type WidgetActionResult } from '@canvyard/shared'

export interface WidgetActionBackend {
  run: (body: RunWidgetActionBody) => Promise<WidgetActionResult>
  get: (requestId: string) => Promise<WidgetActionResult>
}
interface Target { postMessage: (message: unknown, targetOrigin: string) => void }

/** The caller supplies the actual iframe window and its fixed widget identity, never message-supplied IDs. */
export async function receiveWidgetAction(event: { source: unknown; data: unknown }, target: Target | null, backend?: WidgetActionBackend): Promise<void> {
  if (!target || event.source !== target || !event.data || typeof event.data !== 'object') return
  const message = event.data as Record<string, unknown>
  if (message['type'] !== 'agentcanvas:widget-action') return
  if (!WidgetActionRequestIdSchema.safeParse(message.callId).success) return
  try {
    if (!backend) throw new Error('Backend actions are disabled in previews. Approve the widget first.')
    let result: WidgetActionResult
    if (message.kind === 'run') {
      const body = RunWidgetActionBodySchema.safeParse({ name: message.name, input: message.input, requestId: message.requestId })
      if (!body.success || new TextEncoder().encode(JSON.stringify(body.data.input)).length > 65_536) throw new Error('Invalid widget action request.')
      result = await backend.run(body.data)
    } else if (message.kind === 'get') {
      const requestId = WidgetActionRequestIdSchema.safeParse(message.requestId)
      if (!requestId.success) throw new Error('Invalid action requestId.')
      result = await backend.get(requestId.data)
    } else throw new Error('Unknown widget action request.')
    target.postMessage({ type: 'agentcanvas:widget-action-result', callId: message.callId, result }, '*')
  } catch (error) {
    target.postMessage({ type: 'agentcanvas:widget-action-result', callId: message.callId, error: error instanceof Error ? error.message : 'Action response unavailable. Check its result before retrying.' }, '*')
  }
}
