import { useEffect, useState } from 'react'
import type { CanvasRecord } from '@canvyard/shared'
import { api } from '../api/rest'
import { saveStatusAtom } from '../state/appState'
import { Editor, type TLRecord } from './engine/index.ts'

const SESSION_KEY_PREFIX = 'agentcanvas:session:v1:'
const SAVE_DEBOUNCE_MS = 300
const SESSION_DEBOUNCE_MS = 500
const AGENT_SETTINGS = [
  'requirements', 'provider', 'model', 'reasoningEffort',
  'hermesProfile', 'fallbackHermesProfile', 'fallbackProvider', 'fallbackModel', 'fallbackReasoningEffort',
] as const

type CanvasSyncResult =
  | { status: 'loading'; editor: null; error: null; flush: () => Promise<void> }
  | { status: 'ready'; editor: Editor; error: null; flush: () => Promise<void> }
  | { status: 'error'; editor: null; error: Error; flush: () => Promise<void> }

const loading = {
  status: 'loading',
  editor: null,
  error: null,
  flush: async () => {},
} satisfies CanvasSyncResult

export function useCanvasSync(workspaceId: string): CanvasSyncResult {
  const [state, setState] = useState<{ workspaceId: string; result: CanvasSyncResult }>({
    workspaceId,
    result: loading,
  })

  useEffect(() => {
    let cancelled = false
    let dispose: (() => void) | undefined
    const sessionKey = `${SESSION_KEY_PREFIX}${workspaceId}`
    setState({ workspaceId, result: loading })
    saveStatusAtom.set('saved')

    async function init() {
      try {
        const snapshot = await api.getCanvasSnapshot(workspaceId)
        if (cancelled) return

        const editor = new Editor({ records: snapshot.records as TLRecord[], schema: snapshot.schema })
        try {
          const session = window.localStorage.getItem(sessionKey)
          if (session) editor.loadSession(JSON.parse(session))
        } catch {
          // A malformed local session must not prevent the workspace loading.
        }

        const originalRecords = new Map(snapshot.records.map(record => [record.id, record]))
        const initialWrites = editor.store.allRecords().flatMap(record => {
          const original = originalRecords.get(record.id)
          if (!original) return [record]
          if (original['type'] !== 'agent-box') return []
          const props = original['props']
          if (typeof props === 'object' && props !== null && AGENT_SETTINGS.every(field => field in props)) return []
          const agent = editor.getShape(record.id)
          return agent ? [{ ...record, props: agent.props }] : []
        })
        // Read normalized agent defaults before persisting additive legacy upgrades.
        for (let index = 0; index < initialWrites.length; index++) {
          const record = initialWrites[index]!
          if (record['type'] === 'agent-box') initialWrites[index] = editor.getShape(record.id) ?? record
        }
        if (initialWrites.length) editor.store.mergeRemoteChanges(() => editor.store.put(initialWrites))
        const schema = editor.store.schema.serialize()
        if (initialWrites.length) {
          await api.postCanvasChanges(workspaceId, { schema, put: initialWrites, removed: [] })
          editor.store.mergeRemoteChanges(() => editor.store.put(initialWrites))
        }
        if (cancelled) return

        const pendingPut = new Map<string, CanvasRecord>()
        const pendingRemoved = new Set<string>()
        const recordVersions = new Map<string, number>()
        let revision = 0
        let saveTimer: number | undefined
        let sessionTimer: number | undefined
        let writeQueue = Promise.resolve()

        const flushChanges = (keepalive = false): Promise<void> => {
          window.clearTimeout(saveTimer)
          saveTimer = undefined

          // Take the diff after the previous write has settled so an explicit flush also
          // includes any changes restored to the queue by that write's failure.
          writeQueue = writeQueue.catch(() => {}).then(async () => {
            if (!pendingPut.size && !pendingRemoved.size) {
              if (!cancelled) saveStatusAtom.set('saved')
              return
            }
            const put = [...pendingPut.values()]
            const removed = [...pendingRemoved]
            const versions = new Map([...put.map(record => record.id), ...removed].map(id => [id, recordVersions.get(id)]))
            pendingPut.clear()
            pendingRemoved.clear()

            if (!cancelled) saveStatusAtom.set('saving')
            try {
              await api.postCanvasChanges(workspaceId, { schema, put, removed }, keepalive)
              if (!cancelled && !pendingPut.size && !pendingRemoved.size) saveStatusAtom.set('saved')
            } catch (error) {
              // Keep failed changes available for the next flush unless a newer edit superseded them.
              for (const record of put) {
                if (recordVersions.get(record.id) === versions.get(record.id)) pendingPut.set(record.id, record)
              }
              for (const id of removed) {
                if (recordVersions.get(id) === versions.get(id)) pendingRemoved.add(id)
              }
              if (!pendingPut.size && !pendingRemoved.size) {
                if (!cancelled) saveStatusAtom.set('saved')
                return
              }
              if (!cancelled) saveStatusAtom.set('error')
              console.error('[canvas-sync] failed to persist diff', error)
              throw error
            }
          })
          return writeQueue
        }

        const unlistenDoc = editor.store.listen(({ changes }) => {
          for (const record of [...Object.values(changes.added), ...Object.values(changes.updated).map(([, next]) => next)]) {
            pendingPut.set(record.id, record)
            pendingRemoved.delete(record.id)
            recordVersions.set(record.id, ++revision)
          }
          for (const record of Object.values(changes.removed)) {
            pendingPut.delete(record.id)
            pendingRemoved.add(record.id)
            recordVersions.set(record.id, ++revision)
          }
          if (!pendingPut.size && !pendingRemoved.size) return
          saveStatusAtom.set('saving')
          window.clearTimeout(saveTimer)
          saveTimer = window.setTimeout(() => { void flushChanges().catch(() => {}) }, SAVE_DEBOUNCE_MS)
        }, { source: 'user', scope: 'document' })

        const unlistenRemote = editor.store.listen(({ changes }) => {
          for (const id of Object.keys(changes.removed)) {
            pendingPut.delete(id)
            pendingRemoved.delete(id)
            // An in-flight failure must not restore a record removed by the daemon.
            recordVersions.delete(id)
          }
        }, { source: 'remote', scope: 'document' })

        const saveSession = () => {
          try {
            window.localStorage.setItem(sessionKey, JSON.stringify(editor.getSession()))
          } catch {
            // Canvas records still save when local storage is unavailable or full.
          }
        }
        const unlistenSession = editor.store.listen(() => {
          window.clearTimeout(sessionTimer)
          sessionTimer = window.setTimeout(saveSession, SESSION_DEBOUNCE_MS)
        }, { scope: 'session' })

        const onPageHide = () => {
          saveSession()
          void flushChanges(true).catch(() => {})
        }
        const onVisibilityChange = () => {
          if (document.visibilityState === 'hidden') onPageHide()
        }
        document.addEventListener('visibilitychange', onVisibilityChange)
        window.addEventListener('pagehide', onPageHide)
        dispose = () => {
          unlistenDoc()
          unlistenRemote()
          unlistenSession()
          document.removeEventListener('visibilitychange', onVisibilityChange)
          window.removeEventListener('pagehide', onPageHide)
          window.clearTimeout(sessionTimer)
          onPageHide()
        }

        setState({ workspaceId, result: { status: 'ready', editor, error: null, flush: () => flushChanges() } })
      } catch (error) {
        if (cancelled) return
        setState({
          workspaceId,
          result: { ...loading, status: 'error', error: error instanceof Error ? error : new Error(String(error)) },
        })
      }
    }

    void init()
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [workspaceId])

  return state.workspaceId === workspaceId ? state.result : loading
}
