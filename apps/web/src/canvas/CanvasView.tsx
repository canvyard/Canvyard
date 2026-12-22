import { ProjectChatPanel } from '../features/chat/ProjectChatPanel'
import { latestAgentReply, replyDisplayText } from '../features/chat/agentReply'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createShapeId, useValue, type Editor, type TLRecord, type TLShapeId, type TLFrameShape } from './engine/index.ts'
import { FlowCanvas } from './FlowCanvas'
import { chatMessageText, activityForStatus, agentRouteKey, type AgentSession, type Workspace, type RestoreSessionResponse } from '@canvyard/shared'
import { api } from '../api/rest'
import { daemonSocket } from '../api/socket'
import {
  activeBackgroundAtom,
  boxPreviewAtom,
  boxActivityAtom,
  boxExecutionAtom,
  boxInboxCountsAtom,
  agentRouteActivityAtom,
  projectChatWorkspaceAtom,
  openCommunicationBoxIdAtom,
  openAgentConversationAtom,
  closeAllAgentChats,
  closeChatForBox,
  openChatForBox,
  openChatBoxIdsAtom,
  registerSettleHandler,
  registerSpawnBoxHandler,
  settlingBoxesAtom,
  openPaneContextIdAtom,
  inspectContextBoxIdAtom,
  openAgentEditorAtom,
} from '../state/appState'
import { AgentDetailsDialog } from '../features/chat/AgentDetailsDialog'
import { PaneContextDialog } from '../features/workspace/PaneContextDialog'
import { usePaneContexts } from './usePaneContexts'
import { CanvasArchiveContext, CanvasNavigationPanel } from './ui/CanvasNavigationPanel'
import { HistoryModal } from '../features/archive/HistoryModal'
import {
  SettleConfirmDialog,
  type PendingSettleTarget,
} from '../features/archive/SettleConfirmDialog'
import { AgentChatWindow } from '../features/chat/AgentChatWindow'
import { AgentCommunicationDialog } from '../features/chat/AgentCommunicationDialog'
import { AgentConversationDialog } from '../features/chat/AgentConversationDialog'
import {
  AGENT_CARD_TYPE,
  type AgentCardShape,
} from './shapes/AgentCardShapeUtil'
import { WidgetFlow } from '../features/widgets/WidgetFlow'
import { SubagentFlow } from '../features/chat/SubagentFlow'
import { useCanvasSync } from './useCanvasSync'
import { useEditingLock } from '../state/useEditingLock'

function updateLiveAgent(editor: Editor, id: TLShapeId, props: Partial<Pick<AgentCardShape['props'], 'sessionId' | 'status' | 'lastPreview'>>) {
  const shape = editor.getShape<AgentCardShape>(id)
  if (shape?.type !== AGENT_CARD_TYPE) return
  editor.store.mergeRemoteChanges(() => editor.store.put([{ ...shape, props: { ...shape.props, ...props } }]))
}

export interface CanvasViewProps {
  workspace: Workspace
  notificationChat?: { boxId: string; requestId: string } | null
  onNotificationChat?: (requestId: string, found: boolean) => void
}

export function CanvasView({ workspace, notificationChat, onNotificationChat }: CanvasViewProps) {
  const { editor: loadedEditor, status, error, flush } = useCanvasSync(workspace.id)
  const [editor, setEditor] = useState<Editor | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const [locked] = useEditingLock('canvas', workspace.id)
  useLayoutEffect(() => {
    if (!editor) return
    editor.cancel()
    editor.setCurrentTool('select')
    editor.updateInstanceState({ isReadonly: locked })
    if (locked) {
      setPendingSettle(null)
      openPaneContextIdAtom.set(null)
      openAgentEditorAtom.set(null)
    }
  }, [editor, locked])
  usePaneContexts(editor, workspace.id)

  const [settledSessions, setSettledSessions] = useState<AgentSession[]>([])
  const [inspectingSession, setInspectingSession] = useState<AgentSession | null>(null)
  const [pendingSettle, setPendingSettle] = useState<PendingSettleTarget | null>(null)

  const streamingByBox = useRef(new Map<string, string>())

  useEffect(() => {
    let active = true, generation = 0, timer: ReturnType<typeof setTimeout> | null = null
    boxInboxCountsAtom.set({})
    agentRouteActivityAtom.set({})
    openCommunicationBoxIdAtom.set(null)
    openAgentConversationAtom.set(null)
    const refresh = () => {
      const id = ++generation
      void api.communicationActivity(workspace.id).then(result => {
        if (!active || id !== generation) return
        boxInboxCountsAtom.set(result.counts)
        agentRouteActivityAtom.set(Object.fromEntries(result.routes.map(route => [agentRouteKey(route.fromBoxId, route.toBoxId), route])))
      }).catch(() => {})
    }
    const off = daemonSocket.subscribe(event => {
      const relevant = event.type === 'hello' || (event.type === 'agent.delivery' && event.delivery.workspaceId === workspace.id) || (event.type === 'agent.inbox' && event.workspaceId === workspace.id)
      if (relevant) {
        generation++ // An event invalidates any older in-flight snapshot immediately.
        if (!timer) timer = setTimeout(() => { timer = null; refresh() }, 30)
      }
    })
    refresh()
    return () => { active = false; off(); if (timer) clearTimeout(timer) }
  }, [workspace.id])

  // Sync workspace background atom whenever workspace or its background changes
  useEffect(() => {
    activeBackgroundAtom.set(workspace.background)
  }, [workspace.background])

  // Load settled sessions for this workspace
  useEffect(() => {
    let cancelled = false
    setSettledSessions([])
    setInspectingSession(null)
    setPendingSettle(null)
    closeAllAgentChats()
    streamingByBox.current.clear()
    boxActivityAtom.set({})
    openPaneContextIdAtom.set(null)
    inspectContextBoxIdAtom.set(null)
    openAgentEditorAtom.set(null)
    setEditor(null)
    editorRef.current = null
    boxPreviewAtom.set({})
    boxExecutionAtom.set({})
    settlingBoxesAtom.set({})

    api
      .listSettledSessions(workspace.id)
      .then((res) => {
        if (!cancelled) setSettledSessions(res.sessions)
      })
      .catch((err: unknown) => {
        console.error('[settled] failed to load settled sessions', err)
      })
    return () => {
      cancelled = true
    }
  }, [workspace.id])

  // Open the notification’s agent without closing the other local chats.
  useEffect(() => {
    if (!editor || !notificationChat) return
    const shape = editor.getShape(notificationChat.boxId as TLShapeId)
    if (shape?.type === AGENT_CARD_TYPE) {
      const page = editor.getAncestorPageId(shape)
      if (page) editor.setCurrentPage(page)
      editor.select(shape.id)
      editor.zoomToSelection({ animation: { duration: 200 } })
      openChatForBox(shape.id)
    }
    onNotificationChat?.(notificationChat.requestId, shape?.type === AGENT_CARD_TYPE)
  }, [editor, notificationChat, onNotificationChat])

  const chatBoxes = useValue('open agent chats', () => {
    if (!editor) return []
    return openChatBoxIdsAtom.get()
      .map(id => editor.getShape(id as TLShapeId))
      .filter((shape): shape is AgentCardShape => shape?.type === AGENT_CARD_TYPE)
  }, [editor])

  // Closing a removed or settled agent must leave the other conversations open.
  useEffect(() => {
    if (!editor) return
    const existing = new Set(chatBoxes.map(box => box.id as string))
    for (const id of openChatBoxIdsAtom.get()) if (!existing.has(id)) closeChatForBox(id)
  }, [editor, chatBoxes])

  const removeRecordsRemotely = useCallback((recordIds: string[]) => {
    const ed = editorRef.current
    if (!ed || recordIds.length === 0) return
    ed.store.mergeRemoteChanges(() => {
      const existing = recordIds.filter((id) => ed.store.has(id as TLRecord['id'])) as TLRecord['id'][]
      if (existing.length > 0) {
        ed.store.remove(existing)
      }
    })
  }, [])

  const applyRestoredSession = useCallback((res: RestoreSessionResponse) => {
    const ed = editorRef.current
    if (ed) ed.store.mergeRemoteChanges(() => ed.store.put([res.record as unknown as TLRecord]))
    setSettledSessions(previous => previous.filter(session => session.id !== res.session.id))
    setInspectingSession(current => current?.id === res.session.id ? null : current)
    boxExecutionAtom.update(previous => ({ ...previous, [res.session.boxId]: res.session }))
    boxActivityAtom.update(previous => ({ ...previous, [res.session.boxId]: activityForStatus('idle', Date.now()) }))
  }, [])

  // Subscribe to live WebSocket events from the daemon
  useEffect(() => {
    return daemonSocket.subscribe((msg) => {
      const ed = editorRef.current

      switch (msg.type) {
        case 'canvas.changed': {
          if (ed && msg.workspaceId === workspace.id) ed.store.mergeRemoteChanges(() => ed.store.put(msg.records as TLRecord[]))
          return
        }
        case 'agent.prompt.updated': {
          if (msg.prompt.workspaceId === workspace.id && msg.prompt.status === 'pending') boxActivityAtom.update(previous => ({ ...previous, [msg.prompt.boxId]: { ...previous[msg.prompt.boxId], phase: 'needs_attention', detail: msg.prompt.kind === 'question' ? 'Reply needed' : 'Permission needed', updatedAt: msg.prompt.createdAt } }))
          return
        }
        case 'hello': {
          if (ed) daemonSocket.send({ type: 'sessions.sync', workspaceId: workspace.id })
          return
        }

        case 'sessions.synced': {
          if (msg.workspaceId !== workspace.id || !ed) return
          boxActivityAtom.set(Object.fromEntries(msg.states.map(state => [state.boxId, state.activity ?? activityForStatus(state.status, Date.now())])))
          boxExecutionAtom.set(Object.fromEntries(msg.states.filter(state => state.execution).map(state => [state.boxId, state.execution!])))
          const statuses = new Map(msg.states.map(state => [state.boxId, state.status]))
          const replies = new Map(msg.states.filter(state => state.lastReply !== undefined).map(state => [state.boxId, state.lastReply!]))
          boxPreviewAtom.update(previous => ({ ...previous, ...Object.fromEntries(replies) }))
          ed.run(() => {
            for (const shape of ed.getCurrentPageShapes()) {
              if (shape.type !== AGENT_CARD_TYPE) continue
              const status = statuses.get(shape.id) ?? 'idle'
              if ((shape as AgentCardShape).props.status !== status || replies.has(shape.id)) {
                updateLiveAgent(ed, shape.id, { status, ...(replies.has(shape.id) ? { lastPreview: replies.get(shape.id)! } : {}) })
              }
            }
          }, { history: 'ignore' })
          return
        }

        case 'session.opened': {
          if (msg.session.workspaceId !== workspace.id) return
          if (msg.activity) boxActivityAtom.update(previous => ({ ...previous, [msg.session.boxId]: msg.activity! }))
          boxExecutionAtom.update(previous => ({ ...previous, [msg.session.boxId]: msg.session }))
          if (msg.streamingText) streamingByBox.current.set(msg.session.boxId, msg.streamingText)
          else streamingByBox.current.delete(msg.session.boxId)
          const lastReply = latestAgentReply(msg.messages)
          boxPreviewAtom.update((prev) => ({ ...prev, [msg.session.boxId]: msg.streamingText || lastReply }))
          if (ed) {
            const shape = ed.getShape(msg.session.boxId as TLShapeId)
            if (shape && shape.type === AGENT_CARD_TYPE) {
              const box = shape as AgentCardShape
              if (box.props.sessionId !== msg.session.id || box.props.status !== (msg.status ?? 'idle') || box.props.lastPreview !== lastReply) {
                updateLiveAgent(ed, box.id, { sessionId: msg.session.id, status: msg.status ?? 'idle', lastPreview: lastReply })
              }
            }
          }
          return
        }

        case 'session.activity': {
          if (msg.workspaceId !== workspace.id) return
          if (boxExecutionAtom.get()[msg.boxId]?.id && boxExecutionAtom.get()[msg.boxId]?.id !== msg.sessionId) return
          boxActivityAtom.update(previous => ({ ...previous, [msg.boxId]: msg.activity }))
          return
        }

        case 'session.execution': {
          if (msg.session.workspaceId !== workspace.id || msg.session.selected === false) return
          if (boxExecutionAtom.get()[msg.session.boxId]?.id && boxExecutionAtom.get()[msg.session.boxId]?.id !== msg.session.id) return
          boxExecutionAtom.update(previous => ({ ...previous, [msg.session.boxId]: msg.session }))
          return
        }

        case 'chat.delta': {
          if (msg.workspaceId !== workspace.id) return
          if (boxExecutionAtom.get()[msg.boxId]?.id && boxExecutionAtom.get()[msg.boxId]?.id !== msg.sessionId) return
          const text = (streamingByBox.current.get(msg.boxId) ?? '') + msg.text
          streamingByBox.current.set(msg.boxId, text)
          boxPreviewAtom.update(previous => ({ ...previous, [msg.boxId]: text }))
          return
        }

        case 'chat.stream': {
          if (msg.workspaceId !== workspace.id) return
          if (boxExecutionAtom.get()[msg.boxId]?.id && boxExecutionAtom.get()[msg.boxId]?.id !== msg.sessionId) return
          streamingByBox.current.set(msg.boxId, msg.text)
          boxPreviewAtom.update(previous => {
            if (msg.text) return { ...previous, [msg.boxId]: msg.text }
            const next = { ...previous }; delete next[msg.boxId]; return next
          })
          return
        }

        case 'chat.message': {
          if (msg.workspaceId !== workspace.id || msg.message.role !== 'agent' || !replyDisplayText(msg.message.content)) return
          if (boxExecutionAtom.get()[msg.boxId]?.id && boxExecutionAtom.get()[msg.boxId]?.id !== msg.message.sessionId) return
          streamingByBox.current.delete(msg.boxId)
          boxPreviewAtom.update((prev) => ({ ...prev, [msg.boxId]: chatMessageText(msg.message) }))
          if (ed) {
            const shape = ed.getShape(msg.boxId as TLShapeId)
            if (shape && shape.type === AGENT_CARD_TYPE) {
              updateLiveAgent(ed, shape.id, { lastPreview: chatMessageText(msg.message) })
            }
          }
          return
        }

        case 'session.status': {
          if (msg.workspaceId !== workspace.id || !ed) return
          if (boxExecutionAtom.get()[msg.boxId]?.id && boxExecutionAtom.get()[msg.boxId]?.id !== msg.sessionId) return
          if (msg.status !== 'working') boxActivityAtom.update(previous => ({ ...previous, [msg.boxId]: { ...activityForStatus(msg.status, Date.now()), ...(previous[msg.boxId]?.steps ? { steps: previous[msg.boxId]!.steps } : {}) } }))
          const shape = ed.getShape(msg.boxId as TLShapeId)
          if (shape && shape.type === AGENT_CARD_TYPE) {
            updateLiveAgent(ed, shape.id, { status: msg.status })
          }
          return
        }

        case 'session.renamed': {
          if (msg.session.workspaceId !== workspace.id) return
          setSettledSessions(previous => previous.map(session => session.id === msg.session.id ? msg.session : session))
          setInspectingSession(current => current?.id === msg.session.id ? msg.session : current)
          return
        }

        case 'session.settled': {
          if (msg.session.workspaceId !== workspace.id) return
          removeRecordsRemotely(msg.removedRecordIds)
          settlingBoxesAtom.update((prev) => {
            const next = { ...prev }
            delete next[msg.session.boxId]
            return next
          })
          setSettledSessions((prev) => [
            msg.session,
            ...prev.filter((s) => s.id !== msg.session.id),
          ])
          return
        }

        case 'session.restored': {
          if (msg.session.workspaceId === workspace.id) applyRestoredSession(msg)
          return
        }

        case 'session.deleted': {
          if (msg.workspaceId !== workspace.id) return
          setSettledSessions((prev) => prev.filter((s) => s.id !== msg.sessionId))
          setInspectingSession((curr) => (curr?.id === msg.sessionId ? null : curr))
          return
        }

        case 'error': {
          console.warn('[ws] daemon error:', msg.message)
          return
        }
      }
    })
  }, [workspace.id, removeRecordsRemotely, applyRestoredSession])

  const handleSettleBox = useCallback(
    async (input: { boxId: string; sessionId: string; title: string; color: string }) => {
      if (editorRef.current?.getIsReadonly()) return
      settlingBoxesAtom.update((prev) => ({ ...prev, [input.boxId]: true }))
      try {
        // Ensure any recent shape / arrow creation is persisted before the settle transaction runs.
        await flush()
        if (editorRef.current?.getIsReadonly()) return
        const res = input.sessionId
          ? await api.settleSession(input.sessionId)
          : await api.settleBox(workspace.id, input.boxId, input.title, input.color)
        removeRecordsRemotely(res.removedRecordIds)
        setSettledSessions((prev) => [
          res.session,
          ...prev.filter((s) => s.id !== res.session.id),
        ])
      } catch (err) {
        console.error('[settle] failed to settle box', err)
      } finally {
        settlingBoxesAtom.update((prev) => {
          const next = { ...prev }
          delete next[input.boxId]
          return next
        })
      }
    },
    [flush, removeRecordsRemotely, workspace.id],
  )

  useEffect(() => {
    registerSettleHandler((input) => {
      if (editorRef.current?.getIsReadonly()) return
      setPendingSettle(input)
    })
    return () => registerSettleHandler(null)
  }, [])

  useEffect(() => {
    registerSpawnBoxHandler((paneId) => {
      const ed = editorRef.current
      if (!ed || ed.getIsReadonly()) return
      const center = ed.getViewportPageBounds().center
      const existingBoxes = ed
        .getCurrentPageShapes()
        .filter((s) => s.type === AGENT_CARD_TYPE).length
      const offset = (existingBoxes % 6) * 28
      const w = 320
      const h = 260
      const id = createShapeId()
      const pane = paneId ? ed.getShape<TLFrameShape>(paneId as TLShapeId) : null
      const paneOffset = pane?.type === 'frame'
        ? (ed.getSortedChildIdsForParent(pane.id).filter(childId => ed.getShape(childId)?.type === AGENT_CARD_TYPE).length % 6) * 28
        : 0
      if (pane?.type === 'frame') {
        ed.updateShape<TLFrameShape>({ id: pane.id, type: 'frame', props: { w: Math.max(pane.props.w, w + 48 + paneOffset), h: Math.max(pane.props.h, h + 128 + paneOffset) } })
      }
      ed.createShape<AgentCardShape>({
        id,
        type: AGENT_CARD_TYPE,
        ...(pane?.type === 'frame' ? { parentId: pane.id } : {}),
        x: pane?.type === 'frame' ? 24 + paneOffset : Math.round(center.x - w / 2 + offset),
        y: pane?.type === 'frame' ? 88 + paneOffset : Math.round(center.y - h / 2 + offset),
        props: {
          w,
          h,
          color: 'violet',
          title: `Agent Session ${existingBoxes + 1}`,
        },
      })
      ed.setCurrentTool('select')
      ed.select(id)
    })
    return () => registerSpawnBoxHandler(null)
  }, [])

  const handleDeleteSettled = useCallback(async (sessionId: string) => {
    await api.deleteSession(sessionId)
    setSettledSessions((prev) => prev.filter((s) => s.id !== sessionId))
    setInspectingSession((curr) => (curr?.id === sessionId ? null : curr))
  }, [])

  const handleRestoreSettled = useCallback(async (sessionId: string) => {
    if (editorRef.current?.getIsReadonly()) throw new Error('Unlock canvas editing to restore an agent.')
    await flush()
    if (editorRef.current?.getIsReadonly()) throw new Error('Unlock canvas editing to restore an agent.')
    const res = await api.restoreSession(sessionId)
    applyRestoredSession(res)
    const ed = editorRef.current
    if (!ed) return
    const boxId = res.session.boxId as TLShapeId
    const pageId = ed.getAncestorPageId(boxId)
    if (pageId) ed.setCurrentPage(pageId)
    ed.setCurrentTool('select')
    ed.select(boxId)
    ed.zoomToSelection({ animation: { duration: 200 } })
    openChatForBox(boxId)
  }, [flush, applyRestoredSession])

  const setMountedEditor = useCallback((next: Editor | null) => {
    editorRef.current = next
    setEditor(next)
    if (next) daemonSocket.send({ type: 'sessions.sync', workspaceId: workspace.id })
  }, [workspace.id])

  const projectChatOpen = useValue('project chat open', () => projectChatWorkspaceAtom.get() === workspace.id, [workspace.id])
  const hasAgentChats = chatBoxes.length > 0
  const archiveControls = useMemo(() => ({ sessions: settledSessions, onInspect: setInspectingSession, onDelete: handleDeleteSettled, onRestore: handleRestoreSettled, locked }), [settledSessions, handleDeleteSettled, handleRestoreSettled, locked])
  const isPendingSettling = useValue(
    'isPendingSettling',
    () => (pendingSettle ? Boolean(settlingBoxesAtom.get()[pendingSettle.boxId]) : false),
    [pendingSettle],
  )

  return (
    <div
      data-workspace-id={workspace.id}
      className={`relative h-full w-full ${projectChatOpen ? 'canvyard-drawer-open' : ''}`}
    >
      <CanvasArchiveContext.Provider value={archiveControls}>
        {status === 'loading' && <div role="status" className="grid h-full place-items-center text-sm text-slate-500">Loading canvas…</div>}
        {error && <div role="alert" className="grid h-full place-items-center p-8 text-sm text-rose-700">Could not load canvas: {error.message}</div>}
        {loadedEditor && <FlowCanvas key={workspace.id} editor={loadedEditor} locked={locked} onMount={setMountedEditor} />}
      </CanvasArchiveContext.Provider>

      <div className="pointer-events-none absolute inset-0 z-[370]" data-testid="agent-chat-windows">
        {editor && chatBoxes.toSorted((a, b) => a.id.localeCompare(b.id)).map(box => <AgentChatWindow
          key={`${workspace.id}:${box.id}`} workspace={workspace} editor={editor} box={box} flush={flush}
          zIndex={chatBoxes.findIndex(candidate => candidate.id === box.id) + 1} onSettle={target => { if (!editor.getIsReadonly()) setPendingSettle(target) }}
        />)}
      </div>

      <ProjectChatPanel key={workspace.id} workspace={workspace} open={projectChatOpen} editor={editor} flush={flush} onClose={() => projectChatWorkspaceAtom.set(null)} hasAgentChat={hasAgentChats} />

      <SettleConfirmDialog
        target={pendingSettle}
        settling={isPendingSettling}
        onCancel={() => setPendingSettle(null)}
        onConfirm={() => {
          if (!pendingSettle) return
          const target = pendingSettle
          void handleSettleBox(target).finally(() => {
            setPendingSettle((curr) => (curr?.boxId === target.boxId ? null : curr))
          })
        }}
      />

      <HistoryModal
        session={inspectingSession}
        onClose={() => setInspectingSession(null)}
      />
      <PaneContextDialog workspace={workspace} editor={editor} flush={flush} />
      <AgentDetailsDialog editor={editor} workspaceId={workspace.id} flush={flush} />
      <AgentCommunicationDialog workspace={workspace} editor={editor} flush={flush} />
      <AgentConversationDialog workspace={workspace} editor={editor} flush={flush} />
      <WidgetFlow workspace={workspace} editor={editor} flush={flush} />
      <SubagentFlow workspaceId={workspace.id} editor={editor} flush={flush} />
    </div>
  )
}
