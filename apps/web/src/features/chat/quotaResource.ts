import type { CliQuotaSnapshot } from '@canvyard/shared'

export interface QuotaState { snapshot: CliQuotaSnapshot | null; loading: boolean; error: string | null; now: number }

/** One read and polling timer shared by every mounted consumer of a workspace/CLI. */
export class QuotaResource {
  private state: QuotaState
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private pending: Promise<void> | null = null
  private lastReadAt = -Infinity
  private resetReadAt: number | null = null

  constructor(private readonly read: (refresh: boolean) => Promise<CliQuotaSnapshot>, private readonly clock = Date.now) {
    this.state = { snapshot: null, loading: false, error: null, now: clock() }
  }
  getSnapshot = (): QuotaState => this.state
  private update(patch: Partial<QuotaState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (!this.timer) {
      this.tick()
      this.timer = setInterval(() => this.tick(), 15_000)
    }
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size && this.timer) { clearInterval(this.timer); this.timer = null }
    }
  }
  /** Also used when mounting a cached resource after its clock/reset has advanced. */
  tick(): void {
    const now = this.clock()
    this.update({ now })
    if (this.pending) return
    const snapshot = this.state.snapshot
    const due = snapshot?.groups.flatMap(group => group.windows).some(window => window.resetsAt !== null && window.resetsAt <= now && window.resetsAt > snapshot.checkedAt)
    if (due && snapshot && this.resetReadAt !== snapshot.checkedAt) {
      this.resetReadAt = snapshot.checkedAt
      void this.refresh(true)
    } else if (now - this.lastReadAt >= 60_000) void this.refresh()
  }
  refresh = (force = false): Promise<void> => {
    if (this.pending) return this.pending
    this.lastReadAt = this.clock()
    this.pending = Promise.resolve().then(() => this.read(force)).then(snapshot => {
      if (snapshot.status === 'error') this.update({ error: snapshot.message ?? 'Unable to read quota.', ...(!this.state.snapshot ? { snapshot } : {}) })
      else this.update({ snapshot, error: null })
    }).catch((error: unknown) => this.update({ error: error instanceof Error ? error.message : 'Unable to read quota.' }))
      .finally(() => { this.pending = null; this.update({ loading: false, now: this.clock() }) })
    this.update({ loading: true })
    return this.pending
  }
}
