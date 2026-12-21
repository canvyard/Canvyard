import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { paneContextSlug, type CliProvider, type CliQuotaSnapshot, type EffectiveContext, type ServerMsg } from '@canvyard/shared'
import { createApp } from '../server'
import { loadConfig } from '../config'
import { cliPrompt, isQuotaFailure } from './LocalCliRuntime'
import type { RuntimeContext, RuntimeSink } from './AgentRuntime'

const quota = (provider: CliProvider, remainingPercent: number | null): CliQuotaSnapshot => ({ provider, checkedAt: Date.now(), status: remainingPercent === null ? 'unavailable' : 'available', groups: remainingPercent === null ? [] : [{ id: provider === 'agy' ? 'pool:0' : provider === 'codex' ? 'codex' : 'all', label: 'All', windows: [{ id: provider === 'agy' ? 'gemini-5h' : '5h', label: '5-hour', remainingPercent, resetsAt: Date.now() + 60_000 }] }] })

describe('quota fallback handoff', { timeout: 5000 }, () => {
  let home: string, project: string, workspaceId: string
  let app: Awaited<ReturnType<typeof createApp>>
  const calls: { ctx: RuntimeContext; context: EffectiveContext; text: string; prompt: string }[] = []
  const runtimes: { ctx: RuntimeContext; sink: RuntimeSink }[] = []
  let limits: Partial<Record<CliProvider, number | null>>
  let readQuota: ((provider: CliProvider, cwd: string, refresh?: boolean) => Promise<CliQuotaSnapshot>) | null
  let onSend: ((ctx: RuntimeContext, sink: RuntimeSink) => void) | null
  let stopGate: Promise<void> | null
  const shape = (patch: Record<string, unknown> = {}) => ({ id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: 'shape:pane', props: { title: 'Verifier', color: 'violet', provider: 'codex', model: 'gpt-test', reasoningEffort: 'high', requirements: 'Requirement marker: sapphire', fallbackProvider: 'claude', fallbackModel: 'sonnet', fallbackReasoningEffort: 'low', ...patch } })
  const persist = (patch: Record<string, unknown> = {}) => app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [shape(patch)], removed: [] })
  const open = () => app.ctx.sessions.open({ workspaceId, boxId: 'shape:agent', title: 'Verifier', color: 'violet' })
  const done = () => new Promise<ServerMsg>(resolve => { const off = app.ctx.bus.subscribe(event => { if (event.type === 'session.status' && event.status !== 'working') { off(); resolve(event) } }) })
  const options = () => ({
    quotas: { list: (provider: CliProvider, cwd: string, refresh?: boolean) => readQuota ? readQuota(provider, cwd, refresh) : Promise.resolve(quota(provider, limits[provider] === undefined ? 100 : limits[provider]!)) },
    runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => {
      runtimes.push({ ctx, sink })
      return { provider: ctx.session.cliProvider, send: (text: string, context: EffectiveContext) => {
        calls.push({ ctx, context, text, prompt: cliPrompt(ctx, context, text, Boolean(ctx.resumeId)) })
        sink.status('working')
        if (onSend) onSend(ctx, sink)
        else queueMicrotask(() => { sink.message('Finished'); sink.resumeId?.('12345678-1234-1234-1234-123456789abc'); sink.status('idle') })
      }, stop: async () => { if (ctx.session.usingFallback && stopGate) await stopGate; return { resumeId: ctx.resumeId ?? null } } }
    } },
  })
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-fallback-'))
    project = path.join(home, 'project'); fs.mkdirSync(project)
    fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Project marker: coral')
    calls.length = 0; runtimes.length = 0; limits = {}; readQuota = null; onSend = null; stopGate = null
    app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    const workspace = app.ctx.workspaces.create('Fallback', undefined, project)
    workspaceId = workspace.id
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:pane', typeName: 'shape', type: 'frame', parentId: 'page:main', props: { name: 'Research' } }, shape()], removed: [] })
    app.ctx.workspaces.writeSubcontext(workspaceId, paneContextSlug('shape:pane'), 'Pane marker: jade')
  })
  afterEach(async () => { await app.app.close(); fs.rmSync(home, { recursive: true, force: true }) })

  const enterFallback = async () => {
    limits.codex = 0
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Original task')
    await completion
    assert.equal(app.ctx.sessionRepo.get(session.id)?.usingFallback, true)
    return session.id
  }
  const returned = (id: string) => new Promise<void>(resolve => {
    const off = app.ctx.bus.subscribe(event => {
      if (event.type === 'session.execution' && event.session.id === id && !event.session.usingFallback) { off(); resolve() }
    })
  })

  it('automatically returns an idle fallback to the exact primary settings without replaying a request', async () => {
    const id = await enterFallback()
    let forced: boolean | undefined
    readQuota = async (provider, _cwd, refresh) => { forced = refresh; return quota(provider, 100) }
    assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), true)
    assert.equal(forced, true, 'first recovery read bypasses the pre-exhaustion quota cache')
    const primary = app.ctx.sessionRepo.get(id)!
    assert.equal(primary.usingFallback, false)
    assert.equal(primary.cliProvider, 'codex')
    assert.equal(primary.model, 'gpt-test')
    assert.equal(primary.reasoningEffort, 'high')
    assert.equal(app.ctx.sessionRepo.getResumeId(id), null)
    assert.equal(calls.length, 1, 'returning does not start a model turn')
    assert.match(app.ctx.sessions.history(id).messages.at(-1)?.content ?? '', /Primary quota is available again/)
    const completion = done()
    app.ctx.sessions.send(id, 'Follow-up')
    await completion
    assert.equal(calls[1]?.ctx.session.cliProvider, 'codex')
    assert.match(calls[1]?.prompt ?? '', /Original task[\s\S]*Finished/)
    assert.match(calls[1]?.context.combinedMarkdown ?? '', /coral[\s\S]*jade[\s\S]*sapphire/)
  })

  it('defers returning until the fallback turn AND its process teardown have finished', async () => {
    const id = await enterFallback()
    let started!: () => void
    const running = new Promise<void>(resolve => { started = resolve })
    onSend = () => { started() }
    app.ctx.sessions.send(id, 'Current fallback turn')
    await running
    limits.codex = 100
    assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), false)
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, true)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]?.status, 'working')
    let release!: () => void
    stopGate = new Promise(resolve => { release = resolve })
    const sink = runtimes.at(-1)!.sink
    sink.message('Fallback finished its current turn')
    sink.status('idle')
    const returning = app.ctx.sessions.checkPrimaryQuota(id)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, true, 'native identity remains unchanged during teardown')
    assert.throws(() => app.ctx.sessions.send(id, 'Racing request'), /already working/)
    release()
    assert.equal(await returning, true)
    assert.equal(calls.length, 2)
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, false)
  })

  it('wakes automatically at an observed reset, even without an open browser or another message', async () => {
    const id = await enterFallback()
    let reads = 0, resetAt = 0
    readQuota = async provider => {
      reads++
      if (reads === 1) resetAt = Date.now() + 40
      const snapshot = quota(provider, reads === 1 || Date.now() < resetAt ? 0 : 100)
      snapshot.groups[0]!.windows[0]!.resetsAt = resetAt
      return snapshot
    }
    const switched = returned(id)
    assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), false)
    await switched
    assert.ok(reads >= 2)
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, false)
    assert.equal(calls.length, 1)
  })

  it('never restores primary from an unavailable, failed, stale, blocked or still-exhausted snapshot', async () => {
    const id = await enterFallback()
    for (const snapshot of [
      quota('codex', null), { ...quota('codex', 100), status: 'error' as const },
      { ...quota('codex', 100), checkedAt: Date.now() - 100_000 }, quota('codex', 0),
      { ...quota('codex', 100), groups: [{ ...quota('codex', 100).groups[0]!, blocked: true }] },
    ]) {
      readQuota = async () => snapshot
      assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), false)
      assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, true)
    }
  })

  it('coalesces recovery checks and ignores an in-flight result after Stop or changed settings', async () => {
    const id = await enterFallback()
    let release!: (value: CliQuotaSnapshot) => void, reads = 0
    readQuota = () => { reads++; return new Promise(resolve => { release = resolve }) }
    const check = app.ctx.sessions.checkPrimaryQuota(id)
    assert.equal(app.ctx.sessions.checkPrimaryQuota(id), check)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads, 1)
    await app.ctx.sessions.stop(id)
    release(quota('codex', 100))
    assert.equal(await check, false)
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, true)
    const next = app.ctx.sessions.checkPrimaryQuota(id)
    await new Promise(resolve => setImmediate(resolve))
    persist({ model: 'new-primary-model' })
    release(quota('codex', 100))
    assert.equal(await next, false)
    assert.doesNotMatch(app.ctx.sessions.history(id).messages.at(-1)?.content ?? '', /Returned to/)
  })

  it('ignores a recovery result after settling', async () => {
    const id = await enterFallback()
    let release!: (value: CliQuotaSnapshot) => void
    readQuota = () => new Promise(resolve => { release = resolve })
    const check = app.ctx.sessions.checkPrimaryQuota(id)
    await new Promise(resolve => setImmediate(resolve))
    await app.ctx.sessions.settle(id)
    release(quota('codex', 100))
    assert.equal(await check, false)
    assert.equal(app.ctx.sessionRepo.get(id)?.lifecycle, 'settled')
    assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), false)
  })

  it('cancels monitoring before daemon shutdown and ignores late quota responses', async () => {
    const id = await enterFallback()
    let release!: (value: CliQuotaSnapshot) => void
    readQuota = () => new Promise(resolve => { release = resolve })
    const check = app.ctx.sessions.checkPrimaryQuota(id)
    await new Promise(resolve => setImmediate(resolve))
    await app.ctx.sessions.stopAll()
    release(quota('codex', 100))
    assert.equal(await check, false)
    assert.equal(await app.ctx.sessions.checkPrimaryQuota(id), false)
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, true)
    assert.doesNotMatch(app.ctx.sessions.history(id).messages.at(-1)?.content ?? '', /Returned to/)
  })

  it('resumes automatic monitoring for a persisted fallback after daemon restart', async () => {
    const id = await enterFallback()
    await app.app.close()
    limits.codex = 100
    app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    if (app.ctx.sessionRepo.get(id)?.usingFallback) await returned(id)
    assert.equal(app.ctx.sessionRepo.get(id)?.cliProvider, 'codex')
    assert.equal(app.ctx.sessionRepo.get(id)?.usingFallback, false)
    assert.equal(calls.length, 1)
  })

  it('skips an exhausted primary, preserves scope/history, and uses the selected fallback model and effort', async () => {
    limits.codex = 0
    const { session } = open()
    app.ctx.sessionRepo.addMessage({ id: 'prior', sessionId: session.id, role: 'agent', content: 'Earlier progress marker: amber', createdAt: 0 })
    app.ctx.sessionRepo.setResumeId(session.id, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
    const completion = done()
    app.ctx.sessions.send(session.id, 'Continue this task')
    await completion
    assert.equal(calls.length, 1)
    const call = calls[0]!
    assert.equal(call.ctx.session.cliProvider, 'claude')
    assert.equal(call.ctx.session.model, 'sonnet')
    assert.equal(call.ctx.session.reasoningEffort, 'low')
    assert.equal(call.ctx.resumeId, null)
    assert.equal(call.ctx.workspaceDir, fs.realpathSync(project))
    assert.match(call.context.combinedMarkdown, /coral[\s\S]*jade[\s\S]*sapphire/)
    assert.match(call.prompt, /amber/)
    assert.match(call.prompt, /Do not blindly repeat actions/)
    assert.equal(call.text, 'Continue this task')
    const history = app.ctx.sessions.history(session.id)
    assert.equal(history.messages.filter(message => message.role === 'user').length, 1)
    assert.equal(history.session.usingFallback, true)
    assert.equal(open().session.cliProvider, 'claude')
    assert.equal((app.ctx.canvas.getRecord(workspaceId, 'shape:agent')?.['props'] as Record<string, unknown>)['provider'], 'codex')
    app.ctx.sessions.usePrimary(session.id)
    assert.equal(open().session.cliProvider, 'codex')
    assert.equal(app.ctx.sessionRepo.getResumeId(session.id), null)
  })

  it('hands off once after a mid-turn quota error, retaining partial progress and freshly changed Markdown', async () => {
    onSend = (ctx, sink) => queueMicrotask(() => {
      if (ctx.session.cliProvider === 'codex') {
        sink.message('Partial work: updated app.ts')
        fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Project marker: coral-v2')
        sink.activity?.({ phase: 'needs_attention' })
        sink.error?.('Usage limit reached', 'quota'); sink.status('needs_attention')
      } else {
        assert.equal(app.ctx.sessions.states(workspaceId)[0]?.activity.phase, 'working', 'fallback dispatch clears the previous runtime’s attention state')
        sink.message('Continued successfully'); sink.status('idle')
      }
    })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Finish the change')
    await completion
    assert.deepEqual(calls.map(call => call.ctx.session.cliProvider), ['codex', 'claude'])
    assert.match(calls[1]!.prompt, /Partial work: updated app.ts/)
    assert.match(calls[1]!.context.combinedMarkdown, /coral-v2/)
    assert.equal(calls[1]!.prompt.match(/<user_request>/g)?.length, 1)
  })

  it('stops without looping when the fallback also fails with quota exhaustion', async () => {
    onSend = (_ctx, sink) => queueMicrotask(() => { sink.error?.('Individual quota reached', 'quota'); sink.status('needs_attention') })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    await completion
    assert.equal(calls.length, 2)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]?.status, 'needs_attention')
  })

  it('does not launch either CLI when both quota pools are known to be exhausted', async () => {
    limits.codex = 0; limits.claude = 0
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    await completion
    assert.equal(calls.length, 0)
    assert.match(app.ctx.sessions.history(session.id).messages.at(-1)?.content ?? '', /primary agent and configured fallback have no remaining quota/)
  })

  it('runs normally when quota is unknown and does not fall back on authentication failures', async () => {
    limits.codex = null
    onSend = (_ctx, sink) => queueMicrotask(() => { sink.error?.('Authentication failed', 'other'); sink.status('needs_attention') })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    await completion
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.ctx.session.cliProvider, 'codex')
    assert.equal(app.ctx.sessions.history(session.id).session.usingFallback, false)
  })

  it('cancels a pending preflight without launching a fallback after Stop', async () => {
    let release!: (value: CliQuotaSnapshot) => void
    readQuota = () => new Promise(resolve => { release = resolve })
    const { session } = open()
    app.ctx.sessions.send(session.id, 'Continue')
    assert.throws(() => app.ctx.sessions.send(session.id, 'Duplicate'), /already working/)
    assert.throws(() => app.ctx.sessions.usePrimary(session.id), /Stop the current run/)
    await app.ctx.sessions.stop(session.id)
    release(quota('codex', 0))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls.length, 0)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]?.status, 'idle')
  })

  it('persists fallback execution and its own resume ID across restarts, then clears it when settings change', async () => {
    limits.codex = 0
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    await completion
    const resumeId = app.ctx.sessionRepo.getResumeId(session.id)
    await app.app.close()
    app = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.equal(open().session.usingFallback, true)
    assert.equal(open().session.cliProvider, 'claude')
    assert.equal(app.ctx.sessionRepo.getResumeId(session.id), resumeId)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]?.execution?.usingFallback, true)
    persist({ fallbackProvider: '' })
    assert.equal(open().session.cliProvider, 'codex')
    assert.equal(open().session.usingFallback, false)
    assert.equal(app.ctx.sessionRepo.getResumeId(session.id), null)
  })

  it('supports a different model in the same CLI and never transfers native resume IDs', async () => {
    persist({ fallbackProvider: 'codex', fallbackModel: 'other-model' })
    onSend = (ctx, sink) => queueMicrotask(() => {
      if (ctx.session.model === 'gpt-test') { sink.resumeId?.('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'); sink.error?.('Usage limit reached', 'quota'); sink.status('needs_attention') }
      else { sink.message('Done'); sink.status('idle') }
    })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    await completion
    assert.deepEqual(calls.map(call => call.ctx.session.model), ['gpt-test', 'other-model'])
    assert.equal(calls[1]!.ctx.resumeId, null)
  })

  it('does not retry or read quota when fallback is disabled or duplicates the primary target', async () => {
    let queries = 0
    readQuota = async provider => { queries++; return quota(provider, 0) }
    onSend = (_ctx, sink) => queueMicrotask(() => { sink.error?.('Usage limit reached', 'quota'); sink.status('needs_attention') })
    for (const patch of [{ fallbackProvider: '' }, { fallbackProvider: 'codex', fallbackModel: 'gpt-test', fallbackReasoningEffort: 'low' }]) {
      persist(patch)
      const { session } = open(), completion = done()
      const before = calls.length
      app.ctx.sessions.send(session.id, 'Continue')
      await completion
      assert.equal(calls.length, before + 1)
      assert.equal(app.ctx.sessions.history(session.id).session.usingFallback, false)
      assert.equal(queries, 0)
    }
  })

  it('honors disabling fallback while a quota check is pending', async () => {
    let release!: (value: CliQuotaSnapshot) => void
    readQuota = () => new Promise(resolve => { release = resolve })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    persist({ fallbackProvider: '' })
    release(quota('codex', 0))
    await completion
    assert.equal(calls.length, 0)
    assert.match(app.ctx.sessions.history(session.id).messages.at(-1)?.content ?? '', /settings changed/)
  })

  it('cancels a deleted box’s pending handoff and releases its working state', async () => {
    let release!: (value: CliQuotaSnapshot) => void
    readQuota = () => new Promise(resolve => { release = resolve })
    const { session } = open(), completion = done()
    app.ctx.sessions.send(session.id, 'Continue')
    app.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: ['shape:agent'] })
    release(quota('codex', 0))
    await completion
    assert.equal(calls.length, 0)
    assert.equal(app.ctx.sessions.states(workspaceId)[0]?.status, 'idle')
    assert.doesNotThrow(() => app.ctx.sessions.assertProjectChangeAllowed(workspaceId))
  })
})

describe('quota error classification', () => {
  it('recognizes explicit provider exhaustion without treating throttles, tool, auth or storage errors as quota', () => {
    for (const text of ['Individual quota reached. Resets in 1h.', 'You’ve hit your usage limit.', "You've hit your limit · resets 6pm", 'Usage limit has been reached', 'Quota exceeded']) assert.equal(isQuotaFailure(text), true, text)
    assert.equal(isQuotaFailure('Request failed', 'usage_limit_reached'), true)
    for (const text of ['Authentication failed', 'Tool permission denied', 'Retry limit reached', 'Rate limit exceeded on tokens per minute', 'Disk quota exceeded', 'CLI run timed out']) assert.equal(isQuotaFailure(text), false, text)
  })
})
