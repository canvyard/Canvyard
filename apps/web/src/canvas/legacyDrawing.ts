import { asObject, type Point } from './engine/model.ts'

function readPoint(value: unknown): Point | undefined {
  const point = asObject(value)
  if (typeof point?.x !== 'number' || typeof point.y !== 'number') return
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y } : undefined
}

function halfFloat(data: DataView, offset: number): number {
  const bits = data.getUint16(offset, true)
  const sign = bits >= 0x8000 ? -1 : 1
  const exponent = (bits >> 10) & 31
  const fraction = (bits & 1023) / 1024
  if (exponent === 31) return NaN
  if (exponent === 0) return sign * fraction * 2 ** -14
  return sign * (1 + fraction) * 2 ** (exponent - 15)
}

function readEncodedPath(encoded: string, dimensions: number, deltaEncoded: boolean): Point[] {
  try {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
    const data = new DataView(bytes.buffer)
    const headerSize = deltaEncoded ? dimensions * 4 : 0
    const stride = dimensions * 2
    if (!data.byteLength || data.byteLength < headerSize || (data.byteLength - headerSize) % stride) return []

    let x = 0
    let y = 0
    const result: Point[] = []
    // Modern paths start with absolute Float32 coordinates, then use Float16 deltas.
    // Older "points" strings store absolute Float16 coordinates throughout.
    if (deltaEncoded) {
      x = data.getFloat32(0, true)
      y = data.getFloat32(4, true)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return []
      result.push({ x, y })
    }
    for (let offset = headerSize; offset < data.byteLength; offset += stride) {
      const nextX = halfFloat(data, offset)
      const nextY = halfFloat(data, offset + 2)
      x = (deltaEncoded ? x : 0) + nextX
      y = (deltaEncoded ? y : 0) + nextY
      if (!Number.isFinite(x) || !Number.isFinite(y)) return []
      result.push({ x, y })
    }
    return result
  } catch {
    return []
  }
}

function pointsFromValues(values: readonly unknown[]): Point[] {
  return values.map(readPoint).filter((point): point is Point => point !== undefined)
}

function orderedLinePoints(value: unknown): Point[] {
  const entries = Object.entries(asObject(value) ?? {})
  const indexed = entries.map(([key, point]) => {
    const index = asObject(point)?.index
    return { point, index: typeof index === 'string' ? index : key }
  })
  indexed.sort((a, b) => a.index < b.index ? -1 : a.index > b.index ? 1 : 0)
  return pointsFromValues(indexed.map(({ point }) => point))
}

export function drawingPaths(shape: { type: string; props: Record<string, unknown> }): Point[][] {
  if (shape.type === 'line') {
    const points = shape.props.points ?? shape.props.handles
    const path = Array.isArray(points) ? pointsFromValues(points) : orderedLinePoints(points)
    return path.length ? [path] : []
  }
  if (shape.type !== 'draw' && shape.type !== 'highlight') return []
  const segments = shape.props.segments
  if (!Array.isArray(segments)) return []
  return segments.map(segment => {
    const fields = asObject(segment)
    if (typeof fields?.path === 'string') return readEncodedPath(fields.path, fields.dim === 2 ? 2 : 3, true)
    const points = fields?.points
    if (typeof points === 'string') return readEncodedPath(points, 3, false)
    return Array.isArray(points) ? pointsFromValues(points) : []
  }).filter(path => path.length > 0)
}
