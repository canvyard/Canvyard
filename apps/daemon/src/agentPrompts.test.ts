import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { AgentPrompt, PromptResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { CodexAppServerRuntime } from './runtime/CodexAppServerRuntime'
import { ClaudeInteractiveRuntime } from './runtime/ClaudeInteractiveRuntime'
import type { AgentRuntimeFactory, RuntimeSink } from './runtime/AgentRuntime'

const scope = '12345678-1234-1234-1234-123456789abc'
const fixture = String.raw`
import readline from 'node:readline'; import fs from 'node:fs';
const provider=process.argv[2],root='12345678-1234-1234-1234-123456789abc';let first=true;
const emit=x=>console.log(JSON.stringify(x)),n=(method,params)=>emit({method,params});
const prompt=(id,thread,question=false)=>{
 if(provider==='codex')emit({id,method:question?'item/tool/requestUserInput':'item/commandExecution/requestApproval',params:{threadId:thread,turnId:'turn-'+thread,itemId:'item-'+id,...(question?{questions:[{id:'choice',header:'Task',question:'Which workstream?',isOther:true,isSecret:false,options:[{label:'Research',description:'Findings'},{label:'Design',description:'Mockups'}]},{id:'secret',header:'Private',question:'Enter a private reply',isOther:true,isSecret:true,options:null}]}:{command:'fetch task --today',cwd:process.cwd(),reason:'Retrieve today’s task',availableDecisions:['accept','decline']})}});
 else emit({type:'control_request',request_id:String(id),request:{subtype:'can_use_tool',tool_name:question?'AskUserQuestion':'Bash',tool_use_id:'item-'+id,...(thread!==root?{agent_id:thread}:{}),input:question?{questions:[{header:'Task',question:'Which workstream?',multiSelect:true,options:[{label:'Research',description:'Findings'},{label:'Design',description:'Mockups'}]},{header:'Private',question:'Enter a private reply',isSecret:true}]}:{command:'fetch task --today'}}});
};
for await(const line of readline.createInterface({input:process.stdin})){
 const m=JSON.parse(line),p=m.params??{};fs.appendFileSync('prompt-controls.jsonl',JSON.stringify(m)+'\n');
 if(provider==='codex'){
  if(m.method==='initialize')emit({id:m.id,result:{}});
  else if(['thread/start','thread/resume'].includes(m.method))emit({id:m.id,result:{thread:{id:p.threadId??root}}});
  else if(m.method==='thread/read')emit({id:m.id,result:{thread:{turns:[{id:'turn-'+p.threadId,status:'inProgress'}]}}});
  else if(m.method==='turn/interrupt'){emit({id:m.id,result:{}});n('turn/completed',{threadId:p.threadId,turn:{id:'turn-'+p.threadId,status:'interrupted'}});prompt(104,p.threadId);}
  else if(m.method==='turn/start'){
   emit({id:m.id,result:{turn:{id:'turn-'+root}}});n('turn/started',{threadId:root,turn:{id:'turn-'+root}});
   n('item/completed',{threadId:root,item:{id:'spawn',type:'collabAgentToolCall',tool:'spawnAgent',senderThreadId:root,receiverThreadIds:['child'],prompt:'Research task',agentsStates:{child:{status:'running'}}}});
   n('turn/started',{threadId:'child',turn:{id:'turn-child'}});prompt(101,root);prompt('102','child');
   if(p.input[0].text.includes('Cancel request'))setTimeout(()=>n('serverRequest/resolved',{threadId:root,requestId:101}),100);
  }else if(!m.method&&m.id===101&&m.result?.decision==='accept')prompt(103,root,true);
 }else if(m.type==='control_request'){
  emit({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  if(m.request.subtype==='stop_task'){emit({type:'system',subtype:'task_updated',task_id:m.request.task_id,patch:{status:'killed'}});prompt(104,m.request.task_id);}
 }else if(m.type==='user'&&first){
  first=false;emit({type:'system',subtype:'init',session_id:root});
  emit({type:'assistant',message:{id:'spawn',content:[{type:'tool_use',id:'delegate',name:'Agent',input:{description:'Researcher',prompt:'Research task',run_in_background:true}}]}});
  emit({type:'system',subtype:'task_started',task_type:'local_agent',task_id:'child',tool_use_id:'delegate'});
  prompt(101,root);prompt(102,'child');
  // Progress must not overwrite the child's pending attention state.
  emit({type:'tool_progress',task_id:'child',tool_use_id:'reading',tool_name:'Read'});
  if(m.message.content.includes('Cancel request'))setTimeout(()=>emit({type:'control_cancel_request',request_id:'101'}),100);
 }else if(m.type==='control_response'&&m.response.request_id==='101'&&m.response.response?.behavior==='allow')prompt(103,root,true);
}
`
async function wait(predicate: () => boolean) { const start = Date.now(); while (!predicate()) { if (Date.now() - start > 4000) throw new Error('Agent request did not reach expected state'); await new Promise(resolve => setTimeout(resolve, 10)) } }
for (const provider of ['codex', 'claude'] as const) describe(`${provider} in-app prompts`, { timeout: 15_000 }, () => {
  let home: string, created: Awaited<ReturnType<typeof createApp>>, workspaceId: string, parentId: string
  const options = () => ({ runtimeFactory: { create: (ctx, sink) => {
    const options = { executable: process.execPath, spawn: (_command, args, options) => {
      fs.writeFileSync(path.join(home, 'args.json'), JSON.stringify(args))
      return spawn(process.execPath, [path.join(home, 'cli.mjs'), provider], options)
    } } satisfies ConstructorParameters<typeof CodexAppServerRuntime>[2]
    return provider === 'codex' ? new CodexAppServerRuntime(ctx, sink, options) : new ClaudeInteractiveRuntime(ctx, sink, options)
  } } satisfies AgentRuntimeFactory })
  const prompts = (boxId = 'shape:root') => created.ctx.sessions.listPrompts(workspaceId, boxId).prompts
  const route = (box = 'shape:root') => `/api/workspaces/${workspaceId}/boxes/${encodeURIComponent(box)}/prompts`
  const answer = (prompt: AgentPrompt, payload: PromptResponse) => created.app.inject({ method: 'POST', url: `${route(prompt.boxId)}/${prompt.id}`, payload })
  const calls = () => fs.readFileSync(path.join(home, 'prompt-controls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-prompts-')); fs.writeFileSync(path.join(home, 'cli.mjs'), fixture)
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    workspaceId = created.ctx.workspaces.create('Prompt test', undefined, home).id
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [{ id: 'shape:root', typeName: 'shape', type: 'agent-box', parentId: 'page:main', x: 0, y: 0, props: { provider, title: 'Root', color: 'violet' } }], removed: [] })
    parentId = created.ctx.sessions.open({ workspaceId, boxId: 'shape:root', title: 'Root', color: 'violet' }).session.id
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const start = async (text = 'Prepare a task') => { created.ctx.sessions.send(parentId, text); await wait(() => prompts().length === 1 && created.ctx.subagents.list(workspaceId).tasks.length === 1); const child = created.ctx.subagents.list(workspaceId).tasks[0]!; await wait(() => prompts(child.childBoxId).length === 1); return child }
  it('holds native requests until a scoped response, routes child rejection, and sends question replies exactly once', async () => {
    const child = await start(), permission = prompts()[0]!, childPrompt = prompts(child.childBoxId)[0]!
    assert.equal(calls().some(call => provider === 'codex' ? call.id === 101 && !call.method : call.type === 'control_response'), false)
    const list = await created.app.inject({ url: route() }); assert.equal(list.statusCode, 200); assert.equal(list.json().prompts[0].id, permission.id)
    assert.equal(created.ctx.sessions.states(workspaceId).find(state => state.boxId === child.childBoxId)!.activity.phase, 'needs_attention')
    const foreign = created.ctx.workspaces.create('Other').id
    assert.equal((await created.app.inject({ method: 'POST', url: `${route().replace(workspaceId, foreign)}/${permission.id}`, payload: { action: 'approve' } })).statusCode, 404)
    assert.equal((await created.app.inject({ method: 'POST', url: `${route(child.childBoxId)}/${permission.id}`, payload: { action: 'approve' } })).statusCode, 404)
    assert.equal((await answer(permission, { action: 'reply', answers: {} })).statusCode, 409)
    const responses = await Promise.all([answer(permission, { action: 'approve' }), answer(permission, { action: 'approve' })])
    assert.deepEqual(responses.map(res => res.statusCode), [200, 200]); assert.equal((await answer(permission, { action: 'reject' })).statusCode, 409)
    assert.equal((await answer(childPrompt, { action: 'reject' })).statusCode, 200)
    await wait(() => prompts().some(p => p.kind === 'question'))
    const question = prompts()[0]!
    assert.equal((await answer(question, { action: 'approve' })).statusCode, 409)
    assert.equal((await answer(question, { action: 'reply', answers: {} })).statusCode, 409)
    const reply = { action: 'reply', answers: Object.fromEntries(question.questions.map((q, index) => [q.id, index ? ['  PRIVATE REPLY  '] : provider === 'claude' ? ['Science', 'Art'] : ['Science']])) } as const
    assert.equal((await answer(question, reply)).statusCode, 200)
    assert.equal((await answer(question, reply)).statusCode, 200)
    await wait(() => calls().some(call => provider === 'codex' ? call.id === 103 : call.type === 'control_response' && call.response.request_id === '103'))
    const received = calls().filter(call => provider === 'codex' ? call.id === 103 : call.type === 'control_response' && call.response.request_id === '103')
    assert.equal(received.length, 1)
    if (provider === 'codex') assert.deepEqual(received[0].result.answers, { choice: { answers: ['Science'] }, secret: { answers: ['  PRIVATE REPLY  '] } })
    else {
      assert.deepEqual(received[0].response.response.updatedInput.answers, { 'Which workstream?': 'Science, Art', 'Enter a private reply': '  PRIVATE REPLY  ' })
      assert.equal(received[0].response.response.updatedPermissions, undefined)
      const args = JSON.parse(fs.readFileSync(path.join(home, 'args.json'), 'utf8')); assert.ok(args.includes('--permission-prompt-tool')); assert.ok(args.includes('stdio')); assert.equal(args[args.indexOf('--permission-prompts') + 1], 'host')
    }
    assert.equal(prompts().length + prompts(child.childBoxId).length, 0)
    const history = created.ctx.sessions.history(parentId).messages
    assert.ok(history.some(m => m.content === 'Replied to the agent’s question.'))
    const receipts = history.flatMap(m => m.promptReceipt ? [m.promptReceipt] : [])
    assert.equal(receipts.filter(receipt => receipt.id === permission.id).length, 1, 'retries must not create duplicate receipts')
    const approved = receipts.find(receipt => receipt.id === permission.id)!
    assert.equal(approved.status, 'approved')
    assert.equal(approved.details, permission.details)
    assert.match(approved.details, /fetch task --today/)
    assert.equal(approved.approveLabel, permission.approveLabel)
    const rejected = created.ctx.sessions.history(childPrompt.sessionId).messages.find(m => m.promptReceipt?.id === childPrompt.id)!.promptReceipt!
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.details, childPrompt.details)
    assert.equal(JSON.stringify(history).includes('PRIVATE REPLY'), false)
    const old = permission.id
    await created.app.close(); created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), options())
    assert.deepEqual(created.ctx.sessions.history(parentId).messages.find(m => m.promptReceipt?.id === permission.id)?.promptReceipt, approved, 'reviewed operation and decision survive daemon restart')
    assert.equal((await created.app.inject({ method: 'POST', url: `${route()}/${old}`, payload: { action: 'approve' } })).statusCode, 404)
    assert.equal(prompts().length, 0)
  })
  it('expires cancelled and stopped requests, and stopping a child leaves the parent prompt waiting', async () => {
    const child = await start('Cancel request'), rootPrompt = prompts()[0]!, childPrompt = prompts(child.childBoxId)[0]!
    await wait(() => prompts().length === 0)
    assert.equal((await answer(rootPrompt, { action: 'approve' })).statusCode, 409)
    assert.equal(prompts(child.childBoxId).length, 1)
    const stop = await created.app.inject({ method: 'POST', url: `/api/workspaces/${workspaceId}/boxes/${encodeURIComponent(child.childBoxId)}/native-controls`, payload: { action: 'stop', requestId: crypto.randomUUID() } })
    assert.equal(stop.statusCode, 200, stop.body)
    await wait(() => calls().some(call => provider === 'codex' ? call.id === 104 && !call.method : call.type === 'control_response' && call.response.request_id === '104'))
    assert.equal(prompts(child.childBoxId).length, 0)
    assert.equal((await answer(childPrompt, { action: 'approve' })).statusCode, 409)
    assert.equal(calls().some(call => provider === 'codex' ? call.id === 101 && !call.method : call.type === 'control_response' && call.response.request_id === '101'), false)
    await created.ctx.sessions.stop(parentId)
  })
  it('clears all prompts on parent Stop and denies a removed child box without approving it', async () => {
    const child = await start(), rootPrompt = prompts()[0]!, childPrompt = prompts(child.childBoxId)[0]!
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [], removed: [child.childBoxId] }); created.ctx.sessions.canvasChanged(workspaceId)
    await wait(() => calls().some(call => provider === 'codex' ? call.id === '102' : call.type === 'control_response' && call.response.request_id === '102'))
    assert.equal((await answer(childPrompt, { action: 'approve' })).statusCode, 409)
    assert.equal(prompts().length, 1)
    await created.ctx.sessions.stop(parentId)
    assert.equal(prompts().length, 0)
    assert.equal((await answer(rootPrompt, { action: 'approve' })).statusCode, 409)
  })
})

describe('agent prompt expiry', () => {
  it('rejects timed-out requests once and keeps them unavailable after session recovery', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-prompt-expiry-'))
    let sink: RuntimeSink | undefined
    const responses: PromptResponse[] = []
    const created = await createApp(loadConfig({ CANVYARD_HOME: home }), { runtimeFactory: { create: (_ctx, output) => { sink = output; return { provider: 'codex', send: () => output.status('working'), stop: async () => ({ resumeId: null }) } } } })
    try {
      const workspace = created.ctx.workspaces.create('Expiry')
      created.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ id: 'shape:a', typeName: 'shape', type: 'agent-box', props: { provider: 'codex' } }], removed: [] })
      const session = created.ctx.sessions.open({ workspaceId: workspace.id, boxId: 'shape:a', title: 'Agent', color: 'violet' }).session
      created.ctx.sessions.send(session.id, 'Start')
      sink!.prompt!({ key: 'timeout', provider: 'codex', kind: 'permission', group: 'root', title: 'Allow?', details: 'Exact command', questions: [], canApprove: true, approveLabel: 'Approve once', ttlMs: 20, respond: response => { responses.push(response) } })
      const prompt = created.ctx.sessions.listPrompts(workspace.id, 'shape:a').prompts[0]!
      await wait(() => responses.length === 1)
      assert.deepEqual(responses, [{ action: 'reject' }])
      await assert.rejects(created.ctx.sessions.respondPrompt(workspace.id, 'shape:a', prompt.id, { action: 'approve' }), /timed out/)
      assert.equal(created.ctx.sessions.listPrompts(workspace.id, 'shape:a').prompts.length, 0)
    } finally { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) }
  })
})
