import { useEffect, useRef, useState } from 'react'
import { Plus, RefreshCw, Trash2, Users } from 'lucide-react'
import type { RolePreset, RolePresetInput } from '@canvyard/shared'
import { api } from '../../api/rest'
import { useRoleLibrary } from './useRoleLibrary'
import { buttonClass, CollaborationDialog, fieldClass, primaryClass } from './CollaborationDialog'

const emptyRole: RolePresetInput = { name: '', description: '', instructions: '' }
export function RoleLibraryDialog({ workspaceId, onClose, embedded = false, onBusyChange }: { workspaceId?: string; onClose: () => void; embedded?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const { roles, error, refresh } = useRoleLibrary(workspaceId)
  const [selected, setSelected] = useState<string | null>(null)
  const [editorKey, setEditorKey] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const role = roles?.find(item => item.id === selected)
  const [editing, setEditing] = useState(false)
  const select = (next: string | null) => { setSelected(next); setEditing(true); setActionError(null); setEditorKey(key => key + 1) }
  return <CollaborationDialog embedded={embedded} title={workspaceId ? 'Project roles' : 'Role library'} description={workspaceId ? 'Roles available only to agents in this project. Create and edit project-specific instructions here; assign them in an agent’s settings. Global roles are managed in General settings → Role library.' : 'Global roles available across projects. Editing a role changes future turns for every assigned agent. Assign roles in an agent’s settings.'} testId="role-library-dialog" onClose={onClose}>
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside className="flex max-h-56 shrink-0 flex-col overflow-y-auto border-b border-slate-200 bg-slate-50/60 p-3 md:max-h-none md:w-72 md:border-b-0 md:border-r">
        <button type="button" className={`${primaryClass} mb-3 flex items-center justify-center gap-2`} onClick={() => select(null)}><Plus className="h-4 w-4" />New role</button>
        {roles?.map(item => <button key={item.id} type="button" aria-pressed={selected === item.id} onClick={() => select(item.id)} className={`mb-1 rounded-xl border p-3 text-left ${selected === item.id ? 'border-indigo-200 bg-indigo-50' : 'border-transparent hover:bg-white'}`}><span className="block break-words text-sm font-semibold text-slate-800">{item.name}</span><span className="mt-1 block break-words text-xs text-slate-500">{item.description}</span></button>)}
        {roles && roles.length === 0 && <p className="p-3 text-xs text-slate-500">Create your first role to reuse its instructions across agents.</p>}
      </aside>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {(error || actionError) && <div role="alert" className="mb-4 rounded-lg bg-rose-50 p-3 text-xs text-rose-700">{actionError || error}<button type="button" className="ml-2 underline" onClick={() => { void refresh(); if (role) select(role.id) }}>Reload latest</button></div>}
        {!roles ? <p className="text-sm text-slate-500">Loading role library…</p> : editing && (selected === null || role) ? <RoleEditor workspaceId={workspaceId} {...(onBusyChange ? { onBusyChange } : {})} key={editorKey} role={role} onSaved={async saved => { await refresh(); select(saved.id) }} onDeleted={async () => { setEditing(false); setSelected(null); await refresh() }} onError={setActionError} /> : <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-slate-500"><Users className="h-9 w-9 text-indigo-300" /><p className="text-sm">{workspaceId ? 'Choose a project role to edit its instructions.' : 'Choose a role to edit its shared instructions.'}</p><p className="max-w-sm text-xs">Project and pane rules remain part of the inherited context. Role changes apply on the next turn.</p></div>}
      </div>
    </div>
  </CollaborationDialog>
}

function RoleEditor({ workspaceId, role, onSaved, onDeleted, onError, onBusyChange }: { workspaceId: string | undefined; role: RolePreset | undefined; onSaved: (role: RolePreset) => Promise<void>; onDeleted: () => Promise<void>; onError: (message: string | null) => void; onBusyChange?: (busy: boolean) => void }) {
  // Keep the loaded revision with the draft so live events cannot silently bless stale edits.
  const [base] = useState(role)
  const [draft, setDraft] = useState<RolePresetInput>(() => role ? { name: role.name, description: role.description, instructions: role.instructions } : emptyRole)
  const [busy, setBusy] = useState(false)
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])
  const saving = useRef(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const run = async (work: () => Promise<void>) => {
    if (saving.current) return
    saving.current = true; setBusy(true); onError(null)
    try { await work() } catch (cause) { onError(cause instanceof Error ? cause.message : 'Unable to save role.') }
    finally { saving.current = false; setBusy(false) }
  }
  const save = () => run(async () => { const result = base ? await api.updateRole(base.id, draft, base.revision, workspaceId) : await api.createRole(draft, workspaceId); await onSaved(result.role) })
  return <div className="space-y-5">
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
      {role && base && role.revision !== base.revision && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">This role changed elsewhere. Your draft is preserved; use Reload latest to discard it and load the current role.</p>}
      <label className="block text-xs font-medium text-slate-600">Role name<input autoFocus required maxLength={120} value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} className={fieldClass} /></label>
      <label className="block text-xs font-medium text-slate-600">Short description<input maxLength={500} value={draft.description} onChange={event => setDraft(value => ({ ...value, description: event.target.value }))} className={fieldClass} /></label>
      <label className="block text-xs font-medium text-slate-600">Role instructions<textarea required rows={10} maxLength={20_000} value={draft.instructions} onChange={event => setDraft(value => ({ ...value, instructions: event.target.value }))} className={`${fieldClass} resize-y font-mono text-xs leading-relaxed`} placeholder="Responsibilities, working practices, and expected output…" /></label>
      <div className="flex flex-wrap items-center gap-2"><button type="submit" disabled={busy || !draft.name.trim() || !draft.instructions.trim()} className={primaryClass}>{busy ? 'Saving…' : base ? 'Save role' : 'Create role'}</button>{base && <button type="button" disabled={busy} className={`${buttonClass} text-rose-600`} onClick={() => { if (!confirmDelete) { setConfirmDelete(true); return }; void run(async () => { await api.deleteRole(base.id, base.revision, workspaceId); await onDeleted() }) }}><Trash2 className="mr-1 inline h-3.5 w-3.5" />{confirmDelete ? 'Confirm delete role' : 'Delete role'}</button>}{confirmDelete && <button type="button" className={buttonClass} onClick={() => setConfirmDelete(false)}>Keep role</button>}</div>
      {confirmDelete && <p className="text-xs text-rose-600">{workspaceId ? 'Deleting removes this project role from its assigned agents in this project.' : 'Deleting removes this global role from assigned agents in every project.'} Saved context captures remain available.</p>}
    </form>
    {role && <button type="button" className={`${buttonClass} flex items-center gap-1.5`} onClick={() => void onSaved(role)}><RefreshCw className="h-3.5 w-3.5" />Reload latest</button>}
  </div>
}
