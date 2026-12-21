import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compactQuota, quotaAvailable, type CliQuotaSnapshot, type CliQuotaGroup } from '@canvyard/shared'

const window = (id: string, remainingPercent: number | null, resetsAt: number | null = 2000) => ({ id, label: id, remainingPercent, resetsAt })
const snapshot = (provider: CliQuotaSnapshot['provider'], groups: CliQuotaGroup[]): CliQuotaSnapshot => ({ provider, groups, status: 'available', checkedAt: 1000 })

describe('agent card quota selection', () => {
  it('confirms recovery only when every applicable window is known and available', () => {
    const value = snapshot('claude', [
      { id: 'all', label: 'All', windows: [window('5h', 100), window('week', 0)] },
      { id: 'model:Fable', label: 'Fable', windows: [window('week', 0)] },
    ])
    assert.equal(quotaAvailable(value, 'sonnet', 1000), false)
    value.groups[0]!.windows[1]!.remainingPercent = 80
    assert.equal(quotaAvailable(value, 'sonnet', 1000), true)
    assert.equal(quotaAvailable(value, 'fable', 1000), false)
    value.groups[0]!.windows.push(window('cap', null))
    assert.equal(quotaAvailable(value, 'sonnet', 1000), false)
    value.groups[0]!.windows[2]!.unlimited = true
    assert.equal(quotaAvailable(value, 'sonnet', 1000), true)
  })

  it('requires a new reading after an observed reset instead of trusting an old percentage', () => {
    const value = snapshot('codex', [{ id: 'codex', label: 'Codex', windows: [window('5h', 80, 2000)] }])
    assert.equal(quotaAvailable(value, 'gpt-test', 1999), true)
    assert.equal(quotaAvailable(value, 'gpt-test', 2000), false)
    value.checkedAt = 2000
    assert.equal(quotaAvailable(value, 'gpt-test', 2000), true)
    assert.equal(quotaAvailable(value, 'gpt-test', 1999), false)
    assert.equal(quotaAvailable(value, 'gpt-test', 100_000), false)
    const pools = snapshot('agy', [{ id: 'pool:0', label: 'Gemini', windows: [window('gemini-5h', 100)] }])
    assert.equal(quotaAvailable(pools, '', 1000), false)
    assert.equal(quotaAvailable(pools, 'gpt-test', 1000), false)
    assert.equal(quotaAvailable(pools, 'gemini-test', 1000), true)
  })
  it('shows the tightest applicable window, including zero, with its own reset', () => {
    const result = compactQuota(snapshot('codex', [{ id: 'codex', label: 'Codex', windows: [window('week', 91, 5000), window('5h', 0, 3000)] }]), 'gpt-6.2-sol')
    assert.equal(result.window?.id, '5h')
    assert.equal(result.window?.remainingPercent, 0)
    assert.equal(result.window?.resetsAt, 3000)
  })
  it('shows the later or unknown reset when multiple windows are exhausted', () => {
    const value = snapshot('codex', [{ id: 'codex', label: 'Codex', windows: [window('5h', 0, 3000), window('week', 0, 5000)] }])
    assert.equal(compactQuota(value, '').window?.id, 'week')
    value.groups[0]!.windows.push(window('cap', 0, null))
    assert.equal(compactQuota(value, '').window?.id, 'cap')
  })
  it('selects Antigravity pools by model and does not guess defaults, custom models, or missing pools', () => {
    const value = snapshot('agy', [
      { id: 'pool:0', label: 'Gemini Models', windows: [window('gemini-5h', 74)] },
      { id: 'pool:1', label: 'Claude and GPT models', windows: [window('3p-5h', 0)] },
    ])
    for (const model of ['gemini-4-carbon-low', 'orchestrator']) assert.equal(compactQuota(value, model).window?.remainingPercent, 74)
    for (const model of ['claude-sonnet-5-5', 'gpt-6']) assert.equal(compactQuota(value, model).window?.remainingPercent, 0)
    for (const model of ['', 'custom-model']) assert.equal(compactQuota(value, model).ambiguous, true)
    value.groups.pop()
    assert.equal(compactQuota(value, 'gpt-6').window, null)
  })
  it('combines Claude account limits only with the selected model scope', () => {
    const value = snapshot('claude', [
      { id: 'all', label: 'All models', windows: [window('5h', 80)] },
      { id: 'model:Fable', label: 'Fable', windows: [window('week', 0)] },
      { id: 'seven_day_sonnet', label: 'Sonnet', windows: [window('week', 50)] },
    ])
    assert.equal(compactQuota(value, 'sonnet').window?.remainingPercent, 50)
    assert.equal(compactQuota(value, 'claude-fable-5').window?.remainingPercent, 0)
    assert.equal(compactQuota(value, '').window?.remainingPercent, 80)
  })
  it('does not conflate distinct Codex quota aliases', () => {
    const value = snapshot('codex', [
      { id: 'codex', label: 'Codex', windows: [window('week', 91)] },
      { id: 'special-model', label: 'Special', windows: [window('5h', 0)] },
    ])
    assert.equal(compactQuota(value, 'gpt-6.2-sol').window?.remainingPercent, 91)
    assert.equal(compactQuota(value, 'special-model').window?.remainingPercent, 0)
  })
  it('keeps blocks explicit and never invents percentages or resets for missing usage', () => {
    const value = snapshot('codex', [{ id: 'codex', label: 'Codex', blocked: true, windows: [window('week', 91)] }])
    assert.deepEqual(compactQuota(value, ''), { group: value.groups[0], window: null, blocked: true, ambiguous: false })
    value.groups[0]!.blocked = false
    value.groups[0]!.windows = [window('cap', null, null)]
    assert.equal(compactQuota(value, '').window, null)
    value.groups[0]!.windows[0]!.unlimited = true
    assert.equal(compactQuota(value, '').window?.unlimited, true)
    assert.equal(compactQuota(snapshot('codex', []), '').window, null)
  })
})
