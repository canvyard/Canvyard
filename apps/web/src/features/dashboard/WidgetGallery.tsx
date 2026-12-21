import { useEffect, useState } from 'react'
import type { DashboardWidget, WidgetSummary } from '@canvyard/shared'
import { WidgetDialog } from '../widgets/WidgetDialog'

export function WidgetGallery({ widgets, onClose, onSummary, onOpenWorkspace, onReturnFocus }: {
  widgets: DashboardWidget[]
  onClose: () => void
  onSummary: (widget: WidgetSummary) => void
  onOpenWorkspace: (slug: string) => void
  onReturnFocus: () => void
}) {
  const [selected, setSelected] = useState(() => widgets[0] ? widgetKey(widgets[0]) : '')
  const index = Math.max(0, widgets.findIndex(widget => widgetKey(widget) === selected))
  const widget = widgets[index]
  useEffect(() => { if (widgets.length === 0) onClose() }, [widgets.length, onClose])
  if (!widget) return null

  const move = (offset: number) => {
    const next = widgets[(index + offset + widgets.length) % widgets.length]
    if (next) setSelected(widgetKey(next))
  }
  return <WidgetDialog
    workspace={widget.workspace}
    id={widget.id}
    onClose={onClose}
    onUpdate={onSummary}
    onReturnFocus={onReturnFocus}
    onOpenProject={() => { onClose(); onOpenWorkspace(widget.workspace.slug) }}
    gallery={{ position: index + 1, total: widgets.length, onPrevious: () => move(-1), onNext: () => move(1) }}
  />
}

function widgetKey(widget: DashboardWidget) { return `${widget.workspaceId}/${widget.id}` }
