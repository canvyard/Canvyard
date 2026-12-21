import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { AgentStatus, CliProvider, EffectiveContext } from '@canvyard/shared'
import { cliArguments, LocalCliRuntime } from './LocalCliRuntime'
import type { RuntimeContext, RuntimeSink } from './AgentRuntime'
import { createApp } from '../server'
import { loadConfig } from '../config'

const ID = '12345678-1234-1234-1234-123456789abc'
const fixture = `
import fs from 'node:fs';
let input = ''; for await (const chunk of process.stdin) input += chunk;
fs.appendFileSync('calls.jsonl', JSON.stringify({ args: process.argv.slice(3), input }) + '\\n');
const provider = process.argv[2]; const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
if (input.includes('quota-run')) {
  if (provider === 'codex') emit({type:'turn.failed',error:{code:'usage_limit_reached',message:'You have hit your usage limit.'}});
  else if (provider === 'agy') emit({event:'result',result:{status:'ERROR',response:'Individual quota reached. Resets in 1h.'}});
  else { emit({type:'assistant',error:'rate_limit',message:{content:[{type:'text',text:"You've hit your limit · resets 6pm"}]}}); emit({type:'result',is_error:true,result:"You've hit your limit · resets 6pm"}); }
  process.exit(1);
}
if (provider === 'agy') {
  emit({event:'init',conversation_id:'${ID}'});
  emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'Hello 🌍'}});
  emit({event:'result',result:{conversation_id:'${ID}',status:'SUCCESS',response:'Hello 🌍'}});
  process.exit(0);
}
if (provider === 'codex') emit({ type: 'thread.started', thread_id: '${ID}' });
else emit({ type: 'system', subtype: 'init', session_id: '${ID}' });
if (input.includes('fail-run')) { process.stderr.write('Authentication failed sk-private-secret'); process.exit(1); }
if (input.includes('retry-run') && provider === 'codex') emit({type:'error',message:'Reconnecting'});
if (input.includes('retry-run') && provider === 'claude') emit({type:'assistant',error:'rate_limit',message:{content:[{type:'text',text:"You've hit your usage limit"}]}});
if (input.includes('hang-run')) {
  if (provider === 'claude') emit({type:'stream_event',event:{delta:{type:'text_delta',text:'Partial reply'}}});
  else emit({type:'item.updated',item:{id:'m1',type:'agent_message',text:'Partial reply'}});
  setInterval(() => {}, 1000);
} else if (provider === 'codex') {
  const updated = Buffer.from(JSON.stringify({type:'item.updated',item:{id:'m1',type:'agent_message',text:'Hello 🌍'}})+'\\n');
  const split = updated.indexOf(Buffer.from('🌍')) + 1;
  process.stdout.write(updated.subarray(0, split));
  setTimeout(() => { process.stdout.write(updated.subarray(split));
    emit({type:'item.completed',item:{id:'m1',type:'agent_message',text:'Hello 🌍'}});
    emit({type:'item.completed',item:{id:'m1',type:'agent_message',text:'Hello 🌍'}});
    emit({type:'turn.completed'});
  }, 10);
} else {
  emit({type:'stream_event',event:{delta:{type:'text_delta',text:'Hello '}}});
  emit({type:'stream_event',event:{delta:{type:'text_delta',text:'🌍'}}});
  emit({type:'assistant',message:{id:'m1',content:[{type:'text',text:'Hello 🌍'}]}});
  if (input.includes('multi-block')) {
    emit({type:'stream_event',event:{delta:{type:'text_delta',text:'Second block'}}});
    emit({type:'assistant',message:{id:'m1',content:[{type:'text',text:'Second block'}]}});
    emit({type:'result',session_id:'${ID}',result:'Second block',is_error:false});
    process.exit(0);
  }
  emit({type:'result',session_id:'${ID}',result:'Hello 🌍',is_error:false});
}
`

describe('local CLI runtime', { timeout: 10_000 }, () => {
  let directory: string
  let script: string
  const running: LocalCliRuntime[] = []
  const context: EffectiveContext = {
    agentName: 'Reviewer', agentRequirements: 'Return a checklist.', workspaceDir: '', workspaceContextPath: '', workspaceContext: 'Workspace rules',
    frameId: 'shape:pane', frameName: 'Research', subcontextSlug: 'research', subcontextPath: '', subcontext: 'Pane rules', combinedMarkdown: 'Workspace rules\nPane rules\nReturn a checklist.',
  }
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-cli-')); script = path.join(directory, 'fake-cli.mjs'); fs.writeFileSync(script, fixture) })
  afterEach(async () => { await Promise.all(running.splice(0).map(runtime => runtime.stop())); fs.rmSync(directory, { recursive: true, force: true }) })
  const calls = () => fs.readFileSync(path.join(directory, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; input: string })
  const make = (provider: CliProvider, resumeId: string | null = null, settings: { model?: string; reasoningEffort?: string } = {}) => {
    const messages: string[] = [], deltas: string[] = [], errors: string[] = [], statuses: AgentStatus[] = [], ids: string[] = [], kinds: (string | undefined)[] = []
    const captures:{prompt:string;resuming:boolean}[]=[]
    let done: () => void = () => {}
    let started: () => void = () => {}
    const completion = new Promise<void>(resolve => { done = resolve })
    const partial = new Promise<void>(resolve => { started = resolve })
    const ctx: RuntimeContext = {
      session: { id: 's1', workspaceId: 'w1', boxId: 'shape:b1', title: 'Reviewer', color: 'violet', cliProvider: provider, lifecycle: 'active', createdAt: 0, settledAt: null, messageCount: 0, ...settings },
      workspaceDir: directory, resumeId, getEffectiveContext: () => context,
      capturePrompt:(prompt,resuming)=>captures.push({prompt,resuming}),
      getHistory: () => [{ id: 'old', sessionId: 's1', role: 'agent', content: 'Prior conversation', createdAt: 0 }, { id: 'new', sessionId: 's1', role: 'user', content: 'current', createdAt: 1 }],
    }
    const runtime = new LocalCliRuntime(ctx, {
      message: text => messages.push(text), delta: text => { deltas.push(text); started() }, error: (text, kind) => { errors.push(text); kinds.push(kind) }, resumeId: id => ids.push(id),
      status: status => { statuses.push(status); if (status !== 'working') done() },
    }, { provider, executable: process.execPath, spawn: (_command, args, options) => spawn(process.execPath, [script, provider, ...args], options) })
    running.push(runtime)
    return { runtime, messages, deltas, errors, statuses, ids, kinds, completion, partial, captures }
  }

  for (const provider of ['codex', 'claude', 'agy'] as const) {
    it(`classifies ${provider} quota failures only after the process finishes`, async () => {
      const run = make(provider)
      run.runtime.send('quota-run', context)
      await run.completion
      assert.deepEqual(run.kinds, ['quota'])
      assert.deepEqual(run.statuses, ['working', 'needs_attention'])
      assert.deepEqual(run.messages, [])
    })

    it(`streams ${provider}, deduplicates final messages, and passes context and history through stdin`, async () => {
      const run = make(provider)
      run.runtime.send('current; $(touch should-not-exist)', context)
      await run.completion
      assert.deepEqual(run.messages, ['Hello 🌍'])
      assert.equal(run.deltas.join(''), 'Hello 🌍')
      assert.deepEqual(run.statuses, ['working', 'idle'])
      assert.deepEqual(run.errors, [])
      assert.ok(run.ids.includes(ID))
      assert.match(calls()[0]!.input, /Workspace rules[\s\S]*Pane rules[\s\S]*Return a checklist/)
      assert.match(calls()[0]!.input, /Prior conversation/)
      assert.deepEqual(run.captures,[{prompt:provider==='agy'?JSON.parse(calls()[0]!.input).message.content:calls()[0]!.input,resuming:false}])
      assert.ok(!fs.existsSync(path.join(directory, 'should-not-exist')))
      const stopped = await run.runtime.stop()
      assert.equal(stopped.resumeId, ID)
    })

    it(`resumes ${provider} by its own ID with freshly updated context`, async () => {
      const run = make(provider, ID)
      run.runtime.send('current', { ...context, combinedMarkdown: 'Updated pane and new requirements.' })
      await run.completion
      assert.ok(calls()[0]!.args.includes(ID))
      assert.match(calls()[0]!.input, /Updated pane and new requirements/)
      assert.doesNotMatch(calls()[0]!.input, /Prior conversation/)
      assert.ok(!calls()[0]!.args.includes('--last'))
      assert.deepEqual(run.captures,[{prompt:provider==='agy'?JSON.parse(calls()[0]!.input).message.content:calls()[0]!.input,resuming:true}])
    })
  }

  it('stops a running process and preserves its resume ID', async () => {
    const run = make('claude')
    run.runtime.send('hang-run', context)
    await run.partial
    assert.throws(() => run.runtime.send('duplicate', context), /already working/)
    assert.equal((await run.runtime.stop()).resumeId, ID)
    assert.deepEqual(run.messages, [])
    assert.deepEqual(run.errors, [])
  })

  for (const provider of ['codex', 'claude', 'agy'] as const) {
    it(`passes the selected ${provider} model and effort to a resumed subprocess`, async () => {
      const run = make(provider, ID, { model: 'test-model', reasoningEffort: 'high' })
      run.runtime.send('current', context)
      await run.completion
      assert.ok(calls()[0]!.args.includes(ID))
      assert.equal(calls()[0]!.args[calls()[0]!.args.indexOf('--model') + 1], 'test-model')
      if (provider === 'codex') assert.ok(calls()[0]!.args.includes('model_reasoning_effort="high"'))
      else assert.equal(calls()[0]!.args[calls()[0]!.args.indexOf('--effort') + 1], 'high')
      if (provider === 'agy') assert.equal(JSON.parse(calls()[0]!.input).event, 'user')
    })
  }

  it('accepts a successful Codex turn after a recoverable connection error', async () => {
    const run = make('codex')
    run.runtime.send('retry-run', context)
    await run.completion
    assert.deepEqual(run.errors, [])
    assert.deepEqual(run.statuses, ['working', 'idle'])
  })

  it('does not request a handoff after Claude recovers and completes the turn successfully', async () => {
    const run = make('claude')
    run.runtime.send('retry-run', context)
    await run.completion
    assert.deepEqual(run.errors, [])
    assert.deepEqual(run.statuses, ['working', 'idle'])
    assert.deepEqual(run.messages, ['Hello 🌍'])
  })

  it('keeps multiple Claude text blocks sharing an assistant message ID', async () => {
    const run = make('claude')
    run.runtime.send('multi-block', context)
    await run.completion
    assert.deepEqual(run.messages, ['Hello 🌍', 'Second block'])
    assert.deepEqual(run.errors, [])
  })

  it('surfaces CLI errors with credentials redacted', async () => {
    const run = make('codex')
    run.runtime.send('fail-run', context)
    await run.completion
    assert.deepEqual(run.statuses, ['working', 'needs_attention'])
    assert.match(run.errors[0] ?? '', /Authentication failed \[redacted\]/)
    assert.doesNotMatch(run.errors[0] ?? '', /private-secret/)
  })

  it('uses scoped execution flags without permission bypasses', () => {
    assert.deepEqual(cliArguments('codex', null).slice(0, 3), ['--sandbox', 'workspace-write', 'exec'])
    assert.ok(cliArguments('claude', null).includes('acceptEdits'))
    for (const provider of ['codex', 'claude'] as const) assert.ok(cliArguments(provider, ID).every(arg => !arg.includes('dangerously')))
  })

  it('persists CLI identity and resume IDs across daemon restarts, and blocks concurrent sends/provider switches', async () => {
    const options = { runtimeFactory: { create: (ctx: RuntimeContext, sink: RuntimeSink) => new LocalCliRuntime(ctx, sink, {
      provider: ctx.session.cliProvider as CliProvider, executable: process.execPath,
      spawn: (_command, args, config) => spawn(process.execPath, [script, ctx.session.cliProvider!, ...args], config),
    }) } }
    const config = loadConfig({ CANVYARD_HOME: path.join(directory, 'app') })
    let app = await createApp(config, options)
    try {
      const ws = app.ctx.workspaces.create('Integration')
      const shape = { id: 'shape:cli', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'CLI', provider: 'codex', requirements: 'Be concise.' } }
      app.ctx.canvas.applyChanges(ws.id, { schema: {}, put: [shape], removed: [] })
      const { session } = app.ctx.sessions.open({ workspaceId: ws.id, boxId: shape.id, title: 'CLI', color: 'violet' })
      const partial = new Promise<void>(resolve => { const off = app.ctx.bus.subscribe(event => { if (event.type === 'chat.delta' || event.type === 'chat.stream') { off(); resolve() } }) })
      app.ctx.sessions.send(session.id, 'hang-run')
      assert.deepEqual(app.ctx.sessions.states(ws.id).map(state => ({ boxId: state.boxId, status: state.status, phase: state.activity.phase })), [{ boxId: shape.id, status: 'working', phase: 'working' }])
      assert.throws(() => app.ctx.sessions.send(session.id, 'another'), /already working/)
      assert.throws(() => app.ctx.sessions.open({ workspaceId: ws.id, boxId: shape.id, title: 'CLI', color: 'violet', provider: 'claude' }), /Stop the current run/)
      await partial
      await app.ctx.sessions.stop(session.id)
      assert.equal(app.ctx.sessionRepo.getResumeId(session.id), ID)
      assert.match(app.ctx.sessions.history(session.id).messages.at(-2)?.content ?? '', /Partial reply[\s\S]*Stopped/)
      const configured = { ...shape, props: { ...shape.props, model: 'test-model', reasoningEffort: 'high' } }
      app.ctx.canvas.applyChanges(ws.id, { schema: {}, put: [configured], removed: [] })
      const selected = app.ctx.sessions.open({ workspaceId: ws.id, boxId: shape.id, title: 'CLI', color: 'violet' })
      assert.equal(selected.session.model, 'test-model')
      assert.equal(selected.session.reasoningEffort, 'high')
      assert.equal(app.ctx.sessionRepo.getResumeId(session.id), ID)
      await app.app.close()
      app = await createApp(config, options)
      const reopened = app.ctx.sessions.open({ workspaceId: ws.id, boxId: shape.id, title: 'CLI', color: 'violet' })
      assert.equal(reopened.session.id, session.id)
      assert.equal(reopened.session.cliProvider, 'codex')
      assert.equal(reopened.session.model, 'test-model')
      assert.equal(reopened.session.reasoningEffort, 'high')
      assert.equal(reopened.status, 'idle')
      assert.deepEqual(app.ctx.sessions.states(ws.id).map(state => ({ boxId: state.boxId, status: state.status, phase: state.activity.phase })), [{ boxId: shape.id, status: 'idle', phase: 'idle' }])
      assert.equal(app.ctx.sessionRepo.getResumeId(session.id), ID)
      app.ctx.canvas.applyChanges(ws.id, { schema: {}, put: [shape], removed: [] })
      app.ctx.sessions.open({ workspaceId: ws.id, boxId: shape.id, title: 'CLI', color: 'violet' })
      assert.equal(app.ctx.sessionRepo.getResumeId(session.id), null)
    } finally { await app.app.close() }
  })
})
