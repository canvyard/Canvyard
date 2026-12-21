import { useRef, useState } from 'react'
import { Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { TASK_STATUSES, TASK_STATUS_LABELS, taskBlockers, type CollaborationState, type ProjectTask, type TaskFields } from '@canvyard/shared'
import { api } from '../../api/rest'
import { AppSelect } from '../../ui/AppSelect'
import { projectChatWorkspaceAtom } from '../../state/appState'
import { useCollaboration } from './useCollaboration'
import { buttonClass, CollaborationDialog, fieldClass, primaryClass } from './CollaborationDialog'

const emptyTask: TaskFields = { title: '', description: '', status: 'todo', ownerBoxId: null, blockedBy: [] }
const colors = { todo: 'bg-slate-100 text-slate-600', in_progress: 'bg-indigo-100 text-indigo-700', blocked: 'bg-amber-100 text-amber-800', done: 'bg-emerald-100 text-emerald-700' }

export function TaskBoardDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const { data, error, refresh } = useCollaboration(workspaceId)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const selectedTask = data?.tasks.find(task => task.id === selected)
  const select = (id: string | null) => { setSelected(id); setEditing(true); setEditorKey(key => key + 1); setActionError(null) }
  const reload = async () => { await refresh(); setEditorKey(key => key + 1); setActionError(null) }
  return <CollaborationDialog title="Shared task board" description="Plan work together with agents. Owners and dependencies organize the board; only Send to agent queues work. Agents can update their own or unassigned tasks after a successful turn." testId="task-board-dialog" onClose={onClose}>
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-4 py-3"><p className="text-xs text-slate-500">{data ? `${data.tasks.filter(task => task.status === 'done').length} of ${data.tasks.length} done` : 'Loading tasks…'}</p><div className="flex gap-2"><button type="button" className={buttonClass} onClick={() => void reload()}><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh</button><button type="button" className={primaryClass} onClick={() => select(null)}><Plus className="mr-1 inline h-3.5 w-3.5" />New task</button></div></div>
    {(error || actionError) && <div role="alert" className="shrink-0 bg-rose-50 px-4 py-3 text-xs text-rose-700">{actionError || error}<button type="button" className="ml-2 underline" onClick={() => void reload()}>Reload latest</button></div>}
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <div className="min-h-48 min-w-0 flex-1 overflow-x-auto bg-slate-50/60 p-4 lg:overflow-y-auto">
        {data && data.tasks.length === 0 ? <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 text-center"><p className="text-sm font-medium text-slate-700">A shared place for the next steps.</p><p className="max-w-sm text-xs leading-relaxed text-slate-500">Add a task, choose an owner, and record what done means. You can also ask an agent to add tasks here.</p><button type="button" className={buttonClass} onClick={() => select(null)}>Create the first task</button></div> : <div className="grid min-w-[640px] grid-cols-4 gap-3">
          {TASK_STATUSES.map(status => {
            const tasks = data?.tasks.filter(task => task.status === status) ?? []
            return <section key={status} aria-label={`${TASK_STATUS_LABELS[status]} tasks`} className="min-w-0"><h3 className={`mb-3 flex items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold ${colors[status]}`}><span>{TASK_STATUS_LABELS[status]}</span><span>{tasks.length}</span></h3><div className="space-y-2">{tasks.map(task => {
              const blockers = taskBlockers(task, data!.tasks)
              const owner = data?.agents.find(agent => agent.boxId === task.ownerBoxId)
              return <button type="button" key={task.id} data-testid="task-card" aria-pressed={selected === task.id} onClick={() => select(task.id)} className={`w-full cursor-pointer rounded-xl border bg-white p-3 text-left shadow-xs ${selected === task.id ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-indigo-200'}`}><span className="block break-words text-xs font-semibold leading-relaxed text-slate-800">{task.title}</span>{task.description && <span className="mt-1.5 line-clamp-2 block break-words text-[11px] leading-relaxed text-slate-500">{task.description}</span>}<span className="mt-3 block truncate text-[10px] text-slate-500">{owner?.title ?? (task.ownerBoxId ? 'Owner unavailable' : 'Unassigned')}</span>{blockers.length > 0 && <span className="mt-1 block text-[10px] text-amber-700">Waiting on {blockers.length} {blockers.length === 1 ? 'task' : 'tasks'}</span>}</button>
            })}{data && tasks.length === 0 && <p className="px-2 text-[11px] text-slate-400">No tasks</p>}</div></section>
          })}
        </div>}
      </div>
      {editing && data && (selected === null || selectedTask) && <aside className="shrink-0 border-t border-slate-200 bg-white p-5 lg:w-[340px] lg:overflow-y-auto lg:border-l lg:border-t-0"><TaskEditor key={editorKey} workspaceId={workspaceId} task={selectedTask} data={data} onSaved={async task => { await refresh(); select(task.id) }} onDeleted={async () => { setSelected(null); setEditing(false); await refresh() }} onReload={reload} onError={setActionError} onOpenChat={() => { projectChatWorkspaceAtom.set(workspaceId); onClose() }} /></aside>}
    </div>
  </CollaborationDialog>
}

function TaskEditor({ workspaceId, task, data, onSaved, onDeleted, onReload, onError, onOpenChat }: { workspaceId: string; task: ProjectTask | undefined; data: CollaborationState; onSaved: (task: ProjectTask) => Promise<void>; onDeleted: () => Promise<void>; onReload: () => Promise<void>; onError: (message: string | null) => void; onOpenChat: () => void }) {
  const [base] = useState(task)
  const [draft, setDraft] = useState<TaskFields>(() => task ? { title: task.title, description: task.description, status: task.status, ownerBoxId: task.ownerBoxId, blockedBy: task.blockedBy } : emptyTask)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const running = useRef(false)
  // Retain IDs on network failure so retry cannot create or dispatch duplicate work.
  const createRequest = useRef({ id: crypto.randomUUID(), payload: '' })
  const sendRequest = useRef(crypto.randomUUID())
  const dirty = JSON.stringify(draft) !== JSON.stringify(base ? { title: base.title, description: base.description, status: base.status, ownerBoxId: base.ownerBoxId, blockedBy: base.blockedBy } : emptyTask)
  const changedElsewhere = Boolean(base && task?.revision !== base.revision)
  const run = async (work: () => Promise<void>) => {
    if (running.current) return
    running.current = true; setBusy(true); onError(null); setNotice('')
    try { await work() } catch (cause) { onError(cause instanceof Error ? cause.message : 'Unable to save task.') }
    finally { running.current = false; setBusy(false) }
  }
  const save = () => run(async () => {
    const payload = JSON.stringify(draft)
    if (createRequest.current.payload && createRequest.current.payload !== payload) createRequest.current.id = crypto.randomUUID()
    createRequest.current.payload = payload
    const result = base ? await api.updateTask(workspaceId, base.id, { ...draft, expectedRevision: base.revision }) : await api.createTask(workspaceId, { ...draft, requestId: createRequest.current.id })
    await onSaved(result.task)
  })
  const blockers = draft.blockedBy.filter(id => data.tasks.find(task => task.id === id)?.status !== 'done')
  const canSend = base && !dirty && !changedElsewhere && draft.ownerBoxId && data.agents.some(agent => agent.boxId === draft.ownerBoxId) && !['done', 'blocked'].includes(draft.status) && blockers.length === 0 && !notice
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold text-slate-800">{base ? 'Task details' : 'New task'}</h3>{base && <span className="text-[10px] text-slate-400">Revision {base.revision}</span>}</div>
    {changedElsewhere && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">This task changed elsewhere. Your draft is preserved. <button type="button" className="underline" onClick={() => void onReload()}>Reload latest</button> to edit its current version.</p>}
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
      <label className="block text-xs font-medium text-slate-600">Task title<input autoFocus required maxLength={160} value={draft.title} onChange={event => setDraft(value => ({ ...value, title: event.target.value }))} className={fieldClass} /></label>
      <label className="block text-xs font-medium text-slate-600">Description & acceptance criteria<textarea rows={5} maxLength={8_000} value={draft.description} onChange={event => setDraft(value => ({ ...value, description: event.target.value }))} className={`${fieldClass} resize-y text-xs leading-relaxed`} placeholder="What should be delivered, and how will we check it?" /></label>
      <label className="block text-xs font-medium text-slate-600">Status<AppSelect aria-label="Task status" className="mt-1 w-full" value={draft.status} onValueChange={status => setDraft(value => ({ ...value, status: status as TaskFields['status'] }))} options={TASK_STATUSES.map(status => ({ value: status, label: TASK_STATUS_LABELS[status], disabled: blockers.length > 0 && ['in_progress', 'done'].includes(status) }))} /></label>
      <label className="block text-xs font-medium text-slate-600">Owner<AppSelect aria-label="Task owner" className="mt-1 w-full" value={draft.ownerBoxId ?? ''} onValueChange={owner => setDraft(value => ({ ...value, ownerBoxId: owner || null }))} options={[{ value: '', label: 'Unassigned' }, ...data.agents.map(agent => ({ value: agent.boxId, label: agent.title })), ...(draft.ownerBoxId && !data.agents.some(agent => agent.boxId === draft.ownerBoxId) ? [{ value: draft.ownerBoxId, label: 'Owner unavailable · reassign this task' }] : [])]} /></label>
      <fieldset><legend className="text-xs font-medium text-slate-600">Blocked by</legend><div className="mt-2 max-h-36 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2.5">{data.tasks.filter(candidate => candidate.id !== base?.id).map(candidate => <label key={candidate.id} className="flex items-start gap-2 text-xs text-slate-600"><input type="checkbox" checked={draft.blockedBy.includes(candidate.id)} onChange={event => setDraft(value => ({ ...value, blockedBy: event.target.checked ? [...value.blockedBy, candidate.id] : value.blockedBy.filter(id => id !== candidate.id) }))} className="mt-0.5 accent-indigo-600" /><span className="break-words">{candidate.title}<span className="ml-1 text-[10px] text-slate-400">{TASK_STATUS_LABELS[candidate.status]}</span></span></label>)}{data.tasks.filter(candidate => candidate.id !== base?.id).length === 0 && <p className="text-xs text-slate-400">No other tasks yet.</p>}</div>{blockers.length > 0 && <p className="mt-1 text-[11px] text-amber-700">Waiting for {blockers.length} blocking {blockers.length === 1 ? 'task' : 'tasks'} to finish.</p>}</fieldset>
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy || changedElsewhere || !draft.title.trim()} className={primaryClass}>{busy ? 'Saving…' : base ? 'Save task' : 'Create task'}</button>{base && <button type="button" disabled={busy || changedElsewhere} className={`${buttonClass} text-rose-600`} onClick={() => { if (!confirmDelete) { setConfirmDelete(true); return }; void run(async () => { await api.deleteTask(workspaceId, base.id, base.revision); await onDeleted() }) }}><Trash2 className="mr-1 inline h-3.5 w-3.5" />{confirmDelete ? 'Confirm delete task' : 'Delete'}</button>}{confirmDelete && <button type="button" className={buttonClass} onClick={() => setConfirmDelete(false)}>Keep task</button>}</div>
    </form>
    {base && <div className="space-y-2 border-t border-slate-200 pt-4"><button type="button" disabled={busy || !canSend} className={`${buttonClass} flex w-full items-center justify-center gap-2`} onClick={() => void run(async () => { await api.sendTask(workspaceId, base.id, base.revision, sendRequest.current); setNotice('Task queued in Project Chat. A busy agent finishes its current turn first; paused inboxes wait until resumed.') })}><Send className="h-3.5 w-3.5" />Send to agent</button><p className="text-[11px] leading-relaxed text-slate-500">Save changes and choose an owner before sending. Assignment alone does not start a turn.</p></div>}
    {notice && <div role="status" className="rounded-lg bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-800">{notice}<button type="button" className="mt-2 block font-semibold underline" onClick={onOpenChat}>Open Project Chat</button></div>}
  </div>
}
