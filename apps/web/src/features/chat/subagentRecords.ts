type RecordIdentity = { id: string; typeName: string; meta?: unknown }

/** Registry snapshots also reconcile removals missed while this tab was offline. */
export function obsoleteSubagentRecordIds(local: readonly RecordIdentity[], current: readonly { id: string }[]): string[] {
  const live = new Set(current.map(record => record.id))
  return local.filter(record => !live.has(record.id) && (
    record.typeName === 'shape' && typeof (record.meta as Record<string, unknown> | undefined)?.['subagentTaskId'] === 'string' ||
    record.typeName === 'binding' && record.id.startsWith('binding:subagent-')
  )).map(record => record.id)
}
