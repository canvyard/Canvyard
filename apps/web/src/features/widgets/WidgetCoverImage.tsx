import { widgetCoverUrl, type WidgetSummary } from '@canvyard/shared'

export function WidgetCoverImage({ widget, className }: { widget: Pick<WidgetSummary, 'id' | 'workspaceId' | 'title' | 'cover'>; className: string }) {
  if (!widget.cover) return null
  return <img data-testid="widget-cover-image" src={widgetCoverUrl(widget.workspaceId, widget.id, widget.cover.version)} alt={`${widget.title} cover`} draggable={false} className={className} />
}
