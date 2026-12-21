import { useEffect, useState } from 'react'
import { type Editor, type TLRecord } from '../../canvas/engine/index.ts'
import type { CanvasRecord, SubagentTask } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { boxPreviewAtom, subagentsAtom } from '../../state/appState'
import { obsoleteSubagentRecordIds } from './subagentRecords'

export function SubagentFlow({ workspaceId, editor, flush }: { workspaceId: string; editor: Editor | null; flush: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!editor) return
    let active = true, generation = 0, timer: ReturnType<typeof setTimeout> | null = null
    subagentsAtom.set([])
    const records = (items: CanvasRecord[]) => {
      const missing = items.filter(item => !editor.store.has(item.id as TLRecord['id']))
      if (missing.length) editor.store.mergeRemoteChanges(() => editor.store.put(missing as unknown as TLRecord[]))
    }
    const receive = (task: SubagentTask) => {
      subagentsAtom.update(previous => [...previous.filter(item => item.id !== task.id), task])
      if (task.preview) boxPreviewAtom.update(previous => ({ ...previous, [task.childBoxId]: task.preview }))
    }
    const load = async () => {
      const current = ++generation
      try {
        await flush()
        const result = await api.subagents(workspaceId)
        if (!active || current !== generation) return
        const obsolete = obsoleteSubagentRecordIds(editor.store.allRecords(), result.records)
        if (obsolete.length) editor.store.mergeRemoteChanges(() => editor.store.remove(obsolete as TLRecord['id'][]))
        subagentsAtom.set(result.tasks)
        for (const task of result.tasks) if (task.preview) boxPreviewAtom.update(previous => ({ ...previous, [task.childBoxId]: task.preview }))
        records(result.records)
        daemonSocket.send({ type: 'sessions.sync', workspaceId })
        setError(null)
      } catch (error) { if (active && current === generation) setError(error instanceof Error ? error.message : 'Unable to load sub-agents.') }
    }
    const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; void load() }, 40) }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello' || (event.type === 'session.settled' && event.session.workspaceId === workspaceId)) schedule()
      if (event.type !== 'subagent.updated' || event.task.workspaceId !== workspaceId) return
      generation++
      receive(event.task)
      if (event.removedRecordIds?.length) editor.store.mergeRemoteChanges(() => editor.store.remove(event.removedRecordIds!.filter(id => editor.store.has(id as TLRecord['id'])) as TLRecord['id'][]))
      if (event.records) { records(event.records); daemonSocket.send({ type: 'sessions.sync', workspaceId }) }
      if (event.records || event.removedRecordIds?.length) schedule()
    })
    const offStore = editor.store.listen(entry => {
      if ([...Object.values(entry.changes.added), ...Object.values(entry.changes.removed)].some(record => record.typeName === 'shape' && record.type === 'agent-box')) schedule()
    }, { scope: 'document', source: 'user' })
    void load()
    return () => { active = false; off(); offStore(); if (timer) clearTimeout(timer); subagentsAtom.set([]) }
  }, [workspaceId, editor, flush, retry])
  return <>
    {error && <p role="alert" className="pointer-events-auto absolute top-3 left-3 z-[360] rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}<button type="button" className="ml-2 cursor-pointer underline" onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
  </>
}
