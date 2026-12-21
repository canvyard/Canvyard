import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { CLI_PROVIDERS, CLI_PROVIDER_LABELS, type CliProvider, type LocalAgentInfo } from '@canvyard/shared'

export function findLocalCli(provider: CliProvider, searchPath = process.env['PATH'] ?? ''): string | null {
  const command = process.platform === 'win32' ? `${provider}.exe` : provider
  const candidates = [...searchPath.split(path.delimiter).filter(Boolean), path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'].map(directory => path.resolve(directory, command))
  if (provider === 'hermes') {
    const configured = process.env['CANVYARD_HERMES_PATH']
    if (configured) {
      if (!path.isAbsolute(configured)) return null
      candidates.splice(0, candidates.length, configured)
    } else {
      const checkout = path.join(os.homedir(), '.hermes', 'hermes-agent')
      candidates.push(...['.hermes', '.venv', 'venv'].map(directory => path.join(checkout, directory, 'bin', 'hermes')))
    }
  }
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate } }
    catch { /* Continue searching without executing a shell. */ }
  }
  return null
}

export function listLocalAgents(): LocalAgentInfo[] {
  return CLI_PROVIDERS.map(id => ({ id, name: CLI_PROVIDER_LABELS[id], installed: findLocalCli(id) !== null }))
}
