import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createApp } from './server'
import { loadConfig } from './config'
import { AntigravityAcpRuntime } from './runtime/AntigravityAcpRuntime'
import { WidgetCompletionFallback } from './runtime/WidgetCompletionFallback'
import type { ServerMsg } from '@canvyard/shared'

const fixture = String.raw`
import readline from 'node:readline';
import fs from 'node:fs';
const scenario=process.argv[2];
const emit=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
const update=update=>emit({method:'session/update',params:{sessionId:'root',update}});
let promptId,requestId,attempt=0;
const message=text=>update({sessionUpdate:'agent_message_chunk',messageId:'reply-'+attempt,content:{type:'text',text}});
const done=stopReason=>emit({id:promptId,result:{stopReason}});
for await(const line of readline.createInterface({input:process.stdin})) {
 const frame=JSON.parse(line),p=frame.params??{};
 fs.appendFileSync('frames.jsonl',line+'\n');
 if(frame.method==='initialize')emit({id:frame.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
 if(frame.method==='session/new')emit({id:frame.id,result:{sessionId:'root'}});
 if(frame.method==='session/set_mode')emit({id:frame.id,result:{}});
 if(frame.method==='session/prompt') {
  promptId=frame.id;attempt++;
  if(attempt===1) {
   requestId=JSON.parse(p.prompt[0].text.match(/widget requestId is ("[^"]+")/)[1]);
   fs.writeFileSync('widget.html','<main>Live chart</main>');
   fs.writeFileSync('verify-widget.mjs',"import playwright from 'playwright'; // browser check");
   update({sessionUpdate:'tool_call',toolCallId:'check',title:scenario==='other-denial'?'node fetcher.mjs':'node verify-widget.mjs',kind:'execute',rawInput:{command:scenario==='other-denial'?'node fetcher.mjs':'node verify-widget.mjs'},status:'pending'});
   if(scenario==='unavailable') {
    update({sessionUpdate:'tool_call_update',toolCallId:'check',status:'failed',content:[{type:'content',content:{type:'text',text:"Cannot find package 'playwright'. Browser unavailable."}}]});
    message('Browser unavailable.');done('end_turn');
   } else emit({id:'permission',method:'session/request_permission',params:{sessionId:'root',toolCall:{toolCallId:'check'},options:[{kind:'allow_once',optionId:'once'}]}});
  } else {
   if(scenario==='no-submission') {message('Still cannot finish.');done('end_turn');continue;}
   const proposal={title:'Live chart',icon:'📊',html:fs.readFileSync('widget.html','utf8'),sampleData:{values:[1,2,3]}};
   fs.writeFileSync('widget.json',JSON.stringify(proposal));
   message('Rendering is unverified.\n\x60\x60\x60agentcanvas-widget-file\n'+JSON.stringify({requestId,path:'widget.json'})+'\n\x60\x60\x60');
   done('end_turn');
  }
 }
 if(frame.id==='permission'&&!frame.method) {message('The check was rejected.');done('cancelled');}
}
`

async function wait(check: () => boolean) {
  for (let i=0;i<400;i++) { if(check()) return; await new Promise(resolve=>setTimeout(resolve,10)) }
  assert.fail('Timed out waiting for widget completion')
}

async function run(scenario: string, test: (state: {
  app: Awaited<ReturnType<typeof createApp>>; workspaceId: string; sessionId: string; events: ServerMsg[];
  frames: () => any[]; reject: () => Promise<void>;
}) => Promise<void>) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-agy-widget-'))
  fs.writeFileSync(path.join(home,'fixture.mjs'),fixture)
  const app=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),{runtimeFactory:{create:(ctx,sink)=>new AntigravityAcpRuntime(ctx,sink,{
    executable:process.execPath,timeoutMs:4000,spawn:(_command,_args,options)=>spawn(process.execPath,[path.join(home,'fixture.mjs'),scenario],options),
  })}})
  try {
    const workspace=app.ctx.workspaces.create('Widgets',undefined,home)
    app.ctx.canvas.applyChanges(workspace.id,{schema:{},put:[{id:'shape:agent',typeName:'shape',type:'agent-box',parentId:'page:main',props:{title:'Builder',provider:'agy'}}],removed:[]})
    const session=app.ctx.sessions.open({workspaceId:workspace.id,boxId:'shape:agent',title:'Builder',color:'violet'}).session
    const events: ServerMsg[]=[]
    app.ctx.bus.subscribe(event=>events.push(event))
    app.ctx.sessions.send(session.id,'Build an interactive chart widget')
    await test({app,workspaceId:workspace.id,sessionId:session.id,events,
      frames:()=>fs.readFileSync(path.join(home,'frames.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)),
      reject:async()=>{
        await wait(()=>app.ctx.sessions.listPrompts(workspace.id,'shape:agent').prompts.length===1)
        const prompt=app.ctx.sessions.listPrompts(workspace.id,'shape:agent').prompts[0]!
        const result=await app.app.inject({method:'POST',url:`/api/workspaces/${workspace.id}/boxes/shape:agent/prompts/${prompt.id}`,payload:{action:'reject'}})
        assert.equal(result.statusCode,200,result.body)
      },
    })
  } finally {await app.app.close();fs.rmSync(home,{recursive:true,force:true})}
}

for(const scenario of ['denied','unavailable']) it(`Antigravity submits the original widget turn after browser verification is ${scenario}`,{timeout:8000},async()=>{
  await run(scenario,async({app,workspaceId,sessionId,events,frames,reject})=>{
    if(scenario==='denied') await reject()
    await wait(()=>events.some(event=>event.type==='agent.task.completed'))
    const widgets=app.ctx.widgets.list(workspaceId).widgets
    assert.equal(widgets.length,1)
    assert.equal(widgets[0]!.status,'pending')
    assert.deepEqual(app.ctx.widgets.get(workspaceId,widgets[0]!.id).data,{values:[1,2,3]})
    const calls=frames().filter(frame=>frame.method==='session/prompt')
    assert.equal(calls.length,2)
    assert.equal(new Set(calls.map(call=>call.params.sessionId)).size,1)
    assert.match(calls[1].params.prompt[0].text,/SAME user request/)
    assert.match(calls[1].params.prompt[0].text,/Do not retry/)
    assert.match(calls[1].params.prompt[0].text,/Do not repeat external operations/)
    assert.equal(app.ctx.sessions.history(sessionId).messages.filter(message=>message.role==='user').length,1)
    assert.ok(app.ctx.sessions.history(sessionId).messages.some(message=>message.role==='agent'&&message.content.includes('remains unverified')))
    const previewIndex=events.findIndex(event=>event.type==='widget.updated')
    assert.ok(events.findIndex(event=>event.type==='agent.task.completed')>previewIndex)
    if(scenario==='denied') assert.equal(frames().find(frame=>frame.id==='permission'&&!frame.method).result.outcome.outcome,'cancelled')
    assert.ok(!frames().some(frame=>frame.method==='session/cancel'))
    const steps=app.ctx.sessions.states(workspaceId)[0]!.activity.steps!
    assert.ok(steps.some(step=>step.id==='check'&&step.state===(scenario==='unavailable'?'failed':'interrupted')),'The blocked check remains in the same turn history')
  })
})

it('does not continue ordinary permission denials, retry forever, or recover an explicit Stop',{timeout:15000},async()=>{
  await run('other-denial',async({app,workspaceId,events,frames,reject})=>{
    await reject();await wait(()=>events.some(event=>event.type==='session.status'&&event.status==='needs_attention'))
    assert.equal(frames().filter(frame=>frame.method==='session/prompt').length,1)
    assert.equal(app.ctx.widgets.list(workspaceId).widgets.length,0)
  })
  await run('no-submission',async({app,workspaceId,events,frames,reject})=>{
    await reject();await wait(()=>events.some(event=>event.type==='session.status'&&event.status==='needs_attention'))
    assert.equal(frames().filter(frame=>frame.method==='session/prompt').length,2)
    assert.equal(app.ctx.widgets.list(workspaceId).widgets.length,0)
    assert.ok(!events.some(event=>event.type==='agent.task.completed'))
  })
  await run('denied',async({app,workspaceId,sessionId,frames})=>{
    await wait(()=>app.ctx.sessions.listPrompts(workspaceId,'shape:agent').prompts.length===1)
    await app.ctx.sessions.stop(sessionId)
    assert.equal(frames().filter(frame=>frame.method==='session/prompt').length,1)
    assert.equal(app.ctx.widgets.list(workspaceId).widgets.length,0)
  })
})

it('requires fresh project artifacts and skips already submitted, stale, linked and foreign files',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-widget-guard-'))
  try {
    const tool={title:'node browser-check.mjs'}
    fs.writeFileSync(path.join(directory,'widget.html'),'<main>Old</main>')
    const guard=new WidgetCompletionFallback(directory,'turn','Build a widget')
    guard.denied(tool)
    assert.equal(guard.recover('', 'end_turn'),null)
    fs.writeFileSync(path.join(directory,'widget.html'),'<main>New</main>')
    assert.equal(guard.recover('```agentcanvas-widget-file\n{}\n```','end_turn'),null)
    assert.equal(guard.recover('','refusal'),null)
    assert.ok(guard.recover('','end_turn'))
    assert.equal(guard.recover('','end_turn'),null)
    const linked=new WidgetCompletionFallback(directory,'next','Build a widget')
    fs.symlinkSync(path.join(directory,'widget.html'),path.join(directory,'linked.html'))
    fs.symlinkSync(path.dirname(directory),path.join(directory,'foreign.html'))
    linked.denied(tool)
    assert.equal(linked.recover('','end_turn'),null)
    const requiredFailure=new WidgetCompletionFallback(directory,'required','Build a widget')
    fs.writeFileSync(path.join(directory,'widget.html'),'<main>Invalid data</main>')
    requiredFailure.observe({title:'node browser-check.mjs'},{content:[{type:'text',text:'AssertionError: expected seven complete dates'}],status:'failed'})
    assert.equal(requiredFailure.recover('','end_turn'),null,'A failed data assertion is not an unavailable browser')
    const noRequest=new WidgetCompletionFallback(directory,'','Build a widget')
    noRequest.denied(tool)
    fs.writeFileSync(path.join(directory,'widget.html'),'<main>Latest</main>')
    assert.equal(noRequest.recover('','end_turn'),null)
    for (const kind of ['edit','read','fetch']) {
      const required=new WidgetCompletionFallback(directory,'required-'+kind,'Build a widget')
      required.denied({kind,title:'Browser source',rawInput:{text:'playwright chromium'}})
      fs.writeFileSync(path.join(directory,'widget.html'),'<main>Required '+kind+'</main>')
      assert.equal(required.recover('','end_turn'),null,'A denied '+kind+' is not optional browser verification')
    }
    const browserDirectory=path.join(directory,'browser-project')
    fs.mkdirSync(browserDirectory)
    const ordinary=new WidgetCompletionFallback(browserDirectory,'ordinary','Build a widget')
    ordinary.denied({kind:'execute',title:'node '+path.join(browserDirectory,'fetcher.mjs')})
    fs.writeFileSync(path.join(browserDirectory,'widget.html'),'<main>New</main>')
    assert.equal(ordinary.recover('','end_turn'),null,'The project name does not make an ordinary denied command a browser check')
  } finally {fs.rmSync(directory,{recursive:true,force:true})}
})
