import { z } from 'zod'
import { WIDGET_ICON_SIZE } from './widgetCardLayout.ts'

export const DEFAULT_DASHBOARD_ID = 'default'
export const DashboardNameSchema = z.string().trim().min(1).max(80)
export const SaveDashboardBodySchema = z.object({ name: DashboardNameSchema })
export interface NamedDashboard { id: string; name: string; createdAt: number }
export interface DashboardsResponse { dashboards: NamedDashboard[] }
export interface WidgetDashboardsResponse { dashboardIds: string[] }
export const DashboardIdSchema = z.string().min(1).max(80)

export const DashboardLayoutSchema = z.object({
  x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000),
  w: z.number().int().min(320).max(1920), h: z.number().int().min(320).max(1600),
  collapsed: z.boolean().optional(),
})
export type DashboardLayout = z.infer<typeof DashboardLayoutSchema>
export interface DashboardPlacement { layout: DashboardLayout; revision: number }
export const PutDashboardLayoutBodySchema = z.object({ layout: DashboardLayoutSchema, dashboardId: DashboardIdSchema.default(DEFAULT_DASHBOARD_ID) })

/** Expanded dimensions stay in the placement while only its displayed bounds shrink. */
export function dashboardWidgetBounds(layout: DashboardLayout): DashboardLayout {
  return layout.collapsed ? { ...layout, w: WIDGET_ICON_SIZE, h: WIDGET_ICON_SIZE } : layout
}

export function toggleDashboardWidget(layout: DashboardLayout): DashboardLayout {
  if (!layout.collapsed) return { ...layout, collapsed: true }
  const { collapsed: _collapsed, ...expanded } = layout
  return expanded
}

/** New pins occupy the first free slot; moving a pin never moves its source card. */
export function nextDashboardLayout(occupied: DashboardLayout[]): DashboardLayout {
  for (let y = 0; y <= 20_000; y += 444) {
    for (const x of [0, 504]) {
      const rect = { x, y, w: 480, h: 420 }
      if (!occupied.some(layout => {
        const other = dashboardWidgetBounds(layout)
        return x < other.x + other.w + 24 && x + rect.w + 24 > other.x && y < other.y + other.h + 24 && y + rect.h + 24 > other.y
      })) return rect
    }
  }
  return { x: 0, y: 0, w: 480, h: 420 }
}

export function changeDashboardLayout(layout: DashboardLayout, mode: 'move' | 'resize', dx: number, dy: number): DashboardLayout {
  if (mode === 'resize' && layout.collapsed) return layout
  const snap = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value / 8) * 8))
  return mode === 'move'
    ? { ...layout, x: dx === 0 ? layout.x : snap(layout.x + dx, 0, 20_000), y: dy === 0 ? layout.y : snap(layout.y + dy, 0, 20_000) }
    : { ...layout, w: dx === 0 ? layout.w : snap(layout.w + dx, 320, 1920), h: dy === 0 ? layout.h : snap(layout.h + dy, 320, 1600) }
}

/** Shelf packing preserves heights and fits widths when explicitly arranging a narrow board. */
export function arrangeDashboardLayouts(layouts: DashboardLayout[], width: number): DashboardLayout[] {
  const available = Math.max(320, Math.min(20_000, Math.floor(width / 8) * 8))
  let x = 0, y = 0, rowHeight = 0
  return layouts.map(layout => {
    const bounds = dashboardWidgetBounds(layout)
    const w = Math.min(bounds.w, available)
    if (x > 0 && x + w > available) { x = 0; y += rowHeight + 24; rowHeight = 0 }
    const next = { ...layout, x, y: Math.min(y, 20_000), w: layout.collapsed ? layout.w : w }
    x += w + 24; rowHeight = Math.max(rowHeight, bounds.h)
    return next
  })
}
