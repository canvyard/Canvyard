import { createContext, useContext } from 'react'
import type { Editor } from './editor.ts'
import type { TLArrowShape } from './model.ts'
export * from './model.ts'
export * from './editor.ts'
export { useValue } from '../../state/reactive.ts'

export const EditorContext = createContext<Editor | null>(null)
export function useEditor(): Editor {
  const editor = useContext(EditorContext)
  if (!editor) throw new Error('Canvas components require an editor provider.')
  return editor
}
export function stopEventPropagation(event: { stopPropagation(): void }) { event.stopPropagation() }

export function getArrowInfo(editor: Editor, arrow: TLArrowShape) {
  const bindings = editor.getBindingsFromShape(arrow, 'arrow')
  const start = bindings.find(binding => binding.props.terminal === 'start')
  const end = bindings.find(binding => binding.props.terminal === 'end')
  return { isValid: true, bindings: { start, end } }
}

export * from './clipboard.ts'
