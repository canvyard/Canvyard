import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { daemonSocket } from './api/socket'
import { UpdateProvider } from './features/updates/UpdateProvider'

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('Missing #root element')

// Transport lifetime belongs to the page, not React mounts or Fast Refresh effects.
daemonSocket.connect()

createRoot(rootEl).render(
  <StrictMode>
    <UpdateProvider><App /></UpdateProvider>
  </StrictMode>,
)
