import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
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

export const APPLICATION_PACKAGE = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {version: string; packageManager: string}
export const DAEMON_VERSION = APPLICATION_PACKAGE.version
export const BUILD_COMMIT: string | null = (() => {
  try {return (JSON.parse(readFileSync(new URL('../../../release.json', import.meta.url), 'utf8')) as {commit: string}).commit} catch { /* Source checkout. */ }
  if (!existsSync(new URL('../../../.git', import.meta.url))) return null
  try {return execFileSync('git', ['rev-parse', 'HEAD'], {cwd: new URL('../../../', import.meta.url), stdio: 'pipe', timeout: 2000}).toString().trim()} catch {return null}
})()
