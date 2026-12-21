import { useCallback, useEffect, useRef, useState } from 'react'
import type { Workspace } from '@canvyard/shared'
import { daemonSocket } from '../../api/socket'
import { DEFAULT_NOTIFICATIONS, DesktopNotificationController, NOTIFICATION_SETTINGS_KEY, readNotificationPreferences, type NotificationPreferences, type NotificationStorage, type NotificationTarget } from './desktopNotifications'

const storage: NotificationStorage = { getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value) }
const permission = () => typeof Notification !== 'undefined' && window.isSecureContext ? Notification.permission : 'unsupported'
const FOCUS_KEY = 'agentcanvas:notifications:focus:v1'

export function useDesktopNotifications(workspaces: Workspace[], onOpen: (target: NotificationTarget) => void) {
  const [preferences, setPreferences] = useState(() => readNotificationPreferences(storage))
  const [browserPermission, setPermission] = useState(permission)
  const [error, setError] = useState<string | null>(null)
  const [requesting, setRequesting] = useState(false)
  const controller = useRef<DesktopNotificationController | null>(null)
  const live = useRef({ workspaces, onOpen, preferences })
  live.current = { workspaces, onOpen, preferences }

  useEffect(() => {
    const clientId = crypto.randomUUID()
    const localFocus = () => document.visibilityState === 'visible' && document.hasFocus()
    const refresh = () => {
      setPermission(permission())
      const settings = readNotificationPreferences(storage)
      live.current.preferences = settings; setPreferences(settings)
      if (!settings.enabled || permission() !== 'granted') controller.current?.closeAll()
      try {
        if (localFocus()) { storage.setItem(FOCUS_KEY, JSON.stringify({ id: clientId, at: Date.now() })); controller.current?.closeAll() }
        else { const active = JSON.parse(storage.getItem(FOCUS_KEY) ?? 'null'); if (active?.id === clientId) storage.setItem(FOCUS_KEY, 'null') }
      } catch { /* Storage restrictions should not prevent notifications in this tab. */ }
    }
    const focused = () => {
      if (localFocus()) return true
      try { const active = JSON.parse(storage.getItem(FOCUS_KEY) ?? 'null'); return typeof active?.at === 'number' && active.at <= Date.now() && active.at > Date.now() - 45_000 }
      catch { return false }
    }
    const service = new DesktopNotificationController({ storage, now: Date.now, permission, focused,
      preferences: () => live.current.preferences,
      projectName: id => live.current.workspaces.find(w => w.id === id)?.name,
      lock: work => navigator.locks ? navigator.locks.request('agentcanvas-desktop-notifications', work) : Promise.resolve().then(work),
      show: notice => new Notification(notice.title, { body: notice.body, tag: notice.id }),
      open: target => { window.focus(); live.current.onOpen(target) }, error: setError,
    })
    controller.current = service
    const off = daemonSocket.subscribe(event => { void service.handle(event) })
    const onStorage = (event: StorageEvent) => { if (event.key === NOTIFICATION_SETTINGS_KEY || event.key === null) refresh() }
    const releaseFocus = () => { try { const active = JSON.parse(storage.getItem(FOCUS_KEY) ?? 'null'); if (active?.id === clientId) storage.setItem(FOCUS_KEY, 'null') } catch { /* Best effort. */ } }
    window.addEventListener('focus', refresh); window.addEventListener('blur', refresh); window.addEventListener('storage', onStorage); window.addEventListener('pagehide', releaseFocus)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(refresh, 15_000)
    refresh()
    return () => {
      off(); service.stop(); controller.current = null; window.clearInterval(timer)
      window.removeEventListener('focus', refresh); window.removeEventListener('blur', refresh); window.removeEventListener('storage', onStorage); window.removeEventListener('pagehide', releaseFocus)
      document.removeEventListener('visibilitychange', refresh)
      releaseFocus()
    }
  }, [])
  const update = useCallback((patch: Partial<NotificationPreferences>) => {
    const next = { ...live.current.preferences, ...patch }
    live.current.preferences = next; setPreferences(next); setError(null)
    if (!next.enabled) controller.current?.closeAll()
    try { storage.setItem(NOTIFICATION_SETTINGS_KEY, JSON.stringify(next)) }
    catch { setError('Your browser blocked saving notification preferences. Allow local storage to keep this choice after reloading.') }
  }, [])
  const enable = useCallback(async () => {
    setError(null)
    if (permission() === 'unsupported') { setError('This browser does not support desktop notifications. Open Canvyard in a desktop browser using localhost or HTTPS.'); return }
    if (permission() === 'denied') { setError('Notifications are blocked. Allow them in this site’s browser settings, then return here.'); return }
    setRequesting(true)
    try {
      const result = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
      setPermission(result)
      if (result === 'granted') update({ enabled: true })
      else { update({ enabled: false }); if (result === 'denied') setError('Notifications are blocked. Allow them in this site’s browser settings to enable alerts.') }
    } catch { setError('The browser could not request notification permission. Try opening Canvyard in a desktop browser.') }
    finally { setRequesting(false) }
  }, [update])
  return { preferences: preferences ?? DEFAULT_NOTIFICATIONS, permission: browserPermission, error, requesting, update, enable }
}
export type DesktopNotificationSettings = ReturnType<typeof useDesktopNotifications>
