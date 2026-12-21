import type { Editor } from './editor.ts'
import { asObject, createBindingId, createShapeId, type Point, type TLBinding, type TLContent, type TLRecord, type TLShape } from './model.ts'

const clipboardKind = 'agentcanvas'
const clipboardVersion = 1

export async function handleNativeOrMenuCopy(editor: Editor): Promise<boolean> {
  try {
    const content = editor.getContentFromCurrentPage(editor.getSelectedShapeIds())
    if (!content) return false
    const copy = { editor, content }
    const transformed = editor.options?.onBeforeCopyToClipboard?.(copy) ?? content
    const resolved = await editor.resolveAssetsInContent(transformed)
    const clipboard = editor.getContainerWindow()?.navigator?.clipboard
    if (!clipboard) return false
    const raw = JSON.stringify({ kind: clipboardKind, version: clipboardVersion, content: resolved })
    if (clipboard.writeText) await clipboard.writeText(raw)
    else if (clipboard.write && typeof ClipboardItem !== 'undefined') {
      await clipboard.write([new ClipboardItem({ 'text/plain': new Blob([raw], { type: 'text/plain' }) })])
    } else return false
    return true
  } catch {
    return false
  }
}

function isShape(value: unknown): value is TLShape {
  const shape = asObject(value)
  return shape?.typeName === 'shape' && typeof shape.id === 'string' && shape.id.startsWith('shape:')
    && typeof shape.type === 'string' && typeof shape.parentId === 'string'
    && typeof shape.x === 'number' && Number.isFinite(shape.x)
    && typeof shape.y === 'number' && Number.isFinite(shape.y)
    && typeof shape.rotation === 'number' && Number.isFinite(shape.rotation)
    && typeof shape.index === 'string' && typeof shape.isLocked === 'boolean'
    && typeof shape.opacity === 'number' && Number.isFinite(shape.opacity)
    && !!asObject(shape.meta) && !!asObject(shape.props)
}

function isBinding(value: unknown): value is TLBinding {
  const binding = asObject(value)
  return binding?.typeName === 'binding' && typeof binding.type === 'string'
    && typeof binding.fromId === 'string' && typeof binding.toId === 'string'
    && !!asObject(binding.props) && !!asObject(binding.meta)
}

function isAsset(value: unknown): value is TLRecord {
  const asset = asObject(value)
  return asset?.typeName === 'asset' && typeof asset.id === 'string' && asset.id.startsWith('asset:')
}

function parseContent(raw: string): TLContent | undefined {
  try {
    const envelope = asObject(JSON.parse(raw))
    if (envelope?.kind !== clipboardKind || envelope.version !== clipboardVersion) return
    const content = asObject(envelope.content)
    if (!content) return
    const { shapes, bindings = [], assets, rootShapeIds } = content
    if (!Array.isArray(shapes) || !shapes.length || !shapes.every(isShape)
      || !Array.isArray(bindings) || !bindings.every(isBinding)
      || !Array.isArray(assets) || !assets.every(isAsset)
      || !Array.isArray(rootShapeIds) || !rootShapeIds.every(id => typeof id === 'string')) return
    return { shapes, bindings, assets, rootShapeIds }
  } catch {
    return
  }
}

export function pasteCanvasContent(editor: Editor, raw: string, point?: Point): boolean {
  if (editor.getIsReadonly()) return false
  const content = parseContent(raw)
  if (!content) return false

  const shapes = new Map(content.shapes.map(shape => [shape.id, shape]))
  if (shapes.size !== content.shapes.length) return false
  const roots = content.shapes.filter(shape => !shapes.has(shape.parentId))
  if (!roots.length) return false
  const connected = new Set(roots.map(shape => shape.id))
  for (const shape of content.shapes) {
    const ancestors = new Set<string>()
    let current = shape
    while (!connected.has(current.id)) {
      if (ancestors.has(current.id)) return false
      ancestors.add(current.id)
      current = shapes.get(current.parentId)!
    }
    for (const id of ancestors) connected.add(id)
  }

  const ids = new Map(content.shapes.map(shape => [shape.id, createShapeId()]))
  const min = roots.reduce<Point>((min, shape) => ({ x: Math.min(min.x, shape.x), y: Math.min(min.y, shape.y) }), roots[0]!)
  const offset = point ? { x: point.x - min.x, y: point.y - min.y } : { x: 32, y: 32 }
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return false
  const page = editor.getCurrentPageId()
  const copies = content.shapes.map(shape => {
    const parent = ids.get(shape.parentId)
    const copy = { ...shape, id: ids.get(shape.id)!, parentId: parent ?? page }
    if (!parent) {
      copy.x += offset.x
      copy.y += offset.y
    }
    if (shape.type === 'agent-box') {
      copy.props = { ...shape.props, sessionId: '', status: 'idle', lastPreview: '' }
      copy.meta = { ...shape.meta }
      delete copy.meta['subagentTaskId']
      delete copy.meta['subagentParentBoxId']
      delete copy.meta['nativeSubagent']
    }
    if (shape.type === 'frame') {
      copy.meta = { ...shape.meta }
      delete copy.meta['subcontextSlug']
    }
    return copy
  })
  const bindings = (content.bindings ?? []).flatMap(binding => {
    const fromId = ids.get(binding.fromId)
    const toId = ids.get(binding.toId)
    return fromId && toId ? [{ ...binding, id: createBindingId(), fromId, toId }] : []
  })
  const assets = content.assets.filter(asset => !editor.store.has(asset.id))
  editor.markHistoryStoppingPoint('paste')
  editor.run(() => {
    editor.store.put([...assets, ...copies, ...bindings])
    editor.select(...roots.map(root => ids.get(root.id)!))
  })
  return true
}
