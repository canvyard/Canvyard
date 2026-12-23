import { paneContextSlug, placePane } from '@canvyard/shared'
import { atom } from '../../state/reactive.ts'
import type { TLContent } from './model.ts'
import { defaultCanvasStyle, type CanvasToolStyle } from '../canvasStyles.ts'
import { lineGeometry } from '../lineGeometry.ts'
import {
  asObject, Box, createBindingId, createShapeId, readShape, Transform,
  type Point, type TLArrowBinding, type TLBinding, type TLRecord, type TLShape, type TLShapeId, type TLShapePartial,
} from './model.ts'

type Source = 'user' | 'remote'
type Scope = 'document' | 'session'
type Changes = {
  added: Record<string, TLRecord>
  updated: Record<string, [TLRecord, TLRecord]>
  removed: Record<string, TLRecord>
}
type ChangeEntry = { changes: Changes; source: Source }
type RecordChange = { before: TLRecord | undefined; after: TLRecord | undefined }
type History = Map<string, RecordChange>
type HistoryEntry = History[]
type ViewportHandler = (viewport: Viewport, duration?: number) => void | Promise<unknown>
type ZoomOptions = { targetZoom?: number; animation?: { duration: number } }
type InputState = { isDragging: boolean; isPanning: boolean; point: Point }
type InstanceState = { isReadonly: boolean; isFocused: boolean; isGridMode: boolean }

export interface Viewport { x: number; y: number; zoom: number }
export interface CanvasSession { pageId: string; viewport: Viewport; pageViewports?: Record<string, Viewport> }

function emptyChanges(): Changes {
  return { added: Object.create(null), updated: Object.create(null), removed: Object.create(null) }
}

class CanvasStore {
  readonly revision = atom('canvas records', 0)
  readonly schema: { serialize(): Record<string, unknown> }
  private records = new Map<string, TLRecord>()
  private listeners = new Set<{ callback: (entry: ChangeEntry) => void; source?: Source; scope?: Scope }>()
  private transaction: { source: Source; changes: History } | undefined
  onUserChanges: ((changes: History) => void) | undefined
  isReadonly: (() => boolean) | undefined

  constructor(records: readonly TLRecord[], schema: Record<string, unknown> | null | undefined) {
    for (const record of records) this.records.set(record.id, record)
    this.schema = { serialize: () => schema ?? { schemaVersion: 2, sequences: {} } }
  }

  get(id: string) { this.revision.get(); return this.records.get(id) }
  has(id: string) { this.revision.get(); return this.records.has(id) }
  allRecords() { this.revision.get(); return [...this.records.values()] }

  listen(callback: (entry: ChangeEntry) => void, options: { source?: Source; scope?: Scope } = {}) {
    const listener = { callback, ...options }
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(entry: ChangeEntry, scope: Scope) {
    for (const { callback, source, scope: filter } of [...this.listeners]) {
      if ((!source || source === entry.source) && (!filter || filter === scope)) callback(entry)
    }
  }

  sessionChanged() { this.emit({ source: 'user', changes: emptyChanges() }, 'session') }

  private commit(transaction: { source: Source; changes: History }) {
    const changes = emptyChanges()
    for (const [id, { before, after }] of transaction.changes) {
      if (before === after) transaction.changes.delete(id)
      else if (before && after) changes.updated[id] = [before, after]
      else if (after) changes.added[id] = after
      else if (before) changes.removed[id] = before
    }
    if (!transaction.changes.size) return
    if (transaction.source === 'user') this.onUserChanges?.(transaction.changes)
    this.revision.update(value => value + 1)
    this.emit({ source: transaction.source, changes }, 'document')
  }

  batch<T>(fn: () => T, source: Source = 'user'): T {
    const enclosing = this.transaction
    if (enclosing?.source === source || (enclosing?.source === 'remote' && source === 'user')) return fn()
    if (enclosing && enclosing.changes.size) {
      this.commit(enclosing)
      enclosing.changes = new Map()
    }
    const transaction = { source, changes: new Map<string, RecordChange>() }
    this.transaction = transaction
    try {
      return fn()
    } finally {
      this.transaction = enclosing
      this.commit(transaction)
    }
  }

  stopUserBatch() {
    const transaction = this.transaction
    if (transaction?.source !== 'user' || !transaction.changes.size) return
    const changes = transaction.changes
    transaction.changes = new Map()
    this.commit({ source: 'user', changes })
  }

  mergeRemoteChanges<T>(fn: () => T): T { return this.batch(fn, 'remote') }

  private write(id: string, after: TLRecord | undefined) {
    const transaction = this.transaction!
    if (transaction.source === 'user' && this.isReadonly?.()) return
    const previous = transaction.changes.get(id)
    const current = this.records.get(id)
    if (current === after) return
    transaction.changes.set(id, { before: previous ? previous.before : current, after })
    if (after) this.records.set(id, after)
    else this.records.delete(id)
  }

  put(records: readonly TLRecord[]) { this.batch(() => { for (const record of records) this.write(record.id, record) }) }
  remove(ids: readonly string[]) { this.batch(() => { for (const id of ids) this.write(id, undefined) }) }
}

// Undo fields changed by the local operation while retaining later remote writes.
function revertValue(current: unknown, from: unknown, to: unknown): unknown {
  if (Object.is(current, from)) return to
  if (Object.is(from, to)) return current
  const existing = asObject(current), before = asObject(from), after = asObject(to)
  if (!existing || !before || !after) return current
  const result = { ...existing }
  let changed = false
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const reverted = revertValue(existing[key], before[key], after[key])
    if (Object.is(reverted, existing[key])) continue
    changed = true
    if (reverted === undefined && !(key in after)) delete result[key]
    else result[key] = reverted
  }
  return changed ? result : current
}

const START_VIEWPORT = { x: 0, y: 0, zoom: 1 }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

function indexBefore(upper: string): string {
  const head = upper.charCodeAt(0)
  const length = head >= 97 && head <= 122 ? head - 95 : head >= 65 && head <= 90 ? 92 - head : 0
  if (!length || upper.length < length) return indexBetween('', upper)
  const integer = upper.slice(0, length)
  if (upper.length > length) return integer
  const digits = integer.slice(1).split('')
  for (let i = digits.length - 1; i >= 0; i--) {
    const digit = ALPHABET.indexOf(digits[i]!)
    if (digit > 0) {
      digits[i] = ALPHABET[digit - 1]!
      return integer[0] + digits.join('')
    }
    digits[i] = 'z'
  }
  if (head === 97) return 'Zz'
  if (head > 97) return String.fromCharCode(head - 1) + digits.slice(1).join('')
  if (head > 65) return String.fromCharCode(head - 1) + 'z' + digits.join('')
  return indexBetween('', upper)
}

function indexBetween(lower: string, upper: string): string {
  let prefix = ''
  for (let i = 0; i < upper.length; i++) {
    const lo = lower[i] === undefined ? -1 : ALPHABET.indexOf(lower[i]!)
    const hi = ALPHABET.indexOf(upper[i]!)
    if (hi - lo > 1) return prefix + ALPHABET[Math.ceil((lo + hi) / 2)]
    if (hi > lo && lower[i] !== undefined) return lower + 'V'
    prefix += upper[i]
  }
  return upper + 'V'
}

export class Editor {
  readonly store: CanvasStore
  private readonly sessionRevision = atom('canvas session', 0)
  private readonly defaultPage: string
  private pageId: string
  private viewport = START_VIEWPORT
  private readonly pageViewports = new Map<string, Viewport>()
  private viewportHandler: ViewportHandler | null = null
  private container: HTMLElement | null = null
  private observer: ResizeObserver | null = null
  private selected: TLShapeId[] = []
  private editing: TLShapeId | null = null
  private tool = 'select'
  private toolLocked = false
  private nextStyles = new Map<string,CanvasToolStyle>()
  private instance: InstanceState = { isReadonly: false, isFocused: false, isGridMode: true }
  private inputState: InputState = { isDragging: false, isPanning: false, point: { x: 0, y: 0 } }
  private historyMode = false
  private historyPoint = 0
  private historyGroup: HistoryEntry | undefined
  private undoEntries: HistoryEntry[] = []
  private redoEntries: HistoryEntry[] = []
  readonly inputs: { readonly isDragging: boolean; readonly isPanning: boolean; getCurrentPagePoint(): Point }
  readonly menus = { hasAnyOpenMenus: () => false }

  constructor(options: { records?: readonly TLRecord[]; schema?: Record<string, unknown> | null } = {}) {
    const records = [...(options.records ?? [])]
    const firstPage = records.filter(record => record.typeName === 'page')
      .sort((a, b) => compare(String(a['index'] ?? ''), String(b['index'] ?? '')))[0]
    const firstShapePage = records.find(record => record.typeName === 'shape' && typeof record['parentId'] === 'string' && record['parentId'].startsWith('page:'))?.['parentId']
    this.defaultPage = firstPage?.id ?? (typeof firstShapePage === 'string' ? firstShapePage : 'page:main')
    if (!firstPage) records.push({ id: this.defaultPage, typeName: 'page', name: 'Page 1', index: 'a1', meta: {} })
    if (!records.some(record => record.typeName === 'document')) {
      records.push({ id: 'document:document', typeName: 'document', name: '', gridSize: 10, meta: {} })
    }
    this.pageId = this.defaultPage
    this.store = new CanvasStore(records, options.schema)
    this.store.isReadonly = () => this.instance.isReadonly
    this.store.onUserChanges = changes => {
      if (this.historyMode) return
      if (this.historyGroup) {
        if (!this.historyGroup.length) this.undoEntries.push(this.historyGroup)
        this.historyGroup.push(changes)
      } else {
        this.undoEntries.push([changes])
      }
      this.redoEntries = []
    }
    const editor = this
    this.inputs = {
      get isDragging() { editor.sessionRevision.get(); return editor.inputState.isDragging },
      get isPanning() { editor.sessionRevision.get(); return editor.inputState.isPanning },
      getCurrentPagePoint() { editor.sessionRevision.get(); return editor.inputState.point },
    }
  }

  subscribe(listener: () => void) {
    const stopRecords = this.store.revision.subscribe(listener)
    const stopSession = this.sessionRevision.subscribe(listener)
    return () => { stopRecords(); stopSession() }
  }

  private refresh(save = false) {
    this.sessionRevision.update(value => value + 1)
    if (save) this.store.sessionChanged()
  }

  getSession(): CanvasSession {
    return { pageId: this.getCurrentPageId(), viewport: this.getViewport(), pageViewports: Object.fromEntries(this.pageViewports) }
  }

  loadSession(value: unknown) {
    const session = asObject(value)
    if (!session) return
    const pageId = session['pageId'] ?? session['currentPageId']
    if (typeof pageId === 'string' && this.store.get(pageId)?.typeName === 'page') this.pageId = pageId
    const applyViewport = (id: string, viewport: unknown) => {
      const rect = asObject(viewport)
      if (!rect) return
      const { x, y, zoom } = rect
      if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
        && typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0) this.pageViewports.set(id, { x, y, zoom })
    }
    const oldPageStates = session['pageStates']
    if (Array.isArray(oldPageStates)) {
      for (const entry of oldPageStates) {
        const state = asObject(entry), camera = asObject(state?.['camera'])
        if (!camera || typeof state?.['pageId'] !== 'string') continue
        const { x, y, z } = camera
        if (typeof x === 'number' && typeof y === 'number' && typeof z === 'number') applyViewport(state['pageId'], { x: x * z, y: y * z, zoom: z })
      }
    }
    for (const [id, viewport] of Object.entries(asObject(session['pageViewports']) ?? {})) applyViewport(id, viewport)
    applyViewport(this.pageId, session['viewport'])
    this.requestViewport(this.pageViewports.get(this.pageId) ?? START_VIEWPORT)
  }

  getCurrentPageId() { this.sessionRevision.get(); return this.pageId }
  setCurrentPage(id: string) {
    if (id === this.pageId || this.store.get(id)?.typeName !== 'page') return this
    this.pageViewports.set(this.pageId, this.viewport)
    this.pageId = id
    this.selected = []
    this.editing = null
    this.requestViewport(this.pageViewports.get(id) ?? START_VIEWPORT)
    this.refresh(true)
    return this
  }

  getShape<Shape extends TLShape = TLShape>(shape: TLShapeId | TLShape): Shape | undefined {
    return readShape(this.store.get(typeof shape === 'string' ? shape : shape.id), this.defaultPage) as Shape | undefined
  }

  isShapeOfType<Type extends string>(shape: TLShape | undefined, type: Type): shape is TLShape<Type> {
    return shape?.type === type
  }

  getSortedChildIdsForParent(parent: string) {
    return this.store.allRecords().map(record => readShape(record, this.defaultPage))
      .filter((shape): shape is TLShape => shape?.parentId === parent)
      .sort((a, b) => compare(a.index, b.index) || compare(a.id, b.id)).map(shape => shape.id)
  }

  visitDescendants(parent: string, visit: (id: TLShapeId) => boolean | void) {
    const children = new Map<string, TLShape[]>()
    for (const record of this.store.allRecords()) {
      const shape = readShape(record, this.defaultPage)
      if (!shape) continue
      const siblings = children.get(shape.parentId) ?? []
      siblings.push(shape)
      children.set(shape.parentId, siblings)
    }
    const visited = new Set([parent])
    const walk = (id: string) => {
      const siblings = children.get(id)
      if (!siblings) return
      siblings.sort((a, b) => compare(a.index, b.index) || compare(a.id, b.id))
      for (const child of siblings) {
        if (visited.has(child.id)) continue
        visited.add(child.id)
        if (visit(child.id) !== false) walk(child.id)
      }
    }
    walk(parent)
  }

  private lineage(value: TLShapeId | TLShape) {
    const shapes: TLShape[] = []
    const visited = new Set<string>()
    let shape = typeof value === 'string' ? this.getShape(value) : value
    while (shape && !visited.has(shape.id)) {
      visited.add(shape.id)
      shapes.push(shape)
      shape = this.getShape(shape.parentId)
    }
    return shapes
  }

  getAncestorPageId(shape: TLShapeId | TLShape) {
    const parent = this.lineage(shape).at(-1)?.parentId
    return parent && this.store.get(parent)?.typeName === 'page' ? parent : undefined
  }

  hasAncestor(shape: TLShapeId | TLShape, ancestor: string) {
    return this.lineage(shape).some(record => record.parentId === ancestor)
  }

  isShapeOrAncestorLocked(shape: TLShapeId | TLShape) { return this.lineage(shape).some(record => record.isLocked) }

  getCurrentPageShapes() {
    const shapes: TLShape[] = []
    this.visitDescendants(this.getCurrentPageId(), id => {
      const shape = this.getShape(id)
      if (shape) shapes.push(shape)
    })
    return shapes
  }

  getBindingsFromShape(shape: TLShape | TLShapeId, type: 'arrow'): TLArrowBinding[]
  getBindingsFromShape(shape: TLShape | TLShapeId, type?: string): TLBinding[]
  getBindingsFromShape(shape: TLShape | TLShapeId, type?: string) {
    const id = typeof shape === 'string' ? shape : shape.id
    return this.store.allRecords().filter((record): record is TLBinding => record.typeName === 'binding' && record['fromId'] === id && (!type || record['type'] === type))
  }

  getShapePageTransform(shape: TLShapeId | TLShape): Transform {
    let transform = new Transform()
    for (const ancestor of this.lineage(shape).reverse()) {
      const position = transform.applyToPoint(ancestor)
      transform = new Transform(position.x, position.y, transform.rotation + ancestor.rotation)
    }
    return transform
  }

  getShapeGeometry(shape: TLShape | TLShapeId): { bounds: Box } {
    const record = typeof shape === 'string' ? this.getShape(shape) : shape
    if (!record) return { bounds: new Box(0, 0, 0, 0) }
    const { props } = record
    if(record.type==='line')return {bounds:lineGeometry(record).bounds}
    if (record.type === 'arrow') {
      const arrow = record as TLShape<'arrow'>
      return { bounds: Box.fromPoints([arrow.props.start, arrow.props.end]) }
    }
    return { bounds: new Box(0, 0, typeof props['w'] === 'number' ? props['w'] : 100, typeof props['h'] === 'number' ? props['h'] : 100) }
  }

  getShapePageBounds(shape: TLShape | TLShapeId): Box | undefined {
    const record = typeof shape === 'string' ? this.getShape(shape) : shape
    if (!record) return undefined
    if (record.type === 'group') {
      const bounds = this.getSortedChildIdsForParent(record.id)
        .filter(id => id !== record.id && !this.hasAncestor(record, id))
        .map(id => this.getShapePageBounds(id)).filter((box): box is Box => box !== undefined)
      if (bounds.length) return bounds.reduce((a, b) => a.union(b))
    }
    const { bounds } = this.getShapeGeometry(record)
    const transform = this.getShapePageTransform(record)
    return Box.fromPoints([
      { x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY }, { x: bounds.minX, y: bounds.maxY },
    ].map(point => transform.applyToPoint(point)))
  }

  getShapeAtPoint(point: Point, options: { margin?: number; hitInside?: boolean } = {}) {
    const margin = options.margin ?? 0
    return this.getCurrentPageShapes().reverse().find(shape => {
      const bounds = this.getShapePageBounds(shape)
      return bounds && new Box(bounds.x - margin, bounds.y - margin, bounds.w + 2 * margin, bounds.h + 2 * margin).containsPoint(point)
    })
  }

  getShapeUtil(_shape: TLShape) {
    return { getText: (shape: TLShape) => {
      const text = shape.props['text']
      return typeof text === 'string' ? text : ''
    } }
  }

  private nextIndex(parent: string) {
    const last = this.getSortedChildIdsForParent(parent).at(-1)
    return last ? (this.getShape(last)?.index ?? 'a1') + 'V' : 'a1'
  }

  createShape<Shape extends TLShape = TLShape>(shape: TLShapePartial<Shape>) {
    if (this.getIsReadonly() || this.store.has(shape.id)) return this
    const parentId = shape.parentId ?? this.getCurrentPageId()
    const result = readShape({ ...shape, parentId, typeName: 'shape', index: shape.index ?? this.nextIndex(parentId) }, this.defaultPage)
    if (result) this.store.put([result])
    return this
  }

  createShapes<Shape extends TLShape = TLShape>(shapes: readonly TLShapePartial<Shape>[]) {
    return this.run(() => { for (const shape of shapes) this.createShape(shape) })
  }

  updateShape<Shape extends TLShape = TLShape>(change: TLShapePartial<Shape>) {
    return this.writeShapeUpdate(change)
  }

  private writeShapeUpdate<Shape extends TLShape>(change: TLShapePartial<Shape>, preserveLockedChildren = false) {
    if (this.getIsReadonly()) return this
    const record = this.store.get(change.id)
    const shape = this.getShape(change.id)
    if (!record || !shape || shape.type !== change.type) return this
    if (!preserveLockedChildren) {
      const lockedAncestor = this.lineage(shape).slice(1).some(parent => parent.isLocked)
      const unlockOnly = change.isLocked === false && Object.keys(change).every(key => key === 'id' || key === 'type' || key === 'isLocked')
      if (lockedAncestor || (shape.isLocked && !unlockOnly)) return this
    }
    if (Object.entries(change).every(([key, value]) => key === 'props'
      ? Object.entries(asObject(value) ?? {}).every(([prop, next]) => Object.is(shape.props[prop], next))
      : Object.is(shape[key], value))) return this
    const next = { ...record, ...change, ...(change.props ? { props: { ...shape.props, ...change.props } } : {}) }
    this.store.put([shape.type === 'widget-box' ? readShape(next, this.defaultPage)! : next])
    return this
  }

  updateShapes<Shape extends TLShape = TLShape>(shapes: readonly TLShapePartial<Shape>[]) {
    return this.run(() => { for (const shape of shapes) this.updateShape(shape) })
  }

  createBindings<Binding extends TLBinding = TLBinding>(bindings: readonly (Pick<Binding, 'type' | 'fromId' | 'toId' | 'props'> & Partial<Pick<Binding, 'id' | 'meta'>>)[]) {
    if (this.getIsReadonly()) return this
    this.store.put(bindings.map(binding => ({ ...binding, id: binding.id ?? createBindingId(), typeName: 'binding', meta: binding.meta ?? {} })))
    return this
  }

  deleteBindings(ids: readonly string[]) {
    if (!this.getIsReadonly()) this.store.remove(ids.filter(id => this.store.get(id)?.typeName === 'binding'))
    return this
  }

  deleteShapes(shapes: TLShapeId[] | TLShape[]) {
    if (this.getIsReadonly()) return this
    const ids = new Set<string>()
    for (const item of shapes) {
      const id = typeof item === 'string' ? item : item.id
      if (!this.getShape(id) || this.isShapeOrAncestorLocked(id)) continue
      ids.add(id)
      this.visitDescendants(id, child => { ids.add(child) })
    }
    const bindings = this.store.allRecords().filter(record => record.typeName === 'binding'
      && (ids.has(String(record['fromId'])) || ids.has(String(record['toId']))))
    this.store.remove([...ids, ...bindings.map(binding => binding.id)])
    return this
  }

  reparentShapes(shapes: readonly (TLShape | TLShapeId)[], parentId: string, index?: string) {
    if (this.getIsReadonly() || (!this.getShape(parentId) && this.store.get(parentId)?.typeName !== 'page')) return this
    const requestedIds = new Set(shapes.map(item => typeof item === 'string' ? item : item.id))
    const records = [...requestedIds].map(id => this.getShape(id)).filter((shape): shape is TLShape =>
      !!shape && shape.id !== parentId && !this.hasAncestor(parentId, shape.id)
      && !this.lineage(shape).slice(1).some(parent => requestedIds.has(parent.id)))
    if (!records.length) return this
    const parentTransform = this.getShapePageTransform(parentId)
    const inverse = parentTransform.invert()
    const siblings = this.getSortedChildIdsForParent(parentId).filter(id => !requestedIds.has(id))
      .map(id => this.getShape(id)!)
    let lower = index ?? siblings.at(-1)?.index
    const upper = index === undefined ? undefined : siblings.find(shape => shape.index > index)?.index
    const changes = records.map(record => {
      const transform = this.getShapePageTransform(record)
      const position = inverse.applyToPoint(transform)
      lower = lower ? upper ? indexBetween(lower, upper) : lower + 'V' : 'a1'
      return { id: record.id, type: record.type, parentId, ...position, rotation: transform.rotation - parentTransform.rotation, index: lower }
    })
    return this.run(() => {
      for (const change of changes) this.writeShapeUpdate(change, true)
    })
  }

  duplicateShapes(ids: TLShapeId[]) {
    const content = this.getContentFromCurrentPage(ids)
    if (!content || this.getIsReadonly()) return this
    const remap = new Map(content.shapes.map(shape => [shape.id, createShapeId()]))
    const roots = new Set(content.rootShapeIds)
    return this.run(() => {
      for (const shape of content.shapes) {
        const original = this.getShape(shape.id)!
        const id = remap.get(shape.id)!
        const props = { ...original.props }
        const meta = { ...original.meta }
        if (original.type === 'agent-box') {
          Object.assign(props, { sessionId: '', status: 'idle', lastPreview: '' })
          delete meta['subagentTaskId']
          delete meta['subagentParentBoxId']
          delete meta['nativeSubagent']
        }
        const parentId = remap.get(original.parentId) ?? original.parentId
        const parentTransform = this.getShapePageTransform(parentId)
        const nudge = roots.has(shape.id) ? new Transform(0, 0, -parentTransform.rotation).applyToPoint({ x: 24, y: 24 }) : { x: 0, y: 0 }
        let position = { x: original.x + nudge.x, y: original.y + nudge.y }
        if (original.type === 'frame') {
          meta['subcontextSlug'] = paneContextSlug(id)
          const pageOrigin = parentTransform.applyToPoint(position)
          const originalOrigin = this.getShapePageTransform(original)
          const originalBounds = this.getShapePageBounds(original)!
          const proposed = new Box(
            originalBounds.x + pageOrigin.x - originalOrigin.x, originalBounds.y + pageOrigin.y - originalOrigin.y,
            originalBounds.w, originalBounds.h,
          )
          const peers = this.getCurrentPageShapes().filter(peer => peer.type === 'frame').map(peer => this.getShapePageBounds(peer)!)
          const placed = placePane(proposed, peers)
          position = parentTransform.invert().applyToPoint({
            x: pageOrigin.x + placed.x - proposed.x, y: pageOrigin.y + placed.y - proposed.y,
          })
        }
        this.createShape({ ...original, props, meta, id, parentId, ...position, index: this.nextIndex(parentId) })
      }
      this.createBindings(content.bindings.map(binding => ({
        ...binding, id: createBindingId(), fromId: remap.get(binding.fromId)!, toId: remap.get(binding.toId)!,
      })))
      this.select(...content.rootShapeIds.map(id => remap.get(id)!))
    })
  }

  groupShapes(ids: TLShapeId[]) {
    const shapes = ids.map(id => this.getShape(id)).filter((shape): shape is TLShape =>
      !!shape && shape.type !== 'frame' && !this.isShapeOrAncestorLocked(shape))
    const roots = shapes.filter(shape => !shapes.some(parent => parent !== shape && this.hasAncestor(shape, parent.id)))
    if (roots.length < 2 || this.getIsReadonly()) return this
    const bounds = roots.map(shape => this.getShapePageBounds(shape)!).reduce((a, b) => a.union(b))
    const parentId = roots.every(shape => shape.parentId === roots[0]!.parentId) ? roots[0]!.parentId : this.getCurrentPageId()
    const position = this.getShapePageTransform(parentId).invert().applyToPoint(bounds)
    const group = createShapeId()
    return this.run(() => {
      this.createShape({ id: group, type: 'group', parentId, ...position })
      this.reparentShapes(roots, group)
      this.select(group)
    })
  }

  ungroupShapes(ids: TLShapeId[]) {
    return this.run(() => {
      const selected: TLShapeId[] = []
      for (const id of ids) {
        const group = this.getShape(id)
        if (!group || group.type !== 'group' || this.isShapeOrAncestorLocked(group) || this.getIsReadonly()) continue
        const children = this.getSortedChildIdsForParent(id)
        this.reparentShapes(children, group.parentId, group.index)
        this.deleteShapes([id])
        selected.push(...children)
      }
      if (selected.length) this.select(...selected)
    })
  }

  sendToBack(ids: TLShapeId[]) {
    const groups = new Map<string, TLShape[]>()
    for (const id of ids) {
      const shape = this.getShape(id)
      if (!shape) continue
      const group = groups.get(shape.parentId) ?? []
      group.push(shape)
      groups.set(shape.parentId, group)
    }
    return this.run(() => {
      for (const [parentId, shapes] of groups) {
        const excluded = new Set(shapes.map(shape => shape.id))
        const front = this.getSortedChildIdsForParent(parentId).find(id => !excluded.has(id))
        const upper = front ? this.getShape(front)!.index : undefined
        let next = upper ?? 'a1'
        for (const shape of shapes.sort((a, b) => compare(b.index, a.index))) {
          next = indexBefore(next)
          this.updateShape({ id: shape.id, type: shape.type, index: next })
        }
      }
    })
  }

  run(fn: () => void, options: { history?: 'ignore' | 'record' } = {}) {
    const previous = this.historyMode
    if (options.history === 'ignore') this.historyMode = true
    try { this.store.batch(fn) } finally { this.historyMode = previous }
    return this
  }

  markHistoryStoppingPoint(name = 'canvas edit') {
    this.store.stopUserBatch()
    return `${name}:${++this.historyPoint}`
  }
  beginHistoryGroup(name?: string) {
    this.endHistoryGroup()
    this.markHistoryStoppingPoint(name)
    if (!this.getIsReadonly()) this.historyGroup = []
    return this
  }

  endHistoryGroup() {
    this.store.stopUserBatch()
    this.historyGroup = undefined
    return this
  }

  getCanUndo() { this.store.revision.get(); return this.undoEntries.length > 0 && !this.getIsReadonly() }
  getCanRedo() { this.store.revision.get(); return this.redoEntries.length > 0 && !this.getIsReadonly() }

  private applyHistory(from: HistoryEntry[], to: HistoryEntry[]) {
    if (this.getIsReadonly()) return this
    this.endHistoryGroup()
    const entry = from.pop()
    if (!entry) return this
    const inverse: HistoryEntry = []
    return this.run(() => {
      // Reverse each commit in the group separately. Remote fields written between
      // commits then interrupt a local change chain at the correct value.
      for (const changes of [...entry].reverse()) {
        const applied: History = new Map()
        for (const [id, { before, after }] of changes) {
          const current = this.store.get(id)
          const replacement = (before === undefined && after !== undefined) ? undefined
            : revertValue(current, after, before) as TLRecord | undefined
          if (replacement === current) continue
          applied.set(id, { before: current, after: replacement })
          if (replacement) this.store.put([replacement])
          else this.store.remove([id])
        }
        if (applied.size) inverse.push(applied)
      }
      if (inverse.length) to.push(inverse)
    }, { history: 'ignore' })
  }

  undo() { return this.applyHistory(this.undoEntries, this.redoEntries) }
  redo() { return this.applyHistory(this.redoEntries, this.undoEntries) }

  getSelectedShapeIds() {
    this.sessionRevision.get()
    return this.selected.filter(id => this.getAncestorPageId(id) === this.getCurrentPageId())
  }
  getSelectedShapes() { return this.getSelectedShapeIds().map(id => this.getShape(id)!) }
  select(...ids: TLShapeId[]) {
    const next = [...new Set(ids)].filter(id => this.getAncestorPageId(id) === this.getCurrentPageId())
    if (next.length !== this.selected.length || next.some((id, i) => id !== this.selected[i])) {
      this.selected = next
      this.refresh()
    }
    return this
  }
  getEditingShapeId() { this.sessionRevision.get(); return this.editing && this.getShape(this.editing) ? this.editing : null }
  setEditingShape(id: TLShapeId | null) {
    if (this.editing !== id && (!id || !this.getIsReadonly())) {
      this.editing = id
      this.refresh()
    }
    return this
  }

  getCurrentToolId() { this.sessionRevision.get(); return this.tool }
  getIsToolLocked() { this.sessionRevision.get(); return this.toolLocked }
  setToolLocked(locked: boolean) { if(this.toolLocked!==locked){this.toolLocked=locked;this.refresh()} return this }
  getStyleForNextShape(tool = this.tool) {
    this.sessionRevision.get()
    return this.nextStyles.get(tool)??defaultCanvasStyle(tool)
  }
  setStyleForNextShape(style: Partial<CanvasToolStyle>, tool = this.tool) {
    if(!this.getIsReadonly()){this.nextStyles.set(tool,{...this.getStyleForNextShape(tool),...style});this.refresh()}
    return this
  }
  isIn(tool: string) { return this.getCurrentToolId() === tool || this.getCurrentToolId().startsWith(tool + '.') }
  setCurrentTool(tool: string) {
    if (this.tool !== tool) { this.tool = tool; this.refresh() }
    return this
  }
  complete() { return this.setEditingShape(null) }
  cancel() { this.endHistoryGroup(); return this.complete().setInputState({ isDragging: false, isPanning: false }) }
  getInstanceState() { this.sessionRevision.get(); return this.instance }
  getIsReadonly() { return this.getInstanceState().isReadonly }
  updateInstanceState(state: Partial<InstanceState>) {
    if (Object.entries(state).some(([key, value]) => this.instance[key as keyof InstanceState] !== value)) {
      this.instance = { ...this.instance, ...state }
      this.refresh()
    }
    return this
  }

  setInputState(state: Partial<InputState>) {
    if (Object.entries(state).some(([key, value]) => this.inputState[key as keyof InputState] !== value)) {
      const interactionsChanged = (state.isDragging !== undefined && state.isDragging !== this.inputState.isDragging)
        || (state.isPanning !== undefined && state.isPanning !== this.inputState.isPanning)
      this.inputState = { ...this.inputState, ...state }
      if (interactionsChanged) this.refresh()
    }
    return this
  }

  markEventAsHandled(event: object) { this.handledEvents.add(event) }
  isEventHandled(event: object) { return this.handledEvents.has(event) }
  private readonly handledEvents = new WeakSet<object>()

  attachContainer(element: HTMLElement | null) {
    if (this.container === element) return
    this.observer?.disconnect()
    this.container = element
    this.observer = element && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.refresh()) : null
    if (element) this.observer?.observe(element)
    this.refresh()
  }

  getContainer() {
    if (!this.container) throw new Error('Canvas container is not attached')
    return this.container
  }

  getContainerWindow() { return this.getContainer().ownerDocument.defaultView ?? window }

  readonly options: { onBeforeCopyToClipboard?: (data: { editor: Editor; content: TLContent }) => TLContent } = {}

  getContentFromCurrentPage(shapes: TLShapeId[] | TLShape[]) {
    const ids = new Set(shapes.map(shape => typeof shape === 'string' ? shape : shape.id).filter(id => this.getAncestorPageId(id) === this.getCurrentPageId()))
    if (!ids.size) return undefined
    const rootShapeIds = [...ids].filter(id => !this.lineage(id).slice(1).some(parent => ids.has(parent.id)))
    for (const id of rootShapeIds) this.visitDescendants(id, child => { ids.add(child) })
    const copied = [...ids].map(id => {
      const shape = this.getShape(id)!
      if (!rootShapeIds.includes(id)) return shape
      const { x, y, rotation } = this.getShapePageTransform(shape)
      return { ...shape, parentId: this.getCurrentPageId(), x, y, rotation }
    })
    const assets = new Set(copied.map(shape => shape.props['assetId']).filter((id): id is string => typeof id === 'string'))
    return {
      shapes: copied, rootShapeIds, schema: this.store.schema.serialize(),
      assets: this.store.allRecords().filter(record => record.typeName === 'asset' && assets.has(record.id)),
      bindings: this.store.allRecords().filter((record): record is TLBinding => record.typeName === 'binding'
        && ids.has(String(record['fromId'])) && ids.has(String(record['toId']))),
    }
  }

  async resolveAssetsInContent(content: TLContent) { return content }

  getViewport() { this.sessionRevision.get(); return this.viewport }
  getZoomLevel() { return this.getViewport().zoom }
  setViewportHandler(handler: ViewportHandler | null) { this.viewportHandler = handler }
  setViewport(viewport: Viewport) {
    if (!Number.isFinite(viewport.x) || !Number.isFinite(viewport.y) || !Number.isFinite(viewport.zoom) || viewport.zoom <= 0) return this
    if (viewport.x !== this.viewport.x || viewport.y !== this.viewport.y || viewport.zoom !== this.viewport.zoom) {
      this.viewport = { ...viewport }
      this.refresh(true)
    }
    return this
  }

  private requestViewport(viewport: Viewport, duration?: number) {
    this.setViewport(viewport)
    void this.viewportHandler?.(viewport, duration)
  }

  panTo(point: Point) {
    this.requestViewport({ ...this.getViewport(), x: point.x, y: point.y })
    return this
  }

  getViewportScreenBounds() {
    this.sessionRevision.get()
    const rect = this.container?.getBoundingClientRect()
    return rect ? new Box(rect.left, rect.top, rect.width, rect.height) : new Box(0, 0, 0, 0)
  }

  getViewportPageBounds() {
    const { x, y, zoom } = this.getViewport()
    const { w, h } = this.getViewportScreenBounds()
    return new Box(-x / zoom, -y / zoom, w / zoom, h / zoom)
  }

  pageToScreen(point: Point) {
    const { x, y, zoom } = this.getViewport()
    const screen = this.getViewportScreenBounds()
    return { x: screen.x + x + point.x * zoom, y: screen.y + y + point.y * zoom }
  }

  screenToPage(point: Point) {
    const { x, y, zoom } = this.getViewport()
    const screen = this.getViewportScreenBounds()
    return { x: (point.x - screen.x - x) / zoom, y: (point.y - screen.y - y) / zoom }
  }

  zoomToBounds(bounds: Box, options: ZoomOptions = {}) {
    const screen = this.getViewportScreenBounds()
    if (!screen.w || !screen.h) return this
    const fit = Math.min(Math.max(1, screen.w - 96) / Math.max(1, bounds.w), Math.max(1, screen.h - 96) / Math.max(1, bounds.h))
    const zoom = Math.max(.1, Math.min(4, fit, options.targetZoom ?? Infinity))
    this.requestViewport({ x: screen.w / 2 - bounds.center.x * zoom, y: screen.h / 2 - bounds.center.y * zoom, zoom }, options.animation?.duration)
    return this
  }

  private zoomAroundCenter(zoom: number) {
    const center = this.getViewportPageBounds().center
    const { w, h } = this.getViewportScreenBounds()
    this.requestViewport({ x: w / 2 - center.x * zoom, y: h / 2 - center.y * zoom, zoom }, 150)
    return this
  }

  zoomIn() { return this.zoomAroundCenter(Math.min(4, this.getZoomLevel() * 1.25)) }
  zoomOut() { return this.zoomAroundCenter(Math.max(.1, this.getZoomLevel() / 1.25)) }
  resetZoom() { return this.zoomAroundCenter(1) }

  zoomToFit(options?: ZoomOptions) {
    const bounds = this.getCurrentPageShapes().map(shape => this.getShapePageBounds(shape)).filter((box): box is Box => box !== undefined)
    if (bounds.length) this.zoomToBounds(bounds.reduce((a, b) => a.union(b)), options)
    return this
  }

  zoomToSelection(options?: ZoomOptions) {
    const bounds = this.getSelectedShapes().map(shape => this.getShapePageBounds(shape)).filter((box): box is Box => box !== undefined)
    if (bounds.length) this.zoomToBounds(bounds.reduce((a, b) => a.union(b)), options)
    return this
  }
}
