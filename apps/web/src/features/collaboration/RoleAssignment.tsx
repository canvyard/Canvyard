import { useState } from 'react'
import { api } from '../../api/rest'
import { AppSelect } from '../../ui/AppSelect'
import { useCollaboration } from './useCollaboration'

export function RoleAssignment({ workspaceId, boxId, flush }: { workspaceId: string; boxId: string; flush: () => Promise<void> }) {
  const { data, error, refresh } = useCollaboration(workspaceId)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const assignment = data?.assignments.find(item => item.boxId === boxId)
  const role = data?.roles.find(item => item.id === assignment?.roleId)
  const assign = async (roleId: string) => {
    setSaving(true); setSaveError(null)
    try { await flush(); await api.assignRole(workspaceId, boxId, roleId || null); await refresh() }
    catch (cause) { setSaveError(cause instanceof Error ? cause.message : 'Unable to assign role.') }
    finally { setSaving(false) }
  }
  return <section className="mt-4 shrink-0 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3"><label className="block text-xs font-semibold text-slate-700">Reusable role<AppSelect aria-label="Reusable role" value={assignment?.roleId ?? ''} disabled={!data || saving} onValueChange={value => void assign(value)} className="mt-1.5 w-full" options={[{ value: '', label: 'No role preset' }, ...(data?.roles.map(item => ({ value: item.id, label: item.name, group: item.workspaceId ? 'Projektowe' : 'Globalne' })) ?? [])]} /></label>{role && <span className="mt-2 inline-flex rounded-md bg-indigo-100 px-2 py-1 text-[10px] font-semibold text-indigo-700">{role.workspaceId ? 'Project role · this project only' : 'Global role · shared across projects'}</span>}<p className="mt-2 text-[11px] leading-relaxed text-slate-500">{role?.description || 'Manage global roles in General settings → Role library, or project roles in Project settings → Project roles.'} Role selection saves immediately for the next turn. This agent’s SOUL.md below adds its own identity and working principles.</p>{(error || saveError) && <p role="alert" className="mt-2 text-xs text-rose-600">{saveError || error}</p>}</section>
}
