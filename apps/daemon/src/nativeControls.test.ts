import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createApp } from './server'
import { loadConfig } from './config'
import { CodexAppServerRuntime } from './runtime/CodexAppServerRuntime'
import { ClaudeInteractiveRuntime } from './runtime/ClaudeInteractiveRuntime'
import type { NativeControls, SubagentTask } from '@canvyard/shared'
const scope = '12345678-1234-1234-1234-123456789abc'
const fixture = String.raw`
import readline from 'node:readline'; import fs from 'node:fs';
const provider=process.argv[2],root='12345678-1234-1234-1234-123456789abc',active=new Map();let first=true,seq=0;
const emit=x=>console.log(JSON.stringify(x)),n=(method,params)=>emit({method,params});
const done=(id,status='completed')=>{n('turn/completed',{threadId:id,turn:{id:active.get(id),status}});active.delete(id)};
for await(const line of readline.createInterface({input:process.stdin})){
 const m=JSON.parse(line),p=m.params??{};fs.appendFileSync('controls.jsonl',JSON.stringify(m)+'\n');
 const ok=result=>emit({id:m.id,result});
 if(provider==='codex'){
  if(m.method==='initialize')ok({});
  else if(['thread/start','thread/resume'].includes(m.method))ok({thread:{id:p.threadId??root}});
  else if(m.method==='thread/read')ok({thread:{turns:active.has(p.threadId)?[{id:active.get(p.threadId),status:'inProgress'}]:[]}});
  else if(['turn/start','turn/steer'].includes(m.method)){
   const text=p.input[0].text;if(text==='reject'){emit({id:m.id,error:{code:-1,message:'Native follow-up rejected'}});continue;}
   if(m.method==='turn/steer'&&p.expectedTurnId!==active.get(p.threadId)){emit({id:m.id,error:{code:-1,message:'Turn changed'}});continue;}
   active.set(p.threadId,'turn-'+ ++seq);ok({turn:{id:active.get(p.threadId)}});n('turn/started',{threadId:p.threadId,turn:{id:active.get(p.threadId)}});
   if(p.threadId===root&&first){first=false;n('item/started',{threadId:root,item:{id:'root-tool',type:'commandExecution',command:'PRIVATE_ARGUMENT'}});for(const id of ['child-a','child-b']){active.set(id,'turn-'+id);n('item/completed',{threadId:root,turnId:active.get(root),item:{id:'spawn-'+id,type:'collabAgentToolCall',tool:'spawnAgent',senderThreadId:root,receiverThreadIds:[id],prompt:'Task '+id,agentsStates:{[id]:{status:'running',message:null}}}});n('turn/started',{threadId:id,turn:{id:active.get(id)}});n('item/started',{threadId:id,item:{id:'native-tool-'+id,type:'commandExecution',command:'PRIVATE_ARGUMENT'}});}}
   else if(p.threadId!==root){n('item/agentMessage/delta',{threadId:p.threadId,delta:'Child reply: '+text});n('item/completed',{threadId:p.threadId,turnId:active.get(p.threadId),item:{id:'answer-'+seq,type:'agentMessage',text:'Child reply: '+text}});done(p.threadId);}
  }else if(m.method==='turn/interrupt'){ok({});done(p.threadId,'interrupted');}
 }else if(m.type==='control_request'){
  emit({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  if(m.request.subtype==='stop_task'){emit({type:'system',subtype:'task_notification',task_id:m.request.task_id,status:'stopped',summary:'Task stopped'});emit({type:'result',session_id:root,result:'Parent completed initial work',is_error:false});}
 }else if(m.type==='user'){
  if(first){first=false;emit({type:'system',subtype:'init',session_id:root});for(const id of ['child-a','child-b']){emit({type:'assistant',message:{id:'spawn-'+id,content:[{type:'tool_use',id:'tool-'+id,name:'Agent',input:{description:id,prompt:'Task '+id,run_in_background:true}}]}});emit({type:'system',subtype:'task_started',session_id:root,task_type:'local_agent',task_id:id,tool_use_id:'tool-'+id,description:id,run_id:'0001'});emit({type:'assistant',parent_tool_use_id:'tool-'+id,agent_id:id,message:{content:[{type:'tool_use',id:'native-tool-'+id,name:'Bash',input:{command:'PRIVATE_ARGUMENT'}}]}});}}
  else{const r=JSON.parse(m.message.content.split('\n').at(-1));if(r.message!=='reject'){emit({type:'assistant',message:{id:'route-'+ ++seq,content:[{type:'tool_use',id:'send-'+seq,name:'SendMessage',input:{to:r.agentId,message:r.message}}]}});emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-'+seq,content:'Message delivered'}]}});emit({type:'system',subtype:'task_started',session_id:root,task_type:'local_agent',task_id:r.agentId,tool_use_id:'resume-'+seq,description:r.agentId,run_id:'0002'});emit({type:'assistant',parent_tool_use_id:'resume-'+seq,agent_id:r.agentId,message:{id:'answer-'+seq,content:[{type:'text',text:'Child reply: '+r.message}]}});emit({type:'system',subtype:'task_notification',session_id:root,task_id:r.agentId,run_id:'0002',status:'completed',summary:'Child reply: '+r.message});}emit({type:'result',session_id:root,result:r.message==='reject'?'Cannot route':'Message routed',is_error:false});}
 }
}
`
for (const provider of ['codex', 'claude'] as const) describe(`${provider} native child controls`, { timeout: 15_000 }, () => {
  let home: string, created: Awaited<ReturnType<typeof createApp>>, workspaceId: string, parentId: string
  const options = () => ({ runtimeFactory: { create: (ctx: any, sink: any) => {
    const options = { executable: process.execPath, spawn: (_command: string, _args: readonly string[], options: any) => spawn(process.execPath, [path.join(home, 'cli.mjs'), provider], options) }
    return provider === 'codex' ? new CodexAppServerRuntime(ctx, sink, options) : new ClaudeInteractiveRuntime(ctx, sink, options)
  } } })
  const tasks = () => created.ctx.subagents.list(workspaceId).tasks
  const wait = async (predicate: () => boolean) => { const start = Date.now(); while (!predicate()) { if (Date.now() - start > 4000) throw new Error('Native control did not reach expected state'); await new Promise(resolve => setTimeout(resolve, 10)) } }
  const history = (task: SubagentTask) => created.ctx.sessions.history(created.ctx.sessionRepo.findActiveByBox(workspaceId, task.childBoxId)!.id).messages
  const route = (task: SubagentTask) => `/api/workspaces/${workspaceId}/boxes/${encodeURIComponent(task.childBoxId)}/native-controls`
  const act = (task: SubagentTask, action: 'send' | 'stop', text?: string, requestId = randomUUID()) => created.app.inject({ method: 'POST', url: route(task), payload: { action, requestId, ...(text !== undefined ? { text } : {}) } })
  const calls = () => fs.readFileSync(path.join(home, 'controls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-controls-')); fs.writeFileSync(path.join(home, 'cli.mjs'), fixture)
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    workspaceId = created.ctx.workspaces.create('Control test', undefined, home).id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:root', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { provider, title: 'Root', color: 'violet' } }], removed: [] })
    parentId = created.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).session.id
    created.ctx.sessions.send(parentId, 'Delegate native work'); await wait(() => tasks().length === 2 && tasks().every(task => task.status === 'running'))
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  it('maps real provider tool envelopes into separate parent and child activity snapshots', async () => {
    await wait(() => tasks().every(task => task.activity?.phase === 'running_tools'))
    const states = created.ctx.sessions.states(workspaceId)
    assert.equal(states.find(state => state.boxId === 'shape:root')!.activity.phase, 'running_tools')
    for (const task of tasks()) {
      assert.equal(states.find(state => state.boxId === task.childBoxId)!.activity.phase, 'running_tools')
      assert.equal(task.activity!.tool, provider === 'codex' ? 'Shell' : 'Bash')
      const stopped = await act(task, 'stop'); assert.equal(stopped.statusCode, 200, stopped.body)
      await wait(() => created.ctx.subagents.forChild(workspaceId, task.childBoxId)!.status === 'cancelled')
      assert.equal(created.ctx.subagents.forChild(workspaceId, task.childBoxId)!.activity!.phase, 'idle')
    }
    assert.equal(JSON.stringify(states.map(state => state.activity)).includes('PRIVATE_ARGUMENT'), false)
  })
  it('sends and stops individual children with scope validation, idempotency, and persistent history', async () => {
    const [a, b] = tasks()
    const caps = (await created.app.inject({ url: route(a!) })).json<NativeControls>()
    assert.equal(caps.sendMode, provider === 'codex' ? 'direct' : 'via_parent'); assert.equal(caps.canStop, true)
    const id = randomUUID(), response = await act(a!, 'send', 'Add examples', id)
    assert.equal(response.statusCode, 200, response.body)
    if (provider === 'claude') assert.equal(response.json().state, 'queued')
    assert.equal((await act(a!, 'send', 'Add examples', id)).statusCode, 200)
    assert.equal(history(a!).filter(m => m.role === 'user' && m.content === 'Add examples').length, 1)
    const stopped = await act(b!, 'stop'); assert.equal(stopped.statusCode, 200, stopped.body)
    await wait(() => tasks().find(t => t.id === b!.id)!.status === 'cancelled')
    await wait(() => history(a!).some(m => m.content === 'Child reply: Add examples'))
    assert.equal(tasks().length, 2); assert.equal(history(a!).filter(m => m.role === 'user' && m.content === 'Add examples').length, 1)
    assert.equal(history(b!).some(m => m.content.includes('Add examples')), false)
    if (provider === 'codex') {
      assert.equal(created.ctx.sessions.states(workspaceId).find(s => s.boxId === 'shape:root')!.status, 'working')
      assert.equal(calls().filter(c => c.method === 'turn/steer' && c.params.threadId === 'child-a').length, 1)
      assert.equal(calls().filter(c => c.method === 'turn/interrupt' && c.params.threadId === 'child-b').length, 1)
      assert.equal(calls().some(c => c.method === 'turn/interrupt' && c.params.threadId === scope), false)
    } else {
      assert.ok(history(a!).some(m => m.content.includes('confirmed')))
      assert.equal(calls().filter(c => c.request?.subtype === 'stop_task' && c.request.task_id === 'child-b').length, 1)
      assert.equal(calls().some(c => c.request?.subtype === 'interrupt'), false)
    }
    assert.equal((await act(a!, 'send', 'Different text', id)).statusCode, 409)
    const foreign = created.ctx.workspaces.create('Other').id
    assert.equal((await created.app.inject({ method: 'POST', url: route(a!).replace(workspaceId, foreign), payload: { action: 'stop', requestId: randomUUID() } })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'POST', url: route(a!), payload: { action: 'send', text: '', requestId: randomUUID() } })).statusCode, 400)
    const childId = created.ctx.sessionRepo.findActiveByBox(workspaceId, a!.childBoxId)!.id
    await created.app.close(); created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.ok(created.ctx.sessions.history(childId).messages.some(m => m.content === 'Child reply: Add examples'))
    assert.equal((await act(a!, 'send', 'Add examples', id)).statusCode, 200)
    if (provider === 'codex') {
      const resumed = await act(a!, 'send', 'Continue saved task'); assert.equal(resumed.statusCode, 200, resumed.body)
      await wait(() => history(a!).some(m => m.content === 'Child reply: Continue saved task'))
      assert.equal(tasks().length, 2)
    }
  })
  it('reports rejected controls honestly and never stops the parent as a fallback', async () => {
    const a = tasks()[0]!
    if (provider === 'claude') await act(tasks()[1]!, 'stop')
    const response = await act(a, 'send', 'reject')
    if (provider === 'codex') { assert.equal(response.statusCode, 409); assert.ok(history(a).some(m => m.content.includes('rejected'))) }
    else { assert.equal(response.statusCode, 200); await wait(() => history(a).some(m => m.content.includes('without confirming'))) }
    assert.equal(calls().some(c => c.method === 'turn/interrupt' && c.params.threadId === scope), false)
  })
  it('keeps active child work attached to its original CLI settings and project', async () => {
    if (provider === 'claude') await act(tasks()[1]!, 'stop')
    const source = created.ctx.canvas.getRecord(workspaceId, 'shape:root')!
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ ...source, props: { ...(source['props'] as Record<string, unknown>), model: 'new-model' } }], removed: [] })
    assert.throws(() => created.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }), /native child tasks/)
    assert.throws(() => created.ctx.sessions.assertProjectChangeAllowed(workspaceId), /running agents/)
    await created.ctx.sessions.stop(parentId)
    assert.equal(tasks().some(task => task.status === 'running'), false)
    assert.doesNotThrow(() => created.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }))
  })
  if (provider === 'claude') it('clears queued controls on parent Stop and never replays them after recovery', async () => {
    const a = tasks()[0]!, id = randomUUID()
    assert.equal((await act(a, 'send', 'Queued before stop', id)).statusCode, 200)
    await created.ctx.sessions.stop(parentId)
    assert.equal(created.ctx.sessions.nativeControls(workspaceId, a.childBoxId).pending, undefined)
    assert.ok(history(a).some(message => message.content.includes('Pending native control cancelled')))
    assert.equal((await act(a, 'send', 'Queued before stop', id)).statusCode, 409)
    assert.equal(calls().filter(call => call.type === 'user').length, 1)
  })
  if (provider === 'claude') it('reports an interrupted queued request after restart without automatically replaying it', async () => {
    const a = tasks()[0]!, id = randomUUID()
    assert.equal((await act(a, 'send', 'Queued before restart', id)).statusCode, 200)
    await created.app.close(); created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.ok(history(a).some(message => message.content.includes('It was not replayed')))
    assert.equal((await act(a, 'send', 'Queued before restart', id)).statusCode, 409)
    assert.equal(calls().filter(call => call.type === 'user').length, 1)
    assert.equal(created.ctx.sessions.nativeControls(workspaceId, a.childBoxId).pending, undefined)
  })
  if (provider === 'claude') it('cancels a queued follow-up when its child is stopped, preventing an unintended restart', async () => {
    const a = tasks()[0]!
    assert.equal((await act(a, 'send', 'Do not restart me')).statusCode, 200)
    assert.equal((await act(a, 'stop')).statusCode, 200)
    await wait(() => tasks().find(t => t.id === a.id)!.status === 'cancelled')
    assert.ok(history(a).some(m => m.content.includes('cancelled by this task')))
    assert.equal(calls().filter(c => c.type === 'user').length, 1)
  })
})
