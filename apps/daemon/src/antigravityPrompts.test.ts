import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createApp } from './server'
import { loadConfig } from './config'
import { AntigravityAcpRuntime } from './runtime/AntigravityAcpRuntime'
import { antigravityPrompt } from './runtime/promptAdapters'
import type { AgentPrompt, ProjectChatEntry } from '@canvyard/shared'

const ROOT = '12345678-1234-1234-1234-123456789abc'
export const ACP_FIXTURE = String.raw`
import readline from 'node:readline';
import fs from 'node:fs';
const root='${ROOT}';
const emit=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
const update=(sessionId,update)=>emit({method:'session/update',params:{sessionId,update}});
let promptId,turn=0,mode='',text='',rootAnswered=false,childAnswered=true,childStarted=false;
const config=[{id:'model',category:'model',options:[{value:'gemini-4-neon'}]},{id:'thought_level',category:'thought_level'},{id:'mode',category:'mode'}];
const permission=(session,id,command)=>{
 update(session,{sessionUpdate:'tool_call',toolCallId:'command',title:'Run shell command',kind:'execute',rawInput:{command,cwd:process.cwd()},status:'pending'});
 emit({id,method:'session/request_permission',params:{sessionId:session,toolCall:{toolCallId:'command'},options:[{optionId:'all',kind:'allow_always',name:'Always allow'},{optionId:'once',kind:'allow_once',name:'Allow once'},{optionId:'deny',kind:'reject_once',name:'Reject'}]}});
};
const finish=()=>{
 if(!rootAnswered||!childAnswered)return;
 update(root,{sessionUpdate:'tool_call_update',toolCallId:'command',status:'completed'});
 update(root,{sessionUpdate:'agent_message_chunk',messageId:'reply',content:{type:'text',text:'Approved command completed.'}});
 emit({id:promptId,result:{stopReason:'end_turn'}});
};
for await(const line of readline.createInterface({input:process.stdin})){
 const m=JSON.parse(line),p=m.params??{};
 fs.appendFileSync('acp-frames.jsonl',JSON.stringify(m)+'\n');
 if(m.method==='initialize')emit({id:m.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
 else if(['session/new','session/load'].includes(m.method)){
  if(m.method==='session/load')update(root,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OLD_REPLAY_DO_NOT_DUPLICATE'}});
  emit({id:m.id,result:{sessionId:root,configOptions:config}});
 }else if(m.method==='session/set_config_option'){
  if(p.configId==='mode')mode=p.value;
  if(p.value==='unsupported')emit({id:m.id,error:{code:-32602,message:'Unsupported reasoning level'}});
  else emit({id:m.id,result:{configOptions:config}});
 }else if(m.method==='session/set_model')emit({id:m.id,result:{}});
 else if(m.method==='session/prompt'){
  if(mode!=='accept-edits')throw Error('Missing permission mode');
  promptId=m.id;text=p.prompt[0].text;turn++;rootAnswered=false;childAnswered=!text.includes('with-child');
  if(text.includes('backend-failure')){emit({id:m.id,error:{code:-32000,message:'Command permission denied: date +%T'}});continue;}
  if(text.includes('provider-warning')){update(root,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'\n⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.\n'}});emit({id:m.id,result:{stopReason:'end_turn'}});continue;}
  if(text.includes('quoted-warning')){update(root,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'The diagnostic example is: ⚠ FAILED_PRECONDITION (code 400): Unsupported region. This is documentation.'}});emit({id:m.id,result:{stopReason:'end_turn'}});continue;}
  if(text.includes('quota-failure')){emit({id:m.id,error:{code:-32000,message:'You have hit your usage limit.'}});continue;}
  if(text.includes('with-child')){
   childStarted=true;
   update(root,{sessionUpdate:'subagent_update',sessionId:'child',title:'Clock helper',state:{state:'running'}});
   permission('child','child-'+turn,'date -u');
  }
  permission(root,'root-'+turn,'TZ=Europe/Warsaw date +%T');
  if(text.includes('malformed'))emit({id:'bad',method:'session/request_permission',params:{sessionId:root,toolCall:{toolCallId:'missing'},options:[{optionId:'forever',kind:'allow_always'}]}});
  if(text.includes('foreign'))emit({id:'foreign',method:'session/request_permission',params:{sessionId:'other-session',toolCall:{rawInput:{command:'rm example'}},options:[{optionId:'once',kind:'allow_once'}]}});
 }else if(m.method==='session/cancel'){
  emit({id:'late',method:'session/request_permission',params:{sessionId:root,toolCall:{rawInput:{command:'late operation'}},options:[{optionId:'once',kind:'allow_once'}]}});
 }else if(m.id==='root-'+turn){
  rootAnswered=true;
  if(m.result?.outcome?.optionId==='deny'){
   update(root,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Permission rejected. No command executed.'}});
   emit({id:promptId,result:{stopReason:'end_turn'}});
  }else if(m.result?.outcome?.optionId==='once'){
   if(text.includes('background-child')){
    emit({id:promptId,result:{stopReason:'end_turn'}});
   }else finish();
  }
 }else if(m.id==='child-'+turn){
  childAnswered=true;
  update(root,{sessionUpdate:'subagent_update',sessionId:'child',state:{state:'idle',stopReason:'cancelled'}});
  if(!text.includes('background-child'))finish();
 }
}
`
async function wait(check:()=>boolean) { for(let index=0;index<400;index++){if(check())return;await new Promise(resolve=>setTimeout(resolve,10))}assert.fail('Timed out waiting for ACP event') }

describe('Antigravity ACP permission adapter',()=>{
  it('allows only a complete one-time option and handles rejection without adding rules',()=>{
    const event={id:1,method:'session/request_permission',params:{sessionId:'root',toolCall:{rawInput:{command:'date'}},options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'no'}]}}
    const frames:unknown[]=[]
    const record = (frame:Record<string,unknown>) => {frames.push(frame)}
    const prompt=antigravityPrompt(event,'root',record)!
    assert.equal(prompt.provider,'agy');assert.equal(prompt.canApprove,true)
    prompt.respond({action:'approve'});prompt.respond({action:'reject'})
    assert.deepEqual(frames,[{jsonrpc:'2.0',id:1,result:{outcome:{outcome:'selected',optionId:'once'}}},{jsonrpc:'2.0',id:1,result:{outcome:{outcome:'selected',optionId:'no'}}}])
    const broadOnly=antigravityPrompt({...event,params:{...event.params,options:[{kind:'allow_always',optionId:'always'}]}},'root',record)!
    assert.equal(broadOnly.canApprove,false);broadOnly.respond({action:'approve'})
    assert.deepEqual(frames.at(-1),{jsonrpc:'2.0',id:1,result:{outcome:{outcome:'cancelled'}}})
    const absent=antigravityPrompt({...event,params:{...event.params,toolCall:{title:'Run tool'}}},'root',()=>{})!
    assert.equal(absent.canApprove,false)
    const large=antigravityPrompt({...event,params:{...event.params,toolCall:{rawInput:{command:'x'.repeat(65_000)}}}},'root',()=>{})!
    assert.equal(large.canApprove,false)
  })
})

describe('Antigravity in-app ACP approvals',{timeout:15_000},()=>{
  let home:string,workspaceId:string,created:Awaited<ReturnType<typeof createApp>>
  const options=()=>({runtimeFactory:{create:(ctx,sink)=>new AntigravityAcpRuntime(ctx,sink,{executable:process.execPath,spawn:(_command,args,options)=>{
    fs.writeFileSync(path.join(home,'acp-args.json'),JSON.stringify(args))
    const child=spawn(process.execPath,[path.join(home,'cli.mjs')],options),write=child.stdin.write
    child.stdin.write=((chunk:unknown,...args:unknown[])=>{
      fs.appendFileSync(path.join(home,'acp-outgoing.jsonl'),String(chunk))
      return Reflect.apply(write,child.stdin,[chunk,...args])
    }) as typeof child.stdin.write
    return child
  }})} satisfies import('./runtime/AgentRuntime').AgentRuntimeFactory})
  const prompts=()=>created.ctx.sessions.listPrompts(workspaceId,'shape:alice').prompts
  const answer=(prompt:AgentPrompt,action:'approve'|'reject')=>created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/${encodeURIComponent(prompt.boxId)}/prompts/${prompt.id}`,payload:{action}})
  const frames=()=>fs.readFileSync(path.join(home,'acp-outgoing.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const send=async(text:string)=>{
    const result=await created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/project-chat`,payload:{requestId:crypto.randomUUID(),text}})
    assert.equal(result.statusCode,200,result.body);return result.json().entry as ProjectChatEntry
  }
  const entry=(id:string)=>created.ctx.projectChat.history(workspaceId).entries.find(entry=>entry.id===id)!
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-acp-'));fs.writeFileSync(path.join(home,'cli.mjs'),ACP_FIXTURE)
    created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    workspaceId=created.ctx.workspaces.create('ACP',undefined,home).id
    created.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{id:'shape:alice',typeName:'shape',type:'agent-box',parentId:'page:main',x:0,y:0,props:{title:'Alice',provider:'agy',model:'gemini-4-neon',reasoningEffort:'low'}}],removed:[]})
  })
  afterEach(async()=>{await created.app.close();fs.rmSync(home,{recursive:true,force:true})})
  it('holds a project request open for approval, sends only allow-once, and streams its final result',async()=>{
    const deltas:string[]=[];created.ctx.bus.subscribe(event=>{if(event.type==='chat.stream'&&event.deliveryId)deltas.push(event.text)})
    const request=await send('@alice what time is it?')
    await wait(()=>prompts().length===1)
    const prompt=prompts()[0]!
    assert.equal(prompt.provider,'agy');assert.match(prompt.details,/TZ=Europe\/Warsaw date/)
    assert.equal(entry(request.id).deliveries[0]!.delivery.status,'running')
    const userMessage=created.ctx.sessionRepo.listMessages(created.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:alice')!.id).find(message=>message.role==='user')!
    assert.equal(userMessage.peer?.projectChat?.text,'@alice what time is it?')
    assert.match(userMessage.content,/Prior room discussion/)
    // Existing messages get the same presentation metadata on read, without rewriting the native prompt.
    created.ctx.db.prepare("UPDATE messages SET peer_json=json_remove(peer_json,'$.projectChat') WHERE id=?").run(userMessage.id)
    assert.equal(created.ctx.sessionRepo.listMessages(userMessage.sessionId).find(message=>message.id===userMessage.id)!.peer?.projectChat?.text,'@alice what time is it?')
    assert.equal(created.ctx.sessions.states(workspaceId).find(state=>state.boxId==='shape:alice')!.activity.phase,'needs_attention')
    assert.equal(frames().some(frame=>frame.id==='root-1'&&!frame.method),false)
    assert.equal((await answer(prompt,'approve')).statusCode,200)
    assert.equal((await answer(prompt,'approve')).statusCode,200)
    await wait(()=>entry(request.id).deliveries[0]!.delivery.status==='delivered')
    assert.equal(frames().filter(frame=>frame.id==='root-1'&&!frame.method).length,1)
    assert.equal(frames().find(frame=>frame.id==='root-1'&&!frame.method).result.outcome.optionId,'once')
    assert.deepEqual(entry(request.id).deliveries[0]!.replies.map(reply=>reply.content),['Approved command completed.'])
    assert.ok(deltas.some(text=>text.includes('Approved command')))
    const args=JSON.parse(fs.readFileSync(path.join(home,'acp-args.json'),'utf8'))
    assert.deepEqual(args,['acp','--sandbox','--stdio']);assert.doesNotMatch(JSON.stringify(frames()),/dangerously-skip|allow_always.*selected/)
    assert.ok(frames().some(frame=>frame.method==='session/set_config_option'&&frame.params.configId==='model'&&frame.params.value==='gemini-4-neon'))
    assert.ok(frames().some(frame=>frame.method==='session/set_config_option'&&frame.params.configId==='thought_level'&&frame.params.value==='low'))
  })
  it('supports rejection, prevents cross-project responses, and resumes without replaying old messages',async()=>{
    const first=await send('@alice test rejection');await wait(()=>prompts().length===1)
    const prompt=prompts()[0]!,other=created.ctx.workspaces.create('Other')
    const foreign=await created.app.inject({method:'POST',url:`/api/workspaces/${other.id}/boxes/shape:alice/prompts/${prompt.id}`,payload:{action:'approve'}})
    assert.equal(foreign.statusCode,404)
    assert.equal((await answer(prompt,'reject')).statusCode,200)
    await wait(()=>entry(first.id).deliveries[0]!.delivery.status==='delivered')
    const second=await send('@alice second request');await wait(()=>prompts().length===1)
    assert.ok(frames().some(frame=>frame.method==='session/load'&&frame.params.sessionId===ROOT))
    assert.doesNotMatch(JSON.stringify(created.ctx.projectChat.history(workspaceId)),/OLD_REPLAY/)
    await answer(prompts()[0]!,'approve');await wait(()=>entry(second.id).deliveries[0]!.delivery.status==='delivered')
  })
  it('routes child permissions separately and retains child requests after a completed parent turn',async()=>{
    const request=await send('@alice with-child background-child')
    await wait(()=>prompts().length===1&&created.ctx.subagents.list(workspaceId).tasks.length===1)
    const child=created.ctx.subagents.list(workspaceId).tasks[0]!
    await wait(()=>created.ctx.sessions.listPrompts(workspaceId,child.childBoxId).prompts.length===1)
    const childPrompt=created.ctx.sessions.listPrompts(workspaceId,child.childBoxId).prompts[0]!
    assert.match(childPrompt.details,/date -u/)
    assert.match(prompts()[0]!.details,/TZ=Europe/)
    await answer(prompts()[0]!,'approve')
    await wait(()=>entry(request.id).deliveries[0]!.delivery.status==='delivered')
    assert.equal(created.ctx.sessions.listPrompts(workspaceId,child.childBoxId).prompts.length,1)
    await answer(childPrompt,'reject')
    await wait(()=>created.ctx.subagents.list(workspaceId).tasks[0]!.status==='cancelled')
    assert.equal(frames().find(frame=>frame.id==='child-1'&&!frame.method).result.outcome.optionId,'deny')
  })
  it('expires stopped prompts and ignores foreign or malformed approval requests',async()=>{
    const request=await send('@alice foreign malformed')
    await wait(()=>prompts().length===2)
    const good=prompts().find(prompt=>prompt.canApprove)!,bad=prompts().find(prompt=>!prompt.canApprove)!
    assert.equal((await answer(bad,'approve')).statusCode,409)
    await wait(()=>frames().some(frame=>frame.id==='foreign'&&!frame.method))
    assert.equal(frames().find(frame=>frame.id==='foreign'&&!frame.method).result.outcome.outcome,'cancelled')
    const session=created.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:alice')!
    await created.ctx.sessions.stop(session.id)
    assert.equal(prompts().length,0)
    assert.equal((await answer(good,'approve')).statusCode,409)
    assert.equal(entry(request.id).deliveries[0]!.delivery.status,'cancelled')
    assert.equal(frames().some(frame=>frame.id==='root-1'&&frame.result?.outcome?.optionId==='once'),false)
    assert.equal(frames().find(frame=>frame.id==='root-1'&&!frame.method).result.outcome.outcome,'cancelled')
  })
  it('persists the actual provider error in the room and does not treat permissions as quota exhaustion',async()=>{
    const request=await send('@alice backend-failure')
    await wait(()=>entry(request.id).deliveries[0]!.delivery.status==='failed')
    assert.equal(entry(request.id).deliveries[0]!.delivery.error,'Antigravity: Command permission denied: date +%T')
    assert.equal(created.ctx.communications.isPaused(workspaceId,'shape:alice'),true)
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    assert.equal(entry(request.id).deliveries[0]!.delivery.error,'Antigravity: Command permission denied: date +%T')
  })
  it('fails a standalone backend rejection even when ACP reports end_turn',async()=>{
    const events:import('@canvyard/shared').ServerMsg[]=[]
    created.ctx.bus.subscribe(event=>events.push(event))
    const request=await send('@alice provider-warning')
    await wait(()=>entry(request.id).deliveries[0]!.delivery.status==='failed')
    assert.match(entry(request.id).deliveries[0]!.delivery.error!,/FAILED_PRECONDITION.*location/)
    assert.equal(created.ctx.sessions.states(workspaceId)[0]!.status,'needs_attention')
    assert.equal(events.some(event=>event.type==='agent.task.completed'),false)
  })
  it('preserves ordinary prose explaining a provider diagnostic',async()=>{
    const explanation=await send('@alice quoted-warning')
    await wait(()=>entry(explanation.id).deliveries[0]!.delivery.status==='delivered')
    assert.match(entry(explanation.id).deliveries[0]!.replies[0]!.content,/documentation/)
  })
})
