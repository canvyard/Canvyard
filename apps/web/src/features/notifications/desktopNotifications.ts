import type { ServerMsg } from '@canvyard/shared'

export type NotificationKind = 'approval' | 'question' | 'completion'
export interface NotificationPreferences { enabled: boolean; approval: boolean; question: boolean; completion: boolean }
export const DEFAULT_NOTIFICATIONS: NotificationPreferences = { enabled: false, approval: true, question: true, completion: true }
export const NOTIFICATION_SETTINGS_KEY = 'agentcanvas:notifications:v1'
const SEEN_KEY = 'agentcanvas:notifications:seen:v1'
export interface NotificationStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface NotificationTarget { workspaceId: string; boxId: string }
export interface DesktopNotice { id: string; kind: NotificationKind; title: string; body: string; target: NotificationTarget }
export interface NoticeHandle { close(): void; onclick: ((event: Event) => unknown) | null; onerror: ((event: Event) => unknown) | null; onclose: ((event: Event) => unknown) | null }
interface NotificationDependencies {
  storage: NotificationStorage; now: () => number
  preferences: () => NotificationPreferences; permission: () => string; focused: () => boolean
  projectName: (id: string) => string | undefined
  lock: (work: () => void) => Promise<void>
  show: (notice: DesktopNotice) => NoticeHandle
  open: (target: NotificationTarget) => void; error: (message: string) => void
}

export function readNotificationPreferences(storage: NotificationStorage): NotificationPreferences {
  try {
    const saved: unknown = JSON.parse(storage.getItem(NOTIFICATION_SETTINGS_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_NOTIFICATIONS }
    return Object.fromEntries(Object.entries(DEFAULT_NOTIFICATIONS).map(([key, fallback]) => [key, typeof (saved as Record<string, unknown>)[key] === 'boolean' ? (saved as Record<string, boolean>)[key] : fallback])) as unknown as NotificationPreferences
  } catch { return { ...DEFAULT_NOTIFICATIONS } }
}
const label = (value: string) => value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 100)
export function desktopNotice(event: ServerMsg, projectName: string | undefined, now: number): DesktopNotice | null {
  const project = projectName ? ` in ${label(projectName)}` : ''
  if (event.type === 'agent.prompt.updated') {
    const prompt = event.prompt
    if (prompt.status !== 'pending' || prompt.expiresAt <= now) return null
    const question = prompt.kind === 'question'
    return { id: `prompt:${prompt.id}`, kind: question ? 'question' : 'approval', title: question ? 'Canvyard · Reply needed' : 'Canvyard · Approval needed',
      body: `An agent${project} ${question ? 'has a question' : 'needs your permission'}. Click to open its chat.`, target: { workspaceId: prompt.workspaceId, boxId: prompt.boxId } }
  }
  if (event.type === 'agent.task.completed') return { id: `task:${event.id}`, kind: 'completion', title: 'Canvyard · Task finished',
    body: `${label(event.title) || 'An agent'}${project} finished a task. Click to open its chat.`, target: { workspaceId: event.workspaceId, boxId: event.boxId } }
  return null
}

/** Global to the app, independent of the currently displayed project or chat. */
export class DesktopNotificationController {
  private seen = new Map<string, number>()
  private closed = new Set<string>()
  private notices = new Map<string, { handle: NoticeHandle; target: NotificationTarget }>()
  private stopped = false
  private readonly deps: NotificationDependencies
  private dismissedWorkspaces = new Set<string>()
  private dismissedBoxes = new Set<string>()
  constructor(deps: NotificationDependencies) { this.deps = deps }
  private close(id: string) { const entry = this.notices.get(id); this.notices.delete(id); if (entry) { entry.handle.onclick = null; entry.handle.onerror = null; entry.handle.onclose = null; try { entry.handle.close() } catch { /* The browser may have already disposed the notification. */ } } }
  closeAll() { for (const id of this.notices.keys()) this.close(id) }
  stop() { this.stopped = true; this.closeAll() }
  private remember(id: string): boolean {
    let persisted: unknown
    try { persisted = JSON.parse(this.deps.storage.getItem(SEEN_KEY) ?? '[]') } catch { persisted = [] }
    const now = this.deps.now(), entries = Array.isArray(persisted) ? persisted.filter((v): v is [string, number] => Array.isArray(v) && typeof v[0] === 'string' && v[0].length <= 500 && typeof v[1] === 'number' && v[1] > now - 86_400_000 && v[1] <= now) : []
    for (const [key, time] of entries.slice(-512)) this.seen.set(key, time)
    const exists = this.seen.has(id)
    this.seen.set(id, now)
    this.seen = new Map([...this.seen].filter(([, time]) => time > now - 86_400_000).slice(-512))
    try { this.deps.storage.setItem(SEEN_KEY, JSON.stringify([...this.seen])) } catch { /* Private mode still has per-tab deduplication and native tags. */ }
    return exists
  }
  async handle(event: ServerMsg) {
    if (this.stopped) return
    if (event.type === 'agent.prompt.updated' && event.prompt.status !== 'pending') {
      const id = `prompt:${event.prompt.id}`
      this.closed.add(id); if (this.closed.size > 512) this.closed.delete(this.closed.values().next().value!)
      this.close(id); return
    }
    if (event.type === 'session.restored') this.dismissedBoxes.delete(`${event.session.workspaceId}:${event.session.boxId}`)
    if (event.type === 'workspace.deleted' || event.type === 'session.settled') {
      const workspaceId = event.type === 'session.settled' ? event.session.workspaceId : event.workspaceId
      if (event.type === 'workspace.deleted') this.dismissedWorkspaces.add(workspaceId)
      else this.dismissedBoxes.add(`${workspaceId}:${event.session.boxId}`)
      if (this.dismissedWorkspaces.size > 512) this.dismissedWorkspaces.delete(this.dismissedWorkspaces.values().next().value!)
      if (this.dismissedBoxes.size > 512) this.dismissedBoxes.delete(this.dismissedBoxes.values().next().value!)
      for (const [id, entry] of this.notices) if (entry.target.workspaceId === workspaceId && (event.type !== 'session.settled' || entry.target.boxId === event.session.boxId)) this.close(id)
      return
    }
    const workspaceId = event.type === 'agent.prompt.updated' ? event.prompt.workspaceId : event.type === 'agent.task.completed' ? event.workspaceId : ''
    const notice = desktopNotice(event, this.deps.projectName(workspaceId), this.deps.now())
    if (!notice) return
    try { await this.deps.lock(() => {
      if (this.stopped || this.closed.has(notice.id) || this.dismissedWorkspaces.has(notice.target.workspaceId) || this.dismissedBoxes.has(`${notice.target.workspaceId}:${notice.target.boxId}`)) return
      if (this.remember(notice.id)) return
      const prefs = this.deps.preferences()
      if (!prefs.enabled || !prefs[notice.kind] || this.deps.permission() !== 'granted' || this.deps.focused()) return
      // Recheck expiry after waiting for another tab to release the notification lock.
      if (event.type === 'agent.prompt.updated' && event.prompt.expiresAt <= this.deps.now()) return
      try {
        const handle = this.deps.show(notice)
        if (this.notices.size >= 40) this.close(this.notices.keys().next().value!)
        this.notices.set(notice.id, { handle, target: notice.target })
        handle.onclick = event => { event.preventDefault(); this.close(notice.id); this.deps.open(notice.target) }
        handle.onclose = () => { this.notices.delete(notice.id) }
        handle.onerror = () => { this.close(notice.id); this.deps.error('The browser could not display a desktop notification. Check site and system notification settings.') }
      } catch { this.deps.error('Desktop notifications are unavailable in this browser. Check site and system notification settings.') }
    }) } catch { this.deps.error('Unable to coordinate desktop notifications. Try reopening the app.') }
  }
}
