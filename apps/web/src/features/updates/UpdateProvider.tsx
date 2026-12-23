import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowUpRight, Download, Loader2, RefreshCw, X } from 'lucide-react'
import { terminalUpdate, type UpdateStatus } from '@canvyard/shared'
import { api } from '../../api/rest'
import { daemonSocket } from '../../api/socket'
import { canCancelUpdate, shouldReloadForUpdate, updateLabels, updatePollingDelay } from './updateState'

const UpdateContext = createContext<{status: UpdateStatus | null; open: () => void; details?: ReactNode; setDetailsVisible?: (visible: boolean) => void}>({status: null, open: () => {}})
export function VersionControl() {
  const {status, open} = useContext(UpdateContext)
  return <button type="button" data-testid="version-control" onClick={open} title="Canvyard version and updates" className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50">
    <Download className="h-3.5 w-3.5" />v{status?.installed ?? __CANVYARD_VERSION__}
    {status?.available && <span aria-label="Update available" className="h-2 w-2 rounded-full bg-indigo-500" />}
  </button>
}
export function UpdateProvider({children}: {children: ReactNode}) {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [open, setOpen] = useState(false)
  const [detailsVisible, setDetailsVisible] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connectionError, setConnectionError] = useState(false)
  const [pending, setPending] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const alive = useRef(true)
  const lastConnection = useRef(Date.now())
  const wasInMaintenance = useRef(false)
  const [longDisconnect, setLongDisconnect] = useState(false)
  const request = useRef<{version: string; id: string} | null>(null)
  const receive = useCallback((next: UpdateStatus) => {
    if (!alive.current) return
    setStatus(next); setConnectionError(false); setLongDisconnect(false); lastConnection.current = Date.now()
    if (shouldReloadForUpdate(next, __CANVYARD_VERSION__, wasInMaintenance.current)) window.location.reload()
    wasInMaintenance.current = next.maintenance
    if (next.job && terminalUpdate(next.job.phase)) {
      try {sessionStorage.removeItem('canvyard-update-request')} catch { /* Storage is optional. */ }
      request.current = null
    }
  }, [])
  useEffect(() => {
    alive.current = true
    return () => {alive.current = false}
  }, [])
  useEffect(() => daemonSocket.subscribe(event => {
    if (event.type === 'hello' || event.type === 'daemon.maintenance') {
      if (event.type === 'daemon.maintenance') {
        if (event.active) wasInMaintenance.current = true
        setStatus(previous => previous ? {...previous, maintenance: event.active} : previous)
      }
      setRefresh(value => value + 1)
    }
  }), [])
  useEffect(() => {
    let active = true, failures = 0, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let next: UpdateStatus | null = null
      try {next = await api.updates(); if (active) {receive(next); failures = 0}} catch {
        failures++
        if (active) {setConnectionError(true); setLongDisconnect(Date.now() - lastConnection.current > 90_000)}
      }
      if (active) timer = setTimeout(() => {void poll()}, updatePollingDelay(next, open || detailsVisible, failures))
    }
    void poll()
    return () => {active = false; clearTimeout(timer)}
  }, [open, detailsVisible, refresh, receive])
  const action = async (work: () => Promise<unknown>) => {
    if (pending) return
    setPending(true); setError(null)
    try {await work()} catch (reason) {if (alive.current) setError(reason instanceof Error ? reason.message : 'Update request failed. Reconnect to check its status.')}
    finally {if (alive.current) {setPending(false); setRefresh(value => value + 1)}}
  }
  const install = () => action(async () => {
    if (!status?.available) return
    const version = status.available.version
    if (!request.current) {
      try {request.current = JSON.parse(sessionStorage.getItem('canvyard-update-request') ?? 'null') as {version: string; id: string} | null} catch { /* Storage is optional. */ }
    }
    if (request.current?.version !== version) request.current = {version, id: crypto.randomUUID()}
    try {sessionStorage.setItem('canvyard-update-request', JSON.stringify(request.current))} catch { /* Keep the same in-memory ID across retries. */ }
    await api.installUpdate(version, request.current.id)
  })
  const activeJob = status?.job && !terminalUpdate(status.job.phase)
  const details = <>
          {status?.available && <div className="mt-4 rounded-lg bg-indigo-50 p-3"><p className="text-sm font-semibold text-indigo-900">Version {status.available.version} is available</p><p className="mt-1 text-xs text-indigo-800">Published {new Date(status.available.publishedAt).toLocaleDateString()}</p><a href={status.available.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-indigo-700 underline">Release notes<ArrowUpRight className="h-3 w-3" /></a></div>}
          {!status?.available && status?.checkedAt && !status.checkError && <p className="mt-4 text-sm">No newer stable release is available.</p>}
          <p className="mt-3 text-xs text-slate-500">Last checked: {status?.checkedAt ? new Date(status.checkedAt).toLocaleString() : 'Not checked yet'}</p>
          {status?.unavailableReason && <p className="mt-3 text-sm text-slate-600">{status.unavailableReason}</p>}
          {status?.enabled && status.available && !activeJob && <p className="mt-3 text-sm text-slate-600">The app will restart briefly. An application database backup will be created before switching versions. Your projects and widgets are retained.</p>}
          {status?.busyReason && <p className="mt-3 text-sm text-amber-800">{status.busyReason}</p>}
          {status?.job && <div role="status" aria-live="polite" className="mt-4 rounded-lg border border-slate-200 p-3 text-sm"><p className="font-semibold">{updateLabels[status.job.phase]} · v{status.job.version}</p>{status.job.message && <p className="mt-1 text-slate-600">{status.job.message}</p>}</div>}
          {(error || status?.checkError) && <p role="alert" className="mt-3 text-sm text-rose-700">{error ?? status?.checkError}</p>}
          {connectionError && <p role="status" className="mt-3 text-sm text-amber-800">{longDisconnect ? 'Cannot reconnect. Check the Canvyard service; the update may still be running.' : 'Reconnecting to Canvyard… Your update continues if it was accepted.'}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" disabled={pending || status?.checking || status?.maintenance} onClick={() => {void action(async () => receive(await api.checkUpdates()))}} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:cursor-default disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${status?.checking ? 'animate-spin' : ''}`} />Check for updates</button>
            {status && canCancelUpdate(status) && <button type="button" disabled={pending} onClick={() => {void action(() => api.cancelUpdate(status.job!.id))}} className="cursor-pointer rounded-lg border border-slate-200 px-3 py-2 text-xs disabled:opacity-50">Cancel preparation</button>}
            {status?.enabled && status.job?.phase === 'prepared' && <button type="button" disabled={pending || !!status.busyReason || status.maintenance} onClick={() => {void action(() => api.activateUpdate(status.job!.id))}} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Activate v{status.job.version}</button>}
            {status?.enabled && status.available && !activeJob && <button type="button" disabled={pending || !!status.busyReason || status.maintenance || !!status.checkError} onClick={() => {void install()}} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Update to {status.available.version}</button>}
          </div>
  </>
  return <UpdateContext.Provider value={{status, open: () => setOpen(true), details, setDetailsVisible}}>
    <div inert={status?.maintenance ?? false} className="contents">{children}</div>
    {status?.maintenance && <div role="status" aria-live="polite" className="fixed inset-0 z-[1500] flex items-center justify-center bg-slate-950/60 p-5 backdrop-blur-sm">
      <div className="max-w-md rounded-2xl bg-white p-6 text-center shadow-xl"><Loader2 className="mx-auto mb-3 h-6 w-6 animate-spin text-indigo-600" />
        <p className="font-semibold">{status.job ? updateLabels[status.job.phase] : 'Updating Canvyard'}</p>
        <p className="mt-2 text-sm text-slate-600">Your data is retained. The app will reconnect automatically.</p>
        {longDisconnect && <p className="mt-3 text-sm text-amber-800">The service is taking longer to reconnect. Check the Canvyard service before retrying.</p>}
        <button type="button" onClick={() => setOpen(true)} className="mt-4 cursor-pointer text-sm text-indigo-700 underline">Update details</button>
      </div>
    </div>}
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[1600] bg-slate-900/35 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[1610] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl outline-none">
          <div className="flex items-center justify-between gap-3"><Dialog.Title className="text-base font-semibold">Canvyard updates</Dialog.Title><Dialog.Close aria-label="Close update details" className="cursor-pointer rounded p-1 hover:bg-slate-100"><X className="h-4 w-4" /></Dialog.Close></div>
          <Dialog.Description className="mt-2 text-sm text-slate-600">Installed v{status?.installed ?? __CANVYARD_VERSION__}{status?.commit ? ` · ${status.commit.slice(0, 7)}` : ''}</Dialog.Description>
          {details}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </UpdateContext.Provider>
}

export function UpdateSettings() {
  const { status, details, setDetailsVisible } = useContext(UpdateContext)
  useEffect(() => { setDetailsVisible?.(true); return () => setDetailsVisible?.(false) }, [setDetailsVisible])
  return <section>
    <h2 className="text-base font-semibold text-slate-900">Canvyard updates</h2>
    <p className="mt-2 text-sm text-slate-600">Installed v{status?.installed ?? __CANVYARD_VERSION__}{status?.commit ? ` · ${status.commit.slice(0, 7)}` : ''}</p>
    {details}
  </section>
}
