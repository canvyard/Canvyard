// Optional real-browser check. All application data and update jobs are synthetic.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createApp } from '../apps/daemon/src/server.ts'
import { loadConfig } from '../apps/daemon/src/config.ts'
import { EchoRuntimeFactory } from '../apps/daemon/src/runtime/EchoRuntime.ts'
import { githubFixture } from '../apps/daemon/src/updates/testSupport.ts'
import { loadJob, saveJob } from '../apps/daemon/src/updates/storage.ts'

const require = createRequire(new URL('../apps/daemon/package.json', import.meta.url))
const {chromium} = require('playwright-core')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-update-ui-'))
let browser, app
try {
  if (!process.env.CANVYARD_CHROMIUM_PATH) throw new Error('Set CANVYARD_CHROMIUM_PATH to an installed Chromium executable.')
  const created = await createApp(loadConfig({CANVYARD_HOME: directory}), {
    runtimeFactory: new EchoRuntimeFactory(), webRoot: fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
    updates: {managed: {schemaVersion: 1, installRoot: '/opt/example-canvyard', node: '/usr/bin/node', pnpm: '/usr/bin/pnpm', service: 'canvyard.service', origin: 'http://127.0.0.1:4317', repository: 'canvyard/Canvyard'}, fetcher: githubFixture(),
      launch: async job => {
        if (job.phase === 'prepared') {
          setTimeout(() => {
            created.ctx.maintenance.enter(job.id, () => null)
            job.phase = 'checking'; job.activationStarted = true; saveJob(directory, job)
          }, 50)
        } else job.phase = 'prepared'
        saveJob(directory, job)
      }},
  })
  app = created.app
  const address = await app.listen({host: '127.0.0.1', port: 0})
  browser = await chromium.launch({executablePath: process.env.CANVYARD_CHROMIUM_PATH, headless: true})
  const page = await browser.newPage({viewport: {width: 1280, height: 900}})
  await page.goto(`${address}/dashboard`)
  await page.getByTestId('general-settings-btn').click()
  await page.getByRole('button', {name: 'Version & updates', exact: true}).click()
  await page.getByText('Version 0.2.0 is available').waitFor()
  await page.getByRole('button', {name: 'Update to 0.2.0'}).click()
  await page.getByRole('button', {name: 'Activate v0.2.0'}).waitFor()
  await page.setViewportSize({width: 390, height: 844})
  const box = await page.getByRole('dialog').boundingBox()
  assert.ok(box && box.x >= 0 && box.x + box.width <= 391)
  await page.getByRole('button', {name: 'Activate v0.2.0'}).click()
  await page.getByText('Your data is retained. The app will reconnect automatically.').waitFor()
  assert.equal(await page.locator('[inert]').count(), 1)
  const job = loadJob(directory)
  job.phase = 'rolled-back'; job.message = 'Synthetic rollback verified.'; saveJob(directory, job)
  const reloaded = page.waitForEvent('load', {timeout: 15_000})
  const resumed = await fetch(`${address}/api/updates/${job.id}/control`, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Canvyard-Worker': job.capability}, body: JSON.stringify({action: 'resume'})})
  assert.equal(resumed.status, 200)
  await reloaded
  await page.getByTestId('general-settings-btn').click({timeout: 15_000})
  await page.getByRole('button', {name: 'Version & updates', exact: true}).click()
  await page.getByText('Synthetic rollback verified.').waitFor()
  await page.getByRole('button', {name: 'Close general settings'}).click()
  const workspace = created.ctx.workspaces.list()[0]
  await page.goto(`${address}/w/${workspace.slug}`)
  await page.getByRole('button', {name: 'Project controls', exact: true}).click()
  await page.getByTestId('general-settings-btn').click()
  await page.getByRole('button', {name: 'Version & updates', exact: true}).click()
  await page.getByText('Synthetic rollback verified.').waitFor()
  console.log('Update UI verified: desktop and mobile dialog, offered version, preparation, activation, maintenance admission, rollback reconnection and canvas control.')
} finally {
  await browser?.close()
  await app?.close()
  fs.rmSync(directory, {recursive: true, force: true})
}
