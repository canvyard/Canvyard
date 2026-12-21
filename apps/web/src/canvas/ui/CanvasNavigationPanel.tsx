import { createContext, useContext } from 'react'
import { CanvasNavigationControls } from './CanvasNavigationControls'
import { SettledStack, type SettledStackProps } from '../../features/archive/SettledStack'
import { AgentUsageStrip } from '../../features/chat/AgentUsageStrip'
import { AgentCardNavigator } from './AgentCardNavigator'

export const CanvasArchiveContext = createContext<SettledStackProps | null>(null)

/** Archive and navigation share normal flow, including the expanded minimap's height. */
export function CanvasNavigationPanel() {
  const archive = useContext(CanvasArchiveContext)
  return <div className="canvyard-navigation pointer-events-none absolute bottom-0 left-0 z-[300] flex flex-col items-start gap-2">
    <AgentCardNavigator />
    {archive && <div className="ml-3"><SettledStack {...archive} /></div>}
    <div className="flex min-h-16 flex-col justify-end"><CanvasNavigationControls /></div>
    <AgentUsageStrip />
  </div>
}
