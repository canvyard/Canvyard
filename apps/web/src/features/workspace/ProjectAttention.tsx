import { createContext, useContext, useEffect, useReducer, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import type { Workspace } from '@canvyard/shared'
import { daemonSocket } from '../../api/socket'
import { projectNeedsAttention, updateProjectAttention, type ProjectAttention } from './projectAttentionState'

const AttentionContext = createContext<ProjectAttention>({})

export function ProjectAttentionProvider({ workspaces, children }: { workspaces: Workspace[]; children: ReactNode }) {
  const [attention, dispatch] = useReducer(updateProjectAttention, {})
  const workspaceIds = JSON.stringify(workspaces.map(workspace => workspace.id).sort())
  useEffect(() => {
    const ids = JSON.parse(workspaceIds) as string[]
    const sync = (workspaceId: string) => daemonSocket.send({ type: 'sessions.sync', workspaceId })
    const off = daemonSocket.subscribe(event => {
      dispatch(event)
      if (event.type === 'hello') ids.forEach(sync)
      if (event.type === 'agent.prompt.updated' && event.prompt.status !== 'pending') sync(event.prompt.workspaceId)
      if (event.type === 'session.deleted') sync(event.workspaceId)
      if (event.type === 'session.restored') sync(event.session.workspaceId)
    })
    ids.forEach(sync)
    return off
  }, [workspaceIds])
  return <AttentionContext.Provider value={attention}>{children}</AttentionContext.Provider>
}

export function ProjectAttentionIndicator({ workspaceId }: { workspaceId: string }) {
  const attention = useContext(AttentionContext)
  if (!projectNeedsAttention(attention[workspaceId])) return null
  return <span data-testid="project-attention" role="img" aria-label="Agent needs attention" title="Agent needs attention" className="inline-flex shrink-0 text-rose-600"><CircleAlert aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.5} /></span>
}
