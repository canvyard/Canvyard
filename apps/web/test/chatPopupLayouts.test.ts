import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { loadChatPopupLayouts, saveChatPopupLayout } from '../src/features/chat/chatPopupLayouts.ts'
import { constrainChatPopup } from '../src/features/chat/agentChatPlacement.ts'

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
      storage.setItem('agent-chat-layouts:v1:project', raw)
      assert.deepEqual(loadChatPopupLayouts('project', storage), {})
    }
    storage.setItem('agent-chat-layouts:v1:project', JSON.stringify({
      good: { ...planner, ignoredProperty: 'unused' },
      missing: { left: 12 },
      negative: { ...planner, width: -1 },
      zero: { ...planner, height: 0 },
      nonNumber: { ...planner, left: '12' },
      notFinite: { ...planner, top: null },
    }))
    assert.deepEqual(loadChatPopupLayouts('project', storage), { good: planner })
  })

  it('keeps preferred dimensions saved while fitting a restored popup to a smaller window', () => {
    const storage = memoryStorage()
    saveChatPopupLayout('project', 'shape:planner', planner, storage)
    const restored = loadChatPopupLayouts('project', storage)['shape:planner']!
    assert.deepEqual(constrainChatPopup(restored, { w: 360, h: 480 }), { left: 12, top: 12, width: 336, height: 456 })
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
