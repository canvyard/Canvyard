import type { CanvasRecord } from '@canvyard/shared'
import { widgetCardSize } from '@canvyard/shared'
import type { Db } from '../connection'

/** Persisted document record types, retained for existing board compatibility. */
const DOCUMENT_TYPE_NAMES = new Set(['document', 'page', 'shape', 'binding', 'asset'])

interface RecordRow {
  record_id: string
  data_json: string
}

export interface CanvasChanges {
  schema: Record<string, unknown>
  put: CanvasRecord[]
  removed: string[]
}

export interface ApplyResult {
  put: number
  removed: number
  ignored: number
}

export class CanvasRepo {
  constructor(private readonly db: Db) {}

  getSnapshot(workspaceId: string): { schema: Record<string, unknown> | null; records: CanvasRecord[] } {
    const schemaRow = this.db
      .prepare<[string], { schema_json: string }>('SELECT schema_json FROM canvas_schema WHERE workspace_id = ?')
      .get(workspaceId)
    const records = this.db
      .prepare<[string], RecordRow>('SELECT record_id, data_json FROM canvas_records WHERE workspace_id = ?')
      .all(workspaceId)
      .map((row) => JSON.parse(row.data_json) as CanvasRecord)
    return {
      schema: schemaRow ? (JSON.parse(schemaRow.schema_json) as Record<string, unknown>) : null,
      records,
    }
  }

  getRecord(workspaceId: string, recordId: string): CanvasRecord | null {
    const row = this.db
      .prepare<[string, string], RecordRow>(
        'SELECT record_id, data_json FROM canvas_records WHERE workspace_id = ? AND record_id = ?',
      )
      .get(workspaceId, recordId)
    return row ? (JSON.parse(row.data_json) as CanvasRecord) : null
  }

  /** Applies a client diff atomically. Non-document records are ignored. */
  applyChanges(workspaceId: string, changes: CanvasChanges, now = Date.now()): ApplyResult {
    const upsertSchema = this.db.prepare(
      `INSERT INTO canvas_schema (workspace_id, schema_json) VALUES (?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET schema_json = excluded.schema_json`,
    )
    const upsert = this.db.prepare(
      `INSERT INTO canvas_records (workspace_id, record_id, type_name, shape_type, data_json, updated_at)
       VALUES (@workspaceId, @recordId, @typeName, @shapeType, @data, @now)
       ON CONFLICT(workspace_id, record_id) DO UPDATE SET
         type_name = excluded.type_name, shape_type = excluded.shape_type,
         data_json = excluded.data_json, updated_at = excluded.updated_at`,
    )
    const remove = this.db.prepare('DELETE FROM canvas_records WHERE workspace_id = ? AND record_id = ?')

    return this.db.transaction((): ApplyResult => {
      const result: ApplyResult = { put: 0, removed: 0, ignored: 0 }
      upsertSchema.run(workspaceId, JSON.stringify(changes.schema))
      for (const record of changes.put) {
        if (!DOCUMENT_TYPE_NAMES.has(record.typeName)) {
          result.ignored++
          continue
        }
        const shapeType = record.typeName === 'shape' && typeof record['type'] === 'string' ? record['type'] : null
        const props = (record['props'] ?? {}) as Record<string, unknown>
        const meta = (record['meta'] ?? {}) as Record<string, unknown>
        const normalized = shapeType === 'widget-box'
          ? { ...record, props: { ...props, ...widgetCardSize(props, meta['widgetBoxCollapsed'] === true) } }
          : record
        upsert.run({
          workspaceId,
          recordId: record.id,
          typeName: record.typeName,
          shapeType,
          data: JSON.stringify(normalized),
          now,
        })
        result.put++
      }
      for (const id of changes.removed) {
        result.removed += remove.run(workspaceId, id).changes
      }
      return result
    })()
  }

  /**
   * Removes a shape and every binding (e.g. arrow attachment) that points at
   * it. Must be called inside the caller's transaction when combined with
   * other writes. Returns the ids of all removed records.
   */
  removeShapeWithBindings(workspaceId: string, shapeId: string): string[] {
    const bindingIds = this.db
      .prepare<[string, string, string], { record_id: string }>(
        `SELECT record_id FROM canvas_records
         WHERE workspace_id = ? AND type_name = 'binding'
           AND (json_extract(data_json, '$.toId') = ? OR json_extract(data_json, '$.fromId') = ?)`,
      )
      .all(workspaceId, shapeId, shapeId)
      .map((r) => r.record_id)

    const remove = this.db.prepare('DELETE FROM canvas_records WHERE workspace_id = ? AND record_id = ?')
    const removed: string[] = []
    for (const id of [...bindingIds, shapeId]) {
      if (remove.run(workspaceId, id).changes > 0) removed.push(id)
    }
    return removed
  }
}
