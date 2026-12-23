import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { execFileSync } from 'node:child_process'
import { validateService } from './installation'
import type { ManagedConfig } from './storage'

it('accepts a service executable symlink to the configured Node and rejects a different executable', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-installation-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const alias = path.join(root, 'node')
  fs.symlinkSync(process.execPath, alias)
  const config: ManagedConfig = {schemaVersion: 1, installRoot: root, service: 'canvyard.service', origin: 'http://127.0.0.1:4317', node: fs.realpathSync(process.execPath), pnpm: alias, repository: 'example/canvyard'}
  const properties = (executable: string) => `ExecStart={ path=${executable} ; argv[]=${executable} --import tsx src/index.ts ; }\nWorkingDirectory=${root}/current/apps/daemon\nEnvironment=CANVYARD_WEB_DIR=${root}/current/apps/web/dist\nKillMode=control-group\n`
  const runner = (value: string) => (() => value) as unknown as typeof execFileSync
  validateService(config, runner(properties(alias)))
  fs.writeFileSync(path.join(root, 'other-node'), 'different executable')
  assert.throws(() => validateService(config, runner(properties(path.join(root, 'other-node')))), /systemd user service/)
  assert.throws(() => validateService(config, runner(properties(path.join(root, 'missing-node')))), /systemd user service/)
})
