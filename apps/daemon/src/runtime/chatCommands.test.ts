import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { ChatCommandCatalog, EffectiveContext } from '@canvyard/shared'
import { CodexAppServerRuntime } from './CodexAppServerRuntime'
import { ClaudeInteractiveRuntime } from './ClaudeInteractiveRuntime'
import { AntigravityAcpRuntime } from './AntigravityAcpRuntime'
import type { AgentRuntime, RuntimeContext } from './AgentRuntime'
import { codexSkills, claudeCommands } from './chatCommands'
import { createApp } from '../server'
import { loadConfig } from '../config'

const script = String.raw`
import readline from 'node:readline';
import fs from 'node:fs';
const emit = frame => console.log(JSON.stringify(frame));
const provider = process.argv[1];
readline.createInterface({input:process.stdin}).on('line', line => {
  const f = JSON.parse(line); fs.appendFileSync('calls.jsonl', line+'\n');
  if(provider === 'claude') {
    if(f.type === 'control_request') emit({type:'control_response', response:{subtype:'success',request_id:f.request_id,response:{commands:[{name:'team:fix',description:'Fix a bug',argumentHint:'<bug>'}]}}});
    if(f.type === 'user') { emit({type:'assistant',message:{id:crypto.randomUUID(),content:[{type:'text',text:'Claude done'}]}}); emit({type:'result',result:'Claude done'}); }
    return;
  }
  const result = result => emit({id:f.id,result});
  const notify = (method,extra) => emit({method,params:{threadId:'root',turnId:'turn',...extra}});
  if(f.method === 'initialize') result(provider === 'agy' ? {protocolVersion:1,agentCapabilities:{loadSession:true}} : {});
  if(f.method === 'thread/start' || f.method === 'thread/resume') result({thread:{id:'root'}});
  if(f.method === 'skills/list') result({data:[{skills:[{name:'team:fix',description:'Fix a bug',enabled:true,path:'/skills/fix/SKILL.md'},{name:'disabled',enabled:false,path:'/disabled'}]}]});
  if(['turn/start','review/start','thread/compact/start'].includes(f.method)) {
    result({}); notify('turn/started',{turn:{id:'turn'}});
    notify('item/completed',{item:f.method === 'thread/compact/start' ? {id:'compact',type:'contextCompaction'} : {id:crypto.randomUUID(),type:'agentMessage',phase:'final_answer',text:'Codex done'}});
    notify('turn/completed',{turn:{id:'turn',status:'completed'}});
  }
  if(['session/new','session/load'].includes(f.method)) {
    // Providers may send the catalog before session/new finishes.
    emit({method:'session/update',params:{sessionId:'root',update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'test',description:'Run tests',input:{hint:'<scope>'}}]}}});
    result({sessionId:'root'});
  }
  if(f.method === 'session/set_mode') result({});
  if(f.method === 'session/prompt') { emit({method:'session/update',params:{sessionId:'root',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP done'}}}});result({stopReason:'end_turn'}); }
});
`
const context: EffectiveContext = {
  agentName: 'Reviewer', agentRequirements: '', combinedMarkdown: 'Keep PRIVATE_CONTEXT requirements',
  workspaceDir: '', workspaceContextPath: '', workspaceContext: '', frameId: null, frameName: null,
  subcontextSlug: null, subcontextPath: null, subcontext: null,
}

async function harness(provider: 'codex' | 'claude' | 'agy', test: (run: { runtime: AgentRuntime; calls: () => any[]; send: (text: string, nativeCommands?: boolean) => Promise<void>; errors: string[]; messages: string[]; resumeIds: string[] }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-chat-commands-'))
  const messages: string[] = [], errors: string[] = [], resumeIds: string[] = []
  let finish: (() => void) | undefined
  const ctx: RuntimeContext = {
    session: { id: 's', workspaceId: 'w', boxId: 'b', title: 'Reviewer', color: 'violet', cliProvider: provider, lifecycle: 'active', createdAt: 0, settledAt: null, messageCount: 0 },
    workspaceDir: dir, getEffectiveContext: () => context,
    getHistory: () => [{ id: 'history', sessionId: 's', role: 'agent', content: 'PREVIOUS_APP_HISTORY', createdAt: 0 }],
  }
  const sink = { message: (text: string) => messages.push(text), error: (text: string) => errors.push(text), resumeId: (id: string) => resumeIds.push(id), status: (status: string) => { if (status !== 'working') finish?.() } }
  const Runtime = provider === 'codex' ? CodexAppServerRuntime : provider === 'claude' ? ClaudeInteractiveRuntime : AntigravityAcpRuntime
  const runtime = new Runtime(ctx, sink, { executable: process.execPath, spawn: (_command, _args, options) => spawn(process.execPath, ['--input-type=module','-e',script,provider], options), timeoutMs: 2000 })
  try {
    await test({ runtime, messages, errors, resumeIds, calls: () => fs.existsSync(path.join(dir, 'calls.jsonl')) ? fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
      send: (text, nativeCommands = true) => new Promise(resolve => { finish = resolve; runtime.send(text, context, {nativeCommands}) }),
    })
  } finally { await runtime.stop(); fs.rmSync(dir, {recursive:true,force:true}) }
}

it('uses native Codex skill inputs, review and compaction APIs; discovery preserves app history', {timeout: 8000}, async () => {
  await harness('codex', async run => {
    const catalog = await run.runtime.listCommands!()
    assert.ok(catalog.commands.some(command => command.name === 'team:fix'))
    assert.ok(!catalog.commands.some(command => command.name === 'disabled'))
    assert.equal(run.calls().some(call => call.method === 'turn/start'), false)
    assert.deepEqual(run.resumeIds, [])
    await run.send('$team:fix fix the button')
    const input = run.calls().find(call => call.method === 'turn/start').params.input
    assert.deepEqual(input[1], {type:'skill',name:'team:fix',path:'/skills/fix/SKILL.md'})
    assert.match(input[0].text, /PRIVATE_CONTEXT/)
    assert.match(input[0].text, /PREVIOUS_APP_HISTORY/)
    await run.send('/review focus on security')
    assert.match(run.calls().find(call => call.method === 'review/start').params.target.instructions, /focus on security/)
    await run.send('/compact')
    assert.equal(run.calls().filter(call => call.method === 'thread/compact/start').length, 1)
    assert.ok(run.messages.includes('Conversation compacted.'))
    assert.deepEqual(run.errors, [])
  })
})

it('sends Claude skill commands at the start of native input with box context and arguments', {timeout: 8000}, async () => {
  await harness('claude', async run => {
    await run.send('$team:fix fix the button')
    const input = run.calls().find(call => call.type === 'user').message.content
    assert.match(input, /^\/team:fix /)
    assert.match(input, /PRIVATE_CONTEXT/)
    assert.match(input, /<user_request>\n\nfix the button/)
    await run.send('/compact')
    assert.equal(run.calls().filter(call => call.type === 'user').at(-1).message.content, '/compact')
    assert.deepEqual(run.errors, [])
  })
})

it('discovers ACP commands before the session response and passes native slash arguments intact', {timeout: 8000}, async () => {
  await harness('agy', async run => {
    assert.ok((await run.runtime.listCommands!()).commands.some(command => command.name === 'test'))
    assert.deepEqual(run.resumeIds, [])
    await run.send('/test unit tests')
    assert.equal(run.calls().find(call => call.method === 'session/prompt').params.prompt[0].text, '/test unit tests')
    assert.deepEqual(run.errors, [])
  })
})

for (const provider of ['codex', 'claude', 'agy'] as const) {
  it(`${provider}: forwarded task text cannot trigger native command controls`, {timeout: 8000}, async () => {
    await harness(provider, async run => {
      await run.send('/compact', false)
      const call = run.calls().find(call => call.method === 'turn/start' || call.method === 'session/prompt' || call.type === 'user')
      const prompt = provider === 'claude' ? call.message.content : provider === 'codex' ? call.params.input[0].text : call.params.prompt[0].text
      assert.match(prompt, /<user_request>\n\n\/compact/)
      assert.equal(run.calls().some(call => call.method === 'thread/compact/start'), false)
      assert.deepEqual(run.errors, [])
    })
  })
  it(`${provider}: stopping metadata discovery does not persist an empty native conversation`, {timeout: 8000}, async () => {
    await harness(provider, async run => {
      await run.runtime.listCommands!()
      assert.deepEqual(run.resumeIds, [])
      assert.equal((await run.runtime.stop()).resumeId, null)
    })
  })
  it(`${provider}: help and unknown commands never start inference`, {timeout: 8000}, async () => {
    await harness(provider, async run => {
      await run.send('/help')
      assert.match(run.messages[0]!, /\/skills/)
      await run.send('/not-a-command')
      assert.match(run.errors.at(-1)!, /Unknown or unsupported command/)
      assert.equal(run.calls().some(call => ['turn/start','session/prompt','review/start'].includes(call.method) || call.type === 'user'), false)
    })
  })
}

it('filters malformed and disabled provider skill metadata', () => {
  assert.deepEqual(codexSkills({data:[{skills:[{name:'bad/name',enabled:true,path:'/x'},{name:'ok',enabled:false,path:'/x'},{name:'missing-path',enabled:true}]}]}), [])
  assert.deepEqual(claudeCommands({commands:[{name:'bad/name'}]}), [])
})

it('exposes commands only for active owning sessions and strips native skill paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-command-api-'))
  let sends = 0
  const catalog: ChatCommandCatalog = {commands:[{name:'fix',description:'Fix',kind:'skill',prefix:'$',...{path:'/private/SKILL.md'}}]}
  const app = await createApp(loadConfig({CANVYARD_HOME:dir}), {runtimeFactory:{create:() => ({provider:'codex', send:() => { sends++ }, stop:async () => ({resumeId:null}), listCommands:async () => catalog})}})
  try {
    const workspace = app.ctx.workspaces.list()[0]!
    app.ctx.canvas.applyChanges(workspace.id,{schema:{},put:[{id:'shape:command',typeName:'shape',type:'agent-box',parentId:'page:main',props:{title:'Agent',provider:'codex'}}],removed:[]})
    const session = app.ctx.sessions.open({workspaceId:workspace.id,boxId:'shape:command',title:'Agent',color:'violet'}).session
    const result = await app.app.inject({method:'GET',url:`/api/sessions/${session.id}/commands`})
    assert.equal(result.statusCode, 200)
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(result.body.includes('/private'), false)
    assert.equal(sends, 0)
    assert.equal((await app.app.inject({method:'GET',url:'/api/sessions/missing/commands'})).statusCode,404)
    await app.ctx.sessions.settle(session.id)
    assert.equal((await app.app.inject({method:'GET',url:`/api/sessions/${session.id}/commands`})).statusCode,409)
  } finally { await app.app.close(); fs.rmSync(dir,{recursive:true,force:true}) }
})
