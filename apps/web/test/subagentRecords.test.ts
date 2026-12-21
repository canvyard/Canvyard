import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { obsoleteSubagentRecordIds } from '../src/features/chat/subagentRecords.ts'

describe('subagent snapshot reconciliation', () => {
  it('removes archived cards and owned connections missed during a disconnect while preserving live and unrelated records', () => {
    const records = [
      { id: 'shape:live', typeName: 'shape', meta: { subagentTaskId: 'live' } },
      { id: 'shape:finished', typeName: 'shape', meta: { subagentTaskId: 'finished' } },
      { id: 'shape:finished-link', typeName: 'shape', meta: { subagentTaskId: 'finished' } },
      { id: 'binding:subagent-finished-start', typeName: 'binding' },
      { id: 'binding:subagent-finished-end', typeName: 'binding' },
      { id: 'shape:parent', typeName: 'shape', meta: {} },
      { id: 'shape:user-arrow', typeName: 'shape' },
      { id: 'binding:user-binding', typeName: 'binding' },
      { id: 'page:main', typeName: 'page' },
    ]
    assert.deepEqual(obsoleteSubagentRecordIds(records, [{ id: 'shape:live' }]), ['shape:finished', 'shape:finished-link', 'binding:subagent-finished-start', 'binding:subagent-finished-end'])
    assert.deepEqual(obsoleteSubagentRecordIds(records, records), [])
  })
})
