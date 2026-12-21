import { DashboardLayoutSchema, type DashboardLayout, type DashboardPlacement } from '@canvyard/shared'

interface Snapshot extends DashboardPlacement { saving: boolean; error: string | null }
interface Cache { layout: DashboardLayout; pending: boolean }
interface Options {
  save: (layout: DashboardLayout) => Promise<DashboardPlacement>
  readCache: () => Cache | null
  writeCache: (value: Cache) => void
}

/** Serialize saves per pin, retaining the newest drop even during navigation or a failed save. */
export class DashboardLayoutStore {
  private remote: DashboardPlacement
  private snapshot: Snapshot
  private pending: DashboardLayout | null = null
  private writing = false
  private disposed = false
  private listeners = new Set<() => void>()
  constructor(initial: DashboardPlacement, private readonly options: Options) {
    this.remote = initial
    try {
      const cached = options.readCache()
      if (cached?.pending === true && DashboardLayoutSchema.safeParse(cached.layout).success) this.pending = cached.layout
    } catch { /* Browser storage can be disabled. */ }
    this.snapshot = { ...initial, layout: this.pending ?? initial.layout, saving: false, error: null }
  }
  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private emit() { for (const listener of this.listeners) listener() }
  private cache() { if (this.disposed) return; try { this.options.writeCache({ layout: this.snapshot.layout, pending: this.pending !== null || this.writing }) } catch { /* The daemon remains the durable source. */ } }
  dispose() { this.disposed = true; this.pending = null }
  receive(remote: DashboardPlacement) {
    if (this.disposed) return
    if (remote.revision < this.remote.revision) return
    this.remote = remote
    this.snapshot = { ...this.snapshot, revision: remote.revision, layout: this.pending || this.writing ? this.snapshot.layout : remote.layout }
    this.cache(); this.emit()
  }
  set(layout: DashboardLayout) {
    if (this.disposed) return
    this.pending = DashboardLayoutSchema.parse(layout)
    this.snapshot = { ...this.snapshot, layout: this.pending, error: null }
    this.cache(); this.emit()
    void this.flush()
  }
  async flush() {
    if (this.disposed || this.writing || !this.pending) return
    this.writing = true
    this.snapshot = { ...this.snapshot, saving: true }; this.emit()
    let sent = this.pending
    try {
      while (this.pending) {
        sent = this.pending; this.pending = null
        this.cache()
        const remote = await this.options.save(sent)
        if (this.disposed) return
        if (remote.revision >= this.remote.revision) this.remote = remote
        this.snapshot = { ...this.snapshot, revision: this.remote.revision, layout: this.pending ?? this.remote.layout, error: null }
        this.emit()
      }
    } catch {
      if (this.disposed) return
      this.pending ??= sent
      this.snapshot = { ...this.snapshot, error: 'Layout not saved to the daemon.' }
    } finally {
      this.writing = false
      this.snapshot = { ...this.snapshot, saving: false }
      this.cache(); this.emit()
    }
  }
}
