import { z } from 'zod'
import type { CanvasRecord } from './domain.ts'
import { widgetStateBridge } from './widgetStateBridge.ts'
import { widgetActionBridge } from './widgetActionBridge.ts'
import { widgetRefreshBridge } from './widgetRefreshBridge.ts'
import { DashboardIdSchema, DEFAULT_DASHBOARD_ID, type DashboardLayout } from './dashboard.ts'

export const WidgetDataSchema = z.json()
export type WidgetData = z.infer<typeof WidgetDataSchema>
export const MAX_WIDGET_STATE_BYTES = 65_536
export const WidgetStateValuesSchema = z.record(z.string().min(1).max(512), WidgetDataSchema).refine(values => Object.keys(values).length <= 256, 'Widget state supports at most 256 keys.').refine(values => JSON.stringify(values).length <= MAX_WIDGET_STATE_BYTES, 'Widget state is too large.')
export type WidgetStateValues = z.infer<typeof WidgetStateValuesSchema>
export interface WidgetStateSnapshot { values: WidgetStateValues; revision: number }
export const PatchWidgetStateBodySchema = z.object({ patch: WidgetStateValuesSchema })
export const DEFAULT_WIDGET_REFRESH_SECONDS = 300
export const MAX_WIDGET_COVER_BYTES = 2 * 1024 * 1024
export const MAX_WIDGET_COVER_DIMENSION = 1200
export const MAX_WIDGET_COVER_SOURCE_BYTES = 5 * 1024 * 1024
export const PutWidgetCoverBodySchema = z.object({ pngBase64: z.string().min(1).max(4 * Math.ceil(MAX_WIDGET_COVER_BYTES / 3)) })
export interface WidgetCover { version: string; width: number; height: number }

export const WidgetBackendActionSchema = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(1000),
  script: z.string().trim().min(1).max(100_000),
})
export type WidgetBackendAction = z.infer<typeof WidgetBackendActionSchema>
export const WidgetBackendActionsSchema = z.array(WidgetBackendActionSchema).max(16)
  .refine(actions => new Set(actions.map(action => action.name)).size === actions.length, 'Action names must be unique.')
  .refine(actions => actions.reduce((size, action) => size + action.script.length, 0) <= 500_000, 'Action scripts are too large.')
export const WidgetActionRequestIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
export const RunWidgetActionBodySchema = z.strictObject({
  requestId: WidgetActionRequestIdSchema,
  name: WidgetBackendActionSchema.shape.name,
  input: WidgetDataSchema,
  revision: z.number().int().min(1).optional(),
})
export type RunWidgetActionBody = z.infer<typeof RunWidgetActionBodySchema>
export interface WidgetActionResult {
  requestId: string
  name: string
  status: 'running' | 'succeeded' | 'failed' | 'unknown'
  data: WidgetData
  error: string | null
}

export const WidgetProposalSchema = z.object({
  title: z.string().trim().min(1).max(120),
  icon: z.string().trim().min(1).max(32).default('✨'),
  html: z.string().trim().min(1).max(500_000),
  fetcherScript: z.string().trim().min(1).max(100_000).nullable().optional(),
  refreshIntervalSeconds: z.number().int().min(30).max(86_400).optional(),
  sampleData: WidgetDataSchema.optional(),
  actions: WidgetBackendActionsSchema.optional(),
  targetWidgetId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  baseRevision: z.number().int().min(1).optional(),
}).refine(value => (value.targetWidgetId === undefined) === (value.baseRevision === undefined), { message: 'An update requires both targetWidgetId and baseRevision.' })
  .refine(value => value.refreshIntervalSeconds === undefined || (value.fetcherScript !== null && (value.fetcherScript !== undefined || value.targetWidgetId !== undefined)), { message: 'A refresh interval requires a fetcher script.' })
export type WidgetProposal = z.infer<typeof WidgetProposalSchema>
export const WidgetActionSchema = WidgetProposalSchema.safeExtend({
  requestId: z.string().min(1),
})

export interface WidgetSummary {
  id: string
  workspaceId: string
  sourceBoxId: string
  title: string
  icon: string
  status: 'pending' | 'published' | 'dismissed' | 'superseded'
  createdAt: number
  publishedAt: number | null
  boxId: string
  pinnedAt: number | null
  refresh: WidgetRefreshInfo | null
  cover: WidgetCover | null
  actionsEnabled: boolean
  revision: number
  targetWidgetId: string | null
  baseRevision: number | null
  appliedAt: number | null
}
export interface WidgetRefreshInfo {
  enabled: boolean
  running: boolean
  intervalSeconds: number
  lastAttemptAt: number | null
  lastSuccessAt: number | null
  nextRefreshAt: number | null
  error: string | null
}
export interface Widget extends WidgetSummary { html: string; fetcherScript: string | null; data: WidgetData; actions: WidgetBackendAction[]; previewState?: WidgetStateValues }
export interface WidgetPublication { widget: Widget; record: CanvasRecord }
export interface WidgetListResponse { widgets: WidgetSummary[]; records: CanvasRecord[] }
export interface DashboardWidget extends WidgetSummary {
  dashboardId: string
  workspace: { id: string; name: string; slug: string }
  layout: DashboardLayout
  layoutRevision: number
}
export interface DashboardWidgetsResponse { widgets: DashboardWidget[] }

export const ApproveWidgetBodySchema = z.object({ schema: z.record(z.string(), z.unknown()) })
export const UpdateWidgetRefreshBodySchema = z.object({ enabled: z.boolean() })
export const PinWidgetBodySchema = z.object({ pinned: z.boolean(), dashboardId: DashboardIdSchema.default(DEFAULT_DASHBOARD_ID) })

export const widgetSummary = ({ html: _html, fetcherScript: _script, data: _data, actions: _actions, previewState: _previewState, ...rest }: Widget): WidgetSummary => rest

/** A summary cannot attach a new code revision to HTML fetched for an older revision. */
export function mergeWidgetArtifactSummary(widget: Widget, summary: WidgetSummary): Widget {
  return widget.id === summary.id && widget.workspaceId === summary.workspaceId && widget.revision === summary.revision
    ? { ...widget, ...summary } : widget
}

export const widgetCoverUrl = (workspaceId: string, id: string, version: string): string => `/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/cover?v=${encodeURIComponent(version)}`

/** Escape data as a script literal, including hostile strings from remote APIs. */
function dataLiteral(data: WidgetData): string {
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** The policy precedes generated HTML so a widget cannot loosen it with another meta tag. */
export function widgetDocument(html: string, data: WidgetData = null, state: WidgetStateValues = {}, managedRefresh = false, fillWidth = false): string {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'"
  const bridge = `<script>window.__widgetStateValues=${dataLiteral(state)};${widgetStateBridge}\n${widgetActionBridge}\n${managedRefresh ? widgetRefreshBridge : ''}\nwindow.widgetData=${dataLiteral(data)};addEventListener('message',function(event){if(event.source!==parent||!event.data||event.data.type!=='agentcanvas:widget-data')return;window.widgetData=event.data.data;dispatchEvent(new CustomEvent('widgetdata',{detail:window.widgetData}));});</script>`
  // Stretch the document and its outer layout containers, leaving controls,
  // chart internals, height, and overflow rules under the widget's control.
  const galleryStyle = fillWidth ? '<style data-canvyard-gallery-width>:is(html,body,main,[role="main"],#root,#app,body>div,body>section,body>article,body :is(div,section,article):has(main,[role="main"],#root,#app)){box-sizing:border-box!important;width:100%!important;min-width:0!important;max-width:none!important;inline-size:100%!important;min-inline-size:0!important;max-inline-size:none!important}</style>' : ''
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;min-height:100%;font-family:system-ui,sans-serif}*{box-sizing:border-box}${managedRefresh ? '[data-agentcanvas-refresh-control]{display:none!important}' : ''}</style>${galleryStyle}${bridge}${html}`
}
