import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { compareAgentContext, CreateProjectTaskSchema, UpdateProjectTaskSchema, type EffectiveContext, type TaskAction } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { cliPrompt } from './runtime/cliProtocol'
import { parseTaskActions } from './runtime/taskActions'
import { visibleAgentStream } from './runtime/agentActions'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'

const block = (requestId:string,action:unknown) => '```agentcanvas-task\n'+JSON.stringify({requestId,...action as object})+'\n```'
const box = (id:string,title=id) => ({id,typeName:'shape',type:'agent-box',parentId:'page:main',x:0,y:0,props:{title,provider:'codex',requirements:'Keep individual acceptance criteria.',model:'',reasoningEffort:'',fallbackProvider:'',fallbackModel:'',fallbackReasoningEffort:''}})
const wait = async (test:()=>boolean) => {const started=Date.now();while(!test()){if(Date.now()-started>3000)throw new Error('Timed out waiting for collaboration work');await new Promise(resolve=>setTimeout(resolve,10))}}

describe('shared task action protocol',()=>{
  it('accepts explicit complete actions, keeps patch fields absent, and hides private protocol from streams',()=>{
    const text=block('turn',{action:'update',taskId:'task',expectedRevision:2,status:'done'})
    const parsed=parseTaskActions(`Done.\n${text}`,'turn')
    assert.deepEqual(parsed,{text:'Done.',actions:[{action:'update',taskId:'task',expectedRevision:2,status:'done'}],errors:[]})
    assert.deepEqual(UpdateProjectTaskSchema.parse({expectedRevision:1,status:'done'}),{expectedRevision:1,status:'done'})
    assert.equal(parseTaskActions(text.replaceAll('\n','\r\n'),'turn').actions.length,1)
    assert.equal(visibleAgentStream(`Done.\n${text.slice(0,-3)}`),'Done.')
    for(const invalid of [text,text.slice(0,-3),block('turn',{action:'update',taskId:'task',status:'done'}),Array(6).fill(text).join('\n')])assert.equal(parseTaskActions(invalid,invalid===text?'old-turn':'turn').actions.length,0)
    const create=block('turn',{action:'create',key:'same',title:'Task'})
    assert.equal(parseTaskActions(`${create}\n${create}`,'turn').actions.length,0)
  })
})

describe('roles and shared project tasks',{timeout:15_000},()=>{
  let home:string,workspaceId:string,otherId:string
  let created:Awaited<ReturnType<typeof createApp>>
  let handler:(context:RuntimeContext,sink:RuntimeSink,text:string,contextMarkdown:EffectiveContext)=>void
  const calls:{boxId:string;prompt:string;effective:EffectiveContext}[]=[]
  const options=()=>({
    quotas:{list:async(provider:any)=>({provider,status:'unavailable' as const,groups:[],checkedAt:Date.now()})},
    runtimeFactory:{create:(context:RuntimeContext,sink:RuntimeSink)=>({provider:'codex',send:(text:string,effective:EffectiveContext)=>{const prompt=cliPrompt(context,effective,text,false);context.capturePrompt?.(prompt,false);calls.push({boxId:context.session.boxId,prompt,effective});handler(context,sink,text,effective)},stop:async()=>({resumeId:null})})},
  })
  const createTask=(title:string,fields:Record<string,unknown>={})=>created.ctx.tasks.create(workspaceId,CreateProjectTaskSchema.parse({requestId:randomUUID(),title,...fields}),randomUUID())
  const patch=(id:string,input:unknown)=>created.app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}/tasks/${id}`,payload:input as object})
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-collaboration-'))
    calls.length=0;handler=(_context,sink)=>{sink.message('Finished.');sink.status('idle')}
    created=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    workspaceId=created.ctx.workspaces.list()[0]!.id
    otherId=created.ctx.workspaces.create('Another project').id
    created.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{id:'page:main',typeName:'page'},box('shape:a','Builder'),box('shape:b','Reviewer')],removed:[]})
    created.ctx.canvas.applyChanges(otherId,{schema:{},put:[box('shape:foreign')],removed:[]})
  })
  afterEach(async()=>{await created.app.close();fs.rmSync(home,{recursive:true,force:true})})

  it('seeds reusable roles once, applies live instructions in order, and preserves historical captures',async()=>{
    const {ctx}=created
    assert.equal(ctx.roles.list().length,4)
    const role=ctx.roles.create({name:'Quality analyst',description:'Checks requirements.',instructions:'ROLE_RULE'})
    ctx.roles.assign(workspaceId,'shape:a',role.id)
    ctx.workspaces.writeContext(workspaceId,'PROJECT_RULE')
    const current=ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:a',ctx.canvas)
    assert.ok(current.combinedMarkdown.indexOf('PROJECT_RULE')<current.combinedMarkdown.indexOf('ROLE_RULE'))
    assert.ok(current.combinedMarkdown.indexOf('ROLE_RULE')<current.combinedMarkdown.indexOf('Keep individual'))
    assert.equal(current.rolePreset?.id,role.id)
    const session=ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Builder',color:'violet'}).session
    ctx.sessions.send(session.id,'Review the work')
    const capture=ctx.contextInspection.inspect(workspaceId,'shape:a').captures[0]!
    assert.match(ctx.contextInspection.get(workspaceId,'shape:a',capture.id).prompt!,/ROLE_RULE/)
    ctx.roles.update(role.id,{name:'Quality analyst',description:'Checks requirements.',instructions:'NEW_ROLE_RULE'},role.revision)
    const next=ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:a',ctx.canvas)
    assert.match(next.combinedMarkdown,/NEW_ROLE_RULE/)
    assert.equal(compareAgentContext(current,next).sources.find(source=>source.scope==='role')?.kind,'changed')
    assert.equal(ctx.contextInspection.get(workspaceId,'shape:a',capture.id).context.rolePreset?.instructions,'ROLE_RULE')
    assert.throws(()=>ctx.roles.update(role.id,{name:'Stale',description:'',instructions:'old'},role.revision),/changed elsewhere/)
    ctx.roles.delete(role.id,2)
    assert.equal(ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:a',ctx.canvas).rolePreset,undefined)
    assert.equal(ctx.contextInspection.get(workspaceId,'shape:a',capture.id).context.rolePreset?.name,'Quality analyst')
    ctx.roles.delete('role-planner',1)
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(created.ctx.roles.list().length,3,'Deleted seed roles are not recreated at startup')
    assert.equal(created.ctx.sessionRepo.listMessages(session.id).length>0,true)
  })
  it('isolates project role CRUD and assignment while preserving global roles',async()=>{
    const {app,ctx}=created
    const input={name:'Local reviewer',description:'Project conventions.',instructions:'LOCAL_RULE'}
    const result=await app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/roles`,payload:input})
    assert.equal(result.statusCode,201,result.body)
    const local=result.json().role
    assert.equal(local.workspaceId,workspaceId)
    const globals=(await app.inject('/api/roles')).json().roles
    assert.equal(globals.length,4)
    assert.ok(globals.every((role:{workspaceId:string|null})=>role.workspaceId===null))
    assert.deepEqual((await app.inject(`/api/workspaces/${workspaceId}/roles`)).json().roles.map((role:{id:string})=>role.id),[local.id])
    assert.deepEqual((await app.inject(`/api/workspaces/${otherId}/roles`)).json().roles,[])
    const available=(await app.inject(`/api/workspaces/${workspaceId}/collaboration`)).json().roles
    assert.equal(available.length,5)
    assert.equal((await app.inject(`/api/workspaces/${otherId}/collaboration`)).json().roles.length,4)
    // Neither the global route nor another project's route can modify this role.
    for(const prefix of ['/api',`/api/workspaces/${otherId}`]) {
      assert.equal((await app.inject({method:'PATCH',url:`${prefix}/roles/${local.id}`,payload:{...input,expectedRevision:1}})).statusCode,404)
      assert.equal((await app.inject({method:'DELETE',url:`${prefix}/roles/${local.id}`,payload:{expectedRevision:1}})).statusCode,404)
    }
    assert.equal((await app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}/roles/role-builder`,payload:{...input,expectedRevision:1}})).statusCode,404)
    ctx.roles.assign(otherId,'shape:foreign','role-builder')
    const foreign=await app.inject({method:'PUT',url:`/api/workspaces/${otherId}/boxes/shape:foreign/role`,payload:{roleId:local.id}})
    assert.equal(foreign.statusCode,404)
    assert.equal(ctx.roles.forBox(otherId,'shape:foreign')?.id,'role-builder')
    const before=ctx.canvas.getSnapshot(otherId).records.length
    assert.equal((await app.inject({method:'POST',url:`/api/bridge/projects/${otherId}/agents`,payload:{requestId:randomUUID(),title:'Scoped agent',provider:'codex',roleId:local.id}})).statusCode,404)
    assert.equal(ctx.canvas.getSnapshot(otherId).records.length,before)
    assert.equal((await app.inject({method:'PUT',url:`/api/workspaces/${workspaceId}/boxes/shape:a/role`,payload:{roleId:local.id}})).statusCode,200)
    ctx.roles.inherit(workspaceId,'shape:a','shape:b')
    assert.equal(ctx.roles.forBox(workspaceId,'shape:b')?.id,local.id)
    assert.match(ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:a',ctx.canvas).combinedMarkdown,/LOCAL_RULE/)
    const updated=await app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}/roles/${local.id}`,payload:{...input,instructions:'UPDATED_LOCAL_RULE',expectedRevision:1}})
    assert.equal(updated.statusCode,200)
    assert.equal(updated.json().role.workspaceId,workspaceId)
    assert.equal((await app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}/roles/${local.id}`,payload:{...input,expectedRevision:1}})).statusCode,409)
    assert.equal((await app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}/roles/${local.id}`,payload:{...input,workspaceId:otherId,expectedRevision:2}})).statusCode,400)
    assert.match(ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:a',ctx.canvas).combinedMarkdown,/UPDATED_LOCAL_RULE/)
    assert.equal((await app.inject({method:'DELETE',url:`/api/workspaces/${workspaceId}/roles/${local.id}`,payload:{expectedRevision:2}})).statusCode,204)
    assert.equal(ctx.roles.forBox(workspaceId,'shape:a'),undefined)
    assert.equal(ctx.roles.forBox(workspaceId,'shape:b'),undefined)
    assert.equal(ctx.roles.forBox(otherId,'shape:foreign')?.id,'role-builder')
    assert.equal(ctx.roles.list().length,4)
  })
  it('persists project scopes across restart and deletes only the deleted project’s roles',async()=>{
    const local=created.ctx.roles.create({name:'Local',description:'',instructions:'Local instructions'},workspaceId)
    const other=created.ctx.roles.create({name:'Other',description:'',instructions:'Other instructions'},otherId)
    created.ctx.roles.assign(workspaceId,'shape:a',local.id)
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(created.ctx.roles.forBox(workspaceId,'shape:a')?.workspaceId,workspaceId)
    assert.equal(created.ctx.roles.available(otherId).some(role=>role.id===local.id),false)
    assert.equal((await created.app.inject({method:'DELETE',url:`/api/workspaces/${workspaceId}`})).statusCode,204)
    assert.throws(()=>created.ctx.roles.require(local.id),/not found/i)
    assert.equal(created.ctx.roles.require(other.id).workspaceId,otherId)
    assert.equal(created.ctx.roles.list().length,4)
  })

  it('inherits roles for app-managed children and keeps native child instructions with their CLI',()=>{
    created.ctx.roles.assign(workspaceId,'shape:a','role-builder')
    const parent=created.ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Builder',color:'violet'}).session
    const child=created.ctx.subagents.delegate(parent,'turn',{key:'test',title:'Child',task:'Independent work'})
    assert.equal(created.ctx.roles.forBox(workspaceId,child.childBoxId)?.id,'role-builder')
    created.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{...box('shape:native'),meta:{nativeSubagent:'codex'}}],removed:[]})
    assert.throws(()=>created.ctx.roles.assign(workspaceId,'shape:native','role-builder'),/parent CLI/)
  })
  it('validates role routes, rejects invalid assignment scope, and shares roles across projects',async()=>{
    assert.equal((await created.app.inject({method:'POST',url:'/api/roles',payload:{name:'Empty',instructions:' '}})).statusCode,400)
    assert.equal((await created.app.inject({method:'PUT',url:`/api/workspaces/${otherId}/boxes/shape:a/role`,payload:{roleId:'role-builder'}})).statusCode,404)
    const assign=await created.app.inject({method:'PUT',url:`/api/workspaces/${otherId}/boxes/shape:foreign/role`,payload:{roleId:'role-builder'}})
    assert.equal(assign.statusCode,200)
    const state=(await created.app.inject({method:'GET',url:`/api/workspaces/${otherId}/collaboration`})).json()
    assert.equal(state.assignments[0].roleId,'role-builder')
    assert.equal(state.tasks.length,0)
  })
  it('preserves task fields on partial edits and rejects stale revisions and foreign task IDs',async()=>{
    const task=createTask('Build',{description:'Acceptance criteria',ownerBoxId:'shape:a'})
    assert.equal(calls.length,0,'Ownership never executes work')
    const updated=await patch(task.id,{expectedRevision:1,status:'in_progress'})
    assert.equal(updated.statusCode,200)
    assert.equal(updated.json().task.description,'Acceptance criteria')
    assert.equal(updated.json().task.ownerBoxId,'shape:a')
    assert.equal((await patch(task.id,{expectedRevision:1,title:'Stale title'})).statusCode,409)
    assert.equal((await patch(task.id,{status:'done'})).statusCode,400)
    assert.equal((await created.app.inject({method:'PATCH',url:`/api/workspaces/${otherId}/tasks/${task.id}`,payload:{expectedRevision:2,status:'done'}})).statusCode,404)
    assert.equal((await patch(task.id,{expectedRevision:2,ownerBoxId:'shape:foreign'})).statusCode,409)
    assert.equal(created.ctx.tasks.require(workspaceId,task.id).title,'Build')
  })
  it('validates dependency graphs and prevents premature starts, reopening blockers, and accidental unblocking by deletion',async()=>{
    const first=createTask('Design'),second=createTask('Build',{blockedBy:[first.id]})
    assert.equal((await patch(first.id,{expectedRevision:1,blockedBy:[second.id]})).statusCode,409)
    assert.equal((await patch(second.id,{expectedRevision:1,status:'in_progress'})).statusCode,409)
    assert.equal((await patch(second.id,{expectedRevision:1,blockedBy:[second.id]})).statusCode,409)
    assert.equal((await patch(second.id,{expectedRevision:1,blockedBy:['unknown']})).statusCode,409)
    assert.equal((await created.app.inject({method:'DELETE',url:`/api/workspaces/${workspaceId}/tasks/${first.id}`,payload:{expectedRevision:1}})).statusCode,409)
    assert.equal((await patch(first.id,{expectedRevision:1,status:'done'})).statusCode,200)
    assert.equal((await patch(second.id,{expectedRevision:1,status:'in_progress'})).statusCode,200)
    assert.equal((await patch(first.id,{expectedRevision:2,status:'todo'})).statusCode,409)
    assert.equal((await patch(second.id,{expectedRevision:2,status:'todo'})).statusCode,200)
    assert.equal((await patch(first.id,{expectedRevision:2,status:'todo'})).statusCode,200)
  })
  it('deduplicates task creation and persists boards through restart with project isolation',async()=>{
    const input={requestId:randomUUID(),title:'Persistent work',description:'Keep me'}
    const post=()=>created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/tasks`,payload:input})
    const first=(await post()).json().task
    assert.equal((await post()).json().task.id,first.id)
    assert.equal((await created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/tasks`,payload:{...input,title:'Other'}})).statusCode,409)
    await created.app.close();created=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(created.ctx.tasks.list(workspaceId)[0]?.id,first.id)
    assert.equal(created.ctx.tasks.list(otherId).length,0)
  })
  it('runs task actions only on successful turns and captures the board in the actual native prompt',()=>{
    const session=created.ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Builder',color:'violet'}).session
    handler=(context,sink)=>{
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'create',key:'build',title:'Implement feature',ownerBoxId:'shape:a'}));sink.status('idle')
    }
    created.ctx.sessions.send(session.id,'Add the implementation task')
    const task=created.ctx.tasks.list(workspaceId)[0]!
    assert.equal(task.title,'Implement feature')
    handler=(context,sink)=>{
      assert.match(context.getTaskInstructions!(),new RegExp(task.id))
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'update',taskId:task.id,expectedRevision:1,status:'done'}));sink.status('needs_attention')
    }
    created.ctx.sessions.send(session.id,'Fail before completing')
    assert.equal(created.ctx.tasks.require(workspaceId,task.id).status,'todo')
    handler=(context,sink)=>{
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'update',taskId:task.id,expectedRevision:1,status:'done'}));sink.status('idle')
    }
    created.ctx.sessions.send(session.id,'Finish the task')
    assert.equal(created.ctx.tasks.require(workspaceId,task.id).status,'done')
    const capture=created.ctx.contextInspection.inspect(workspaceId,'shape:a').captures[0]!
    assert.match(created.ctx.contextInspection.get(workspaceId,'shape:a',capture.id).prompt!,new RegExp(task.id))
    assert.doesNotMatch(JSON.stringify(created.ctx.sessionRepo.listMessages(session.id)),/```agentcanvas-task/)
  })
  it('applies agent changes atomically, enforces ownership, and deduplicates action receipts',()=>{
    const owned=createTask('Reviewer task',{ownerBoxId:'shape:b'})
    const create:TaskAction={action:'create',key:'own',title:'Own task',description:'',status:'todo',ownerBoxId:'shape:a',blockedBy:[]}
    assert.throws(()=>created.ctx.tasks.applyActions(workspaceId,'shape:a','bad',[create,{action:'update',taskId:owned.id,expectedRevision:1,status:'done'}]),/own tasks/)
    assert.equal(created.ctx.tasks.list(workspaceId).length,1)
    const task=created.ctx.tasks.applyActions(workspaceId,'shape:a','good',[create])[0]!
    assert.equal(created.ctx.tasks.applyActions(workspaceId,'shape:a','good',[create])[0]!.id,task.id)
    const update:TaskAction={action:'update',taskId:task.id,expectedRevision:1,status:'done'}
    created.ctx.tasks.applyActions(workspaceId,'shape:a','update',[update])
    assert.equal(created.ctx.tasks.applyActions(workspaceId,'shape:a','update',[update])[0]!.revision,2)
    assert.equal(created.ctx.tasks.list(workspaceId).length,2)
  })
  it('discards staged task changes on quota handoff and stop, retaining the assigned role for fallback',async()=>{
    created.ctx.roles.assign(workspaceId,'shape:a','role-reviewer')
    const record=created.ctx.canvas.getRecord(workspaceId,'shape:a')!
    created.ctx.canvas.applyChanges(workspaceId,{schema:{},put:[{...record,props:{...record['props'] as object,fallbackProvider:'claude'}}],removed:[]})
    const session=created.ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Builder',color:'violet'}).session
    handler=(context,sink)=>{
      assert.equal(context.getEffectiveContext().rolePreset?.id,'role-reviewer')
      if(context.session.cliProvider==='claude'){sink.message('Continued without replaying staged tasks.');sink.status('idle');return}
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'create',key:'discard',title:'Do not publish this task'}))
      sink.error?.('Usage limit reached','quota');sink.status('needs_attention')
    }
    created.ctx.sessions.send(session.id,'Trigger quota handoff')
    await wait(()=>calls.length===2&&created.ctx.sessions.states(workspaceId)[0]?.status==='idle')
    assert.equal(created.ctx.tasks.list(workspaceId).length,0)
    handler=(context,sink)=>{
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'create',key:'stop',title:'Stopped draft task'}))
    }
    created.ctx.sessions.send(session.id,'Stop before committing task changes')
    await created.ctx.sessions.stop(session.id)
    assert.equal(created.ctx.tasks.list(workspaceId).length,0)
  })
  it('reports rejected board actions as needing attention instead of successful task completion',()=>{
    const task=createTask('Owned elsewhere',{ownerBoxId:'shape:b'})
    const session=created.ctx.sessions.open({workspaceId,boxId:'shape:a',title:'Builder',color:'violet'}).session
    let completed=0
    const off=created.ctx.bus.subscribe(event=>{if(event.type==='agent.task.completed')completed++})
    handler=(context,sink)=>{
      const requestId=JSON.parse(context.getTaskInstructions!().match(/task requestId is ("[^"]+")/)![1]!) as string
      sink.message(block(requestId,{action:'update',taskId:task.id,expectedRevision:1,status:'done'}),{phase:'final'});sink.status('idle')
    }
    created.ctx.sessions.send(session.id,'Attempt a forbidden board edit')
    assert.equal(created.ctx.tasks.require(workspaceId,task.id).status,'todo')
    assert.equal(created.ctx.sessions.states(workspaceId)[0]?.status,'needs_attention')
    assert.match(created.ctx.sessionRepo.listMessages(session.id).at(-1)!.content,/Task action rejected/)
    assert.equal(completed,0)
    off()
  })
  it('sends an explicit task through the durable room queue without interpreting task mentions as recipients',async()=>{
    created.ctx.communications.pause(workspaceId,'shape:a',true)
    const task=createTask('Inspect @all references',{description:'Keep this literal mention: @reviewer',ownerBoxId:'shape:a'})
    const requestId=randomUUID()
    const send=()=>created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/tasks/${task.id}/send`,payload:{expectedRevision:1,requestId}})
    const first=await send()
    assert.equal(first.statusCode,200)
    const entry=first.json().entry
    assert.deepEqual(entry.recipients.map((item:any)=>item.boxId),['shape:a'])
    assert.equal(entry.deliveries[0].delivery.status,'queued')
    assert.equal((await send()).json().entry.id,entry.id)
    assert.equal(calls.length,0)
    created.ctx.communications.pause(workspaceId,'shape:a',false)
    await wait(()=>calls.length===1)
    assert.equal(calls[0]!.boxId,'shape:a')
    assert.match(calls[0]!.prompt,/literal mention: @reviewer/)
    assert.equal(created.ctx.tasks.require(workspaceId,task.id).status,'todo','A completed CLI turn does not assert task completion')
  })
  it('rejects sending blocked tasks and cascades project boards without deleting reusable roles',async()=>{
    const blocker=createTask('Dependency'),task=createTask('Wait',{ownerBoxId:'shape:a',blockedBy:[blocker.id]})
    assert.equal((await created.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/tasks/${task.id}/send`,payload:{requestId:randomUUID(),expectedRevision:1}})).statusCode,409)
    const roles=created.ctx.roles.list().length
    created.ctx.roles.assign(workspaceId,'shape:a','role-builder')
    created.ctx.workspaces.delete(workspaceId)
    assert.equal(created.ctx.tasks.list(workspaceId).length,0)
    assert.equal(created.ctx.roles.assignments(workspaceId).length,0)
    assert.equal(created.ctx.roles.list().length,roles)
  })
})
