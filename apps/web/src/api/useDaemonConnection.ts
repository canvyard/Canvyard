import { useSyncExternalStore } from 'react'
import { daemonSocket } from './socket'

const subscribe = (changed: () => void) => daemonSocket.onStateChange(changed)
const snapshot = () => daemonSocket.getState()

/** Read the transport itself, rather than a second store that hot reload can reset. */
export function useDaemonConnection() {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
