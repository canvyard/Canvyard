import { useSyncExternalStore } from 'react'

export interface Atom<T> {
  readonly name: string
  readonly id: number
  getRevision(): number
  get(): T
  set(value: T): void
  update(updater: (value: T) => T): void
  subscribe(listener: () => void): () => void
}

type Tracker = (atom: Atom<unknown>, value: unknown) => void
let activeTracker: Tracker | undefined
let nextId = 0

export function atom<T>(name: string, initial: T): Atom<T> {
  let value = initial
  let revision = 0
  const id = ++nextId
  const listeners = new Set<() => void>()
  return {
    name,
    id,
    getRevision: () => revision,
    get() {
      activeTracker?.(this as Atom<unknown>, value)
      return value
    },
    set(next) {
      if (Object.is(value, next)) return
      value = next
      revision++
      for (const listener of [...listeners]) listener()
    },
    update(updater) { this.set(updater(value)) },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** Reactively computes a value, tracking every atom read by `compute`. */
export function useValue<T>(_label: string, compute: () => T, _dependencies?: readonly unknown[]): T {
  const sources = new Map<Atom<unknown>, unknown>()
  const previous = activeTracker
  activeTracker = (source, value) => {
    if (!sources.has(source)) sources.set(source, value)
  }
  let result: T
  try {
    result = compute()
  } finally {
    activeTracker = previous
  }

  const subscribe = (listener: () => void) => {
    const cleanups = Array.from(sources.keys(), source => source.subscribe(listener))
    return () => { for (const unsubscribe of cleanups) unsubscribe() }
  }
  // Snapshots describe actual source revisions, independent of this render.
  // A relative "changed" boolean would reset on every render and lose updates.
  const snapshot = () => Array.from(sources.keys(), source => `${source.id}:${source.getRevision()}`).join('|')
  useSyncExternalStore(subscribe, snapshot, snapshot)
  return result
}
