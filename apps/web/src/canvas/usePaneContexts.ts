import { useEffect } from 'react'
import { paneContextSlug } from '@canvyard/shared'
import type { Editor } from './engine/index.ts'
import { api } from '../api/rest'
import { paneContextsAtom } from '../state/appState'

export function usePaneContexts(editor: Editor | null, workspaceId: string) {
  useEffect(() => {
    paneContextsAtom.set({})
    if (!editor) return
    let cancelled = false
    const requested = new Set<string>()
    const sync = () => {
      for (const shape of editor.getCurrentPageShapes()) {
        if (shape.type !== 'frame') continue
        const slug = paneContextSlug(shape.id, shape.meta['subcontextSlug'])
        if (requested.has(slug)) continue
        requested.add(slug)
        void api.getSubcontext(workspaceId, slug, typeof shape.props['name'] === 'string' ? shape.props['name'] : '').then(({ subcontext }) => {
          if (!cancelled) paneContextsAtom.update(previous => ({ ...previous, [slug]: subcontext }))
        }).catch(err => { requested.delete(slug); console.error('[pane-context]', err) })
      }
    }
    sync()
    const dispose = editor.store.listen(sync, { scope: 'document' })
    return () => { cancelled = true; dispose() }
  }, [editor, workspaceId])
}
