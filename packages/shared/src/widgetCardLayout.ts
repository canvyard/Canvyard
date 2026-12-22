export const WIDGET_ICON_SIZE = 56
export const WIDGET_MIN_WIDTH = 240
export const WIDGET_MIN_HEIGHT = 150
export const WIDGET_DEFAULT_SIZE = { w: 320, h: 180 } as const

/** Old clients and imported records can contain zero, negative or nonfinite sizes. */
export function widgetCardSize(size: { w?: unknown; h?: unknown }, collapsed = false) {
  if (collapsed) return { w: WIDGET_ICON_SIZE, h: WIDGET_ICON_SIZE }
  const dimension = (value: unknown, minimum: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.max(minimum, value) : fallback
  return {
    w: dimension(size.w, WIDGET_MIN_WIDTH, WIDGET_DEFAULT_SIZE.w),
    h: dimension(size.h, WIDGET_MIN_HEIGHT, WIDGET_DEFAULT_SIZE.h),
  }
}
