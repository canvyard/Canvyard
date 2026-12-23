import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadConfig } from '../config'
import { validateLayout, validateService } from './installation'
import { atomicJSON, updateDirectory, validateManagedConfig } from './storage'

const {values} = parseArgs({options: {root: {type: 'string'}, pnpm: {type: 'string'}, service: {type: 'string', default: 'canvyard.service'}, repository: {type: 'string', default: 'canvyard/Canvyard'}}})
try {
  if (process.platform !== 'linux' || !process.versions.node.startsWith('24.')) throw new Error('Setup requires Linux, Node 24 and a systemd user service.')
  if (!values.root || !values.pnpm) throw new Error('Usage: pnpm updates:setup --root /absolute/install/root --pnpm /absolute/pnpm')
  const daemon = loadConfig()
  const config = validateManagedConfig({schemaVersion: 1, installRoot: fs.realpathSync(values.root), node: process.execPath, pnpm: path.resolve(values.pnpm),
    service: values.service, repository: values.repository, origin: `http://127.0.0.1:${daemon.port}`})
  validateLayout(config, daemon.dataDir, fileURLToPath(new URL('../../../../', import.meta.url)))
  validateService(config)
  atomicJSON(path.join(updateDirectory(daemon.dataDir), 'config.json'), config)
  console.log('Managed updates configured locally. Restart Canvyard when idle to enable the install action. No service configuration was changed.')
} catch (error) { console.error(error instanceof Error ? error.message : 'Setup failed.'); process.exitCode = 1 }
