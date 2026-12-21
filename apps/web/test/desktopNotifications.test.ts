import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ServerMsg } from '@canvyard/shared'
import { DEFAULT_NOTIFICATIONS, DesktopNotificationController, NOTIFICATION_SETTINGS_KEY, desktopNotice, readNotificationPreferences, type DesktopNotice, type NoticeHandle } from '../src/features/notifications/desktopNotifications.ts'

const pending = (id = 'permission', boxId = 'shape:child'): ServerMsg => ({ type: 'agent.prompt.updated', prompt: {
  id, boxId, workspaceId: 'other-project', sessionId: 'child-session', ownerBoxId: 'shape:parent', provider: 'claude', kind: 'permission', title: 'PRIVATE TOOL', details: 'PRIVATE COMMAND AND ENV',
  questions: [], canApprove: true, approveLabel: 'Approve once', status: 'pending', createdAt: 900, expiresAt: 5000,
} })
const finished = (id = 'turn1'): ServerMsg => ({ type: 'agent.task.completed', id, workspaceId: 'other-project', boxId: 'shape:child', sessionId: 'child-session', title: 'Researcher', completedAt: 1000 })
function fixture(shared = new Map<string, string>()) {
  let now = 1000, focused = false, permission = 'granted'
  const prefs = { ...DEFAULT_NOTIFICATIONS, enabled: true }
  const shown: { notice: DesktopNotice; handle: NoticeHandle & { closed: boolean } }[] = [], opened: unknown[] = [], errors: string[] = []
  const storage = { getItem: (key: string) => shared.get(key) ?? null, setItem: (key: string, value: string) => { shared.set(key, value) } }
  const deps = { storage, now: () => now, preferences: () => prefs, focused: () => focused, permission: () => permission, projectName: () => 'Tasks',
    lock: async (work: () => void) => { work() },
    show: (notice: DesktopNotice) => { const handle = { closed: false, close() { this.closed = true }, onclick: null, onerror: null, onclose: null } as NoticeHandle & { closed: boolean }; shown.push({ notice, handle }); return handle },
    open: (target: unknown) => { opened.push(target) }, error: (error: string) => { errors.push(error) },
  }
  return { deps, service: new DesktopNotificationController(deps), shown, opened, errors, prefs, storage, focus: (value: boolean) => { focused = value }, permission: (value: string) => { permission = value }, time: (value: number) => { now = value } }
}
describe('desktop agent notifications', () => {
  it('sends background approval, question, and completion alerts across projects with exact child click targets and no private content', async () => {
    const f = fixture()
    await f.service.handle(pending())
    const q = pending('question') as Extract<ServerMsg, { type: 'agent.prompt.updated' }>
    q.prompt.kind = 'question'; q.prompt.questions = [{ id: 'secret', question: 'PRIVATE QUESTION', header: 'PRIVATE', options: [], secret: true, multiSelect: false, allowOther: true }]
    await f.service.handle(q); await f.service.handle(finished())
    assert.deepEqual(f.shown.map(value => value.notice.kind), ['approval', 'question', 'completion'])
    assert.equal(JSON.stringify(f.shown.map(value => value.notice)).includes('PRIVATE'), false)
    assert.match(f.shown[0]!.notice.body, /Tasks/)
    f.shown[0]!.handle.onclick!(new Event('click'))
    assert.deepEqual(f.opened, [{ workspaceId: 'other-project', boxId: 'shape:child' }]); assert.equal(f.shown[0]!.handle.closed, true)
  })
  it('never asks for permission, suppresses focused/off/denied/unsupported and per-category disabled alerts', async () => {
    const f = fixture()
    f.focus(true); await f.service.handle(pending('focused'))
    f.focus(false); f.prefs.enabled = false; await f.service.handle(pending('disabled'))
    f.prefs.enabled = true; f.permission('denied'); await f.service.handle(pending('denied'))
    f.permission('unsupported'); await f.service.handle(pending('unsupported'))
    f.permission('default'); await f.service.handle(pending('unasked'))
    f.permission('granted'); f.prefs.approval = false; await f.service.handle(pending('muted'))
    f.prefs.completion = false; await f.service.handle(finished('muted'))
    assert.equal(f.shown.length, 0)
  })
  it('deduplicates across tabs, repeated frames, and reloads without replaying snapshots or old completed tasks', async () => {
    const shared = new Map<string, string>(), a = fixture(shared), b = fixture(shared)
    await Promise.all([a.service.handle(pending()), b.service.handle(pending())])
    await a.service.handle(pending()); assert.equal(a.shown.length + b.shown.length, 1)
    a.service.stop(); const reloaded = fixture(shared); await reloaded.service.handle(pending()); assert.equal(reloaded.shown.length, 0)
    await reloaded.service.handle({ type: 'sessions.synced', workspaceId: 'other-project', states: [{ boxId: 'shape:child', status: 'idle' }] })
    assert.equal(reloaded.shown.length, 0)
    const ledger = JSON.stringify([...shared]); assert.equal(ledger.includes('PRIVATE'), false); assert.equal(ledger.includes('Tasks'), false)
  })
  it('closes resolved requests and prevents cancellation, expiry, or shutdown during a queued lock from displaying stale alerts', async () => {
    const f = fixture(), event = pending() as Extract<ServerMsg, { type: 'agent.prompt.updated' }>
    await f.service.handle(event)
    await f.service.handle({ ...event, prompt: { ...event.prompt, status: 'approved' } })
    assert.equal(f.shown[0]!.handle.closed, true)
    let queued: (() => void) | undefined
    const delayed = new DesktopNotificationController({ ...f.deps, lock: async work => { queued = work } })
    await delayed.handle(pending('cancelled'))
    const cancelled = pending('cancelled') as Extract<ServerMsg, { type: 'agent.prompt.updated' }>
    await delayed.handle({ ...cancelled, prompt: { ...cancelled.prompt, status: 'expired' } }); queued!()
    assert.equal(f.shown.length, 1)
    await delayed.handle(pending('expired')); f.time(6000); queued!(); assert.equal(f.shown.length, 1)
    f.time(1000); await delayed.handle(pending('stopped')); delayed.stop(); queued!(); assert.equal(f.shown.length, 1)
  })
  it('closes outstanding notifications when the project is deleted, settings turn off, or the controller stops', async () => {
    const f = fixture(); await f.service.handle(pending()); await f.service.handle(finished())
    await f.service.handle({ type: 'workspace.deleted', workspaceId: 'other-project' })
    assert.ok(f.shown.every(value => value.handle.closed))
    await f.service.handle(pending('next')); assert.equal(f.shown.length, 2)
    const active = fixture(); await active.service.handle(pending('next')); active.service.closeAll(); assert.ok(active.shown.every(value => value.handle.closed))
    active.service.stop(); await active.service.handle(finished('late')); assert.equal(active.shown.length, 1)
  })
  it('handles blocked storage and notification delivery without breaking the event stream', async () => {
    const f = fixture()
    const blocked = new DesktopNotificationController({ ...f.deps, storage: { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }, show: () => { throw new Error('unsupported constructor') } })
    await blocked.handle(pending()); await blocked.handle(pending()); assert.equal(f.errors.length, 1)
    await f.service.handle(finished()); f.shown[0]!.handle.onerror!(new Event('error')); assert.equal(f.errors.length, 2)
    assert.equal(f.shown[0]!.handle.closed, true)
    const locked = new DesktopNotificationController({ ...f.deps, lock: () => { throw new Error('Lock API blocked') } })
    await locked.handle(pending('lock-blocked')); assert.equal(f.errors.length, 3)
  })
  it('does not deliver an alert queued before its project was deleted', async () => {
    const f = fixture(); let queued: (() => void) | undefined
    const service = new DesktopNotificationController({ ...f.deps, lock: async work => { queued = work } })
    await service.handle(finished())
    await service.handle({ type: 'workspace.deleted', workspaceId: 'other-project' })
    queued!(); assert.equal(f.shown.length, 0)
  })
  it('keeps preferences opt-in and sanitizes malformed persisted settings and notification labels', () => {
    const f = fixture(); assert.deepEqual(readNotificationPreferences(f.storage), DEFAULT_NOTIFICATIONS)
    f.storage.setItem(NOTIFICATION_SETTINGS_KEY, '{bad json'); assert.deepEqual(readNotificationPreferences(f.storage), DEFAULT_NOTIFICATIONS)
    f.storage.setItem(NOTIFICATION_SETTINGS_KEY, JSON.stringify({ enabled: true, completion: false, question: 'false' }))
    assert.deepEqual(readNotificationPreferences(f.storage), { ...DEFAULT_NOTIFICATIONS, enabled: true, completion: false })
    const event = finished() as Extract<ServerMsg, { type: 'agent.task.completed' }>; event.title = '\u202ePRIVATE\n' + 'x'.repeat(200)
    const notice = desktopNotice(event, 'Project\u0000', 1000)!
    assert.equal(notice.body.includes('\u202e'), false); assert.equal(notice.body.includes('\u0000'), false); assert.ok(notice.body.length < 200)
  })
})
