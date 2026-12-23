// Optional real-browser check. All conversation data is synthetic and temporary.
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
const locale = process.env.CANVYARD_TEST_LOCALE ?? 'pl-PL'
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-chat-actions-ui-'))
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const workspace = created.ctx.workspaces.list()[0]
  const boxId = 'shape:synthetic-chat-agent'
  created.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [
    { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1', meta: {} },
    { id: boxId, typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0,
      props: { w: 320, h: 260, title: 'Synthetic agent', color: 'violet', status: 'idle', provider: 'codex', sessionId: '', lastPreview: '', requirements: '', model: '', reasoningEffort: '', fallbackProvider: '', fallbackModel: '', fallbackReasoningEffort: '' } },
  ], removed: [] })
  const source = created.ctx.sessions.open({ workspaceId: workspace.id, boxId, title: 'Synthetic agent', color: 'violet' }).session
  const timestamp = Date.UTC(2026, 0, 2, 12, 34, 56)
  for (const [index, [role, content]] of [['user', 'Synthetic question'], ['agent', 'Synthetic answer'], ['user', 'Later question']].entries()) {
    created.ctx.sessionRepo.addMessage({ id: `synthetic-message-${index}`, sessionId: source.id, role, content, createdAt: timestamp + index * 1000 })
  }
  await page.goto(`${address}/w/${workspace.slug}`)
  await page.getByTestId('agent-box-chat').click()
  const chat = page.getByTestId('chat-drawer')
  const answer = chat.getByTestId('chat-msg-agent')
  await answer.getByRole('button', { name: 'Copy message text', exact: true }).click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Synthetic answer')
  await answer.getByRole('status').filter({ hasText: 'Text copied' }).waitFor()
  const time = answer.locator('time')
  assert.equal(await time.getAttribute('datetime'), new Date(timestamp + 1000).toISOString())
  const expectedTime = await page.evaluate(({ value, locale }) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(value), { value: timestamp + 1000, locale })
  assert.equal(await time.textContent(), expectedTime)
  assert.equal(await answer.getByRole('button', { name: 'Copy timestamp', exact: true }).count(), 0)
  const proseBox = await answer.locator('p').first().boundingBox()
  const timeBox = await time.boundingBox()
  const copyBox = await answer.getByRole('button', { name: 'Copy message text', exact: true }).boundingBox()
  assert.ok(timeBox.y >= proseBox.y + proseBox.height, 'timestamp appears below the message')
  assert.ok(copyBox.x >= timeBox.x + timeBox.width || copyBox.y >= timeBox.y + timeBox.height, 'actions appear beside or below the timestamp')
  // Selecting prose must retain the browser's native selection and context menu.
  const prose = answer.locator('p').first()
  await prose.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element)
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range)
  })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Synthetic answer')
  const contextPrevented = await prose.evaluate(element => !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  assert.equal(contextPrevented, false)
  await answer.getByRole('button', { name: 'New session from here', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-msg-user"]').length === 1)
  const branch = created.ctx.sessionRepo.findActiveByBox(workspace.id, boxId)
  assert.notEqual(branch.id, source.id)
  assert.deepEqual(created.ctx.sessionRepo.listMessages(branch.id).map(message => message.content), ['Synthetic question', 'Synthetic answer'])
  assert.equal(created.ctx.sessionRepo.listMessages(source.id).length, 3)
  await page.reload()
  await page.getByTestId('agent-box-chat').click()
  await page.getByTestId('chat-msg-agent').waitFor()
  assert.equal(await page.getByTestId('chat-msg-user').count(), 1)
  await page.getByTestId('drawer-close-btn').click()
  await page.getByTestId('project-chat-btn').click()
  const room = page.getByTestId('project-chat-panel')
  await room.getByRole('combobox', { name: 'Project chat message' }).fill('@synthetic-agent Synthetic room question')
  await room.getByRole('button', { name: 'Send', exact: true }).click()
  const roomReply = room.getByTestId('project-chat-agent-reply')
  const branchAction = roomReply.getByRole('button', { name: 'New session from here', exact: true })
  await branchAction.waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="project-chat-agent-reply"] button')].some(button => button.textContent.includes('New session from here') && !button.disabled))
  const roomSource = created.ctx.sessionRepo.findActiveByBox(workspace.id, boxId)
  await branchAction.click()
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-msg-agent"]').length === 2)
  assert.notEqual(created.ctx.sessionRepo.findActiveByBox(workspace.id, boxId).id, roomSource.id)
  assert.equal(created.ctx.projectChat.history(workspace.id).entries.length, 1)
  // Clipboard denial is reported inline without a false success message.
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('Synthetic denial') } })
  await roomReply.getByRole('button', { name: 'Copy message text' }).click()
  await roomReply.getByRole('alert').filter({ hasText: 'Unable to copy.' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Chat actions UI: text, timestamp, native selection, agent and room branching, reload, and clipboard denial passed.')
} finally {
  await browser?.close()
  await app?.close()
  fs.rmSync(directory, { recursive: true, force: true })
}
