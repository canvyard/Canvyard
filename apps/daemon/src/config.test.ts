import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { DAEMON_PORT } from '@canvyard/shared'
import { brandEnv, loadConfig } from './config'

describe('daemon configuration', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'canvyard-config-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('uses the Canvyard data path in a fresh home', () => {
    const dataDir = path.join(home, '.canvyard')
    assert.deepEqual(loadConfig({}, home), {
      dataDir,
      dbPath: path.join(dataDir, 'app.db'),
      workspacesDir: path.join(dataDir, 'workspaces'),
      host: '127.0.0.1',
      port: DAEMON_PORT,
    })
  })

  it('uses the legacy data directory when the Canvyard directory is absent', () => {
    const legacyHome = path.join(home, '.agent-canvas')
    mkdirSync(legacyHome)
    assert.equal(loadConfig({}, home).dataDir, legacyHome)
  })

  it('reuses the previous brand data directory before the older canvas directory', () => {
    mkdirSync(path.join(home, '.tileflock'))
    mkdirSync(path.join(home, '.agent-canvas'))
    assert.equal(loadConfig({}, home).dataDir, path.join(home, '.tileflock'))
    mkdirSync(path.join(home, '.canvyard'))
    assert.equal(loadConfig({}, home).dataDir, path.join(home, '.canvyard'))
  })

  it('supports previous deployment settings while preferring Canvyard settings', () => {
    const previous = { TILEFLOCK_HOME: path.join(home, 'previous'), TILEFLOCK_PORT: '5433' }
    assert.equal(loadConfig(previous, home).dataDir, previous.TILEFLOCK_HOME)
    assert.equal(loadConfig(previous, home).port, 5433)
    assert.equal(loadConfig({ ...previous, CANVYARD_PORT: '5434' }, home).port, 5434)
    for (const key of ['WEB_DIR', 'WEB_ORIGIN', 'CHROMIUM_PATH', 'ALLOWED_ORIGIN']) {
      assert.equal(brandEnv(key, { [`TILEFLOCK_${key}`]: 'previous' }), 'previous')
      assert.equal(brandEnv(key, { [`TILEFLOCK_${key}`]: 'previous', [`CANVYARD_${key}`]: 'current' }), 'current')
    }
  })

  it('preserves every existing brand data root and prefers the newest existing root', () => {
    for (const directory of ['.agent-canvas', '.tileflock', '.agentbox', '.canvyard']) {
      mkdirSync(path.join(home, directory))
      assert.equal(loadConfig({}, home).dataDir, path.join(home, directory))
    }
  })

  it('accepts AgentBox deployment settings and gives Canvyard settings precedence', () => {
    const previous = { AGENTBOX_HOME: path.join(home, 'previous-brand'), AGENTBOX_PORT: '5435' }
    assert.equal(loadConfig(previous, home).dataDir, previous.AGENTBOX_HOME)
    assert.equal(loadConfig(previous, home).port, 5435)
    assert.equal(loadConfig({ ...previous, CANVYARD_PORT: '5436' }, home).port, 5436)
    for (const key of ['HOME', 'PORT', 'WEB_DIR', 'WEB_ORIGIN', 'CHROMIUM_PATH', 'ALLOWED_ORIGIN']) {
      const older = { [`TILEFLOCK_${key}`]: 'older' }
      const previousBrand = { ...older, [`AGENTBOX_${key}`]: 'previous' }
      assert.equal(brandEnv(key, previousBrand), 'previous')
      assert.equal(brandEnv(key, { ...previousBrand, [`CANVYARD_${key}`]: 'current' }), 'current')
    }
  })

  it('prefers an existing Canvyard directory when both directories exist', () => {
    const canvyardHome = path.join(home, '.canvyard')
    mkdirSync(canvyardHome)
    mkdirSync(path.join(home, '.agent-canvas'))
    assert.equal(loadConfig({}, home).dataDir, canvyardHome)
  })

  it('honors explicit environment settings before existing directories', () => {
    mkdirSync(path.join(home, '.canvyard'))
    mkdirSync(path.join(home, '.agent-canvas'))
    const legacy = { AGENT_CANVAS_HOME: path.join(home, 'legacy-custom'), AGENT_CANVAS_PORT: '5431' }
    const current = { CANVYARD_HOME: path.join(home, 'custom'), CANVYARD_PORT: '5432' }

    const legacyConfig = loadConfig(legacy, home)
    assert.equal(legacyConfig.dataDir, legacy.AGENT_CANVAS_HOME)
    assert.equal(legacyConfig.port, 5431)

    const currentConfig = loadConfig({ ...legacy, ...current }, home)
    assert.equal(currentConfig.dataDir, current.CANVYARD_HOME)
    assert.equal(currentConfig.port, 5432)
  })

  it('uses the default port when the selected override is invalid', () => {
    assert.equal(loadConfig({ CANVYARD_PORT: 'bad', AGENT_CANVAS_PORT: '5431' }, home).port, DAEMON_PORT)
    assert.equal(loadConfig({ AGENT_CANVAS_PORT: '0' }, home).port, DAEMON_PORT)
  })
})
