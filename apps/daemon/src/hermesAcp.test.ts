import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createApp } from './server'
import { loadConfig } from './config'
import type { SpawnJsonCli } from './runtime/JsonLineProcess'
import { HermesAcpRuntime } from './runtime/HermesAcpRuntime'
import { discoverHermesModels } from './runtime/acpModels'
import { findLocalCli, listLocalAgents } from './runtime/localAgents'
import { readCliQuota } from './runtime/quota'
import type { AgentPrompt } from '@canvyard/shared'
import type { AgentRuntimeFactory } from './runtime/AgentRuntime'

const fixture = String.raw`
import readline from 'node:readline'; import fs from 'node:fs';
let root='hermes-'+process.pid, model=process.env.HERMES_PROFILE==='work'?'provider/work-default':'provider/configured-model', promptId, promptText;
const emit=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));
const update=u=>emit({method:'session/update',params:{sessionId:root,update:u}});
const complete=()=>{update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({model,profile:process.env.HERMES_PROFILE,profileHome:process.env.HERMES_HOME,cwd:process.cwd(),prompt:promptText})}});emit({id:promptId,result:{stopReason:'end_turn'}})};
for await(const line of readline.createInterface({input:process.stdin})){
 const m=JSON.parse(line),p=m.params??{}; fs.appendFileSync('hermes-frames.jsonl',JSON.stringify(m)+'\n');
 if(m.method==='initialize')emit({id:m.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
 else if(['session/new','session/load'].includes(m.method)){
  if(p.sessionId){root=p.sessionId;update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OLD_REPLAY'}})}
  emit({id:m.id,result:{sessionId:root,models:{currentModelId:model,availableModels:[{modelId:'provider/project-model',name:'Project model',apiKey:'DO_NOT_EXPOSE'}]},configOptions:[{id:'model',category:'model',options:[{name:'Provider',options:[{value:'provider/agent-model',name:'Agent model'}]}]}]}});
 }else if(m.method==='session/set_model'){model=p.modelId;emit({id:m.id,result:{}})}
 else if(m.method==='session/set_mode'||m.method==='session/set_config_option')emit({id:m.id,error:{code:-32602,message:'Do not override Hermes defaults'}});
 else if(m.method==='session/prompt'){
  promptId=m.id;promptText=p.prompt[0].text;
  if(promptText.includes('failure-case')){emit({id:m.id,error:{code:-32000,message:'Provider is unavailable'}});continue}
  if(promptText.includes('wait-case'))continue;
  if(promptText.includes('permission-case')){
   update({sessionUpdate:'tool_call',toolCallId:'tool',title:'Read fixture',rawInput:{command:'cat fixture.txt'},status:'pending'});
   emit({id:'permission',method:'session/request_permission',params:{sessionId:root,toolCall:{toolCallId:'tool'},options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'deny'}]}});
  }else complete();
 }else if(m.id==='permission'){
  if(m.result?.outcome?.optionId==='once')complete();
  else{update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Operation rejected'}});emit({id:promptId,result:{stopReason:'end_turn'}})}
 }
}
`
async function wait(check: () => boolean) {
  for (let i=0;i<500;i++) { if(check()) return; await new Promise(resolve=>setTimeout(resolve,10)) }
  assert.fail('Timed out waiting for Hermes ACP')
}

describe('optional Hermes ACP agent', {timeout:20_000}, () => {
  let oldHermesHome:string|undefined
  let home:string, projectId:string, created:Awaited<ReturnType<typeof createApp>>
  const launch: SpawnJsonCli = (_command, args, options) => {
    assert.ok(JSON.stringify(args)==='["acp"]' || (args[0]==='--profile' && args[2]==='acp'))
    const child=spawn(process.execPath,[path.join(home,'hermes.mjs')],options), write=child.stdin.write
    child.stdin.write=((chunk:unknown,...args:unknown[])=>{
      fs.appendFileSync(path.join(home,'hermes-outgoing.jsonl'),String(chunk))
      return Reflect.apply(write,child.stdin,[chunk,...args])
    }) as typeof child.stdin.write
    return child
  }
  const options = () => ({runtimeFactory:{create:(ctx,sink)=>new HermesAcpRuntime(ctx,sink,{executable:process.execPath,spawn:launch})} satisfies AgentRuntimeFactory})
  const frames = () => fs.readFileSync(path.join(home,'hermes-outgoing.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const box = (id='shape:hermes', provider='hermes', model='', hermesProfile='') => {
    created.ctx.canvas.applyChanges(projectId,{schema:{},put:[{id,typeName:'shape',type:'agent-box',parentId:'page:main',props:{title:'Assistant',provider,model,hermesProfile}}],removed:[]})
    return created.ctx.sessions.open({workspaceId:projectId,boxId:id,title:'Assistant',color:'violet'}).session
  }
  const run = async (id:string,text='Report the active settings.') => {
    created.ctx.sessions.send(id,text)
    await wait(()=>created.ctx.sessions.states(projectId).find(state=>state.boxId===created.ctx.sessionRepo.get(id)!.boxId)?.status==='idle')
    return created.ctx.sessionRepo.listMessages(id).findLast(message=>message.role==='agent')!.content
  }
  const patch = (hermesModel:string) => created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesModel}})
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvyard-hermes-'))
    oldHermesHome=process.env['HERMES_HOME'];process.env['HERMES_HOME']=home
    fs.writeFileSync(path.join(home,'config.yaml'),'model: synthetic\n')
    fs.writeFileSync(path.join(home,'hermes.mjs'),fixture)
    for (const id of ['work','review']) {fs.mkdirSync(path.join(home,'profiles',id),{recursive:true});fs.writeFileSync(path.join(home,'profiles',id,'config.yaml'),'model: synthetic\n')}
    created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    projectId=created.ctx.workspaces.create('Synthetic ACP project',undefined,home).id
  })
  afterEach(async()=>{await created.app.close();fs.rmSync(home,{recursive:true,force:true});if(oldHermesHome===undefined)delete process.env['HERMES_HOME'];else process.env['HERMES_HOME']=oldHermesHome})

  it('inherits Hermes configuration, streams a reply, and isolates boxes and resumed history',async()=>{
    const deltas:string[]=[];created.ctx.bus.subscribe(event=>{if(event.type==='chat.stream')deltas.push(event.text)})
    const first=box(), second=box('shape:second')
    assert.equal(JSON.parse(await run(first.id)).model,'provider/configured-model')
    assert.ok(deltas.length)
    const native=created.ctx.sessionRepo.getResumeId(first.id)
    await run(second.id)
    assert.notEqual(created.ctx.sessionRepo.getResumeId(second.id),native)
    await created.app.close()
    created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    const reply=await run(first.id)
    assert.doesNotMatch(reply,/OLD_REPLAY/)
    assert.ok(frames().some(frame=>frame.method==='session/load'&&frame.params.sessionId===native))
    assert.equal(frames().some(frame=>frame.method==='session/set_model'),false)
    const data=JSON.parse(reply)
    assert.equal(data.cwd,fs.realpathSync(home))
    assert.match(data.prompt,/already executing inside the requested Canvyard agent/)
  })

  it('persists project models, supports agent overrides, and leaves other providers unchanged',async()=>{
    const project=box(), explicit=box('shape:explicit','hermes','provider/agent-model'), other=box('shape:other','codex','codex-model')
    const events:unknown[]=[];created.ctx.bus.subscribe(event=>{if(event.type==='workspace.updated')events.push(event)})
    assert.equal((await patch('provider/project-model')).statusCode,200)
    assert.equal(events.length,1)
    for (const payload of [{touchOpened:true},{name:'Renamed ACP project'},{background:{pattern:'blank',color:'#ffffff'}}]) {
      const changed=await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload})
      assert.equal(changed.statusCode,200)
      assert.equal(changed.json().workspace.hermesModel,'provider/project-model')
    }
    assert.equal(events.length,3) // touchOpened must not publish a workspace.updated feedback loop.
    assert.equal(JSON.parse(await run(project.id)).model,'provider/project-model')
    assert.equal(JSON.parse(await run(explicit.id)).model,'provider/agent-model')
    assert.equal(created.ctx.sessions.open({workspaceId:projectId,boxId:other.boxId,title:'Other',color:'violet'}).session.model,'codex-model')
    assert.equal(created.ctx.workspaces.require(projectId).hermesModel,'provider/project-model')
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    assert.equal(created.ctx.workspaces.require(projectId).hermesModel,'provider/project-model')
    const previous=created.ctx.sessionRepo.getResumeId(project.id)
    assert.equal((await patch('')).statusCode,200)
    assert.equal(JSON.parse(await run(project.id)).model,'provider/configured-model')
    assert.notEqual(created.ctx.sessionRepo.getResumeId(project.id),previous)
    assert.equal((await patch('bad\nmodel')).statusCode,400)
  })

  it('routes one-time approvals to Hermes and expires pending prompts on Stop',async()=>{
    const session=box()
    const prompts=()=>created.ctx.sessions.listPrompts(projectId,session.boxId).prompts
    const answer=(prompt:AgentPrompt,action:'approve'|'reject')=>created.app.inject({method:'POST',url:`/api/workspaces/${projectId}/boxes/${encodeURIComponent(session.boxId)}/prompts/${prompt.id}`,payload:{action}})
    created.ctx.sessions.send(session.id,'permission-case')
    await wait(()=>prompts().length===1)
    const prompt=prompts()[0]!
    assert.equal(prompt.provider,'hermes');assert.match(prompt.details,/cat fixture/)
    assert.equal((await patch('provider/project-model')).statusCode,409)
    assert.equal((await answer(prompt,'approve')).statusCode,200)
    await wait(()=>created.ctx.sessions.states(projectId)[0]!.status==='idle')
    assert.equal(frames().find(frame=>frame.id==='permission'&&!frame.method).result.outcome.optionId,'once')
    created.ctx.sessions.send(session.id,'permission-case')
    await wait(()=>prompts().length===1)
    const pending=prompts()[0]!
    await created.ctx.sessions.stop(session.id)
    assert.equal(prompts().length,0)
    assert.equal((await answer(pending,'approve')).statusCode,409)
    assert.ok(frames().some(frame=>frame.method==='session/cancel'))
  })

  it('surfaces provider errors and can stop a running request',async()=>{
    const session=box()
    created.ctx.sessions.send(session.id,'failure-case')
    await wait(()=>created.ctx.sessions.states(projectId)[0]!.status==='needs_attention')
    assert.match(created.ctx.sessionRepo.listMessages(session.id).at(-1)!.content,/Provider is unavailable/)
    created.ctx.sessions.send(session.id,'wait-case')
    await wait(()=>frames().filter(frame=>frame.method==='session/prompt').length===2)
    await created.ctx.sessions.stop(session.id)
    assert.equal(created.ctx.sessions.states(projectId)[0]!.status,'idle')
  })

  it('discovers exact ACP model IDs without inference or leaking extra fields',async()=>{
    const models=await discoverHermesModels(process.execPath,home,launch)
    assert.deepEqual(models.map(model=>model.id),['provider/project-model','provider/agent-model'])
    assert.doesNotMatch(JSON.stringify(models),/DO_NOT_EXPOSE|apiKey/)
    assert.equal(frames().some(frame=>frame.method==='session/prompt'),false)
    assert.equal((await readCliQuota('hermes',home)).status,'unavailable')
  })


  it('inherits project profiles, supports agent overrides and never imports the previous profile chat',async()=>{
    const session=box()
    const first=JSON.parse(await run(session.id,'PRIVATE_DEFAULT_CHAT_MARKER'))
    assert.equal(first.profile,'default')
    const native=created.ctx.sessionRepo.getResumeId(session.id)
    const changed=await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'work'}})
    assert.equal(changed.statusCode,200)
    const second=JSON.parse(await run(session.id,'WORK_CHAT_MARKER'))
    assert.equal(second.profile,'work');assert.equal(second.model,'provider/work-default')
    assert.equal(second.profileHome,path.join(home,'profiles','work'))
    assert.doesNotMatch(second.prompt,/PRIVATE_DEFAULT_CHAT_MARKER/)
    assert.notEqual(created.ctx.sessionRepo.getResumeId(session.id),native)
    assert.ok(created.ctx.sessionRepo.listMessages(session.id).some(message=>message.content.includes('PRIVATE_DEFAULT_CHAT_MARKER')))
    const captures=created.ctx.contextInspection.inspect(projectId,session.boxId).captures
    assert.equal(captures[0]!.hermesProfile,'work');assert.equal(captures[1]!.hermesProfile,'default')
    const explicit=box('shape:profile-override','hermes','','review')
    assert.equal(JSON.parse(await run(explicit.id)).profile,'review')
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),options())
    assert.equal(created.ctx.workspaces.require(projectId).hermesProfile,'work')
    const resumed=JSON.parse(await run(session.id))
    assert.equal(resumed.profile,'work');assert.doesNotMatch(resumed.prompt,/PRIVATE_DEFAULT_CHAT_MARKER/)
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'default'}})).statusCode,200)
    const returned=JSON.parse(await run(session.id))
    assert.equal(returned.profile,'default');assert.doesNotMatch(returned.prompt,/WORK_CHAT_MARKER|PRIVATE_DEFAULT_CHAT_MARKER/)
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{touchOpened:true}})).json().workspace.hermesProfile,'default')
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'../work'}})).statusCode,400)
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'missing'}})).statusCode,400)
  })

  it('refuses profile changes during work and deleted profiles before resuming',async()=>{
    const session=box('shape:work-profile','hermes','','work')
    created.ctx.sessions.send(session.id,'wait-case')
    await wait(()=>frames().some(frame=>frame.method==='session/prompt'))
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'review'}})).statusCode,409)
    await created.ctx.sessions.stop(session.id)
    fs.rmSync(path.join(home,'profiles','work'),{recursive:true})
    assert.throws(()=>created.ctx.sessions.send(session.id,'Do not silently use another profile'),/unavailable/)
    assert.equal(frames().filter(frame=>frame.method==='session/prompt').length,1)
  })

  it('lists profiles and scopes model discovery caches to the selected profile',async()=>{
    const previous=process.env['CANVYARD_HERMES_PATH']
    const executable=path.join(home,'hermes-discovery')
    fs.writeFileSync(executable,'#!/usr/bin/env node\n'+String.raw`
import readline from 'node:readline';
for await(const line of readline.createInterface({input:process.stdin})){
 const m=JSON.parse(line);
 if(m.method==='initialize')console.log(JSON.stringify({id:m.id,result:{protocolVersion:1}}));
 else if(m.method==='session/new')console.log(JSON.stringify({id:m.id,result:{sessionId:'probe',models:{availableModels:[{modelId:'scope:'+process.env.HERMES_PROFILE,name:'Scoped model'}]}}}));
 else throw Error('Discovery must not send model prompts');
}
`,{mode:0o755})
    process.env['CANVYARD_HERMES_PATH']=executable
    try{
      const profiles=await created.app.inject({url:'/api/agents/hermes/profiles'})
      assert.deepEqual(profiles.json().profiles.map((p:{id:string})=>p.id),['default','review','work'])
      const route=`/api/workspaces/${projectId}/agents/hermes/models`
      const work=await created.app.inject({url:route+'?profile=work'})
      const review=await created.app.inject({url:route+'?profile=review'})
      assert.equal(work.statusCode,200,work.body);assert.equal(review.statusCode,200,review.body)
      assert.equal(work.json().models[0].id,'scope:work')
      assert.equal(review.json().models[0].id,'scope:review')
      assert.equal((await created.app.inject({url:route+'?profile=work'})).json().models[0].id,'scope:work')
      await created.app.inject({method:'PATCH',url:`/api/workspaces/${projectId}`,payload:{hermesProfile:'review'}})
      assert.equal((await created.app.inject({url:route})).json().models[0].id,'scope:review')
      assert.equal((await created.app.inject({url:route+'?profile=..%2Freview'})).statusCode,400)
    }finally{if(previous===undefined)delete process.env['CANVYARD_HERMES_PATH'];else process.env['CANVYARD_HERMES_PATH']=previous}
  })

  it('keeps standalone startup working when optional Hermes is unavailable',async()=>{
    const original=process.env['CANVYARD_HERMES_PATH']
    try {
      const executable=path.join(home,'hermes');fs.writeFileSync(executable,'fixture',{mode:0o755})
      process.env['CANVYARD_HERMES_PATH']=executable
      assert.equal(findLocalCli('hermes',''),executable)
      assert.equal(listLocalAgents().find(agent=>agent.id==='hermes')!.installed,true)
      fs.unlinkSync(executable)
      assert.equal(findLocalCli('hermes',''),null)
      assert.equal(listLocalAgents().find(agent=>agent.id==='hermes')!.installed,false)
      // A missing configured path does not prevent health or the other provider routes.
      assert.equal((await created.app.inject({url:'/api/health'})).statusCode,200)
      assert.equal((await created.app.inject({url:'/api/agents'})).statusCode,200)
    } finally { if(original===undefined)delete process.env['CANVYARD_HERMES_PATH'];else process.env['CANVYARD_HERMES_PATH']=original }
  })
})
