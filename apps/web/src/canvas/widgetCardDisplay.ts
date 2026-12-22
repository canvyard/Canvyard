import { widgetCardSize, WIDGET_ICON_SIZE } from '@canvyard/shared'
import type { JsonObject } from './engine/model.ts'

export { WIDGET_ICON_SIZE }

interface WidgetCardDisplayState {
  props: { w: number; h: number }
  meta: JsonObject
  isLocked?: boolean
}

export function isWidgetCardCollapsed(shape: WidgetCardDisplayState): boolean {
  return shape.meta['widgetBoxCollapsed'] === true
}

export function toggleWidgetCardDisplay(shape: WidgetCardDisplayState) {
  if (shape.isLocked) return undefined
  const collapsed = isWidgetCardCollapsed(shape)
  const meta: JsonObject = { ...shape.meta, widgetBoxCollapsed: !collapsed }
  if (collapsed) {
    const saved = meta['widgetBoxExpandedSize']
    const props = widgetCardSize(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {})
    delete meta['widgetBoxExpandedSize']
    return { props, meta }
  }
  return {
    props: { w: WIDGET_ICON_SIZE, h: WIDGET_ICON_SIZE },
    meta: { ...meta, widgetBoxExpandedSize: widgetCardSize(shape.props) },
  }
}
