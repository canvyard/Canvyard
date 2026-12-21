import { useEffect, useId, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { HermesProfileInfo } from '@canvyard/shared'
import { api } from '../../api/rest'

/** Select an existing profile; profile files and secrets remain owned by Hermes. */
export function HermesProfileField({value, onChange, inherited = '', project = false, disabled = false}: {
  value: string; onChange: (profile: string) => void; inherited?: string; project?: boolean; disabled?: boolean
}) {
  const id = useId()
  const [profiles, setProfiles] = useState<HermesProfileInfo[]>([])
  const [current, setCurrent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let cancelled = false
    setLoading(true); setError(null)
    void api.listHermesProfiles().then(result => {
      if (!cancelled) { setProfiles(result.profiles); setCurrent(result.current); setError(result.message ?? null) }
    }).catch(() => { if (!cancelled) setError('Could not load Hermes profiles. Refresh to retry.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [refresh])
  const inheritedName = inherited || current
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-xs font-medium text-slate-700">{project ? 'Hermes profile for this project' : 'Hermes profile'}</label>
    <div className="flex items-center gap-1">
      <select id={id} data-testid={project ? 'project-hermes-profile' : 'agent-hermes-profile'} value={value} disabled={disabled || loading} onChange={event => onChange(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700 outline-none focus:border-indigo-500">
        <option value="">{project ? 'Current Hermes profile' : 'Use project / Hermes profile'}{inheritedName ? ` · ${inheritedName}` : ''}</option>
        {value && !profiles.some(profile => profile.id === value) && <option value={value}>Unavailable · {value}</option>}
        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}{profile.current ? ' · Current' : ''}</option>)}
      </select>
      <button type="button" aria-label="Refresh Hermes profiles" disabled={disabled || loading} onClick={() => setRefresh(previous => previous + 1)} className="cursor-pointer rounded p-2 text-slate-400 hover:bg-slate-100 disabled:opacity-40"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
    </div>
    <p className="text-[10px] leading-relaxed text-slate-500">Uses this profile’s model, skills, memory and tools. Changing profile starts a fresh Hermes conversation without importing earlier private chat. Shared project context still applies.</p>
    {error && <p role="status" className="text-[10px] text-amber-700">{error}</p>}
  </div>
}
