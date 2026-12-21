import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { AgentContextUsage, EffectiveContext } from '@canvyard/shared'
import { contextUsage, codexContextUsage, claudeContextTokens } from './contextUsage'
import { CodexAppServerRuntime } from './CodexAppServerRuntime'
import { ClaudeInteractiveRuntime } from './ClaudeInteractiveRuntime'
import type { RuntimeContext } from './AgentRuntime'
import { createApp } from '../server'
import { loadConfig } from '../config'

const context = { agentName: 'Test', combinedMarkdown: 'Rules' } as EffectiveContext
const runtimeContext: RuntimeContext = {
  session: { id: 's1', workspaceId: 'w1', boxId: 'shape:test', title: 'Test', color: 'violet', cliProvider: 'codex', lifecycle: 'active', createdAt: 0, settledAt: null, messageCount: 0 },
  workspaceDir: os.tmpdir(), getEffectiveContext: () => context,
}

describe('context occupancy', () => {
  it('uses the latest Codex context count, ignoring cumulative billing usage', () => {
    assert.deepEqual(codexContextUsage({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 40_000 }, total_token_usage: { total_tokens: 900_000 }, model_context_window: 200_000 } } }), { usedTokens: 40_000, maxTokens: 200_000 })
    assert.equal(codexContextUsage({ type: 'turn.completed', usage: { input_tokens: 900_000 } }), null)
    assert.equal(contextUsage(null, 200_000), null)
    for (const value of [-1, NaN, Infinity, '0', undefined]) assert.equal(contextUsage(value, 200_000), null)
    assert.equal(contextUsage(50, 0), null)
    assert.deepEqual(contextUsage(0, 100), { usedTokens: 0, maxTokens: 100 })
  })

  it('counts Claude input and both caches, without summing across requests or adding output', () => {
    assert.equal(claudeContextTokens({ input_tokens: 100, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 5_000, output_tokens: 10_000 }), 25_100)
    assert.equal(claudeContextTokens({ input_tokens: 0 }), 0)
    assert.equal(claudeContextTokens({}), null)
    assert.equal(claudeContextTokens({ input_tokens: 2, cache_read_input_tokens: -1 }), null)
  })

  for (const provider of ['codex', 'claude'] as const) it(`delivers ${provider} context from its actual runtime channel, excluding child usage`, { timeout: 5000 }, async () => {
    const script = `
      let buffer=''; const emit=e=>process.stdout.write(JSON.stringify(e)+'\\n');
      process.stdin.on('data', chunk=>{buffer+=chunk; let n; while((n=buffer.indexOf('\\n'))>=0){
        const e=JSON.parse(buffer.slice(0,n));buffer=buffer.slice(n+1);
        if(e.method==='initialize')emit({id:e.id,result:{}});
        if(e.method==='thread/start')emit({id:e.id,result:{thread:{id:'root'}}});
        if(e.method==='turn/start'){
          emit({id:e.id,result:{}});
          emit({method:'thread/tokenUsage/updated',params:{threadId:'other',tokenUsage:{last:{totalTokens:199999},modelContextWindow:200000}}});
          emit({method:'thread/tokenUsage/updated',params:{threadId:'root',tokenUsage:{last:{totalTokens:40000},total:{totalTokens:900000},modelContextWindow:200000}}});
          emit({method:'turn/completed',params:{threadId:'root',turn:{status:'completed'}}});
        }
        if(e.type==='control_request')emit({type:'control_response',response:{request_id:e.request_id,subtype:'success',response:{}}});
        if(e.type==='user'){
          emit({type:'assistant',message:{id:'m1',model:'main',usage:{input_tokens:100,cache_read_input_tokens:20000,cache_creation_input_tokens:5000},content:[{type:'text',text:'Done'}]}});
          emit({type:'assistant',parent_tool_use_id:'child',message:{id:'m2',model:'small',usage:{input_tokens:199999},content:[]}});
          emit({type:'result',result:'Done',modelUsage:{main:{contextWindow:200000,inputTokens:900000},small:{contextWindow:100000}}});
        }
      }});
    `
    const usages: AgentContextUsage[] = []
    let done!: () => void
    const completed = new Promise<void>(resolve => { done = resolve })
    const sink = { message: () => {}, status: (status: string) => { if (status === 'idle') done() }, contextUsage: (usage: AgentContextUsage) => usages.push(usage) }
    const options = { executable: process.execPath, spawn: (_command: string, _args: readonly string[], config: Parameters<typeof spawn>[2]) => spawn(process.execPath, ['-e', script], config as import('node:child_process').SpawnOptionsWithoutStdio) }
    const runtime = provider === 'codex' ? new CodexAppServerRuntime(runtimeContext, sink, options) : new ClaudeInteractiveRuntime(runtimeContext, sink, options)
    try {
      runtime.send('Run', context)
      await completed
      assert.deepEqual(usages, [{ usedTokens: provider === 'codex' ? 40_000 : 25_100, maxTokens: 200_000 }])
    } finally { await runtime.stop() }
  })

  it('persists and syncs occupancy, clearing it when conversation settings or project change', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-context-usage-'))
    const config = loadConfig({ CANVYARD_HOME: directory })
    const options = { runtimeFactory: { create: (_ctx: RuntimeContext, sink: import('./AgentRuntime').RuntimeSink) => ({ provider: 'codex', send: () => { sink.contextUsage?.({ usedTokens: 40_000, maxTokens: 200_000 }); sink.status('idle') }, stop: async () => ({ resumeId: null }) }) } }
    let app = await createApp(config, options)
    try {
      const workspace = app.ctx.workspaces.create('Context test')
      const shape = { id: 'shape:test', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Test', provider: 'codex' } }
      app.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [shape], removed: [] })
      const input = { workspaceId: workspace.id, boxId: shape.id, title: 'Test', color: 'violet' }
      const { session } = app.ctx.sessions.open(input)
      const events: string[] = []
      app.ctx.bus.subscribe(event => { if (event.type === 'session.execution' && event.session.contextUsage) events.push(event.session.id) })
      app.ctx.sessions.send(session.id, 'Run')
      assert.deepEqual(events, [session.id])
      assert.equal(app.ctx.sessions.states(workspace.id)[0]?.execution?.contextUsage?.usedTokens, 40_000)
      await app.app.close()
      app = await createApp(config, options)
      assert.equal(app.ctx.sessions.open(input).session.contextUsage?.usedTokens, 40_000)
      app.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ ...shape, props: { ...shape.props, model: 'new-model' } }], removed: [] })
      assert.equal(app.ctx.sessions.open(input).session.contextUsage, undefined)
      app.ctx.sessions.send(session.id, 'Run again')
      app.ctx.sessions.resetWorkspaceProject(workspace.id)
      assert.equal(app.ctx.sessions.open(input).session.contextUsage, undefined)
      assert.equal(app.ctx.sessions.states(workspace.id)[0]?.execution, undefined)
    } finally { await app.app.close(); fs.rmSync(directory, { recursive: true, force: true }) }
  })
})
