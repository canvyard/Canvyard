import { widgetCardSize, type AgentStatus, type CliProvider } from '@canvyard/shared'

export type JsonValue = null | boolean | number | string | JsonObject | JsonValue[]
export interface JsonObject { [key: string]: JsonValue | undefined }

export type TLShapeId = string
export interface TLRecord {
  id: string
  typeName: string
  [key: string]: unknown
}

export interface Point { x: number; y: number }

export type TLDefaultColorStyle = 'black' | 'grey' | 'light-violet' | 'violet' | 'blue' | 'light-blue' | 'yellow' | 'orange' | 'green' | 'light-green' | 'light-red' | 'red' | 'white'

export interface AgentCardProps {
  w: number
  h: number
  title: string
  color: string
  status: AgentStatus
  sessionId: string
  lastPreview: string
  requirements: string
  provider: CliProvider | ''
  model: string
  reasoningEffort: string
  fallbackProvider: CliProvider | ''
  fallbackModel: string
  hermesProfile?: string
  fallbackHermesProfile?: string
  fallbackReasoningEffort: string
}
export interface WidgetBoxProps { w: number; h: number; widgetId: string; title: string; icon: string }
export interface FrameProps { w: number; h: number; name: string; color: string }
export interface ArrowProps {
  start: Point
  end: Point
  arrowheadStart: string
  arrowheadEnd: string
  color: string
  bend: number
  size: string
  dash: string
  fill: string
  font: string
  scale: number
  richText?: unknown
}

type ShapeProps = {
  'agent-box': AgentCardProps
  'widget-box': WidgetBoxProps
  frame: FrameProps
  arrow: ArrowProps
  note: { w: number; h: number; text?: string; color: string }
  text: { w: number; h: number; text?: string; color: string }
}

export interface TLShape<Type extends string = string> extends TLRecord, Point {
  typeName: 'shape'
  type: Type
  parentId: string
  rotation: number
  index: string
  isLocked: boolean
  opacity: number
  meta: JsonObject
  props: Type extends keyof ShapeProps ? { [Key in keyof ShapeProps[Type]]: ShapeProps[Type][Key] } : Record<string, unknown>
}

export type TLFrameShape = TLShape<'frame'>
export type TLArrowShape = TLShape<'arrow'>
export type TLShapePartial<Shape extends TLShape<string> = TLShape> = {
  id: Shape['id']
  type: Shape['type']
  props?: Partial<Shape['props']>
  parentId?: string
  x?: number
  y?: number
  rotation?: number
  index?: string
  isLocked?: boolean
  opacity?: number
  meta?: JsonObject
}

export interface TLBinding extends TLRecord {
  typeName: 'binding'
  type: string
  fromId: TLShapeId
  toId: TLShapeId
  props: Record<string, unknown>
  meta: JsonObject
}
export interface TLArrowBinding extends TLBinding {
  type: 'arrow'
  props: { terminal: 'start' | 'end'; normalizedAnchor: Point; isExact: boolean; isPrecise: boolean; snap?: string }
}

export interface TLContent {
  shapes: TLShape[]
  bindings?: TLBinding[]
  assets: TLRecord[]
  rootShapeIds: TLShapeId[]
  schema?: Record<string, unknown>
}

const DEFAULT_PROPS: ShapeProps = {
  'agent-box': {
    w: 320, h: 260, title: 'Agent Session', color: 'violet', status: 'idle', sessionId: '',
    lastPreview: '', requirements: '', provider: '', model: '', reasoningEffort: '',
    hermesProfile: '', fallbackHermesProfile: '', fallbackProvider: '', fallbackModel: '', fallbackReasoningEffort: '',
  },
  'widget-box': { w: 320, h: 180, widgetId: '', title: 'Widget', icon: '✨' },
  frame: { w: 560, h: 360, name: 'Sub-context', color: 'black' },
  note: { w: 200, h: 200, color: 'yellow' },
  text: { w: 240, h: 72, color: 'black' },
  arrow: {
    start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, arrowheadStart: 'none', arrowheadEnd: 'arrow',
    color: 'black', bend: 0, scale: 1, size: 'm', dash: 'draw', fill: 'none', font: 'draw',
  },
}

export const createShapeId = (id: string = crypto.randomUUID()): TLShapeId => `shape:${id}`
export const createBindingId = (id: string = crypto.randomUUID()): string => `binding:${id}`

export function readShape(record: TLRecord | undefined, defaultPage: string): TLShape | undefined {
  if (record?.typeName !== 'shape' || typeof record['type'] !== 'string') return undefined
  const props: Record<string, unknown> = { ...DEFAULT_PROPS[record['type'] as keyof ShapeProps], ...asObject(record['props']) }
  if (record['type'] === 'widget-box') Object.assign(props, widgetCardSize(props, asObject(record['meta'])?.['widgetBoxCollapsed'] === true))
  return {
    x: 0, y: 0, rotation: 0, index: 'a1', isLocked: false, opacity: 1, meta: {}, parentId: defaultPage,
    ...record,
    typeName: 'shape', type: record['type'],
    props,
  } as TLShape
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export class Box {
  x: number
  y: number
  w: number
  h: number
  constructor(x: number, y: number, w: number, h: number) {
    this.x = x
    this.y = y
    this.w = w
    this.h = h
  }
  get minX() { return this.x }
  get minY() { return this.y }
  get maxX() { return this.x + this.w }
  get maxY() { return this.y + this.h }
  get center() { return { x: this.x + this.w / 2, y: this.y + this.h / 2 } }
  clone() { return new Box(this.x, this.y, this.w, this.h) }
  containsPoint({ x, y }: Point) { return x >= this.minX && x <= this.maxX && y >= this.minY && y <= this.maxY }
  union(other: Box) {
    const x = Math.min(this.minX, other.minX), y = Math.min(this.minY, other.minY)
    return new Box(x, y, Math.max(this.maxX, other.maxX) - x, Math.max(this.maxY, other.maxY) - y)
  }
  static fromPoints(points: readonly Point[]) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y)
    const x = Math.min(...xs), y = Math.min(...ys)
    return new Box(x, y, Math.max(...xs) - x, Math.max(...ys) - y)
  }
}

export class Transform {
  x: number
  y: number
  rotation: number
  constructor(x = 0, y = 0, rotation = 0) {
    this.x = x
    this.y = y
    this.rotation = rotation
  }
  applyToPoint({ x, y }: Point): Point {
    const cos = Math.cos(this.rotation), sin = Math.sin(this.rotation)
    return { x: this.x + x * cos - y * sin, y: this.y + x * sin + y * cos }
  }
  clone() { return new Transform(this.x, this.y, this.rotation) }
  invert() {
    const inverted = new Transform(0, 0, -this.rotation)
    const origin = inverted.applyToPoint({ x: -this.x, y: -this.y })
    return new Transform(origin.x, origin.y, inverted.rotation)
  }
}
