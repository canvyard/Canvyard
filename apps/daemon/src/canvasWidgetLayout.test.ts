import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from './server'
import { loadConfig } from './config'

test('canvas writes repair invalid widget dimensions and persist explicit icon state through restart', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvyard-widget-layout-'))
  let created = await createApp(loadConfig({ CANVYARD_HOME: home }))
  try {
    const workspace = created.ctx.workspaces.create('Widget layout test')
    const record = { id: 'shape:example-widget', typeName: 'shape', type: 'widget-box', parentId: 'page:main', x: 100, y: 80, props: { w: -144, h: -114, widgetId: 'example-widget', title: 'Example chart' }, meta: { custom: 'retained' } }
    created.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [record], removed: [] })
    const repaired = created.ctx.canvas.getRecord(workspace.id, record.id)!
    assert.deepEqual(repaired['props'], { ...record.props, w: 320, h: 180 })
    created.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ ...repaired, props: { ...record.props, w: 56, h: 56 }, meta: { ...record.meta, widgetBoxCollapsed: true, widgetBoxExpandedSize: { w: 760, h: 480 } } }], removed: [] })
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: home }))
    const icon = created.ctx.canvas.getRecord(workspace.id, record.id)!
    assert.deepEqual(icon['props'], { ...record.props, w: 56, h: 56 })
    assert.equal((icon['meta'] as Record<string, unknown>)['widgetBoxCollapsed'], true)
    assert.equal(icon['x'], 100); assert.equal(icon['y'], 80)
    created.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ ...icon, props: { ...record.props, w: 760, h: 480 }, meta: { custom: 'retained', widgetBoxCollapsed: false } }], removed: [] })
    assert.deepEqual(created.ctx.canvas.getRecord(workspace.id, record.id)!['props'], { ...record.props, w: 760, h: 480 })
  } finally { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) }
})
