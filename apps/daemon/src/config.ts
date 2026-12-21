import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DAEMON_PORT } from '@canvyard/shared'

export interface DaemonConfig {
  /** Root data directory, `~/.canvyard` by default for new installations. */
  dataDir: string
  dbPath: string
  workspacesDir: string
  host: string
  port: number
}

function defaultDataDir(homeDir: string): string {
  const canvyardHome = path.join(homeDir, '.canvyard')
  return [canvyardHome, path.join(homeDir, '.agentbox'), path.join(homeDir, '.tileflock'), path.join(homeDir, '.agent-canvas')]
    .find((directory) => existsSync(directory)) ?? canvyardHome
}

/** Prefer Canvyard settings, retaining pre-rename deployment configuration. */
export function brandEnv(key: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`CANVYARD_${key}`] ?? env[`AGENTBOX_${key}`] ?? env[`TILEFLOCK_${key}`]
}

export function loadDaemonPort(env: NodeJS.ProcessEnv = process.env): number {
  const port = Number.parseInt(brandEnv('PORT', env) ?? env['AGENT_CANVAS_PORT'] ?? '', 10)
  return Number.isFinite(port) && port > 0 ? port : DAEMON_PORT
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir()): DaemonConfig {
  const dataDir = path.resolve(brandEnv('HOME', env) ?? env['AGENT_CANVAS_HOME'] ?? defaultDataDir(homeDir))
  return {
    dataDir,
    dbPath: path.join(dataDir, 'app.db'),
    workspacesDir: path.join(dataDir, 'workspaces'),
    // Local-first: only ever listen on loopback.
    host: '127.0.0.1',
    port: loadDaemonPort(env),
  }
}

export const DAEMON_VERSION = '0.1.0'
