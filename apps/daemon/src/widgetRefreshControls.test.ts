import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import { widgetDocument } from '@canvyard/shared'
import { widgetRefreshBridge } from '../../../packages/shared/src/widgetRefreshBridge'

describe('host-owned widget refresh controls', () => {
  it('suppresses legacy and dynamically rendered refresh controls without removing nodes or unrelated actions', () => {
    const control = (label: string, id = '', extra: Record<string, string> = {}) => {
      const attributes: Record<string, string> = { ...extra }
      return { id, textContent: label, getAttribute: (key: string) => attributes[key] ?? null,
        hasAttribute: (key: string) => key in attributes, setAttribute: (key: string, value: string) => { attributes[key] = value } }
    }
    const controls = [control('↻ Refresh', 'refresh'), control('Reload', '', { 'data-widget-refresh': '' }),
      control('Refresh now'), control('Icon', '', { 'aria-label': 'Refresh weather' }), control('Refresh token'), control('Hide table')]
    let update!: () => void
    vm.runInNewContext(widgetRefreshBridge, {
      document: { documentElement: {}, querySelectorAll: () => controls, addEventListener() {} },
      MutationObserver: class { constructor(callback: () => void) { update = callback } observe() {} },
    })
    assert.deepEqual(controls.map(item => item.hasAttribute('data-agentcanvas-refresh-control')), [true, true, true, true, false, false])
    const lateControl = control('Refreshing…')
    controls.push(lateControl)
    update()
    assert.equal(lateControl.hasAttribute('data-agentcanvas-refresh-control'), true)
    assert.equal(controls[0]!.id, 'refresh', 'Legacy handler setup still finds its original element')
    assert.equal(controls[0]!.textContent, '↻ Refresh')
  })

  it('enables suppression only for managed data widgets, including populated previews', () => {
    const html = '<button id="refresh">Refresh</button><button>Refresh token</button>'
    const standalone = widgetDocument(html)
    const managed = widgetDocument(html, { temperature: 4.6 }, {}, true)
    assert.ok(!standalone.includes(widgetRefreshBridge))
    assert.ok(managed.includes(widgetRefreshBridge))
    assert.match(managed, /\[data-agentcanvas-refresh-control\]\{display:none!important\}/)
    assert.match(managed, /window.widgetData=\{"temperature":4.6\}/)
    assert.ok(managed.endsWith(html), 'Approved source is preserved; only host presentation changes')
  })
})
