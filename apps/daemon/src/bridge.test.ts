import {afterEach,beforeEach,describe,it} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createApp} from './server'
import {loadConfig} from './config'
import type {RuntimeContext,RuntimeSink} from './runtime/AgentRuntime'
import type {EffectiveContext} from '@canvyard/shared'

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64')
describe('Hermes orchestration API',()=>{
  let home:string,created:Awaited<ReturnType<typeof createApp>>,project:string
  let calls:{context:EffectiveContext;text:string;sink:RuntimeSink}[]
  let complete:boolean
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvyard-bridge-'));calls=[];complete=true
    created=await createApp(loadConfig({CANVYARD_HOME:home}),{
      runtimeFactory:{create:(_ctx:RuntimeContext,sink:RuntimeSink)=>({provider:'codex',send:(text,context)=>{calls.push({context,text,sink});if(complete){sink.message('Built and checked.');sink.status('idle')}},stop:async()=>({resumeId:null})})},
      bridgeCapture:async({url,boxId})=>{assert.match(url,/canvyardCapture=1/);if(boxId)assert.equal(new URL(url).searchParams.get('captureBox'),boxId);return png},
    })
    project=created.ctx.workspaces.create('Bridge').id
  })
  afterEach(async()=>{await created.app.close();fs.rmSync(home,{recursive:true,force:true})})
  const until=async(check:()=>boolean)=>{for(let i=0;i<100;i++){if(check())return;await new Promise(resolve=>setTimeout(resolve,10))}assert.fail('Timed out waiting for dispatch')}
  async function agent(extra:Record<string,unknown>={}){
    const response=await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/agents`,payload:{requestId:randomUUID(),title:'Builder',provider:'codex',soul:'Check the implementation.',...extra}})
    assert.equal(response.statusCode,201,response.body)
    return response.json().record
  }
  it('discovers and creates retry-safe projects and agents with current role/SOUL.md context',async()=>{
    const events:unknown[]=[];created.ctx.bus.subscribe(event=>events.push(event))
    const payload={requestId:randomUUID(),name:'From Discord',context:'Use TypeScript.'}
    const post=()=>created.app.inject({method:'POST',url:'/api/bridge/projects',payload})
    const first=(await post()).json().workspace
    assert.equal((await post()).json().workspace.id,first.id)
    assert.equal(created.ctx.workspaces.list().filter(ws=>ws.name===payload.name).length,1)
    const clash=await created.app.inject({method:'POST',url:'/api/bridge/projects',payload:{...payload,name:'Changed'}})
    assert.equal(clash.statusCode,409)
    const key=randomUUID()
    const box=await agent({requestId:key,roleId:'role-builder'})
    assert.equal((await agent({requestId:key,roleId:'role-builder'})).id,box.id)
    const info=(await created.app.inject(`/api/bridge/projects/${project}`)).json()
    assert.equal(info.agents.length,1);assert.equal(info.agents[0].role.id,'role-builder')
    const context=(await created.app.inject(`/api/bridge/projects/${project}/agents/${encodeURIComponent(box.id)}/context`)).json()
    assert.match(context.combinedMarkdown,/Role preset: Builder[\s\S]*Check the implementation/)
    assert.ok(events.some(event=>(event as {type:string}).type==='canvas.changed'))
    assert.equal((await created.app.inject('/api/bridge/discovery')).json().name,'Canvyard')
  })
  it('dispatches only explicit recipients, preserves their context and retrieves old requests beyond history pagination',async()=>{
    const box=await agent(),other=await agent({title:'Reviewer'})
    const payload={requestId:randomUUID(),text:'Build it; do not address @all as recipients.',recipients:[box.id]}
    const send=()=>created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/dispatch`,payload})
    const entry=(await send()).json().entry
    assert.equal((await send()).json().entry.id,entry.id)
    await until(()=>calls.length===1)
    for(let i=0;i<32;i++)await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/dispatch`,payload:{requestId:randomUUID(),text:`Review ${i}`,recipients:[other.id]}})
    const result=(await created.app.inject(`/api/bridge/projects/${project}/requests/${entry.id}`)).json()
    assert.equal(result.terminal,true)
    assert.equal(result.entry.deliveries.length,1)
    assert.equal(result.entry.deliveries[0].delivery.toBoxId,box.id)
    assert.equal(result.entry.deliveries[0].replies[0].content,'Built and checked.')
    assert.match(calls[0]!.context.combinedMarkdown,/Check the implementation/)
    const foreign=created.ctx.workspaces.create('Other').id
    assert.equal((await created.app.inject(`/api/bridge/projects/${foreign}/requests/${entry.id}`)).statusCode,404)
  })
  it('rejects unknown agents and frames, cross-project scope, invalid providers and nonlocal browser callers',async()=>{
    const payload={requestId:randomUUID(),text:'work',recipients:['shape:missing']}
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/dispatch`,payload})).statusCode,409)
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/agents`,payload:{requestId:randomUUID(),title:'Bad',provider:'unsupported-provider'}})).statusCode,400)
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/agents`,payload:{requestId:randomUUID(),title:'Bad',provider:'codex',frameId:'shape:foreign'}})).statusCode,404)
    assert.equal((await created.app.inject({url:'/api/bridge/discovery',headers:{origin:'https://example.com'}})).statusCode,403)
  })
  it('stops running work and cancels queued work without starting another turn',async()=>{
    complete=false
    const box=await agent()
    const send=async()=> (await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/dispatch`,payload:{requestId:randomUUID(),text:'Long task',recipients:[box.id]}})).json().entry
    const first=await send();await until(()=>calls.length===1)
    const queued=await send()
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/requests/${queued.id}/stop`,payload:{}})).statusCode,200)
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/requests/${first.id}/stop`,payload:{}})).statusCode,200)
    const state=(await created.app.inject(`/api/bridge/projects/${project}/requests/${first.id}`)).json()
    assert.equal(state.terminal,true);assert.equal(calls.length,1)
  })
  it('serves actual renderer PNGs with opaque IDs and validates capture scope',async()=>{
    const box=await agent()
    const response=await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/capture`,payload:{boxId:box.id}})
    assert.equal(response.statusCode,200,response.body)
    const capture=response.json()
    assert.equal(capture.boxId,box.id)
    const image=await created.app.inject(capture.downloadPath)
    assert.match(image.headers['content-type']!,/image\/png/);assert.deepEqual(image.rawPayload,png)
    assert.equal((await created.app.inject('/api/bridge/captures/not-a-capture')).statusCode,404)
    assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/capture`,payload:{boxId:'shape:foreign'}})).statusCode,404)
    for(const payload of [{width:800},{widgetId:'missing',width:200},{widgetId:'missing',width:1601}]) {
      assert.equal((await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/capture`,payload})).statusCode,400)
    }
  })
  it('publishes and pins the inspected widget revision atomically, rejects stale content and unknown dashboards, and supports retries',async()=>{
    const box=await agent()
    const widget=created.ctx.widgets.propose(project,box.id,'dashboard-widget',{title:'Sales chart',icon:'📊',html:'<main>Chart</main>'})
    const url=`/api/bridge/projects/${project}/widgets/${widget.id}/dashboard`
    const add=(payload:Record<string,unknown>)=>created.app.inject({method:'POST',url,payload})
    assert.equal((await add({expectedRevision:99})).statusCode,409)
    assert.equal((await add({expectedRevision:widget.revision,dashboardId:'missing'})).statusCode,404)
    assert.equal(created.ctx.widgets.get(project,widget.id).status,'pending')
    for(let i=0;i<2;i++){
      const response=await add({expectedRevision:widget.revision})
      assert.equal(response.statusCode,200,response.body)
      assert.deepEqual(response.json().dashboardIds,['default'])
    }
    const saved=created.ctx.widgets.get(project,widget.id)
    assert.equal(saved.status,'published');assert.equal(saved.actionsEnabled,false)
    assert.equal(created.ctx.widgets.dashboard().widgets.length,1)
    const scripted=created.ctx.widgets.propose(project,box.id,'backend-widget',{title:'Backend widget',icon:'📊',html:'<main>Chart</main>',fetcherScript:'console.log("data")'})
    const refused=await created.app.inject({method:'POST',url:`/api/bridge/projects/${project}/widgets/${scripted.id}/dashboard`,payload:{expectedRevision:scripted.revision}})
    assert.equal(refused.statusCode,409)
    assert.equal(created.ctx.widgets.get(project,scripted.id).status,'pending')
  })
})
