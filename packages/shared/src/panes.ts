export interface PaneBounds {
  x: number
  y: number
  w: number
  h: number
}

export const PANE_GAP = 16

/** Identity belongs to the pane, so renaming it never changes its Markdown file. */
export function paneContextSlug(frameId: string, explicit?: unknown): string {
  if (typeof explicit === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(explicit)) return explicit
  const identity = frameId.replace(/^shape:/, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  let hash = 2166136261
  for (const character of frameId) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0
  return `pane-${(identity || 'context').slice(0, 48)}-${hash.toString(16)}`
}

export function panesOverlap(a: PaneBounds, b: PaneBounds, gap = 0): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
}

/** Snap to the closest free side. The outermost sides always provide a free position. */
export function placePane(bounds: PaneBounds, others: PaneBounds[]): PaneBounds {
  if (!others.some(other => panesOverlap(bounds, other, PANE_GAP))) return bounds
  const candidates = others.flatMap(other => [
    { ...bounds, x: other.x - bounds.w - PANE_GAP },
    { ...bounds, x: other.x + other.w + PANE_GAP },
    { ...bounds, y: other.y - bounds.h - PANE_GAP },
    { ...bounds, y: other.y + other.h + PANE_GAP },
  ])
  candidates.sort((a, b) =>
    (a.x - bounds.x) ** 2 + (a.y - bounds.y) ** 2 -
    ((b.x - bounds.x) ** 2 + (b.y - bounds.y) ** 2),
  )
  return candidates.find(candidate => !others.some(other => panesOverlap(candidate, other, PANE_GAP))) ?? bounds
}
