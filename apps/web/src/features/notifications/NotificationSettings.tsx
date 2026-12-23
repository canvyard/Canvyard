import * as Popover from '@radix-ui/react-popover'
import { useRef, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { DropdownPopover } from '../../ui/DropdownPopover'
import type { DesktopNotificationSettings } from './useDesktopNotifications'

export function NotificationSettings({ settings }: { settings: DesktopNotificationSettings }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [align, setAlign] = useState<'start' | 'end'>('end')
  const { preferences, permission } = settings
  const enabled = preferences.enabled && permission === 'granted'
  const Icon = enabled ? Bell : BellOff
  return <Popover.Root open={open} onOpenChange={next => {
    if (next && trigger.current) {
      const bounds = trigger.current.getBoundingClientRect()
      setAlign(bounds.left + bounds.width / 2 > window.innerWidth / 2 ? 'end' : 'start')
    }
    setOpen(next)
  }}>
    <Popover.Trigger asChild><button ref={trigger} type="button" data-testid="notification-settings" aria-label={`Desktop notifications: ${enabled ? 'on' : 'off'}`} title="Desktop notifications" className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-sm ${enabled ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'}`}><Icon aria-hidden="true" className="h-3.5 w-3.5" /><span>Notifications</span></button></Popover.Trigger>
    <DropdownPopover aria-label="Desktop notifications" className="w-80 space-y-3 p-4" align={align} onCanvasPointerDownOutside={() => setOpen(false)}>
      <NotificationOptions settings={settings} />
    </DropdownPopover>
  </Popover.Root>
}

export function NotificationOptions({ settings }: { settings: DesktopNotificationSettings }) {
  const { preferences, permission, requesting, error, update, enable } = settings
  const enabled = preferences.enabled && permission === 'granted'
  return <div className="space-y-4">
      <div><h2 className="text-sm font-semibold text-slate-900">Desktop notifications</h2><p className="mt-1 text-xs leading-relaxed text-slate-500">Get alerts from every project while Canvyard is in the background. Click an alert to open the agent’s chat.</p></div>
      <p role="status" className="text-xs text-slate-600">{permission === 'unsupported' ? 'Unavailable in this browser. Try a desktop browser on localhost or HTTPS.' : permission === 'denied' ? 'Blocked by your browser. Allow notifications in this site’s settings, then return here.' : enabled ? 'On · Keep a Canvyard tab open.' : 'Off · Enable to allow desktop alerts.'}</p>
      {enabled ? <button type="button" onClick={() => update({ enabled: false })} className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700">Turn off notifications</button> : <button type="button" disabled={requesting || permission === 'unsupported' || permission === 'denied'} onClick={() => void enable()} className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{requesting ? 'Waiting for browser…' : 'Enable desktop notifications'}</button>}
      <fieldset className="space-y-2 border-t border-slate-100 pt-3"><legend className="sr-only">Notification types</legend>
        {([['approval', 'Approval requests'], ['question', 'Agent questions'], ['completion', 'Finished tasks']] as const).map(([key, title]) => <label key={key} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={preferences[key]} onChange={event => update({ [key]: event.target.checked })} />{title}</label>)}
      </fieldset>
      <p className="text-[11px] leading-relaxed text-slate-500">Alerts include agent/project names, never question text, commands, replies, or environment values. Browser and system notification settings still apply.</p>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </div>
}
