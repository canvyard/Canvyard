import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { projectChatAgents, resolveProjectChatRecipients, type CanvasRecord, type ProjectChatEntry } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'

const box = (id:string,title:string,meta:Record<string,unknown>={}):CanvasRecord => ({id,typeName:'shape',type:'agent-box',parentId:'page:main',props:{title,provider:'codex',requirements:`Rules for ${title}`},meta})
const pause = () => new Promise(resolve => setTimeout(resolve,10))
async function until(check:()=>boolean) { for (let i=0;i<200;i++) { if (check()) return; await pause() } assert.fail('Timed out waiting for project chat') }

describe('project chat mentions', () => {
  it('carries canvas colors by agent identity and defaults older records to violet', () => {
    const records = ['light-green','black','violet','light-blue'].map((color,index) => ({...box(`shape:${index}`,'Agent'),props:{title:'Agent',color}}))
    assert.deepEqual(projectChatAgents(records).map(agent => [agent.boxId,agent.color]), records.map(record => [record.id,record.props.color]))
    assert.equal(projectChatAgents([box('shape:legacy','Legacy')])[0]!.color,'violet')
    records[0]!.props.color = 'red'
    assert.equal(projectChatAgents(records)[0]!.color,'red')
  })
  it('resolves names, multiple mentions and @all; excludes children and deduplicates recipients', () => {
    const agents=projectChatAgents([box('shape:a','Alice'),box('shape:b','Bob'),box('shape:c','Child',{subagentTaskId:'child'}),box('shape:n','Native',{nativeSubagent:'codex'})])
    assert.deepEqual(agents.map(agent=>agent.handle),['alice','bob'])
    assert.deepEqual(resolveProjectChatRecipients('@Alice @bob @alice review this',agents),['shape:a','shape:b'])
    assert.deepEqual(resolveProjectChatRecipients('@all @alice status',agents),['shape:a','shape:b'])
    assert.deepEqual(resolveProjectChatRecipients('Follow up',agents,['shape:b']),['shape:b'])
    assert.deepEqual(resolveProjectChatRecipients('email me@example.com',agents,['shape:a']),['shape:a'])
    assert.throws(()=>resolveProjectChatRecipients('@missing do this',agents),/Unknown agent/)
    assert.throws(()=>resolveProjectChatRecipients('No recipients',agents),/Mention an agent/)
    assert.throws(()=>resolveProjectChatRecipients('Follow up',agents,['shape:missing']),/no longer available/)
  })
  it('disambiguates duplicate names, reserves @all, handles spaces and preserves a picked identity after rename', () => {
    const agents=projectChatAgents([box('shape:a','Alice'),box('shape:b','Alice'),box('shape:c','All'),box('shape:d','Agent Session 1')])
    assert.deepEqual(agents.map(agent=>agent.handle),['alice','alice-2','all-2','agent-session-1'])
    assert.deepEqual(resolveProjectChatRecipients('@alice-2 review',agents),['shape:b'])
    const renamed=projectChatAgents([box('shape:a','Carol'),box('shape:b','Alice')])
    assert.deepEqual(resolveProjectChatRecipients('@alice review',renamed,[],[{handle:'alice',boxId:'shape:a'}]),['shape:a'])
  })
})

describe('durable project chat',{timeout:20_000},()=>{
  let home:string,workspaceId:string,app:Awaited<ReturnType<typeof createApp>>
  const calls:{ctx:RuntimeContext;sink:RuntimeSink;text:string}[]=[]
  const stopped:string[]=[]
  let complete:boolean
  const options=()=>({runtimeFactory:{create:(ctx:RuntimeContext,sink:RuntimeSink)=>({provider:ctx.session.cliProvider,send:(text:string)=>{
    calls.push({ctx,sink,text}); sink.status('working')
    if (complete) queueMicrotask(()=>{sink.delta!('Draft reply');sink.message(`Reply from ${ctx.session.title}`);sink.status('idle')})
  },stop:async()=>{stopped.push(ctx.session.boxId);return {resumeId:null}}})}})
  const history=()=>app.ctx.projectChat.history(workspaceId)
  const send=async(text:string,requestId:string=crypto.randomUUID(),recipients:string[]=[],bindings:{handle:string;boxId:string}[]=[])=>app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/project-chat`,payload:{text,requestId,recipients,bindings}})
  const delivered=async(entry:ProjectChatEntry)=>until(()=>history().entries.find(item=>item.id===entry.id)?.deliveries.every(item=>item.delivery.status==='delivered')??false)
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-project-chat-'));calls.length=0;stopped.length=0;complete=true
    app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    workspaceId=app.ctx.workspaces.create('Room').id
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[box('shape:a','Alice'),box('shape:b','Bob'),box('shape:c','Child',{subagentTaskId:'child'})],removed:[]})
  })
  afterEach(async()=>{await app.app.close();fs.rmSync(home,{recursive:true,force:true})})
  it('cancels all room requests including older pages, stops every recipient and leaves other agents alone',async()=>{
    complete=false
    const running=(await send('@all keep working')).json().entry as ProjectChatEntry
    await until(()=>calls.length===2)
    const requests=[running]
    for(let i=0;i<35;i++)requests.push((await send(`@all queued ${i}`)).json().entry)
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:c',title:'Unrelated',color:'violet'})
    app.ctx.sessions.send(session.id,'Independent private work')
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/project-chat/cancel`})
    assert.equal(response.statusCode,200,response.body)
    assert.deepEqual(stopped.sort(),['shape:a','shape:b'])
    for(const entry of requests)for(const item of entry.deliveries)assert.equal(app.ctx.communications.get(item.delivery.id)!.status,'cancelled')
    assert.equal(app.ctx.sessions.boxBusy(workspaceId,'shape:c'),true)
    assert.equal(history().agents.every(agent=>agent.paused),true)
    const count=calls.length
    for(const call of calls.filter(call=>call.ctx.session.boxId!=='shape:c')){call.sink.message('Late reply');call.sink.status('idle')}
    await pause();assert.equal(calls.length,count)
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/project-chat/cancel`})).statusCode,200)
    assert.equal((await app.app.inject({method:'POST',url:'/api/workspaces/missing/project-chat/cancel'})).statusCode,404)
    await app.app.close();app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(history().entries.every(entry=>entry.deliveries.every(item=>item.delivery.status==='cancelled')),true)
  })

  it('cancels a just-enqueued room before any recipient starts and permits a fresh request after resume',async()=>{
    const entry=app.ctx.projectChat.send(workspaceId,{text:'@all cancel immediately',requestId:'immediate',recipients:[],bindings:[]})
    await app.ctx.communications.cancelProjectConversation(workspaceId)
    await pause();assert.equal(calls.length,0)
    assert.equal(entry.deliveries.every(item=>app.ctx.communications.get(item.delivery.id)!.status==='cancelled'),true)
    app.ctx.communications.pause(workspaceId,'shape:a',false)
    const next=(await send('@alice fresh work')).json().entry as ProjectChatEntry
    await delivered(next)
    assert.equal(calls.length,1)
    assert.equal(calls[0]!.ctx.session.boxId,'shape:a')
  })

  it('stops downstream work after the original room reply is already completed',async()=>{
    const entry=(await send('@alice delegate this task')).json().entry as ProjectChatEntry
    await delivered(entry)
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[
      {id:'shape:child-link',typeName:'shape',type:'arrow',props:{arrowheadEnd:'arrow'}},
      {id:'binding:child-start',typeName:'binding',type:'arrow',fromId:'shape:child-link',toId:'shape:a',props:{terminal:'start'}},
      {id:'binding:child-end',typeName:'binding',type:'arrow',fromId:'shape:child-link',toId:'shape:c',props:{terminal:'end'}},
    ],removed:[]})
    complete=false
    const child=app.ctx.communications.enqueue(workspaceId,'shape:a',{to:'shape:c',kind:'handoff',message:'Continue the room task'},'agent','child-followup',entry.deliveries[0]!.delivery)
    await until(()=>app.ctx.communications.get(child.id)!.status==='running')
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/project-chat/cancel`})
    assert.equal(response.statusCode,200,response.body)
    assert.equal(app.ctx.communications.get(child.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.get(entry.deliveries[0]!.delivery.id)!.status,'delivered')
    assert.equal(app.ctx.sessions.boxBusy(workspaceId,'shape:c'),false)
    assert.equal(stopped.includes('shape:c'),true)
    assert.equal(stopped.includes('shape:b'),false)
  })
  it('saves recipient colors for replies after an agent is recolored, removed, and the daemon restarts',async()=>{
    const alice = {...box('shape:a','Alice'),props:{title:'Alice',provider:'codex',color:'light-green'}}
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[alice],removed:[]})
    const entry=(await send('@alice hello')).json().entry as ProjectChatEntry
    await delivered(entry)
    assert.equal(entry.recipients[0]!.color,'light-green')
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{...alice,props:{...alice.props,color:'blue'}}],removed:[]})
    assert.equal(history().agents.find(agent=>agent.boxId==='shape:a')!.color,'blue')
    assert.equal(history().entries[0]!.recipients[0]!.color,'light-green')
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[],removed:['shape:a']})
    await app.app.close()
    app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(history().agents.some(agent=>agent.boxId==='shape:a'),false)
    assert.equal(history().entries[0]!.recipients[0]!.color,'light-green')
    assert.equal(history().entries[0]!.deliveries[0]!.replies[0]!.content,'Reply from Alice')
  })
  it('fans out once without arrows and persists independently correlated replies with recipient rules',async()=>{
    const events:unknown[]=[];const off=app.ctx.bus.subscribe(event=>{if(event.type==='chat.stream')events.push(event)})
    const response=await send('@all compare options')
    assert.equal(response.statusCode,200,response.body)
    const entry=response.json().entry as ProjectChatEntry
    assert.equal(entry.deliveries.length,2)
    await delivered(entry);off()
    assert.deepEqual(calls.map(call=>call.ctx.session.boxId).sort(),['shape:a','shape:b'])
    assert.equal(calls[0]!.text,calls[1]!.text)
    assert.deepEqual(history().entries[0]!.deliveries.map(item=>item.replies.map(reply=>reply.content)),[['Reply from Alice'],['Reply from Bob']])
    assert.equal(events.length,2)
    assert.ok(events.every(event=>(event as {deliveryId?:string}).deliveryId))
    assert.equal(app.ctx.communications.activity(workspaceId).routes.length,0)
    const capture=app.ctx.contextInspection.inspect(workspaceId,'shape:a').captures[0]!
    assert.match(app.ctx.contextInspection.get(workspaceId,'shape:a',capture.id).context.combinedMarkdown,/Rules for Alice/)
  })
  it('keeps recipient errors atomic, validates project boundaries and deduplicates a lost submission',async()=>{
    assert.equal((await send('@missing hi')).statusCode,409)
    assert.equal(history().entries.length,0)
    assert.equal((await send('hi','no-target')).statusCode,409)
    const requestId='same-request'
    const first=await send('@alice hello',requestId),second=await send('@alice hello',requestId)
    assert.equal(first.statusCode,200,first.body)
    assert.equal(first.json().entry.id,second.json().entry.id)
    assert.equal((await send('@bob changed',requestId)).statusCode,409)
    await delivered(first.json().entry)
    assert.equal(calls.length,1)
    const other=app.ctx.workspaces.create('Other')
    assert.equal((await app.app.inject({method:'GET',url:`/api/workspaces/${other.id}/project-chat`})).json().entries.length,0)
    assert.equal((await app.app.inject({method:'GET',url:`/api/workspaces/${other.id}/project-chat?before=${first.json().entry.id}`})).statusCode,404)
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${other.id}/project-chat`,payload:{text:'hello',requestId:'foreign',recipients:['shape:a']}})).statusCode,409)
    assert.equal((await app.app.inject({method:'GET',url:'/api/workspaces/missing/project-chat'})).statusCode,404)
    assert.equal((await send('@all hi','child-target',[],[{handle:'all',boxId:'shape:c'}])).json().entry.deliveries.length,2)
  })
  it('queues behind private work, streams only the matching room turn and uses frozen public discussion',async()=>{
    complete=false
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Alice',color:'violet'})
    app.ctx.sessions.send(session.id,'PRIVATE_DO_NOT_SHARE')
    calls[0]!.sink.delta!('PRIVATE_STREAM')
    const entry=(await send('@alice room question')).json().entry as ProjectChatEntry
    assert.equal(entry.deliveries[0]!.delivery.status,'queued')
    assert.equal(entry.deliveries[0]!.streamingText,'')
    await pause();assert.equal(calls.length,1)
    calls[0]!.sink.message('PRIVATE_RESULT');calls[0]!.sink.status('idle')
    await until(()=>calls.length===2)
    calls[1]!.sink.delta!('ROOM_PARTIAL')
    assert.equal(history().entries[0]!.deliveries[0]!.streamingText,'ROOM_PARTIAL')
    assert.doesNotMatch(calls[1]!.text,/PRIVATE_DO_NOT_SHARE|PRIVATE_RESULT/)
    calls[1]!.sink.message('PUBLIC_RESULT');calls[1]!.sink.status('idle')
    await delivered(entry)
    const second=(await send('@all follow-up')).json().entry as ProjectChatEntry
    await until(()=>calls.length===4)
    assert.match(calls[2]!.text,/PUBLIC_RESULT/)
    assert.doesNotMatch(calls[2]!.text,/PRIVATE_DO_NOT_SHARE|PRIVATE_RESULT/)
    assert.equal(calls[2]!.text,calls[3]!.text)
    calls[2]!.sink.message('ALICE_LATE_REPLY');calls[2]!.sink.status('idle')
    assert.doesNotMatch(calls[3]!.text,/ALICE_LATE_REPLY/)
    calls[3]!.sink.message('Bob done');calls[3]!.sink.status('idle')
    await delivered(second)
  })
  it('preserves replies after session deletion and daemon restart; marks interrupted work failed without replay',async()=>{
    const first=(await send('@alice persist this')).json().entry as ProjectChatEntry
    await delivered(first)
    const alice=app.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:a')!
    assert.equal(history().entries[0]!.deliveries[0]!.replies[0]!.sessionId,alice.id)
    await app.ctx.sessions.settle(alice.id)
    app.ctx.sessions.delete(alice.id)
    assert.equal(history().entries[0]!.deliveries[0]!.replies[0]!.sessionId,null)
    assert.deepEqual(history().entries[0]!.deliveries[0]!.replies.map(reply=>reply.content),['Reply from Alice'])
    complete=false
    const running=(await send('@bob interrupted')).json().entry as ProjectChatEntry
    await until(()=>history().entries.find(entry=>entry.id===running.id)!.deliveries[0]!.delivery.status==='running')
    await app.app.close()
    calls.length=0
    app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    const restored=history()
    assert.equal(restored.entries.length,2)
    assert.equal(restored.entries[1]!.deliveries[0]!.delivery.status,'failed')
    assert.match(restored.entries[1]!.deliveries[0]!.delivery.error!,/restart/)
    assert.equal(restored.agents.find(agent=>agent.boxId==='shape:b')!.paused,true)
    assert.equal(restored.entries[0]!.deliveries[0]!.replies[0]!.content,'Reply from Alice')
    await pause();assert.equal(calls.length,0)
  })
  it('cancels removed recipients, allows arrow-free retry, and keeps @all membership fixed',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:a',true);app.ctx.communications.pause(workspaceId,'shape:b',true)
    const entry=(await send('@all fixed recipients')).json().entry as ProjectChatEntry
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[box('shape:d','Dana')],removed:['shape:b']})
    app.ctx.communications.canvasChanged(workspaceId)
    assert.equal(history().entries[0]!.deliveries[1]!.delivery.status,'cancelled')
    assert.equal(history().entries[0]!.deliveries.length,2)
    assert.equal(history().entries[0]!.deliveries.some(item=>item.delivery.toBoxId==='shape:d'),false)
    complete=false;app.ctx.communications.pause(workspaceId,'shape:a',false)
    await until(()=>calls.length===1)
    calls[0]!.sink.error!('Something failed');calls[0]!.sink.status('needs_attention')
    await until(()=>history().entries[0]!.deliveries[0]!.delivery.status==='failed')
    complete=true
    app.ctx.communications.retry(workspaceId,'shape:a',entry.deliveries[0]!.delivery.id)
    await until(()=>history().entries[0]!.deliveries[0]!.delivery.status==='delivered')
  })
  it('rejects a full recipient inbox without partially broadcasting to other agents',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:a',true)
    for (let index=0;index<50;index++) assert.equal((await send(`@alice waiting ${index}`)).statusCode,200)
    const response=await send('@all should be rejected')
    assert.equal(response.statusCode,409,response.body)
    assert.match(response.body,/inbox is full/)
    assert.equal(app.ctx.db.prepare<[string],{count:number}>('SELECT COUNT(*) AS count FROM project_chat_messages WHERE workspace_id=?').get(workspaceId)!.count,50)
    assert.equal(app.ctx.db.prepare<[string],{count:number}>("SELECT COUNT(*) AS count FROM agent_deliveries WHERE workspace_id=? AND to_box_id='shape:b'").get(workspaceId)!.count,0)
  })
  it('waits for CLI setup, cancels pending requests on folder changes, and cascades room history on project deletion',async()=>{
    app.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{...box('shape:a','Alice'),props:{title:'Alice',provider:''}}],removed:[]})
    const entry=(await send('@alice wait for setup')).json().entry as ProjectChatEntry
    await pause()
    assert.equal(calls.length,0)
    assert.equal(history().entries[0]!.deliveries[0]!.delivery.status,'queued')
    assert.equal(history().agents.find(agent=>agent.boxId==='shape:a')!.configured,false)
    app.ctx.communications.projectChanged(workspaceId)
    assert.equal(history().entries[0]!.deliveries[0]!.delivery.status,'cancelled')
    assert.match(history().entries[0]!.deliveries[0]!.delivery.error!,/project changed/)
    assert.equal((await app.app.inject({method:'DELETE',url:`/api/workspaces/${workspaceId}`})).statusCode,204)
    assert.equal(app.ctx.db.prepare<[string],{count:number}>('SELECT COUNT(*) AS count FROM project_chat_messages WHERE id=?').get(entry.id)!.count,0)
    assert.equal(app.ctx.communications.get(entry.deliveries[0]!.delivery.id),null)
  })
  it('paginates same-time messages and restores queued work after a restart',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:a',true)
    const ids:string[]=[]
    for (let index=0;index<35;index++) ids.push((await send(`@alice message ${index}`)).json().entry.id)
    app.ctx.db.prepare('UPDATE project_chat_messages SET created_at=1 WHERE workspace_id=?').run(workspaceId)
    const first=history(),second=app.ctx.projectChat.history(workspaceId,first.nextBefore!)
    assert.deepEqual([...second.entries,...first.entries].map(entry=>entry.id),ids)
    assert.equal(second.nextBefore,null)
    const request=first.entries.at(-1)!
    await app.app.close();app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(history().entries.at(-1)!.deliveries[0]!.delivery.status,'queued')
    assert.equal(calls.length,0)
    app.ctx.communications.pause(workspaceId,'shape:a',false)
    await delivered(request)
    assert.equal(calls.length,35)
  })
})
