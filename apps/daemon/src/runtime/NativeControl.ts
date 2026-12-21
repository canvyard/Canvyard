import type { NativeSubagentProvider } from '@canvyard/shared'

export interface NativeTarget {
  provider: NativeSubagentProvider
  scope: string
  id: string
  agentId: string | null
  taskId: string | null
}
export type { NativeControls as NativeCapabilities } from '@canvyard/shared'
import type { NativeControls as NativeCapabilities } from '@canvyard/shared'
export interface NativeController {
  nativeCapabilities(target: NativeTarget): NativeCapabilities
  sendNative(target: NativeTarget, text: string, requestId: string): Promise<'sent' | 'queued'>
  stopNative(target: NativeTarget): Promise<void>
}
