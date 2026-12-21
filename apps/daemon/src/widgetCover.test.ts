import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { MAX_WIDGET_COVER_BYTES, widgetCoverUrl, type ServerMsg, type WidgetSummary } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { parseWidgetCover, pngCrc } from './services/widgetCover'

const chunk = (type: string, data: Buffer = Buffer.alloc(0)) => {
  const result = Buffer.alloc(data.length + 12)
  result.writeUInt32BE(data.length); result.write(type, 4, 'ascii'); data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}
function png(width = 4, height = 2, color = 200, metadata = false, compressed?: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6
  const pixels = Buffer.alloc((width * 4 + 1) * height, color)
  for (let row = 0; row < height; row++) pixels[row * (width * 4 + 1)] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), ...(metadata ? [chunk('tEXt', Buffer.from('private-source-filename-and-location'))] : []), chunk('IDAT', compressed ?? deflateSync(pixels)), chunk('IEND')])
}

describe('widget cover storage and API', () => {
  let home: string, workspaceId: string, id: string
  let created: Awaited<ReturnType<typeof createApp>>
  const events: ServerMsg[] = []
  const endpoint = (workspace = workspaceId, widget = id) => `/api/workspaces/${workspace}/widgets/${widget}/cover`
  const upload = (bytes: Buffer, workspace = workspaceId, widget = id) => created.app.inject({ method: 'PUT', url: endpoint(workspace, widget), payload: { pngBase64: bytes.toString('base64') } })
  const remove = () => created.app.inject({ method: 'DELETE', url: endpoint() })
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-widget-covers-'))
    created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    workspaceId = created.ctx.workspaces.list()[0]!.id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [
      { id: 'page:main', typeName: 'page', name: 'Page', index: 'a1' },
      { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { w: 320, h: 260 } },
    ], removed: [] })
    id = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'test', { title: 'Tasks', icon: '📚', html: '<main>Widget</main>' }).id
    created.ctx.widgets.approve(workspaceId, id, {})
    created.ctx.widgets.setPinned(workspaceId, id, true)
    events.length = 0; created.ctx.bus.subscribe(event => events.push(event))
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  it('stores one shared cover with metadata-only summaries, safely serves pixels, and survives restart', async () => {
    const source = created.ctx.canvas.getSnapshot(workspaceId), layout = created.ctx.widgets.dashboard().widgets[0]!.layout
    created.ctx.widgets.patchState(workspaceId, id, { 'custom:note': 'Keep notes' })
    const original = png(), response = await upload(original)
    assert.equal(response.statusCode, 200)
    const cover = response.json<{ widget: WidgetSummary }>().widget.cover!
    assert.deepEqual({ width: cover.width, height: cover.height }, { width: 4, height: 2 })
    assert.match(cover.version, /^[a-f0-9]{64}$/)
    assert.deepEqual(created.ctx.widgets.list(workspaceId).widgets[0]!.cover, cover)
    assert.deepEqual(created.ctx.widgets.dashboard().widgets[0]!.cover, cover)
    assert.deepEqual(created.ctx.widgets.dashboard().widgets[0]!.layout, layout)
    assert.deepEqual(created.ctx.canvas.getSnapshot(workspaceId), source)
    assert.equal(created.ctx.widgets.getState(workspaceId, id).values['custom:note'], 'Keep notes')
    assert.equal(JSON.stringify([events, created.ctx.widgets.list(workspaceId), created.ctx.widgets.dashboard()]).includes(original.toString('base64')), false)
    assert.ok(events.some(event => event.type === 'widget.updated' && event.widget.cover?.version === cover.version))
    const served = await created.app.inject({ url: widgetCoverUrl(workspaceId, id, cover.version) })
    assert.deepEqual(served.rawPayload, original)
    assert.equal(served.headers['content-type'], 'image/png')
    assert.equal(served.headers['cache-control'], 'no-store')
    assert.equal(served.headers['x-content-type-options'], 'nosniff')
    assert.match(String(served.headers['content-security-policy']), /sandbox/)
    await created.app.close(); created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    assert.deepEqual(created.ctx.widgets.getCover(workspaceId, id).png, original)
    assert.deepEqual(created.ctx.widgets.get(workspaceId, id).cover, cover)
  })

  it('replaces atomically, rejects stale URLs, and removes only the cover', async () => {
    const first = (await upload(png())).json<{ widget: WidgetSummary }>().widget.cover!
    const second = (await upload(png(6, 3, 80))).json<{ widget: WidgetSummary }>().widget.cover!
    assert.notEqual(first.version, second.version)
    assert.equal((await created.app.inject({ url: widgetCoverUrl(workspaceId, id, first.version) })).statusCode, 404)
    assert.equal(created.ctx.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM widget_covers').get()!.n, 1)
    assert.equal((await upload(png(6, 3, 80))).json<{ widget: WidgetSummary }>().widget.cover!.version, second.version)
    const card = created.ctx.canvas.getRecord(workspaceId, `shape:widget-${id}`)!
    created.ctx.canvas.removeShapeWithBindings(workspaceId, card.id)
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [card], removed: [] })
    assert.deepEqual(created.ctx.widgets.dashboard().widgets[0]!.cover, second)
    assert.equal((await remove()).json<{ widget: WidgetSummary }>().widget.cover, null)
    assert.equal((await remove()).statusCode, 200)
    assert.equal((await created.app.inject({ url: endpoint() })).statusCode, 404)
    assert.equal(created.ctx.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM widget_covers').get()!.n, 0)
    assert.equal(created.ctx.widgets.get(workspaceId, id).status, 'published')
    assert.equal(created.ctx.widgets.dashboard().widgets[0]!.id, id)
  })

  it('rejects unsupported, malformed, oversized, pending, and foreign uploads while preserving the previous cover', async () => {
    const existing = (await upload(png())).json<{ widget: WidgetSummary }>().widget.cover!
    const other = created.ctx.workspaces.create('Other').id
    assert.equal((await upload(png(), other)).statusCode, 404)
    assert.equal((await created.app.inject({ url: endpoint(other) })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'DELETE', url: endpoint(other) })).statusCode, 404)
    const pending = created.ctx.widgets.propose(workspaceId, 'shape:agent', 'preview', { title: 'Preview', icon: '✨', html: '<p>Preview</p>' })
    assert.equal((await upload(png(), workspaceId, pending.id)).statusCode, 409)
    for (const invalid of [Buffer.from('<svg onload="alert(1)"></svg>'), Buffer.from('not an image'), png().subarray(0, -5), png(1201, 1), png(1, 1, 0, false, deflateSync(Buffer.alloc(1000)))]) {
      assert.equal((await upload(invalid)).statusCode, 400)
    }
    const corrupted = png(); corrupted[corrupted.length - 1] = 1
    assert.equal((await upload(corrupted)).statusCode, 400)
    assert.equal((await upload(Buffer.alloc(MAX_WIDGET_COVER_BYTES + 1))).statusCode, 413)
    assert.equal((await created.app.inject({ method: 'PUT', url: endpoint(), payload: { pngBase64: '!!!!' } })).statusCode, 400)
    assert.equal(created.ctx.widgets.get(workspaceId, id).cover!.version, existing.version)
    assert.deepEqual(created.ctx.widgets.getCover(workspaceId, id).png, png())
  })

  it('cascades cover bytes when their workspace is deleted', async () => {
    await upload(png())
    created.ctx.db.prepare('DELETE FROM workspaces WHERE id=?').run(workspaceId)
    assert.equal(created.ctx.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM widget_covers').get()!.n, 0)
  })
})

describe('normalized cover validation', () => {
  it('verifies checksums, strips ancillary metadata, and bounds decompression', () => {
    assert.equal(pngCrc(Buffer.from('123456789')), 0xcbf43926)
    const normalized = parseWidgetCover(png(4, 2, 200, true).toString('base64'))
    assert.deepEqual(normalized.png, png())
    assert.doesNotMatch(normalized.png.toString('utf8'), /private-source-filename/)
    assert.throws(() => parseWidgetCover(png(4, 2, 0, false, deflateSync(Buffer.alloc(100_000))).toString('base64')))
    assert.throws(() => parseWidgetCover(png().toString('base64') + '\n'))
  })
})
