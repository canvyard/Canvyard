import { Minimize2 } from 'lucide-react'
import { stopEventPropagation, useEditor, useValue } from '../../canvas/engine/index.ts'
import type { AgentCardShape } from '../../canvas/shapes/AgentCardShapeUtil'
import { toggleAgentCardDisplay } from '../../canvas/agentCardDisplay'

export function AgentCardCollapseButton({ shape }: { shape: AgentCardShape }) {
  const editor = useEditor()
  const locked = useValue('agent collapse editing locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  return <button
    type="button"
    data-testid="collapse-agent-button"
    aria-label={`Collapse ${shape.props.title} to icon`}
    title="Collapse to icon · double-click the icon to expand"
    disabled={locked || shape.isLocked}
    onPointerDown={stopEventPropagation}
    onDoubleClick={stopEventPropagation}
    onKeyDownCapture={event => { editor.markEventAsHandled(event); event.stopPropagation() }}
    onClick={event => {
      event.stopPropagation()
      const current = editor.getShape<AgentCardShape>(shape.id)
      const change = current && toggleAgentCardDisplay(current)
      if (!change) return
      editor.markHistoryStoppingPoint('collapse agent')
      editor.updateShape<AgentCardShape>({ id: shape.id, type: 'agent-box', ...change })
    }}
    className="flex shrink-0 cursor-pointer items-center justify-center rounded-md p-1 text-slate-500 hover:bg-white/70 hover:text-indigo-700 disabled:cursor-default disabled:opacity-40"
  ><Minimize2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
}
