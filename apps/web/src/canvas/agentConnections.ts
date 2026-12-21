import type { Editor, TLArrowShape, TLShapeId } from './engine/index.ts'

/** Remove every arrow permitting this direction, retaining any reverse route. */
export function disconnectAgents(editor: Editor, from: TLShapeId, to: TLShapeId): void {
  if (editor.getIsReadonly()) throw new Error('This canvas is read-only.')
  const updates: { id: TLShapeId; terminal: 'arrowheadStart' | 'arrowheadEnd'; reverse: boolean }[] = []
  for (const shape of editor.getCurrentPageShapes()) {
    if (shape.type !== 'arrow') continue
    const arrow = shape as TLArrowShape
    const bindings = editor.getBindingsFromShape(arrow, 'arrow')
    const starts = bindings.filter(binding => binding.props.terminal === 'start')
    const ends = bindings.filter(binding => binding.props.terminal === 'end')
    if (starts.length !== 1 || ends.length !== 1) continue
    const terminal = starts[0]!.toId === from && ends[0]!.toId === to ? 'arrowheadEnd'
      : starts[0]!.toId === to && ends[0]!.toId === from ? 'arrowheadStart' : null
    if (!terminal || arrow.props[terminal] === 'none') continue
    if (editor.isShapeOrAncestorLocked(arrow.id)) throw new Error('Unlock the connection arrow before disconnecting.')
    const reverse = arrow.props[terminal === 'arrowheadEnd' ? 'arrowheadStart' : 'arrowheadEnd'] !== 'none'
    updates.push({ id: arrow.id, terminal, reverse })
  }
  if (!updates.length) return
  editor.markHistoryStoppingPoint('disconnect agents')
  editor.run(() => {
    for (const { id, terminal, reverse } of updates) {
      if (reverse) editor.updateShape<TLArrowShape>({ id, type: 'arrow', props: { [terminal]: 'none' } })
      else editor.deleteShapes([id])
    }
  })
}
