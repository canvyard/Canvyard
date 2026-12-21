import { useEffect, useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { FolderOpen, X } from 'lucide-react'
import { useValue } from '../../canvas/engine'
import { localAgentsAtom } from '../../state/appState'
import { api } from '../../api/rest'
import type { AgentModelInfo, Workspace } from '@canvyard/shared'
import { HermesProfileField } from '../chat/HermesProfileField'
import { ProjectFolderField } from './ProjectFolderField'

export function WorkspaceProjectDialog({ workspace, open, onOpenChange, onSave }: {
  workspace: Workspace; open: boolean; onOpenChange: (open: boolean) => void; onSave: (directory: string | null, hermesModel: string, hermesProfile: string) => Promise<void>
}) {
  const [directory, setDirectory] = useState('')
  const [hermesModel, setHermesModel] = useState('')
  const [hermesProfile, setHermesProfile] = useState('')
  const [models, setModels] = useState<AgentModelInfo[]>([])
  const [modelError, setModelError] = useState<string | null>(null)
  const agents = useValue('project Hermes availability', () => localAgentsAtom.get(), [])
  const hasHermes = Boolean(agents?.some(agent => agent.id === 'hermes' && agent.installed))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setDirectory(workspace.projectDir ?? ''); setHermesModel(workspace.hermesModel ?? ''); setHermesProfile(workspace.hermesProfile ?? ''); setError(null) } }, [open, workspace.id, workspace.projectDir, workspace.hermesModel, workspace.hermesProfile])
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
    try { await onSave(directory.trim() || null, hermesModel.trim(), hermesProfile); onOpenChange(false) }
    catch (err) { setError(err instanceof Error ? err.message : 'Cannot change project folder') }
    finally { setSaving(false) }
  }
  return <Dialog.Root open={open} onOpenChange={value => { if (!saving) onOpenChange(value) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-900/35 backdrop-blur-xs" />
      <Dialog.Content className="fixed top-1/2 left-1/2 z-[510] max-h-[90vh] w-[calc(100vw-1rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl outline-none">
        <div className="flex items-center justify-between gap-2"><Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-slate-900"><FolderOpen className="h-4 w-4 text-indigo-600" />Project settings</Dialog.Title><Dialog.Close disabled={saving} aria-label="Close project settings" className="cursor-pointer rounded p-1 text-slate-500"><X className="h-4 w-4" /></Dialog.Close></div>
        <Dialog.Description className="mt-2 text-xs leading-relaxed text-slate-500">Choose the local code folder for {workspace.name}. Attaching it leaves existing files untouched. Pane rules stay with this canvas.</Dialog.Description>
        <form onSubmit={event => void submit(event)} className="mt-4 space-y-4">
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
          <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={saving} onClick={() => setDirectory('')} className="mr-auto cursor-pointer text-xs text-slate-500 hover:text-indigo-600">Use managed folder</button><Dialog.Close disabled={saving} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600">Cancel</Dialog.Close><button data-testid="save-project-folder" type="submit" disabled={saving} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save settings'}</button></div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
