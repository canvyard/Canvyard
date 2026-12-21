interface Point { x: number; y: number }
interface Bounds extends Point { w: number; h: number }

/** Place a fixed-size label along the arrow normal without covering either agent. */
export function arrowActivityOffset(middle: Point, normal: Point, obstacles: Bounds[], zoom: number, initialScreenOffset: number): number {
  const halfWidth = 93 / zoom, halfHeight = 26 / zoom // 182×40 label with horizontal/vertical clearance.
  const intervals = obstacles.flatMap(box => {
    let near = -Infinity, far = Infinity
    for (const [position, direction, low, high] of [
      [middle.x, normal.x, box.x - halfWidth, box.x + box.w + halfWidth],
      [middle.y, normal.y, box.y - halfHeight, box.y + box.h + halfHeight],
    ]) {
      if (Math.abs(direction!) < 1e-8) {
        if (position! < low! || position! > high!) return []
      } else {
        const a = (low! - position!) / direction!, b = (high! - position!) / direction!
        near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b))
      }
    }
    return near <= far && far >= 0 ? [{ near, far }] : []
  }).sort((a, b) => a.near - b.near)
  let distance = initialScreenOffset / zoom
  for (const interval of intervals) {
    if (distance >= interval.near && distance <= interval.far) distance = interval.far + 1 / zoom
  }
  return distance
}
