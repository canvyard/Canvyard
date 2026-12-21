import { handleNativeOrMenuCopy, type Editor, type TLContent, type TLShape, type TLShapeId } from './engine/index.ts'

export interface CanvasDeletionPlan {
  requestedIds: TLShapeId[]
  items: { id: TLShapeId; label: string }[]
  preservedCount: number
  cut: boolean
}

function shapeLabel(editor: Editor, shape: TLShape): string {
  const type = shape.type === 'frame' ? 'Context Pane'
    : shape.type === 'agent-box' ? 'Agent card'
      : shape.type === 'widget-box' ? 'Widget' : shape.type[0]!.toUpperCase() + shape.type.slice(1)
  const props = shape.props as Record<string, unknown>
  const name = props['title'] || props['name'] || editor.getShapeUtil(shape).getText(shape)
  return name && typeof name === 'string' ? `${type}: ${name}` : type
}

export function planCanvasDeletion(editor: Editor, requestedIds: TLShapeId[], cut = false): CanvasDeletionPlan {
  const ids = [...new Set(requestedIds)].filter(id => editor.getShape(id) && !editor.isShapeOrAncestorLocked(id))
  const removed = new Set<TLShapeId>()
  const visit = (id: TLShapeId) => {
    if (removed.has(id)) return
    const shape = editor.getShape(id)
    if (!shape) return
    removed.add(id)
    // A context scope is independent of its contents. Groups still delete as a unit.
    if (shape.type !== 'frame') editor.getSortedChildIdsForParent(id).forEach(visit)
  }
  ids.forEach(visit)
  const preserved = new Set<TLShapeId>()
  for (const id of removed) {
    if (editor.getShape(id)?.type !== 'frame') continue
    editor.visitDescendants(id, childId => { if (!removed.has(childId)) preserved.add(childId) })
  }
  return {
    requestedIds: ids,
    items: [...removed].map(id => ({ id, label: shapeLabel(editor, editor.getShape(id)!) })),
    preservedCount: preserved.size,
    cut,
  }
}

export function applyCanvasDeletion(editor: Editor, plan: CanvasDeletionPlan, deleteShapes: (ids: TLShapeId[]) => void = ids => editor.deleteShapes(ids)) {
  if (editor.getIsReadonly()) return
  const removed = new Set(plan.items.map(item => item.id))
  editor.markHistoryStoppingPoint(plan.cut ? 'cut canvas items' : 'delete canvas items')
  editor.run(() => {
    for (const id of removed) {
      const pane = editor.getShape(id)
      if (pane?.type !== 'frame') continue
      let parentId = pane.parentId
      while (removed.has(parentId as TLShapeId)) {
        const parent = editor.getShape(parentId as TLShapeId)
        if (!parent) break
        parentId = parent.parentId
      }
      // reparentShapes retains page position, rotation, and bindings, including locked children.
      const survivors = editor.getSortedChildIdsForParent(id).filter(childId => !removed.has(childId))
      editor.reparentShapes(survivors, parentId, pane.index)
    }
    deleteShapes(plan.requestedIds)
  })
}

const controllers = new WeakMap<Editor, ReturnType<typeof installCanvasDeletion>>()

export function requestCanvasDeletion(editor: Editor, ids: TLShapeId[], cut = false) {
  controllers.get(editor)?.request(ids, cut)
}

export function canvasClipboardContent(editor: Editor, content: TLContent): TLContent {
  return controllers.get(editor)?.clipboardContent(content) ?? content
}

/** Route deletion gestures through a reviewable confirmation. */
export function installCanvasDeletion(editor: Editor, onChange: (plan: CanvasDeletionPlan | null) => void) {
  const originalDelete = editor.deleteShapes
  const deleteIds = (ids: TLShapeId[]) => originalDelete.bind(editor)(ids)
  let pending: CanvasDeletionPlan | null = null
  let disposed = false
  let copying = false
  const request = (ids: TLShapeId[], cut = false) => {
    if (pending || editor.getIsReadonly()) return
    const plan = planCanvasDeletion(editor, ids, cut)
    if (!plan.items.length) return
    pending = plan
    onChange(plan)
  }
  const guardedDelete: Editor['deleteShapes'] = (shapes: TLShapeId[] | TLShape[]) => {
    if (editor.isIn('eraser')) {
      request(shapes.map(shape => typeof shape === 'string' ? shape : shape.id))
      return editor
    }
    return deleteIds(shapes.map(shape => typeof shape === 'string' ? shape : shape.id))
  }
  editor.deleteShapes = guardedDelete

  const onCut = (event: ClipboardEvent) => {
    const activeElement = editor.getContainer().ownerDocument.activeElement
    if (!editor.getInstanceState().isFocused || editor.getEditingShapeId() || editor.menus.hasAnyOpenMenus()
      || activeElement?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]') || !editor.getSelectedShapeIds().length) return
    event.preventDefault()
    event.stopImmediatePropagation()
    request(editor.getSelectedShapeIds(), true)
  }
  const document = editor.getContainer().ownerDocument
  document.addEventListener('cut', onCut, true)

  const controller = {
    request,
    clipboardContent(content: TLContent): TLContent {
      if (!copying || !pending) return content
      const ids = new Set(pending.items.map(item => item.id))
      // Copy the same items that will be cut, without duplicating preserved pane contents on paste.
      return {
        ...content,
        shapes: content.shapes.filter(shape => ids.has(shape.id)),
        rootShapeIds: content.rootShapeIds.filter(id => ids.has(id)),
        bindings: content.bindings?.filter(binding => ids.has(binding.fromId) && ids.has(binding.toId)) ?? [],
      }
    },
    cancel() {
      if (copying) return
      pending = null
      onChange(null)
    },
    async confirm() {
      if (!pending || copying || editor.getIsReadonly()) return
      const current = planCanvasDeletion(editor, pending.requestedIds, pending.cut)
      // A background update must never add unreviewed items to the deletion.
      if (JSON.stringify(current) !== JSON.stringify(pending)) {
        pending = current.items.length ? current : null
        onChange(pending)
        return
      }
      if (current.cut) {
        copying = true
        try {
          editor.select(...current.requestedIds)
          if (!await handleNativeOrMenuCopy(editor)) return
        } finally { copying = false }
        if (disposed) return
        const latest = planCanvasDeletion(editor, current.requestedIds, true)
        if (JSON.stringify(latest) !== JSON.stringify(current)) {
          pending = latest.items.length ? latest : null
          onChange(pending)
          return
        }
      }
      applyCanvasDeletion(editor, current, deleteIds)
      pending = null
      onChange(null)
    },
    dispose() {
      disposed = true
      document.removeEventListener('cut', onCut, true)
      if (editor.deleteShapes === guardedDelete) editor.deleteShapes = originalDelete
      controllers.delete(editor)
    },
  }
  controllers.set(editor, controller)
  return controller
}
