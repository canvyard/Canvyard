import { useState } from 'react'
import { Grid3X3, Grip, Square } from 'lucide-react'
import type { BackgroundPattern, BackgroundStyle, Workspace } from '@canvyard/shared'
import { useEditingLock } from '../../state/useEditingLock'
import { EditingLockButton } from '../../ui/EditingLockButton'

const swatches = [
  { label: 'Paper', color: '#f8f9fa' },
  { label: 'Warm', color: '#faf7f2' },
  { label: 'Mist', color: '#f1f5f9' },
  { label: 'Pure', color: '#ffffff' },
  { label: 'Slate', color: '#0f172a' },
]
const patterns: { id: BackgroundPattern; label: string; icon: typeof Grip }[] = [
  { id: 'dots', label: 'Dots', icon: Grip },
  { id: 'lines', label: 'Grid', icon: Grid3X3 },
  { id: 'blank', label: 'Blank', icon: Square },
]

export function CanvasSettings({ workspace, onChangeBackground }: { workspace: Workspace; onChangeBackground: (background: BackgroundStyle) => Promise<void> }) {
  const [locked, setLocked] = useEditingLock('canvas', workspace.id)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const change = async (background: BackgroundStyle) => {
    setPending(true); setError(null)
    try { await onChangeBackground(background) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Cannot change canvas background') }
    finally { setPending(false) }
  }
  return <section className="space-y-6 p-5">
    <div><h2 className="text-base font-semibold text-slate-900">Canvas</h2><p className="mt-1 text-xs text-slate-500">Appearance and editing controls for this project. Changes apply immediately.</p></div>
    <div className="space-y-3"><h3 className="text-xs font-semibold text-slate-700">Editing</h3><EditingLockButton surface="canvas" locked={locked} onChange={setLocked} /><p className="text-xs text-slate-500">Lock the canvas to prevent accidental edits. This preference is saved in this browser.</p></div>
    <fieldset disabled={locked || pending} className="space-y-4 disabled:opacity-50"><legend className="mb-3 text-xs font-semibold text-slate-700">Background</legend>
      <div className="flex flex-wrap gap-2">{patterns.map(({ id, label, icon: Icon }) => <button key={id} type="button" data-testid={`bg-pattern-${id}`} aria-pressed={workspace.background.pattern === id} onClick={() => void change({ ...workspace.background, pattern: id })} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-4 py-3 text-xs disabled:cursor-default ${workspace.background.pattern === id ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}><Icon className="h-4 w-4" />{label}</button>)}</div>
      <div><h3 className="mb-2 text-xs font-medium text-slate-600">Surface color</h3><div className="flex flex-wrap gap-3">{swatches.map(swatch => <button key={swatch.color} type="button" aria-label={swatch.label} aria-pressed={workspace.background.color.toLowerCase() === swatch.color} onClick={() => void change({ ...workspace.background, color: swatch.color })} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs text-slate-600 disabled:cursor-default ${workspace.background.color.toLowerCase() === swatch.color ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200'}`}><span style={{ backgroundColor: swatch.color }} className="h-5 w-5 rounded-full border border-slate-300" />{swatch.label}</button>)}</div></div>
    </fieldset>
    {locked && <p className="text-xs text-amber-700">Unlock editing to change the background.</p>}
    {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
  </section>
}
