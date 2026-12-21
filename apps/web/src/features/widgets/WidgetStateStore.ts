import { MAX_WIDGET_STATE_BYTES, WidgetStateValuesSchema, type WidgetStateSnapshot, type WidgetStateValues } from '@canvyard/shared'

export interface WidgetStateCache { values: WidgetStateValues; pending: WidgetStateValues; revision: number }
interface State extends WidgetStateSnapshot { ready: boolean; error: string | null }
interface Options {
  load: () => Promise<WidgetStateSnapshot>
  save: (patch: WidgetStateValues) => Promise<WidgetStateSnapshot>
  readCache: () => WidgetStateCache | null
  writeCache: (cache: WidgetStateCache) => void
}

/** One store per artifact: views share optimistic edits and a durable browser outbox. */
export class WidgetStateStore {
  private state: State
  private remote: WidgetStateSnapshot
  private pending: WidgetStateValues
  private inFlight: WidgetStateValues = {}
  private listeners = new Set<() => void>()
  private loading: Promise<void> | null = null
  private reloadRequested = false
  private saving = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  constructor(private readonly options: Options) {
    let cached: WidgetStateCache | null = null
    try { cached = options.readCache() } catch { /* Storage may be unavailable. */ }
    this.pending = cached?.pending ?? {}
    this.state = { values: cached?.values ?? {}, revision: cached?.revision ?? 0, ready: false, error: null }
    this.remote = { values: cached?.values ?? {}, revision: cached?.revision ?? 0 }
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private emit() { for (const listener of this.listeners) listener() }
  private cache() {
    try {
      this.options.writeCache({ values: this.state.values, pending: { ...this.inFlight, ...this.pending }, revision: this.state.revision })
      return true
    } catch { return false }
  }
  async load() {
    if (this.loading) { this.reloadRequested = true; return this.loading }
    this.loading = (async () => {
      try {
        const remote = await this.options.load()
        if (remote.revision >= this.remote.revision) this.remote = remote
        this.state = { revision: this.remote.revision, values: { ...this.remote.values, ...this.inFlight, ...this.pending }, ready: true, error: null }
      } catch {
        this.state = { ...this.state, ready: true, error: 'Unable to load saved widget state. Changes will retry when connected.' }
      }
      this.cache(); this.emit()
    })()
    await this.loading
    this.loading = null
    if (this.reloadRequested) { this.reloadRequested = false; void this.load() }
    void this.flush()
  }
  patch(patch: unknown) {
    const parsed = WidgetStateValuesSchema.safeParse(patch)
    if (!parsed.success) {
      this.state = { ...this.state, error: 'This widget state change is invalid or too large and could not be saved.' }; this.emit(); return
    }
    const changed = Object.fromEntries(Object.entries(parsed.data).filter(([key, value]) => JSON.stringify(this.state.values[key]) !== JSON.stringify(value)))
    if (!Object.keys(changed).length) return
    const values = { ...this.state.values, ...changed }
    if (!WidgetStateValuesSchema.safeParse(values).success || new TextEncoder().encode(JSON.stringify(values)).length > MAX_WIDGET_STATE_BYTES) {
      this.state = { ...this.state, error: 'Widget state exceeds its 64 KiB or 256 key limit. This change could not be saved.' }; this.emit(); return
    }
    this.pending = { ...this.pending, ...changed }
    this.state = { ...this.state, values }
    const cached = this.cache()
    if (!cached) this.state = { ...this.state, error: 'Browser storage is unavailable. Keep this view open until the state saves.' }
    this.emit()
    void this.flush()
  }
  async flush() {
    if (this.saving || this.loading || !this.state.ready || !Object.keys(this.pending).length) return
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    this.saving = true
    try {
      while (Object.keys(this.pending).length) {
        this.inFlight = this.pending; this.pending = {}; this.cache()
        const remote = await this.options.save(this.inFlight)
        this.inFlight = {}
        // A newer event-driven GET can win the race with a PATCH response.
        if (remote.revision >= this.remote.revision) this.remote = remote
        this.state = { values: { ...this.remote.values, ...this.pending }, revision: this.remote.revision, ready: true, error: null }
        this.cache(); this.emit()
      }
    } catch (error) {
      this.pending = { ...this.inFlight, ...this.pending }; this.inFlight = {}
      const status = error && typeof error === 'object' && 'status' in error ? error.status : null
      const retryable = typeof status !== 'number' || status >= 500 || status === 408 || status === 429
      this.state = { ...this.state, error: retryable ? 'Widget state has not reached the daemon. Retrying automatically.' : 'The daemon could not save this widget state. Check its size and retry.' }
      this.cache(); this.emit()
      if (retryable) this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.flush() }, 2000)
    } finally { this.saving = false }
  }
}
