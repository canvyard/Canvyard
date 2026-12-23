import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { loadChatPopupLayouts, loadLegacyChatPopupLayouts, saveChatPopupLayout } from '../src/features/chat/chatPopupLayouts.ts'
import { chatPopupFromScreen, chatPopupToScreen } from '../src/features/chat/agentChatPlacement.ts'

function memoryStorage() {
  const data = new Map<string, string>()
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
}

describe('persistent local chat layouts', () => {
  const planner = { left: 140, top: 60, width: 520, height: 610 }
  const reviewer = { left: 700, top: 90, width: 360, height: 420 }

  it('restores layouts after fresh loads and separates agents and workspaces', () => {
    const storage = memoryStorage()
    assert.deepEqual(loadChatPopupLayouts('project-a', storage), {})
    saveChatPopupLayout('project-a', 'shape:planner', planner, storage)
    saveChatPopupLayout('project-a', 'shape:reviewer', reviewer, storage)
    saveChatPopupLayout('project-b', 'shape:planner', reviewer, storage)
    assert.deepEqual(loadChatPopupLayouts('project-a', storage), { 'shape:planner': planner, 'shape:reviewer': reviewer })
    assert.deepEqual(loadChatPopupLayouts('project-b', storage), { 'shape:planner': reviewer })
    assert.deepEqual(loadChatPopupLayouts('project-c', storage), {})
  })

  it('preserves another tab’s agents when saving the next adjustment', () => {
    const storage = memoryStorage()
    saveChatPopupLayout('project', 'shape:planner', planner, storage)
    const previousLoad = loadChatPopupLayouts('project', storage)
    saveChatPopupLayout('project', 'shape:reviewer', reviewer, storage)
    saveChatPopupLayout('project', 'shape:planner', { ...previousLoad['shape:planner']!, width: 600 }, storage)
    assert.deepEqual(loadChatPopupLayouts('project', storage), { 'shape:planner': { ...planner, width: 600 }, 'shape:reviewer': reviewer })
  })

  it('ignores malformed saved data and salvages valid agent layouts', () => {
    const storage = memoryStorage()
    for (const raw of ['invalid json', 'null', '[]', '42']) {
      storage.setItem('agent-chat-layouts:v2:project', raw)
      assert.deepEqual(loadChatPopupLayouts('project', storage), {})
    }
    storage.setItem('agent-chat-layouts:v2:project', JSON.stringify({
      good: { ...planner, ignoredProperty: 'unused' },
      missing: { left: 12 },
      negative: { ...planner, width: -1 },
      zero: { ...planner, height: 0 },
      nonNumber: { ...planner, left: '12' },
      notFinite: { ...planner, top: null },
    }))
    assert.deepEqual(loadChatPopupLayouts('project', storage), { good: planner })
  })

  it('migrates screen layouts separately from canvas offsets without losing other agents', () => {
    const storage = memoryStorage()
    storage.setItem('agent-chat-layouts:v1:project', JSON.stringify({ planner, reviewer }))
    assert.deepEqual(loadChatPopupLayouts('project', storage), {})
    const legacy = loadLegacyChatPopupLayouts('project', storage)
    const anchor = { left: 40, top: 20, zoom: .5 }
    saveChatPopupLayout('project', 'planner', chatPopupFromScreen(legacy['planner']!, anchor), storage)
    const restored = loadChatPopupLayouts('project', storage)['planner']!
    assert.deepEqual(chatPopupToScreen(restored, anchor), planner)
    assert.deepEqual(chatPopupToScreen(restored, { ...anchor, zoom: .25 }), { left: 90, top: 40, width: 260, height: 305 })
    assert.deepEqual(loadLegacyChatPopupLayouts('project', storage)['reviewer'], reviewer)
    assert.equal(loadChatPopupLayouts('project', storage)['reviewer'], undefined)
  })

  it('restores canvas offsets and dimensions at a different zoom', () => {
    const storage = memoryStorage()
    saveChatPopupLayout('project', 'shape:planner', planner, storage)
    const restored = loadChatPopupLayouts('project', storage)['shape:planner']!
    assert.deepEqual(chatPopupToScreen(restored, { left: 10, top: 20, zoom: .5 }), { left: 80, top: 50, width: 260, height: 305 })
    assert.deepEqual(loadChatPopupLayouts('project', storage)['shape:planner'], planner)
  })

  it('does not throw when browser storage is blocked or full', () => {
    const blocked = { getItem() { throw new Error('Storage blocked') }, setItem() { throw new Error('Storage blocked') } }
    assert.deepEqual(loadChatPopupLayouts('project', blocked), {})
    assert.doesNotThrow(() => saveChatPopupLayout('project', 'shape:planner', planner, blocked))
    const full = { ...memoryStorage(), setItem() { throw new Error('Quota exceeded') } }
    assert.doesNotThrow(() => saveChatPopupLayout('project', 'shape:planner', planner, full))
  })
})
