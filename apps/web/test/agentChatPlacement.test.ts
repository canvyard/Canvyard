import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { agentChatPlacement, chatPopupFromScreen, chatPopupToScreen, constrainChatPopup, resizeChatPopup } from '../src/features/chat/agentChatPlacement.ts'

describe('local agent chat placement', () => {
  it('opens beside the agent at the same scale as the canvas', () => {
    const layout = agentChatPlacement({ x: 120, y: 80, w: 320, h: 260 }, { w: 1200, h: 800 })
    assert.deepEqual(layout, { left: 456, top: 80, width: 420, height: 600, side: 'right' })
    const zoomed = agentChatPlacement({ x: 140, y: 100, w: 160, h: 130 }, { w: 1200, h: 800 }, .5)
    assert.equal(zoomed.left, 308)
    assert.equal(zoomed.top, 100)
    assert.equal(zoomed.width, layout.width / 2)
    assert.equal(zoomed.height, layout.height / 2)
  })

  it('flips to the left when the agent is close to the right edge', () => {
    const layout = agentChatPlacement({ x: 850, y: 70, w: 320, h: 260 }, { w: 1200, h: 800 })
    assert.equal(layout.side, 'left')
    assert.equal(layout.left + layout.width, 834)
  })

  it('clamps a low or offscreen anchor so the composer and close button remain reachable', () => {
    for (const anchor of [{ x: 1100, y: 750, w: 320, h: 260 }, { x: -600, y: -300, w: 320, h: 260 }]) {
      const layout = agentChatPlacement(anchor, { w: 1200, h: 800 })
      assert.ok(layout.left >= 12 && layout.left + layout.width <= 1188)
      assert.ok(layout.top >= 12 && layout.top + layout.height <= 788)
    }
  })

  it('fits a narrow canvas and a short viewport without overflowing', () => {
    const layout = agentChatPlacement({ x: 20, y: 30, w: 320, h: 260 }, { w: 360, h: 480 })
    assert.equal(layout.width, 336)
    assert.equal(layout.height, 456)
    assert.equal(layout.left, 12)
    assert.equal(layout.top, 12)
  })
})

describe('chat canvas coordinates', () => {
  const layout = { left: 336, top: 0, width: 420, height: 600 }

  it('follows zoom, pan and agent movement without clamping to the screen', () => {
    assert.deepEqual(chatPopupToScreen(layout, { left: 100, top: 80, zoom: 1 }), { left: 436, top: 80, width: 420, height: 600 })
    assert.deepEqual(chatPopupToScreen(layout, { left: 50, top: 40, zoom: .5 }), { left: 218, top: 40, width: 210, height: 300 })
    assert.deepEqual(chatPopupToScreen(layout, { left: -500, top: -200, zoom: .5 }), { left: -332, top: -200, width: 210, height: 300 })
  })

  it('converts drag and resize results back to canvas units at any zoom', () => {
    for (const zoom of [.25, .5, 1, 2]) {
      const anchor = { left: 30, top: 50, zoom }
      const screen = chatPopupToScreen(layout, anchor)
      assert.deepEqual(chatPopupFromScreen(screen, anchor), layout)
      const changed = chatPopupFromScreen({ ...screen, left: screen.left + 20, width: screen.width + 40 }, anchor)
      assert.equal(changed.left, layout.left + 20 / zoom)
      assert.equal(changed.width, layout.width + 40 / zoom)
    }
  })

  it('keeps resize minimums in canvas units when zoomed out', () => {
    const anchor = { left: 100, top: 80, zoom: .5 }
    const screen = chatPopupToScreen(layout, anchor)
    const resized = resizeChatPopup(screen, 'se', -1000, -1000, { w: 1200, h: 800 }, anchor.zoom)
    assert.deepEqual(chatPopupFromScreen(resized, anchor), { ...layout, width: 320, height: 400 })
  })
})

describe('moving and resizing local chat', () => {
  const viewport = { w: 1200, h: 800 }
  const rect = { left: 200, top: 100, width: 420, height: 600 }

  it('keeps dragged windows inside the canvas without changing their size', () => {
    assert.deepEqual(constrainChatPopup({ ...rect, left: -100, top: -50 }, viewport), { ...rect, left: 12, top: 12 })
    assert.deepEqual(constrainChatPopup({ ...rect, left: 2000, top: 900 }, viewport), { ...rect, left: 768, top: 188 })
  })

  it('resizes from each edge while keeping the opposite edge fixed', () => {
    assert.deepEqual(resizeChatPopup(rect, 'e', 100, 50, viewport), { ...rect, width: 520 })
    assert.deepEqual(resizeChatPopup(rect, 's', 100, 50, viewport), { ...rect, height: 650 })
    assert.deepEqual(resizeChatPopup(rect, 'w', 50, 50, viewport), { ...rect, left: 250, width: 370 })
    assert.deepEqual(resizeChatPopup(rect, 'n', 50, 50, viewport), { ...rect, top: 150, height: 550 })
    assert.deepEqual(resizeChatPopup(rect, 'nw', -50, -50, viewport), { left: 150, top: 50, width: 470, height: 650 })
    assert.deepEqual(resizeChatPopup(rect, 'ne', 50, 50, viewport), { ...rect, top: 150, width: 470, height: 550 })
    assert.deepEqual(resizeChatPopup(rect, 'sw', 50, 50, viewport), { ...rect, left: 250, width: 370, height: 650 })
    assert.deepEqual(resizeChatPopup(rect, 'se', 50, 50, viewport), { ...rect, width: 470, height: 650 })
  })

  it('prevents shrinking past the usable size or growing past the canvas', () => {
    assert.deepEqual(resizeChatPopup(rect, 'se', -1000, -1000, viewport), { ...rect, width: 320, height: 400 })
    assert.deepEqual(resizeChatPopup(rect, 'nw', 1000, 1000, viewport), { left: 300, top: 300, width: 320, height: 400 })
    assert.deepEqual(resizeChatPopup(rect, 'se', 1000, 1000, viewport), { ...rect, width: 988, height: 688 })
    assert.deepEqual(resizeChatPopup(rect, 'nw', -1000, -1000, viewport), { left: 12, top: 12, width: 608, height: 688 })
  })

  it('fits a saved layout to a smaller viewport without overwriting the preferred size', () => {
    const saved = { left: 650, top: 100, width: 500, height: 650 }
    assert.deepEqual(constrainChatPopup(saved, { w: 360, h: 480 }), { left: 12, top: 12, width: 336, height: 456 })
    assert.deepEqual(constrainChatPopup(saved, viewport), saved)
    assert.deepEqual(resizeChatPopup(saved, 'se', -1000, -1000, { w: 300, h: 350 }), { left: 12, top: 12, width: 276, height: 326 })
  })
})
