import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AgentModelSettingsSchema } from '@canvyard/shared'
import { parseAgyModels, parseClaudeModels, parseCodexModels } from './modelCatalog'
import { findLocalCli } from './localAgents'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

describe('CLI model discovery', () => {
  it('uses only advertised Codex effort levels in their original order and hides hidden models', () => {
    const models = parseCodexModels([
      { model: 'codex-fast', displayName: 'Codex Fast', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Quick' }, { reasoningEffort: 'high', description: 'Deep' }], defaultReasoningEffort: 'low' },
      { model: 'hidden', displayName: 'Hidden', hidden: true },
    ])
    assert.equal(models.length, 1)
    assert.deepEqual(models[0]?.reasoningEfforts.map(effort => effort.id), ['low', 'high'])
    assert.equal(models[0]?.defaultReasoningEffort, 'low')
  })

  it('reads Claude capabilities without inventing efforts for unsupported models', () => {
    const models = parseClaudeModels([{ value: 'opus', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max'] }, { value: 'fast', displayName: 'Fast', supportsEffort: false }])
    assert.deepEqual(models[0]?.reasoningEfforts.map(effort => effort.id), ['low', 'high', 'max'])
    assert.deepEqual(models[1]?.reasoningEfforts, [])
  })

  it('groups Antigravity model variants while retaining exact per-effort model IDs', () => {
    const models = parseAgyModels('gemini-neon-high\tGemini Neon (High)\ngemini-neon-low\tGemini Neon (Low)\norchestrator\tOrchestrator\n')
    assert.equal(models.length, 2)
    assert.equal(models[0]?.name, 'Gemini Neon')
    assert.deepEqual(models[0]?.reasoningEfforts.map(effort => [effort.id, effort.modelId]), [['high', 'gemini-neon-high'], ['low', 'gemini-neon-low']])
    assert.deepEqual(models[1]?.reasoningEfforts, [])
  })

  it('accepts custom model identifiers and rejects malformed settings before execution', () => {
    assert.ok(AgentModelSettingsSchema.safeParse({ model: 'provider/model-v2[1m]', reasoningEffort: 'high' }).success)
    for (const model of ['--model', 'a\n--dangerously-skip-permissions', '$(touch injected)']) assert.ok(!AgentModelSettingsSchema.safeParse({ model }).success)
  })

  it('detects an agy executable on PATH', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-cli-detection-'))
    try { const file = path.join(directory, process.platform === 'win32' ? 'agy.exe' : 'agy'); fs.writeFileSync(file, 'fixture', { mode: 0o755 }); assert.equal(findLocalCli('agy', directory), file) }
    finally { fs.rmSync(directory, { recursive: true, force: true }) }
  })
})
