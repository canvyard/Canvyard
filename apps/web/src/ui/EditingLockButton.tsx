import { LockKeyhole, LockKeyholeOpen } from 'lucide-react'

export function EditingLockButton({ surface, locked, onChange }: {
  surface: 'canvas' | 'dashboard'
  locked: boolean
  onChange: (locked: boolean) => void
}) {
  const label = `${locked ? 'Unlock' : 'Lock'} ${surface} editing`
  const Icon = locked ? LockKeyhole : LockKeyholeOpen
  return <button type="button" data-testid={`${surface}-editing-lock`} aria-label={label} aria-pressed={locked}
    title={locked ? `${surface === 'canvas' ? 'Canvas' : 'Dashboard'} editing is locked. Click to unlock.` : `Prevent changes to this ${surface}.`}
    onClick={() => onChange(!locked)}
    className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${locked ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
    <Icon aria-hidden="true" className="h-3.5 w-3.5" />{locked ? 'Editing locked' : 'Lock editing'}
  </button>
}
