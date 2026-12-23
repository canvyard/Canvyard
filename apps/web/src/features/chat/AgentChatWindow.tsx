import { useValue, type Editor } from '../../canvas/engine/index.ts'
import type { Workspace } from '@canvyard/shared'
import { daemonSocket } from '../../api/socket'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import type { PendingSettleTarget } from '../archive/SettleConfirmDialog'
import { closeChatForBox, focusChatForBox, openCommunicationBoxIdAtom, settlingBoxesAtom, subagentsAtom } from '../../state/appState'
import { AgentChatPopup } from './AgentChatPopup'
import { ChatDrawer } from './ChatDrawer'
import { useAgentChatSession } from './useAgentChatSession'
import { useNativeControls } from './useNativeControls'

export function AgentChatWindow({ workspace, editor, box, flush, zIndex, onSettle }: {
  workspace: Workspace; editor: Editor; box: AgentCardShape; flush: () => Promise<void>; zIndex: number; onSettle: (target: PendingSettleTarget) => void
}) {
  const chat = useAgentChatSession(workspace.id, box, flush, JSON.stringify([workspace.hermesProfile, workspace.hermesModel]))
  const observed = Boolean(box.meta['nativeSubagent'])
  const nativeControl = useNativeControls(workspace.id, box.id, observed)
  const observedTask = useValue('chat native task', () => subagentsAtom.get().find(task => task.childBoxId === box.id && task.nativeProvider), [box.id])
  const settling = useValue('chat settling', () => Boolean(settlingBoxesAtom.get()[box.id]), [box.id])
  const editingLocked = useValue('chat canvas editing locked', () => editor.getIsReadonly(), [editor])

  return <AgentChatPopup workspaceId={workspace.id} editor={editor} boxId={box.id} zIndex={zIndex} onActivate={() => focusChatForBox(box.id)}>
    <ChatDrawer
      workspaceId={workspace.id} open boxId={box.id}
      title={box.props.title} color={box.props.color} status={box.props.status}
      hermesProfile={box.props.hermesProfile ?? ''} provider={box.props.provider} model={box.props.model} reasoningEffort={box.props.reasoningEffort}
      observed={observed} observedStatus={observedTask?.status} observedError={observedTask?.error} nativeControls={nativeControl.controls}
      session={chat.session} messages={chat.messages} streamingText={chat.streamingText} loading={chat.loading} error={chat.error}
      conversations={chat.conversations} onSelectConversation={chat.selectConversation} onNewConversation={chat.newConversation}
      onForkConversation={chat.forkConversation}
      onRenameConversation={chat.renameConversation}
      onDeleteConversation={chat.deleteConversation}
      settling={settling} editingLocked={editingLocked} workingDirectory={workspace.projectDir}
      fallback={{ provider: box.props.fallbackProvider, model: box.props.fallbackModel, reasoningEffort: box.props.fallbackReasoningEffort, hermesProfile: box.props.fallbackHermesProfile ?? '' }}
      onChangeSettings={settings => editor.updateShape<AgentCardShape>({ id: box.id, type: 'agent-box', props: settings })}
      onChangeFallback={settings => editor.updateShape<AgentCardShape>({ id: box.id, type: 'agent-box', props: { fallbackProvider: settings.provider, fallbackModel: settings.model, fallbackReasoningEffort: settings.reasoningEffort, fallbackHermesProfile: settings.hermesProfile ?? '' } })}
      onUsePrimary={() => { if (chat.session) daemonSocket.send({ type: 'session.use-primary', sessionId: chat.session.id }) }}
      onOpenCommunication={() => openCommunicationBoxIdAtom.set(box.id)}
      onSend={async text => {
        if (!chat.session) throw new Error('Wait for this agent’s session to connect.')
        await flush()
        if (observed) await nativeControl.send(text)
        else daemonSocket.send({ type: 'chat.send', sessionId: chat.session.id, text })
      }}
      onStop={() => { if (observed) return nativeControl.stop(); if (chat.session) daemonSocket.send({ type: 'chat.stop', sessionId: chat.session.id }) }}
      onSettle={() => onSettle({ boxId: box.id, sessionId: chat.session?.id ?? box.props.sessionId, title: box.props.title, color: box.props.color })}
      onClose={() => closeChatForBox(box.id)}
    />
  </AgentChatPopup>
}
