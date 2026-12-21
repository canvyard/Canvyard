import { useEffect, useState } from 'react'
import { mergeWidgetArtifactSummary, type Widget, type WidgetSummary } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'

/** Load the artifact on demand and push updates into the same mounted renderer. */
export function useWidgetArtifact(workspaceId: string, id: string) {
  const identity = `${workspaceId}/${id}`
  const [state, setState] = useState<{ identity: string; widget: Widget | null; loading: boolean; error: string | null }>({ identity, widget: null, loading: true, error: null })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let cancelled = false, generation = 0
    setState(previous => previous.identity === identity ? previous : { identity, widget: null, loading: true, error: null })
    const load = () => {
      const current = ++generation
      void api.getWidget(workspaceId, id).then(result => {
        if (!cancelled && current === generation) setState({ identity, widget: result.widget, loading: false, error: null })
      }).catch((error: unknown) => {
        if (!cancelled && current === generation) setState(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Unable to load widget' }))
      })
    }
    const off = daemonSocket.subscribe(event => {
      if (event.type === 'hello' || (event.type === 'widget.updated' && event.widget.workspaceId === workspaceId && event.widget.id === id)) load()
    })
    load()
    return () => { cancelled = true; off() }
  }, [workspaceId, id, identity, retry])
  const current = state.identity === identity ? state : { widget: null, loading: true, error: null }
  return {
    ...current,
    setError: (error: string | null) => setState(previous => ({ ...previous, error })),
    reload: () => setRetry(value => value + 1),
    updateSummary: (summary: WidgetSummary) => {
      if (current.widget && summary.id === id && summary.workspaceId === workspaceId && summary.revision > current.widget.revision) setRetry(value => value + 1)
      setState(previous => previous.identity === identity && previous.widget ? { ...previous, widget: mergeWidgetArtifactSummary(previous.widget, summary) } : previous)
    },
  }
}
