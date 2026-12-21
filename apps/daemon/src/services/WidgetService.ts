import { createHash, randomUUID } from 'node:crypto'
import { nanoid } from 'nanoid'
import { DEFAULT_WIDGET_REFRESH_SECONDS, MAX_WIDGET_STATE_BYTES, WidgetStateValuesSchema, widgetSummary, type CanvasRecord, type DashboardWidgetsResponse, type Widget, type WidgetListResponse, type WidgetProposal, type WidgetPublication, type WidgetSummary, type WidgetStateSnapshot, type WidgetStateValues } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import { conflict, HttpError, notFound } from '../errors'
import type { WorkspaceService } from './WorkspaceService'
import { DEFAULT_DASHBOARD_ID, DashboardNameSchema, DashboardLayoutSchema, nextDashboardLayout, type NamedDashboard, type DashboardLayout, type DashboardPlacement } from '@canvyard/shared'
import { parseWidgetCover } from './widgetCover'

interface WidgetRow {
  id: string; workspace_id: string; source_box_id: string; request_id: string
  title: string; icon: string; html: string; status: Widget['status']; created_at: number; published_at: number | null
  fetcher_script: string | null; refresh_interval_seconds: number; refresh_enabled: number; refresh_running: number
  data_json: string | null; last_attempt_at: number | null; last_success_at: number | null; next_refresh_at: number | null; refresh_error: string | null
  pinned_at: number | null
  dashboard_layout_json: string | null; dashboard_layout_revision: number
  cover_version: string | null; cover_width: number | null; cover_height: number | null
  actions_json: string; actions_enabled: number
  revision: number; target_widget_id: string | null; base_revision: number | null; applied_at: number | null
}
const widgetFromRow = (row: WidgetRow): Widget => ({
  id: row.id, workspaceId: row.workspace_id, sourceBoxId: row.source_box_id,
  title: row.title, icon: row.icon, html: row.html, status: row.status,
  createdAt: row.created_at, publishedAt: row.published_at, boxId: `shape:widget-${row.id}`,
  pinnedAt: row.pinned_at,
  revision: row.revision, targetWidgetId: row.target_widget_id, baseRevision: row.base_revision, appliedAt: row.applied_at,
  cover: row.cover_version === null ? null : { version: row.cover_version, width: row.cover_width!, height: row.cover_height! },
  fetcherScript: row.fetcher_script,
  actions: JSON.parse(row.actions_json), actionsEnabled: Boolean(row.actions_enabled),
  data: row.data_json === null ? null : JSON.parse(row.data_json),
  refresh: row.fetcher_script === null ? null : {
    enabled: Boolean(row.refresh_enabled), running: Boolean(row.refresh_running), intervalSeconds: row.refresh_interval_seconds,
    lastAttemptAt: row.last_attempt_at, lastSuccessAt: row.last_success_at, nextRefreshAt: row.next_refresh_at, error: row.refresh_error,
  },
})
const propsOf = (record: CanvasRecord): Record<string, unknown> => record['props'] as Record<string, unknown> ?? {}
const number = (value: unknown, fallback = 0): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback

export class WidgetService {
  constructor(private readonly db: Db, private readonly canvas: CanvasRepo, private readonly bus: EventBus, private readonly workspaces: WorkspaceService) {}

  setCover(workspaceId: string, id: string, encoded: string | null): WidgetSummary {
    const widget = this.get(workspaceId, id)
    if (widget.status !== 'published') throw conflict('Only published widgets can have a cover image.')
    const cover = encoded === null ? null : parseWidgetCover(encoded)
    const version = cover ? createHash('sha256').update(cover.png).digest('hex') : null
    this.db.transaction(() => {
      if (cover) this.db.prepare('INSERT INTO widget_covers(widget_id,png) VALUES(?,?) ON CONFLICT(widget_id) DO UPDATE SET png=excluded.png').run(id, cover.png)
      else this.db.prepare('DELETE FROM widget_covers WHERE widget_id=?').run(id)
      this.db.prepare('UPDATE widgets SET cover_version=?,cover_width=?,cover_height=? WHERE workspace_id=? AND id=?').run(version, cover?.width ?? null, cover?.height ?? null, workspaceId, id)
    })()
    const updated = widgetSummary(this.get(workspaceId, id))
    this.bus.publish({ type: 'widget.updated', widget: updated })
    return updated
  }

  getCover(workspaceId: string, id: string, version?: string): { png: Buffer; version: string } {
    const row = this.db.prepare<[string, string], { png: Buffer; cover_version: string }>('SELECT c.png,w.cover_version FROM widgets w JOIN widget_covers c ON c.widget_id=w.id WHERE w.workspace_id=? AND w.id=? AND w.cover_version IS NOT NULL').get(workspaceId, id)
    if (!row || (version !== undefined && version !== row.cover_version)) throw notFound('Widget cover')
    return { png: row.png, version: row.cover_version }
  }

  getState(workspaceId: string, id: string): WidgetStateSnapshot {
    const row = this.db.prepare<[string, string], { ui_state_json: string; ui_state_revision: number }>('SELECT ui_state_json,ui_state_revision FROM widgets WHERE workspace_id=? AND id=?').get(workspaceId, id)
    if (!row) throw notFound('Widget')
    return { values: JSON.parse(row.ui_state_json), revision: row.ui_state_revision }
  }

  patchState(workspaceId: string, id: string, patch: WidgetStateValues): WidgetStateSnapshot {
    const updated = this.db.transaction(() => {
      const widget = this.get(workspaceId, id)
      if (widget.status !== 'published') throw conflict('Only published widgets can save state.')
      const current = this.getState(workspaceId, id)
      // Merge keys transactionally so independent controls in separate clients do not overwrite each other.
      const values = { ...current.values, ...patch }
      const result = WidgetStateValuesSchema.safeParse(values)
      const json = JSON.stringify(values)
      if (!result.success || Buffer.byteLength(json) > MAX_WIDGET_STATE_BYTES) throw new HttpError(413, 'Widget state exceeds its 64 KiB or 256 key limit.')
      if (json === JSON.stringify(current.values)) return current
      this.db.prepare('UPDATE widgets SET ui_state_json=?,ui_state_revision=ui_state_revision+1 WHERE workspace_id=? AND id=?').run(json, workspaceId, id)
      return this.getState(workspaceId, id)
    })()
    this.bus.publish({ type: 'widget.state.updated', workspaceId, widgetId: id, revision: updated.revision })
    return updated
  }

  get(workspaceId: string, id: string): Widget {
    const row = this.db.prepare<[string, string], WidgetRow>('SELECT * FROM widgets WHERE workspace_id=? AND id=?').get(workspaceId, id)
    if (!row) throw notFound('Widget')
    const widget = widgetFromRow(row)
    if (widget.status === 'pending' && widget.targetWidgetId) widget.previewState = this.getState(workspaceId, widget.targetWidgetId).values
    return widget
  }

  /** Metadata only: saved notes and application state never enter the agent prompt. */
  agentCatalog(workspaceId: string) {
    return this.list(workspaceId).widgets.filter(widget => widget.status === 'published' && this.canvas.getRecord(workspaceId, widget.boxId))
      .map(({ id, title, icon, revision }) => ({ id, title, icon, revision }))
  }

  /** A delayed canvas save may move a card, but cannot undo its approved title/icon. */
  canonicalRecord(workspaceId: string, record: CanvasRecord): CanvasRecord {
    if (record['type'] !== 'widget-box') return record
    const id = propsOf(record)['widgetId']
    if (typeof id !== 'string' || record.id !== `shape:widget-${id}`) return record
    const row = this.db.prepare<[string, string], { title: string; icon: string }>("SELECT title,icon FROM widgets WHERE workspace_id=? AND id=? AND status='published'").get(workspaceId, id)
    return row ? { ...record, props: { ...propsOf(record), title: row.title, icon: row.icon } } : record
  }

  private updateTarget(workspaceId: string, id: string, revision: number) {
    const target = this.get(workspaceId, id)
    const record = this.canvas.getRecord(workspaceId, target.boxId)
    if (target.status !== 'published' || target.targetWidgetId || record?.['type'] !== 'widget-box' || propsOf(record)['widgetId'] !== id) throw conflict('The widget to update is no longer published on this project canvas.')
    if (target.revision !== revision) throw conflict('This widget has a newer revision. Ask the agent to prepare an update from the latest version.')
    return { target, record }
  }

  dashboards(): { dashboards: NamedDashboard[] } {
    return { dashboards: this.db.prepare<[], NamedDashboard>("SELECT id,name,created_at AS createdAt FROM dashboards ORDER BY CASE WHEN id='default' THEN 0 ELSE 1 END,created_at,rowid").all() }
  }

  private requireDashboard(id: string) {
    const dashboard = this.db.prepare<[string], NamedDashboard>('SELECT id,name,created_at AS createdAt FROM dashboards WHERE id=?').get(id)
    if (!dashboard) throw notFound('Dashboard')
    return dashboard
  }

  createDashboard(name: string): NamedDashboard {
    const dashboard = { id: nanoid(16), name: DashboardNameSchema.parse(name), createdAt: Date.now() }
    this.db.prepare('INSERT INTO dashboards(id,name,created_at) VALUES(?,?,?)').run(dashboard.id, dashboard.name, dashboard.createdAt)
    this.bus.publish({ type: 'dashboard.changed' })
    return dashboard
  }

  renameDashboard(id: string, name: string): NamedDashboard {
    const dashboard = { ...this.requireDashboard(id), name: DashboardNameSchema.parse(name) }
    this.db.prepare('UPDATE dashboards SET name=? WHERE id=?').run(dashboard.name, id)
    this.bus.publish({ type: 'dashboard.changed' })
    return dashboard
  }

  deleteDashboard(id: string): void {
    if (id === DEFAULT_DASHBOARD_ID) throw conflict('The default dashboard cannot be deleted.')
    const affected = this.db.transaction(() => {
      this.requireDashboard(id)
      const widgets = this.db.prepare<[string], { id: string; workspace_id: string }>(`
        SELECT w.id,w.workspace_id FROM widgets w JOIN dashboard_widgets d ON d.widget_id=w.id
        WHERE d.dashboard_id=? AND d.pinned_at IS NOT NULL
      `).all(id)
      // Foreign-key cascades remove only this board's placements, never its widgets.
      this.db.prepare('DELETE FROM dashboards WHERE id=?').run(id)
      const update = this.db.prepare('UPDATE widgets SET pinned_at=(SELECT MIN(pinned_at) FROM dashboard_widgets WHERE widget_id=?) WHERE id=?')
      for (const widget of widgets) update.run(widget.id, widget.id)
      return widgets.map(widget => widgetSummary(this.get(widget.workspace_id, widget.id)))
    })()
    this.bus.publish({ type: 'dashboard.deleted', dashboardId: id })
    for (const widget of affected) this.bus.publish({ type: 'widget.updated', widget })
    this.bus.publish({ type: 'dashboard.changed' })
  }

  widgetDashboards(workspaceId: string, id: string): { dashboardIds: string[] } {
    this.get(workspaceId, id)
    return { dashboardIds: this.db.prepare<[string], { dashboard_id: string }>('SELECT dashboard_id FROM dashboard_widgets WHERE widget_id=? AND pinned_at IS NOT NULL ORDER BY dashboard_id').all(id).map(row => row.dashboard_id) }
  }

  dashboard(dashboardId = DEFAULT_DASHBOARD_ID): DashboardWidgetsResponse {
    this.requireDashboard(dashboardId)
    const rows = this.db.prepare<[string], WidgetRow & { workspace_name: string; workspace_slug: string; pin_layout_json: string; pin_layout_revision: number }>(`
      SELECT w.*,p.name AS workspace_name,p.slug AS workspace_slug,d.layout_json AS pin_layout_json,d.layout_revision AS pin_layout_revision FROM dashboard_widgets d
      JOIN widgets w ON w.id=d.widget_id JOIN workspaces p ON p.id=w.workspace_id
      WHERE d.dashboard_id=? AND w.status='published' AND d.pinned_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM canvas_records c WHERE c.workspace_id=w.workspace_id
          AND c.record_id='shape:widget-'||w.id AND c.shape_type='widget-box'
          AND json_extract(c.data_json,'$.props.widgetId')=w.id)
      ORDER BY d.pinned_at DESC,w.rowid DESC
    `).all(dashboardId)
    return { widgets: rows.map(row => ({
      ...widgetSummary(widgetFromRow(row)), dashboardId,
      workspace: { id: row.workspace_id, name: row.workspace_name, slug: row.workspace_slug },
      layout: DashboardLayoutSchema.parse(JSON.parse(row.pin_layout_json)),
      layoutRevision: row.pin_layout_revision,
    })) }
  }

  setPinned(workspaceId: string, id: string, pinned: boolean, now = Date.now(), dashboardId = DEFAULT_DASHBOARD_ID): WidgetSummary {
    const updated = this.db.transaction(() => {
      this.requireDashboard(dashboardId)
      const widget = this.get(workspaceId, id)
      if (widget.status !== 'published') throw conflict('Only published widgets can be pinned to a dashboard.')
      const card = this.canvas.getRecord(workspaceId, widget.boxId)
      if (pinned && (card?.['type'] !== 'widget-box' || propsOf(card)['widgetId'] !== id)) throw conflict('This widget was removed from its project canvas.')
      if (pinned) {
        const occupied = this.db.prepare<[string], { layout_json: string }>("SELECT d.layout_json FROM dashboard_widgets d JOIN widgets w ON w.id=d.widget_id WHERE d.dashboard_id=? AND d.pinned_at IS NOT NULL AND w.status='published'").all(dashboardId).map(row => JSON.parse(row.layout_json) as DashboardLayout)
        this.db.prepare(`INSERT INTO dashboard_widgets(dashboard_id,widget_id,pinned_at,layout_json) VALUES(?,?,?,?)
          ON CONFLICT(dashboard_id,widget_id) DO UPDATE SET pinned_at=COALESCE(dashboard_widgets.pinned_at,excluded.pinned_at)`)
          .run(dashboardId, id, now, JSON.stringify(nextDashboardLayout(occupied)))
      } else {
        // Retain the placement so repinning restores this dashboard's arrangement.
        this.db.prepare('UPDATE dashboard_widgets SET pinned_at=NULL WHERE dashboard_id=? AND widget_id=?').run(dashboardId, id)
      }
      // Legacy summaries expose whether the widget is pinned anywhere.
      this.db.prepare('UPDATE widgets SET pinned_at=(SELECT MIN(pinned_at) FROM dashboard_widgets WHERE widget_id=?) WHERE id=?').run(id, id)
      return widgetSummary(this.get(workspaceId, id))
    })()
    this.bus.publish({ type: 'widget.updated', widget: updated })
    this.bus.publish({ type: 'dashboard.changed' })
    return updated
  }

  setDashboardLayout(workspaceId: string, id: string, layout: DashboardLayout, dashboardId = DEFAULT_DASHBOARD_ID): DashboardPlacement {
    const result = this.db.transaction(() => {
      this.requireDashboard(dashboardId)
      const widget = this.get(workspaceId, id)
      const pin = this.db.prepare<[string, string], { pinned_at: number | null }>('SELECT pinned_at FROM dashboard_widgets WHERE dashboard_id=? AND widget_id=?').get(dashboardId, id)
      if (widget.status !== 'published' || pin?.pinned_at == null) throw conflict('Only widgets pinned to this dashboard have a layout.')
      const card = this.canvas.getRecord(workspaceId, widget.boxId)
      if (card?.['type'] !== 'widget-box' || propsOf(card)['widgetId'] !== id) throw conflict('This widget was removed from its project canvas.')
      const json = JSON.stringify(DashboardLayoutSchema.parse(layout))
      this.db.prepare('UPDATE dashboard_widgets SET layout_revision=layout_revision+CASE WHEN layout_json=? THEN 0 ELSE 1 END,layout_json=? WHERE dashboard_id=? AND widget_id=?').run(json, json, dashboardId, id)
      const row = this.db.prepare<[string, string], { layout_json: string; layout_revision: number }>('SELECT layout_json,layout_revision FROM dashboard_widgets WHERE dashboard_id=? AND widget_id=?').get(dashboardId, id)!
      return { layout: JSON.parse(row.layout_json) as DashboardLayout, revision: row.layout_revision }
    })()
    this.bus.publish({ type: 'dashboard.layout.updated', dashboardId, workspaceId, widgetId: id, ...result })
    return result
  }

  list(workspaceId: string): WidgetListResponse {
    const widgets = this.db.prepare<[string], WidgetRow>("SELECT * FROM widgets WHERE workspace_id=? AND status IN ('pending','published') ORDER BY created_at, rowid").all(workspaceId).map(widgetFromRow)
    return {
      widgets: widgets.filter(widget => widget.status === 'published' || this.canvas.getRecord(workspaceId, widget.sourceBoxId)?.['type'] === 'agent-box').map(widgetSummary),
      records: widgets.filter(widget => widget.status === 'published').flatMap(widget => {
        const record = this.canvas.getRecord(workspaceId, widget.boxId)
        return record ? [record] : []
      }),
    }
  }

  propose(workspaceId: string, sourceBoxId: string, requestId: string, proposal: WidgetProposal): Widget {
    if (this.canvas.getRecord(workspaceId, sourceBoxId)?.['type'] !== 'agent-box') throw notFound('Source agent card')
    const existing = this.db.prepare<[string, string, string], WidgetRow>('SELECT * FROM widgets WHERE workspace_id=? AND source_box_id=? AND request_id=?').get(workspaceId, sourceBoxId, requestId)
    if (existing) return this.get(workspaceId, existing.id)
    const target = proposal.targetWidgetId ? this.updateTarget(workspaceId, proposal.targetWidgetId, proposal.baseRevision!).target : null
    const fetcherScript = proposal.fetcherScript === undefined && target ? target.fetcherScript : proposal.fetcherScript ?? null
    const interval = proposal.refreshIntervalSeconds ?? target?.refresh?.intervalSeconds ?? DEFAULT_WIDGET_REFRESH_SECONDS
    if (!fetcherScript && proposal.refreshIntervalSeconds !== undefined) throw conflict('A refresh interval requires a fetcher script.')
    const id = nanoid(16)
    this.db.transaction(() => {
      this.db.prepare("UPDATE widgets SET status='superseded' WHERE workspace_id=? AND source_box_id=? AND status='pending'").run(workspaceId, sourceBoxId)
      this.db.prepare("INSERT INTO widgets(id,workspace_id,source_box_id,request_id,title,icon,html,status,created_at,fetcher_script,refresh_interval_seconds,data_json) VALUES(?,?,?,?,?,?,?,'pending',?,?,?,?)")
        .run(id, workspaceId, sourceBoxId, requestId, proposal.title, proposal.icon, proposal.html, Date.now(), fetcherScript, interval, JSON.stringify(proposal.sampleData === undefined ? target?.data ?? null : proposal.sampleData))
      this.db.prepare('UPDATE widgets SET actions_json=?,target_widget_id=?,base_revision=? WHERE id=?').run(JSON.stringify(proposal.actions ?? target?.actions ?? []), proposal.targetWidgetId ?? null, proposal.baseRevision ?? null, id)
    })()
    const widget = this.get(workspaceId, id)
    this.bus.publish({ type: 'widget.updated', widget: widgetSummary(widget) })
    return widget
  }

  approve(workspaceId: string, id: string, schema: Record<string, unknown>): WidgetPublication {
    const result = this.db.transaction(() => {
      const widget = this.get(workspaceId, id)
      if (widget.appliedAt !== null && widget.targetWidgetId) {
        const target = this.get(workspaceId, widget.targetWidgetId)
        const record = this.canvas.getRecord(workspaceId, target.boxId)
        if (!record) throw conflict('This widget was removed from the canvas.')
        return { widget: target, record }
      }
      if (widget.status === 'published') {
        const record = this.canvas.getRecord(workspaceId, widget.boxId)
        if (!record) throw conflict('This widget was removed from the canvas.')
        return { widget, record }
      }
      if (widget.status !== 'pending') throw conflict('This preview is no longer awaiting approval. Open the latest preview.')
      const source = this.canvas.getRecord(workspaceId, widget.sourceBoxId)
      if (source?.['type'] !== 'agent-box') throw conflict('The source agent card was removed. Ask an agent for a new preview.')
      if (widget.targetWidgetId) return this.applyUpdate(workspaceId, widget, schema)
      const records = this.canvas.getSnapshot(workspaceId).records
      // Resolve the source's origin through frames/groups; widgets live at page level.
      let x = number(source['x']), y = number(source['y']), parentId = source['parentId']
      const visited = new Set([source.id])
      while (typeof parentId === 'string' && parentId.startsWith('shape:') && !visited.has(parentId)) {
        visited.add(parentId)
        const parent = this.canvas.getRecord(workspaceId, parentId)
        if (!parent) throw conflict('The source agent is no longer on a page.')
        const rotation = number(parent['rotation'])
        const nextX = number(parent['x']) + x * Math.cos(rotation) - y * Math.sin(rotation)
        y = number(parent['y']) + x * Math.sin(rotation) + y * Math.cos(rotation)
        x = nextX
        parentId = parent['parentId']
      }
      if (typeof parentId !== 'string' || !parentId.startsWith('page:')) throw conflict('The source agent is no longer on a page.')
      x += number(propsOf(source)['w'], 320) + 40
      const occupied = records.filter(record => record.typeName === 'shape' && record['parentId'] === parentId)
      while (occupied.some(record => {
        const props = propsOf(record)
        return x < number(record['x']) + number(props['w'], 320) + 16 && x + 320 + 16 > number(record['x']) &&
          y < number(record['y']) + number(props['h'], 180) + 16 && y + 180 + 16 > number(record['y'])
      })) y += 220
      const record: CanvasRecord = {
        id: widget.boxId, typeName: 'shape', type: 'widget-box', parentId, x, y,
        // A valid fractional index: a1 integer part, base-62 fraction, non-zero suffix.
        index: `a1${randomUUID().replaceAll('-', '')}V`, rotation: 0, isLocked: false, opacity: 1, meta: {},
        props: { w: 320, h: 180, widgetId: id, title: widget.title, icon: widget.icon },
      }
      this.canvas.applyChanges(workspaceId, { schema, put: [record], removed: [] })
      const directory = widget.fetcherScript ? this.workspaces.dirFor(this.workspaces.require(workspaceId)) : null
      const actionDirectory = widget.actions.length ? this.workspaces.dirFor(this.workspaces.require(workspaceId)) : null
      this.db.prepare('UPDATE widgets SET actions_enabled=?,actions_project_dir=? WHERE id=?').run(actionDirectory ? 1 : 0, actionDirectory, id)
      this.db.prepare("UPDATE widgets SET status='published', published_at=?, approved_project_dir=?, refresh_enabled=?, next_refresh_at=? WHERE id=?")
        .run(Date.now(), directory, widget.fetcherScript ? 1 : 0, widget.fetcherScript ? Date.now() : null, id)
      return { widget: this.get(workspaceId, id), record }
    })()
    this.bus.publish({ type: 'widget.updated', widget: widgetSummary(result.widget), record: result.record })
    if (result.widget.id !== id) this.bus.publish({ type: 'widget.updated', widget: widgetSummary(this.get(workspaceId, id)) })
    return result
  }

  /** Called inside approve's transaction. No state, pin, geometry, cover, or receipts are copied/reset. */
  private applyUpdate(workspaceId: string, preview: Widget, schema: Record<string, unknown>): WidgetPublication {
    const { target, record } = this.updateTarget(workspaceId, preview.targetWidgetId!, preview.baseRevision!)
    const activeAction = this.db.prepare<[string], { active: number }>("SELECT 1 AS active FROM widget_action_runs WHERE widget_id=? AND status='running' LIMIT 1").get(target.id)
    if (target.refresh?.running || activeAction) throw conflict('Wait for this widget’s running fetch or action to finish, or pause it, then apply the update.')
    const binding = this.db.prepare<[string], { approved_project_dir: string | null; actions_project_dir: string | null }>('SELECT approved_project_dir,actions_project_dir FROM widgets WHERE id=?').get(target.id)!
    const directory = preview.fetcherScript || preview.actions.length ? this.workspaces.dirFor(this.workspaces.require(workspaceId)) : null
    const fetchChanged = preview.fetcherScript !== target.fetcherScript || preview.refresh?.intervalSeconds !== target.refresh?.intervalSeconds || (preview.fetcherScript !== null && directory !== binding.approved_project_dir)
    const actionsChanged = JSON.stringify(preview.actions) !== JSON.stringify(target.actions) || (preview.actions.length > 0 && directory !== binding.actions_project_dir)
    const now = Date.now()
    const updatedRecord = { ...record, props: { ...propsOf(record), title: preview.title, icon: preview.icon } }
    this.canvas.applyChanges(workspaceId, { schema, put: [updatedRecord], removed: [] })
    this.db.prepare('UPDATE widgets SET title=?,icon=?,html=?,fetcher_script=?,refresh_interval_seconds=?,actions_json=?,revision=revision+1 WHERE id=?')
      .run(preview.title, preview.icon, preview.html, preview.fetcherScript, preview.refresh?.intervalSeconds ?? DEFAULT_WIDGET_REFRESH_SECONDS, JSON.stringify(preview.actions), target.id)
    if (fetchChanged) {
      const enabled = preview.fetcherScript ? target.refresh?.enabled ?? true : false
      this.db.prepare('UPDATE widgets SET approved_project_dir=?,refresh_enabled=?,refresh_running=0,next_refresh_at=?,refresh_error=NULL WHERE id=?')
        .run(preview.fetcherScript ? directory : null, enabled ? 1 : 0, enabled ? now : null, target.id)
    }
    if (actionsChanged) {
      const enabled = preview.actions.length > 0 && (target.actions.length > 0 && directory === binding.actions_project_dir ? target.actionsEnabled : true)
      this.db.prepare('UPDATE widgets SET actions_project_dir=?,actions_enabled=? WHERE id=?').run(preview.actions.length ? directory : null, enabled ? 1 : 0, target.id)
    }
    this.db.prepare("UPDATE widgets SET status='superseded',applied_at=? WHERE id=?").run(now, preview.id)
    return { widget: this.get(workspaceId, target.id), record: updatedRecord }
  }

  dismiss(workspaceId: string, id: string): WidgetSummary {
    const widget = this.get(workspaceId, id)
    if (widget.status !== 'pending' && widget.status !== 'dismissed') throw conflict('Only pending previews can be discarded.')
    this.db.prepare("UPDATE widgets SET status='dismissed' WHERE id=?").run(id)
    const updated = widgetSummary(this.get(workspaceId, id))
    this.bus.publish({ type: 'widget.updated', widget: updated })
    return updated
  }
}
