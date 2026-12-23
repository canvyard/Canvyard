import { useEffect, useState, type FormEvent } from 'react'
import { FileText, FolderOpen, Grip, Settings2, Users } from 'lucide-react'
import { useValue } from '../../canvas/engine'
import { localAgentsAtom } from '../../state/appState'
import { api } from '../../api/rest'
import type { AgentModelInfo, BackgroundStyle, Workspace } from '@canvyard/shared'
import { HermesProfileField } from '../chat/HermesProfileField'
import { ProjectFolderField } from './ProjectFolderField'
import { SettingsDialog, type SettingsSection } from '../settings/SettingsDialog'
import { CanvasSettings } from '../settings/CanvasSettings'
import { ContextEditorModal } from './ContextEditorModal'
import { ProjectEnvEditorModal } from './ProjectEnvEditorModal'
import { RoleLibraryDialog } from '../collaboration/RoleLibraryDialog'

const sections: SettingsSection[] = [
  { id: 'general', label: 'General', group: 'Project', icon: FolderOpen },
  { id: 'roles', label: 'Project roles', group: 'Project', icon: Users },
  { id: 'context', label: 'Context', group: 'Project', icon: FileText },
  { id: 'environment', label: 'Environment', group: 'Project', icon: Settings2 },
  { id: 'canvas', label: 'Appearance & editing', group: 'Canvas', icon: Grip },
]

export function WorkspaceProjectDialog({ workspace, open, onOpenChange, onSave, onChangeBackground }: {
  onChangeBackground: (background: BackgroundStyle) => Promise<void>
  workspace: Workspace; open: boolean; onOpenChange: (open: boolean) => void; onSave: (directory: string | null, hermesModel: string, hermesProfile: string) => Promise<void>
}) {
  const [section, setSection] = useState('general')
  const [visited, setVisited] = useState<string[]>(['general'])
  const [editorBusy, setEditorBusy] = useState(false)
  const [directory, setDirectory] = useState('')
  const [hermesModel, setHermesModel] = useState('')
  const [hermesProfile, setHermesProfile] = useState('')
  const [models, setModels] = useState<AgentModelInfo[]>([])
  const [modelError, setModelError] = useState<string | null>(null)
  const agents = useValue('project Hermes availability', () => localAgentsAtom.get(), [])
  const hasHermes = Boolean(agents?.some(agent => agent.id === 'hermes' && agent.installed))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setSection('general'); setVisited(['general']) } }, [open, workspace.id])
  useEffect(() => { if (open) { setDirectory(workspace.projectDir ?? ''); setHermesModel(workspace.hermesModel ?? ''); setHermesProfile(workspace.hermesProfile ?? ''); setError(null); setSaved(false) } }, [open, workspace.id, workspace.projectDir, workspace.hermesModel, workspace.hermesProfile])
  useEffect(() => {
    if (!open || !hasHermes) return
    let cancelled = false
    setModels([]); setModelError(null)
    void api.listModels(workspace.id, 'hermes', false, hermesProfile).then(catalog => { if (!cancelled) setModels(catalog.models) })
      .catch(() => { if (!cancelled) setModelError('Could not load Hermes models. You can enter an exact model ID or leave this empty.') })
    return () => { cancelled = true }
  }, [open, hasHermes, workspace.id, workspace.projectDir, hermesProfile])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true); setError(null)
    try { await onSave(directory.trim() || null, hermesModel.trim(), hermesProfile); setSaved(true) }
    catch (err) { setError(err instanceof Error ? err.message : 'Cannot change project folder') }
    finally { setSaving(false) }
  }
  const general = <>
        <form onSubmit={event => void submit(event)} className="space-y-4 p-5" onChange={() => setSaved(false)}>
          <div><h2 className="text-base font-semibold text-slate-900">General</h2><p className="mt-1 text-xs leading-relaxed text-slate-500">Choose the local code folder and agent defaults. Attaching a folder leaves existing files untouched. Pane rules stay with this canvas.</p></div>
          <ProjectFolderField value={directory} onChange={setDirectory} disabled={saving} />
          <p className="text-[11px] text-slate-500">Stop running agents before changing folders. Existing chat stays saved; the next turn starts a CLI conversation in the selected folder.</p>
          {(hasHermes || workspace.hermesModel || workspace.hermesProfile) && <div className="space-y-2 border-t border-slate-100 pt-4">
            <HermesProfileField project value={hermesProfile} onChange={profile => {setHermesProfile(profile);setHermesModel('')}} disabled={saving} />
            <label htmlFor="project-hermes-model" className="block text-xs font-medium text-slate-700">Hermes model for this project</label>
            <input id="project-hermes-model" data-testid="project-hermes-model" list="project-hermes-models" value={hermesModel} onChange={event => setHermesModel(event.target.value)} disabled={saving} maxLength={200} placeholder="Use Hermes configuration" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-indigo-500" />
            <datalist id="project-hermes-models">{models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist>
            <p className="text-[11px] leading-relaxed text-slate-500">Leave empty to use Hermes’s configured model. This project setting applies to Hermes agents using “Project / Hermes default”; individual agent overrides take priority. Other agents keep their own settings.</p>
            {modelError && <p role="status" className="text-[11px] text-amber-700">{modelError}</p>}
          </div>}
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={saving} onClick={() => { setDirectory(''); setSaved(false) }} className="mr-auto cursor-pointer text-xs text-slate-500 hover:text-indigo-600">Use managed folder</button><span role="status" className="self-center text-xs text-emerald-600">{saved ? 'Settings saved' : ''}</span><button data-testid="save-project-folder" type="submit" disabled={saving} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save settings'}</button></div>
        </form>
  </>
  return <SettingsDialog title="Project settings" description={workspace.name} open={open} onOpenChange={onOpenChange} sections={sections} selected={section} onSelect={next => { setSection(next); setVisited(previous => previous.includes(next) ? previous : [...previous, next]) }} busy={saving || editorBusy}>
    <div hidden={section !== 'general'}>{general}</div>
    <div hidden={section !== 'roles'} className="h-full">{open && visited.includes('roles') && <RoleLibraryDialog embedded onBusyChange={setEditorBusy} workspaceId={workspace.id} onClose={() => onOpenChange(false)} />}</div>
    <div hidden={section !== 'context'} className="h-full">{open && visited.includes('context') && <ContextEditorModal embedded onBusyChange={setEditorBusy} workspace={workspace} open={open} onOpenChange={onOpenChange} />}</div>
    <div hidden={section !== 'environment'} className="h-full">{open && visited.includes('environment') && <ProjectEnvEditorModal embedded onBusyChange={setEditorBusy} key={`${workspace.id}:${workspace.projectDir ?? ''}`} workspace={workspace} onClose={() => onOpenChange(false)} />}</div>
    <div hidden={section !== 'canvas'}>{open && <CanvasSettings workspace={workspace} onChangeBackground={onChangeBackground} />}</div>
  </SettingsDialog>
}
