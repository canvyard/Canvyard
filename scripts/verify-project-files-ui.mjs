// Optional real-browser check. All project data is synthetic and temporary.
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

const require = createRequire(new URL('../apps/daemon/package.json', import.meta.url))
const { chromium } = require('playwright-core')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-files-ui-'))
let browser, app
try {
  if (!process.env.CANVYARD_CHROMIUM_PATH) throw new Error('Set CANVYARD_CHROMIUM_PATH to an installed Chromium executable.')
  const created = await createApp(loadConfig({ CANVYARD_HOME: directory }), {
    updates: { fetcher: githubFixture() }, runtimeFactory: new EchoRuntimeFactory(),
    webRoot: fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  })
  app = created.app
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  browser = await chromium.launch({ executablePath: process.env.CANVYARD_CHROMIUM_PATH, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const workspace = created.ctx.workspaces.list()[0]
  await page.goto(`${address}/w/${workspace.slug}`)
  await page.getByTestId('project-files-btn').click()
  const dialog = page.getByRole('dialog')
  const folder = name => dialog.getByRole('button', { name, exact: true })
  await dialog.getByText('A place for your project knowledge', {exact: true}).waitFor()
  assert.equal(await dialog.getByRole('button', {name: 'Upload files', exact: true}).count(), 0)
  await folder('Agent workspace Agent files · protected').click()
  await dialog.getByText(/Protected agent files/).waitFor()
  assert.equal(await dialog.getByRole('button', {name: 'Upload files', exact: true}).count(), 0)
  assert.equal(await dialog.getByRole('button', {name: /^Delete /}).count(), 0)
  await dialog.getByRole('button', {name: /^CONTEXT.md/}).click()
  await dialog.locator('pre').waitFor()
  await folder('Project files').click()
  await folder('Project library Your documents and references').click()
  await dialog.getByText(/Your library is ready/).waitFor()
  await folder('New folder').click()
  await dialog.getByRole('textbox', {name: 'Folder name'}).fill('References')
  await folder('Create folder').click()
  await folder('References').click()
  await dialog.getByLabel('Upload project files').setInputFiles({name: 'guide.md', mimeType: 'text/markdown', buffer: Buffer.from('# Synthetic library guide')})
  await dialog.getByRole('button', {name: /^guide.md/}).click()
  await dialog.locator('pre').getByText('# Synthetic library guide', {exact: true}).waitFor()
  await dialog.getByRole('button', {name: 'Delete guide.md', exact: true}).click()
  await folder('Cancel').click()
  assert.ok(fs.existsSync(path.join(created.ctx.workspaces.dirFor(workspace), 'library/References/guide.md')))
  await dialog.getByRole('button', {name: 'Delete guide.md', exact: true}).click()
  await folder('Delete permanently').click()
  await dialog.getByText(/Your library is ready/).waitFor()
  assert.ok(!fs.existsSync(path.join(created.ctx.workspaces.dirFor(workspace), 'library/References/guide.md')))
  await page.setViewportSize({width: 390, height: 844})
  await folder('Parent folder').click()
  await folder('References').waitFor()
  assert.ok(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth))
  await dialog.getByRole('button', {name: 'Delete References', exact: true}).click()
  await folder('Delete permanently').click()
  await dialog.getByText(/Your library is ready/).waitFor()
  assert.deepEqual(errors, [])
  console.log('Project files browser checks passed (desktop and mobile).')
} finally {
  await browser?.close()
  await app?.close()
  fs.rmSync(directory, {recursive: true, force: true})
}
