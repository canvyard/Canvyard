import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { validateManagedConfig, type ManagedConfig } from './storage'

export function validateLayout(config: ManagedConfig, dataDir: string, runningRoot?: string): string {
  validateManagedConfig(config)
  const root = fs.realpathSync(config.installRoot)
  const current = path.join(root, 'current')
  if (!fs.lstatSync(current).isSymbolicLink()) throw new Error('Managed updates require a current symlink.')
  const previous = fs.realpathSync(current)
  if (path.dirname(previous) !== path.join(root, 'releases') || !fs.statSync(previous).isDirectory()) throw new Error('Current must point to a direct child of releases.')
  const data = fs.realpathSync(dataDir)
  if (data === root || data.startsWith(root + path.sep) || root.startsWith(data + path.sep)) throw new Error('Application data must be outside the installation root.')
  if (runningRoot && fs.realpathSync(runningRoot) !== previous) throw new Error('This daemon is not running from the managed current release.')
  if (fs.existsSync(path.join(previous, '.private'))) throw new Error('Move private deployment overlays outside replaceable releases before enabling updates.')
  for (const executable of [config.node, config.pnpm]) fs.accessSync(executable, fs.constants.X_OK)
  return previous
}

export function validateService(config: ManagedConfig, run: typeof execFileSync = execFileSync): void {
  const properties = run('systemctl', ['--user', 'show', config.service, '--property=WorkingDirectory', '--property=ExecStart', '--property=Environment', '--property=KillMode'], {encoding: 'utf8', timeout: 10_000}).toString()
  const expected = path.join(config.installRoot, 'current')
  const executable = properties.match(/^ExecStart=\{ path=(.+?) ;/m)?.[1]
  let nodeMatches = false
  try {nodeMatches = Boolean(executable) && fs.realpathSync(executable!) === fs.realpathSync(config.node)} catch { /* Missing or ambiguous executables are rejected. */ }
  if (!properties.includes(`WorkingDirectory=${expected}/apps/daemon\n`)
    || !nodeMatches || !properties.includes('src/index.ts')
    || !properties.includes(`CANVYARD_WEB_DIR=${expected}/apps/web/dist`) || !/^KillMode=control-group$/m.test(properties)) throw new Error('The systemd user service must use the documented current release paths, web directory and KillMode=control-group.')
}
