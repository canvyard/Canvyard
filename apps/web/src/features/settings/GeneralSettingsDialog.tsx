import { useEffect, useState } from 'react'
import { Bell, Download, Users } from 'lucide-react'
import { SettingsDialog, type SettingsSection } from './SettingsDialog'
import { NotificationOptions } from '../notifications/NotificationSettings'
import type { DesktopNotificationSettings } from '../notifications/useDesktopNotifications'
import { RoleLibraryDialog } from '../collaboration/RoleLibraryDialog'
import { UpdateSettings } from '../updates/UpdateProvider'

const sections: SettingsSection[] = [
  { id: 'roles', label: 'Role library', group: 'Application', icon: Users },
  { id: 'notifications', label: 'Notifications', group: 'Application', icon: Bell },
  { id: 'updates', label: 'Version & updates', group: 'Application', icon: Download },
]

export function GeneralSettingsDialog({ open, onOpenChange, notifications }: { open: boolean; onOpenChange: (open: boolean) => void; notifications: DesktopNotificationSettings }) {
  const [section, setSection] = useState('notifications')
  const [rolesVisited, setRolesVisited] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setSection('notifications'); setRolesVisited(false) } }, [open])
  return <SettingsDialog title="General settings" description="Application settings shared across projects" open={open} onOpenChange={onOpenChange} sections={sections} selected={section} busy={busy} onSelect={next => { setSection(next); if (next === 'roles') setRolesVisited(true) }}>
    <div hidden={section !== 'roles'} className="h-full">{open && rolesVisited && <RoleLibraryDialog embedded onBusyChange={setBusy} onClose={() => onOpenChange(false)} />}</div>
    {section === 'notifications' && <div className="p-5"><NotificationOptions settings={notifications} /></div>}
    {section === 'updates' && <div className="p-5"><UpdateSettings /></div>}
  </SettingsDialog>
}
