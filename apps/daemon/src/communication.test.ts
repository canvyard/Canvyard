import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentRouteKey, directedAgentLinks, paneContextSlug, summarizeAgentActivity, type AgentDelivery, type AgentDeliverySummary, type CanvasRecord, type EffectiveContext } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import type { RuntimeContext, RuntimeSink } from './runtime/AgentRuntime'
import { cliPrompt } from './runtime/LocalCliRuntime'
import { parseAgentActions, visibleAgentStream } from './runtime/agentActions'
import { arrowActivityOffset } from '../../web/src/canvas/arrowActivityLayout'
import { runMigrations } from './db/migrations'

const box = (id: string, parentId='page:main'): CanvasRecord => ({id,typeName:'shape',type:'agent-box',parentId,props:{title:id,provider:'codex',requirements:`Requirements for ${id}`}})
const arrow = (start='none',end='arrow'): CanvasRecord => ({id:'shape:link',typeName:'shape',type:'arrow',props:{arrowheadStart:start,arrowheadEnd:end}})
const binding = (terminal:'start'|'end',toId:string):CanvasRecord=>({id:`binding:${terminal}`,typeName:'binding',type:'arrow',fromId:'shape:link',toId,props:{terminal}})
const graph = (start='none',end='arrow')=>[arrow(start,end),binding('start','shape:A'),binding('end','shape:B')]

describe('agent communication routes and output actions',()=>{
  it('keeps opposite activity labels off agent cards at low zoom and on vertical connections',()=>{
    const boxes=[{x:0,y:0,w:320,h:260},{x:520,y:0,w:320,h:260}], middle={x:420,y:130}
    assert.equal(arrowActivityOffset(middle,{x:0,y:-1},boxes,1,34),34)
    assert.equal(arrowActivityOffset({x:414,y:130},{x:0,y:-1},boxes,1,34),34)
    assert.ok(arrowActivityOffset(middle,{x:0,y:-1},boxes,.5,34)>130+26/.5)
    assert.ok(arrowActivityOffset(middle,{x:0,y:1},boxes,.5,34)>130+26/.5)
    const vertical=[{x:0,y:0,w:320,h:260},{x:0,y:360,w:320,h:260}]
    const distance=arrowActivityOffset({x:160,y:310},{x:1,y:0},vertical,.5,94)
    assert.ok(distance>160+93/.5)
    // At a diagonal, one obstacle can follow another along the same ray.
    const diagonal=arrowActivityOffset({x:0,y:0},{x:Math.SQRT1_2,y:Math.SQRT1_2},[{x:0,y:0,w:200,h:200},{x:200,y:200,w:200,h:200}],1,34)
    assert.ok(diagonal*Math.SQRT1_2>426)
  })
  it('summarizes each direction separately, prioritizing running work over queued and terminal updates',()=>{
    const item = (id:string,status:AgentDeliverySummary['status'],createdAt:number,updatedAt=createdAt):AgentDeliverySummary => ({
      id,status,createdAt,updatedAt,fromBoxId:'shape:A',toBoxId:'shape:B',fromTitle:'Planner',toTitle:'Reviewer',kind:'handoff',
    })
    const running=item('running','running',1),queued=item('queued','queued',2),latest=item('failed','failed',3,10)
    const reverse={...item('reverse','delivered',4),fromBoxId:'shape:B',toBoxId:'shape:A'}
    const routes=summarizeAgentActivity([running,queued,item('queued2','queued',5),latest,reverse])
    assert.equal(routes.length,2)
    assert.deepEqual({running:routes[0]!.running,queued:routes[0]!.queued,active:routes[0]!.active?.id,latest:routes[0]!.latest.id}, {running:1,queued:2,active:'running',latest:'failed'})
    assert.equal(routes[1]!.active,null)
    assert.equal(routes[1]!.latest.status,'delivered')
    const waiting=summarizeAgentActivity([latest,queued,item('earlier','queued',0)])[0]!
    assert.equal(waiting.active?.id,'earlier')
    assert.equal(summarizeAgentActivity([item('cancelled','cancelled',6)])[0]!.latest.status,'cancelled')
    assert.notEqual(agentRouteKey('a,b','c'),agentRouteKey('a','b,c'))
  })
  it('uses bound arrowheads as directions, excluding lines, loose ends, self and non-agent targets',()=>{
    const records=[box('shape:A'),box('shape:B'),...graph()]
    assert.deepEqual(directedAgentLinks(records),[{from:'shape:A',to:'shape:B'}])
    assert.deepEqual(directedAgentLinks([box('shape:A'),box('shape:B'),...graph('arrow','none')]),[{from:'shape:B',to:'shape:A'}])
    assert.equal(directedAgentLinks([box('shape:A'),box('shape:B'),...graph('arrow','arrow')]).length,2)
    assert.deepEqual(directedAgentLinks([box('shape:A'),box('shape:B'),...graph('none','none')]),[])
    assert.deepEqual(directedAgentLinks(records.filter(record=>record.id!=='binding:end')),[])
    assert.deepEqual(directedAgentLinks([box('shape:A'),...graph()]),[])
    assert.deepEqual(directedAgentLinks([box('shape:A'),arrow(),binding('start','shape:A'),binding('end','shape:A')]),[])
  })
  it('requires complete valid actions for this turn and hides protocol from visible streams',()=>{
    const block='```agentcanvas\n'+JSON.stringify({requestId:'current',to:'shape:B',kind:'handoff',message:'Review it'})+'\n```'
    assert.deepEqual(parseAgentActions(`Hello\n${block}`,'current'),{text:'Hello',actions:[{to:'shape:B',kind:'handoff',message:'Review it'}],errors:[]})
    assert.equal(parseAgentActions(block,'other').actions.length,0)
    assert.equal(parseAgentActions('```agentcanvas\n{"to":"shape:B"}\n```','current').errors.length,1)
    assert.equal(parseAgentActions(block.slice(0,-3),'current').actions.length,0)
    assert.equal(parseAgentActions(Array(6).fill(block).join('\n'),'current').actions.length,0)
    assert.equal(visibleAgentStream(`Hello\n${block.slice(0,-3)}`),'Hello')
    assert.equal(visibleAgentStream('```ts\nconst x = 1\n```'),'```ts\nconst x = 1\n```')
  })
})

describe('durable connected-agent delivery',{timeout:10_000},()=>{
  let home:string,workspaceId:string,app:Awaited<ReturnType<typeof createApp>>
  let handler:((ctx:RuntimeContext,sink:RuntimeSink,text:string)=>void)|null
  const stopped: string[] = []
  let stopHandler: ((boxId: string) => Promise<void>) | null
  const calls:{ctx:RuntimeContext;sink:RuntimeSink;text:string;context:EffectiveContext;prompt:string}[]=[]
  const options=()=>({runtimeFactory:{create:(ctx:RuntimeContext,sink:RuntimeSink)=>({provider:ctx.session.cliProvider,send:(text:string,context:EffectiveContext)=>{
    calls.push({ctx,sink,text,context,prompt:cliPrompt(ctx,context,text,Boolean(ctx.resumeId))})
    sink.status('working')
    if(handler)handler(ctx,sink,text)
    else queueMicrotask(()=>{sink.message('Done');sink.status('idle')})
  },stop:async()=>{stopped.push(ctx.session.boxId);await stopHandler?.(ctx.session.boxId);return {resumeId:null}}})}})
  const write=(put:CanvasRecord[],removed:string[]=[])=>app.ctx.canvas.applyChanges(workspaceId,{schema:{},put,removed})
  const enqueue=(message='Review the implementation',kind:'message'|'handoff'='message',requestId='manual-'+Math.random())=>app.ctx.communications.enqueue(workspaceId,'shape:A',{to:'shape:B',kind,message},'user',requestId)
  const status=(id:string,wanted:AgentDelivery['status'])=>new Promise<AgentDelivery>(resolve=>{
    const existing=app.ctx.communications.get(id)
    if(existing?.status===wanted){resolve(existing);return}
    const off=app.ctx.bus.subscribe(event=>{if(event.type==='agent.delivery'&&event.delivery.id===id&&event.delivery.status===wanted){off();resolve(event.delivery)}})
  })
  const action=(ctx:RuntimeContext,to:string)=>{
    const requestId=JSON.parse(ctx.getCommunicationInstructions!().match(/communication requestId is ("[^"]+")/)![1]!) as string
    return '```agentcanvas\n'+JSON.stringify({requestId,to,kind:'handoff',message:'Continue the peer task'})+'\n```'
  }
  beforeEach(async()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-communication-'));handler=null;calls.length=0;stopped.length=0;stopHandler=null
    app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    workspaceId=app.ctx.workspaces.create('Communication').id
    app.ctx.workspaces.writeContext(workspaceId,'Shared workspace: coral')
    write([{id:'shape:sender-pane',typeName:'shape',type:'frame',parentId:'page:main',props:{name:'Sender pane'}},{id:'shape:recipient-pane',typeName:'shape',type:'frame',parentId:'page:main',props:{name:'Recipient pane'}},box('shape:A','shape:sender-pane'),box('shape:B','shape:recipient-pane'),...graph()])
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:sender-pane'),'Sender-only pane: amber')
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Recipient-only pane: cobalt')
  })
  afterEach(async()=>{await app.app.close();fs.rmSync(home,{recursive:true,force:true})})

  it('cancels the whole pair in both directions beyond pagination, stops both agents and ignores late replies',async()=>{
    handler=()=>{}
    write(graph('arrow','arrow'))
    const forward=enqueue('Work on B')
    const reverse=app.ctx.communications.enqueue(workspaceId,'shape:B',{to:'shape:A',kind:'handoff',message:'Work on A'},'user','reverse')
    await Promise.all([status(forward.id,'running'),status(reverse.id,'running')])
    const waiting=Array.from({length:35},(_,i)=>enqueue(`Waiting ${i}`))
    const lateReplies=calls.map(call=>({call,text:action(call.ctx,call.ctx.session.boxId==='shape:A'?'shape:B':'shape:A')}))
    const other=app.ctx.workspaces.create('Unrelated')
    app.ctx.canvas.applyChanges(other.id,{schema:{},put:[box('shape:A'),box('shape:B'),...graph()],removed:[]})
    app.ctx.communications.pause(other.id,'shape:B',true)
    const foreign=app.ctx.communications.enqueue(other.id,'shape:A',{to:'shape:B',kind:'message',message:'Keep queued'},'user','foreign')
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})
    assert.equal(response.statusCode,200,response.body)
    assert.deepEqual(stopped.sort(),['shape:A','shape:B'])
    for (const delivery of [forward,reverse,...waiting]) assert.equal(app.ctx.communications.get(delivery.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:A'),true)
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
    assert.equal(app.ctx.communications.get(foreign.id)!.status,'queued')
    for (const {call,text} of lateReplies) { call.sink.message(text);call.sink.status('idle') }
    assert.equal(app.ctx.communications.state(workspaceId,'shape:A').deliveries.length,37)
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})).statusCode,200)
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:A/cancel`})).statusCode,409)
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:missing/cancel`})).statusCode,404)
    await app.app.close();app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(app.ctx.communications.get(waiting[0]!.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
  })

  it('cancels downstream handoffs of completed pair requests without cancelling unrelated routes',async()=>{
    write([box('shape:C'),box('shape:D'),box('shape:E'),
      {id:'shape:bc',typeName:'shape',type:'arrow',props:{arrowheadEnd:'arrow'}},
      {id:'binding:bc-start',typeName:'binding',type:'arrow',fromId:'shape:bc',toId:'shape:B',props:{terminal:'start'}},
      {id:'binding:bc-end',typeName:'binding',type:'arrow',fromId:'shape:bc',toId:'shape:C',props:{terminal:'end'}},
      {id:'shape:de',typeName:'shape',type:'arrow',props:{arrowheadEnd:'arrow'}},
      {id:'binding:de-start',typeName:'binding',type:'arrow',fromId:'shape:de',toId:'shape:D',props:{terminal:'start'}},
      {id:'binding:de-end',typeName:'binding',type:'arrow',fromId:'shape:de',toId:'shape:E',props:{terminal:'end'}}])
    handler=(ctx,sink)=>{if(ctx.session.boxId==='shape:B'){sink.message(action(ctx,'shape:C'));sink.status('idle')}}
    const root=enqueue('Delegate onwards')
    await status(root.id,'delivered')
    const downstream=app.ctx.communications.state(workspaceId,'shape:C').deliveries[0]!
    await status(downstream.id,'running')
    const unrelated=app.ctx.communications.enqueue(workspaceId,'shape:D',{to:'shape:E',kind:'message',message:'Independent'},'user','independent')
    await status(unrelated.id,'running')
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})
    assert.equal(response.statusCode,200,response.body)
    assert.equal(app.ctx.communications.get(root.id)!.status,'delivered')
    assert.equal(app.ctx.communications.get(downstream.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.get(unrelated.id)!.status,'running')
    assert.equal(stopped.includes('shape:C'),true)
    assert.equal(stopped.includes('shape:E'),false)
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:E'),false)
    assert.throws(()=>app.ctx.communications.enqueue(workspaceId,'shape:B',{to:'shape:C',kind:'message',message:'Late follow-up'},'agent','late',root),/conversation was cancelled/)
  })

  it('attempts every stop and preserves cancelled queues when one CLI shutdown fails',async()=>{
    handler=()=>{}
    write(graph('arrow','arrow'))
    const forward=enqueue('B running'),reverse=app.ctx.communications.enqueue(workspaceId,'shape:B',{to:'shape:A',kind:'message',message:'A running'},'user','other-direction')
    await Promise.all([status(forward.id,'running'),status(reverse.id,'running')])
    const queued=enqueue('Do not start')
    stopHandler=async id=>{if(id==='shape:A')throw new Error('CLI shutdown failed')}
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})
    assert.equal(response.statusCode,409,response.body)
    assert.match(response.json().error,/some agents could not stop/)
    assert.deepEqual(stopped.sort(),['shape:A','shape:B'])
    assert.equal(app.ctx.communications.get(queued.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
    stopHandler=null
    assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})).statusCode,200)
    assert.equal(stopped.filter(id=>id==='shape:A').length,2)
  })

  it('cancels a delivery while its recipient is still preparing the next runtime',async()=>{
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'B',color:'violet'})
    const idle=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='session.status'&&event.sessionId===session.id&&event.status==='idle'){off();resolve()}})})
    app.ctx.sessions.send(session.id,'Earlier private work');await idle
    let release!:()=>void,started!:()=>void
    const preparing=new Promise<void>(resolve=>{started=resolve})
    const gate=new Promise<void>(resolve=>{release=resolve})
    stopHandler=async()=>{started();await gate}
    const delivery=enqueue('Must never dispatch')
    await preparing
    try {
      assert.equal((await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B/cancel`})).statusCode,200)
    } finally {release();stopHandler=null}
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(calls.length,1)
    assert.equal(app.ctx.communications.get(delivery.id)!.status,'cancelled')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
  })

  it('delivers with sender metadata while resolving only the recipient’s current context and requirements',async()=>{
    const delivery=enqueue('Review this task','handoff')
    await status(delivery.id,'delivered')
    assert.equal(calls.length,1)
    assert.equal(calls[0]!.ctx.session.boxId,'shape:B')
    assert.match(calls[0]!.context.combinedMarkdown,/coral[\s\S]*cobalt[\s\S]*Requirements for shape:B/)
    assert.doesNotMatch(calls[0]!.prompt,/amber|Requirements for shape:A/)
    assert.match(calls[0]!.prompt,/task input; retain YOUR own/)
    const session=app.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:B')!
    const message=app.ctx.sessions.history(session.id).messages[0]!
    assert.deepEqual(message.peer,{deliveryId:delivery.id,fromBoxId:'shape:A',fromTitle:'shape:A',kind:'handoff'})
    assert.equal(message.content,'Review this task')
  })
  it('waits for the recipient CLI selection and dispatches with its saved model without pausing the inbox',async()=>{
    const recipient=app.ctx.canvas.getRecord(workspaceId,'shape:B')!
    write([{...recipient,props:{...recipient['props'] as Record<string,unknown>,provider:''}}])
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'Reviewer',color:'violet'})
    assert.equal(session.cliProvider,null)
    const delivery=enqueue('Wait for recipient setup')
    // Let the delivery pump run while the recipient is still unconfigured.
    await new Promise(resolve=>setTimeout(resolve,30))
    assert.equal(app.ctx.communications.get(delivery.id)?.status,'queued')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),false)
    assert.equal(calls.length,0)
    const response=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/canvas/changes`,payload:{schema:{},removed:[],put:[{...recipient,props:{...recipient['props'] as Record<string,unknown>,provider:'claude',model:'sonnet',reasoningEffort:'high'}}]}})
    assert.equal(response.statusCode,200)
    await status(delivery.id,'delivered')
    assert.equal(calls.length,1)
    assert.equal(calls[0]!.ctx.session.id,session.id)
    assert.deepEqual([calls[0]!.ctx.session.cliProvider,calls[0]!.ctx.session.model,calls[0]!.ctx.session.reasoningEffort],['claude','sonnet','high'])
  })
  it('lets the sender see a paused recipient and retry failed work using the recipient’s current settings',async()=>{
    handler=(_ctx,sink)=>queueMicrotask(()=>{sink.error?.('Failure');sink.status('needs_attention')})
    const failed=enqueue('Review this again')
    await status(failed.id,'failed')
    assert.equal(app.ctx.communications.state(workspaceId,'shape:A').outgoing[0]!.inboxPaused,true)
    const waiting=enqueue('Next queued task')
    const recipient=app.ctx.canvas.getRecord(workspaceId,'shape:B')!
    write([{...recipient,props:{...recipient['props'] as Record<string,unknown>,provider:'claude',model:'sonnet',reasoningEffort:'high'}}])
    handler=null
    const retry=await app.app.inject({method:'POST',url:`/api/workspaces/${workspaceId}/boxes/shape:A/deliveries/${failed.id}`,payload:{action:'retry'}})
    assert.equal(retry.statusCode,200)
    await status(failed.id,'delivered');await status(waiting.id,'delivered')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),false)
    assert.equal(app.ctx.communications.state(workspaceId,'shape:A').outgoing[0]!.inboxPaused,false)
    assert.equal(calls.length,3)
    assert.ok(calls.slice(1).every(call=>call.ctx.session.cliProvider==='claude'&&call.ctx.session.model==='sonnet'&&call.ctx.session.reasoningEffort==='high'))
    write([box('shape:C')])
    assert.throws(()=>app.ctx.communications.retry(workspaceId,'shape:C',failed.id),/Delivery not found/)
    assert.throws(()=>app.ctx.communications.retry('other-workspace','shape:A',failed.id),/Delivery not found/)
  })
  it('queues FIFO behind a busy turn, without interrupting or merging its context',async()=>{
    let running!:()=>void
    const started=new Promise<void>(resolve=>{running=resolve})
    handler=(_ctx,sink,text)=>{if(text==='busy'){running();return}queueMicrotask(()=>{sink.message('Done');sink.status('idle')})}
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'shape:B',color:'violet'})
    app.ctx.sessions.send(session.id,'busy');await started
    const first=enqueue('first'),second=enqueue('second')
    assert.equal(app.ctx.communications.get(first.id)?.status,'queued')
    assert.equal(calls.length,1)
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Recipient-only pane: cobalt-v2')
    calls[0]!.sink.message('Current turn finished');calls[0]!.sink.status('idle')
    await status(second.id,'delivered')
    assert.deepEqual(calls.map(call=>call.text),['busy','first','second'])
    assert.match(calls[1]!.context.combinedMarkdown,/cobalt-v2/)
    assert.equal(app.ctx.communications.get(first.id)?.status,'delivered')
  })
  it('rejects reverse, disconnected, self, and cross-workspace deliveries',()=>{
    assert.throws(()=>app.ctx.communications.enqueue(workspaceId,'shape:B',{to:'shape:A',kind:'message',message:'No'},'user','reverse'),/Connect an arrow/)
    assert.throws(()=>app.ctx.communications.enqueue(workspaceId,'shape:A',{to:'shape:A',kind:'message',message:'No'},'user','self'),/Connect an arrow/)
    write([box('shape:C')])
    assert.throws(()=>app.ctx.communications.enqueue(workspaceId,'shape:A',{to:'shape:C',kind:'message',message:'No'},'user','disconnected'),/Connect an arrow/)
    const other=app.ctx.workspaces.create('Other')
    app.ctx.canvas.applyChanges(other.id,{schema:{},put:[box('shape:foreign')],removed:[]})
    assert.throws(()=>app.ctx.communications.enqueue(workspaceId,'shape:A',{to:'shape:foreign',kind:'message',message:'No'},'user','foreign'),/Agent card/)
  })
  it('deduplicates retries of the same request and cancels queued deliveries after disconnect',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const delivery=enqueue('once','message','same-request'),duplicate=enqueue('once','message','same-request')
    assert.equal(delivery.id,duplicate.id)
    write([],['shape:link']);app.ctx.communications.canvasChanged(workspaceId)
    assert.equal(app.ctx.communications.get(delivery.id)?.status,'cancelled')
    assert.equal(calls.length,0)
  })
  it('lets users pause, cancel, resume and explicitly retry failed work',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const cancelled=enqueue('cancel'),failed=enqueue('fail')
    app.ctx.communications.cancel(workspaceId,'shape:A',cancelled.id)
    handler=(_ctx,sink)=>queueMicrotask(()=>{sink.error?.('Failure');sink.status('needs_attention')})
    app.ctx.communications.pause(workspaceId,'shape:B',false)
    await status(failed.id,'failed')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
    handler=null
    app.ctx.communications.retry(workspaceId,'shape:B',failed.id)
    await status(failed.id,'delivered')
    assert.equal(calls.length,2)
    assert.equal(app.ctx.communications.get(cancelled.id)?.status,'cancelled')
  })
  it('accepts CLI-generated handoffs only on successful turns and records clean human-readable chat',async()=>{
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:A',title:'shape:A',color:'violet'})
    handler=(ctx,sink)=>queueMicrotask(()=>{sink.message(ctx.session.boxId==='shape:A'?`Delegating the review.\n${action(ctx,'shape:B')}`:'Reviewed with my own requirements');sink.status('idle')})
    const completed=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='agent.delivery'&&event.delivery.status==='delivered'){off();resolve()}})})
    app.ctx.sessions.send(session.id,'Ask the connected reviewer')
    await completed
    assert.deepEqual(calls.map(call=>call.ctx.session.boxId),['shape:A','shape:B'])
    assert.doesNotMatch(JSON.stringify(app.ctx.sessions.history(session.id).messages),/```agentcanvas/)
    assert.match(JSON.stringify(app.ctx.sessions.history(session.id).messages),/Handoff to shape:B queued/)
  })
  it('discards outgoing actions from failed turns',async()=>{
    handler=(ctx,sink)=>queueMicrotask(()=>{sink.message(action(ctx,'shape:B'));sink.error?.('Failure');sink.status('needs_attention')})
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:A',title:'shape:A',color:'violet'})
    const finished=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='session.status'&&event.status==='needs_attention'){off();resolve()}})})
    app.ctx.sessions.send(session.id,'fail');await finished
    assert.deepEqual(app.ctx.communications.state(workspaceId,'shape:B').deliveries,[])
  })
  it('bounds automatic reply loops and total fan-out',async()=>{
    write(graph('arrow','arrow'))
    handler=(ctx,sink)=>queueMicrotask(()=>{sink.message(action(ctx,ctx.session.boxId==='shape:A'?'shape:B':'shape:A'));sink.status('idle')})
    const completed=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='agent.delivery'&&event.delivery.hop===6&&event.delivery.status==='delivered'){off();resolve()}})})
    enqueue();await completed
    assert.equal(calls.length,6)
    assert.equal(app.ctx.communications.state(workspaceId,'shape:A').deliveries.length,6)
    const last=app.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:A')!
    assert.match(app.ctx.sessions.history(last.id).messages.at(-1)?.content??'',/six-hop limit/)
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    for(let i=0;i<24;i++)enqueue(`branch-${i}`,'message','fan-out')
    assert.throws(()=>enqueue('branch-25','message','fan-out'),/24-message limit/)
  })
  it('persists queued messages but never replays an interrupted turn after restart',async()=>{
    handler=()=>{}
    const running=enqueue('in progress'),queued=enqueue('later')
    await status(running.id,'running')
    await app.app.close()
    app=await createApp(loadConfig({CANVYARD_HOME:home}),options())
    assert.equal(app.ctx.communications.get(running.id)?.status,'failed')
    assert.equal(app.ctx.communications.get(queued.id)?.status,'queued')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
    assert.equal(calls.length,1)
    handler=null;app.ctx.communications.pause(workspaceId,'shape:B',false)
    await status(queued.id,'delivered')
    assert.equal(calls.length,2)
  })
  it('pauses queued traffic on Stop instead of immediately starting another turn',async()=>{
    handler=()=>{}
    const running=enqueue('in progress'),queued=enqueue('later')
    await status(running.id,'running')
    calls[0]!.sink.delta?.('Review in progress')
    const session=app.ctx.sessionRepo.findActiveByBox(workspaceId,'shape:B')!
    await app.ctx.sessions.stop(session.id)
    assert.equal(app.ctx.communications.get(running.id)?.status,'cancelled')
    assert.equal(app.ctx.communications.get(queued.id)?.status,'queued')
    assert.equal(app.ctx.communications.isPaused(workspaceId,'shape:B'),true)
    assert.equal(calls.length,1)
    const conversation=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B')
    assert.deepEqual(conversation.entries[0]!.results.map(result=>result.content),['Review in progress\n\n[Stopped]'])
  })

  it('cancels queued messages when their sender is settled or the project directory changes',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const delivery=enqueue('old source')
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:A',title:'shape:A',color:'violet'})
    await app.ctx.sessions.settle(session.id)
    assert.equal(app.ctx.communications.get(delivery.id)?.status,'cancelled')
    write([box('shape:A'),...graph()])
    const pending=enqueue('old project')
    const directory=path.join(home,'new-project');fs.mkdirSync(directory)
    const response=await app.app.inject({method:'PATCH',url:`/api/workspaces/${workspaceId}`,payload:{projectDir:directory}})
    assert.equal(response.statusCode,200)
    assert.equal(app.ctx.communications.get(pending.id)?.status,'cancelled')
    assert.equal(calls.length,0)
  })

  it('validates HTTP input and makes repeated client requests idempotent',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const url=`/api/workspaces/${workspaceId}/boxes/shape%3AA/communication`
    const payload={to:'shape:B',kind:'handoff',message:'HTTP verification',requestId:'same-http-request'}
    const first=await app.app.inject({method:'POST',url,payload})
    const duplicate=await app.app.inject({method:'POST',url,payload})
    assert.equal(first.statusCode,200)
    assert.equal(first.json().delivery.id,duplicate.json().delivery.id)
    assert.equal((await app.app.inject({method:'POST',url,payload:{...payload,message:''}})).statusCode,400)
    const counts=await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/communication-counts`})
    assert.equal(counts.json().counts['shape:B'],1)
  })
  it('routes pair-composer sends under either identity, retains recipient context, and rechecks arrow permissions on retry',async()=>{
    write(graph('arrow','arrow'))
    const send=(sender:string,to:string,kind:'message'|'handoff',message:string,requestId:string)=>app.app.inject({
      method:'POST',url:`/api/workspaces/${workspaceId}/boxes/${sender}/communication`,payload:{to,kind,message,requestId},
    })
    const message=await send('shape:A','shape:B','message','Composer message','composer-message')
    assert.equal(message.statusCode,200)
    await status(message.json().delivery.id,'delivered')
    const duplicate=await send('shape:A','shape:B','message','Composer message','composer-message')
    assert.equal(duplicate.json().delivery.id,message.json().delivery.id)
    assert.equal(duplicate.json().delivery.status,'delivered')
    assert.equal(calls.length,1)
    const handoff=await send('shape:B','shape:A','handoff','Composer handoff','composer-handoff')
    assert.equal(handoff.statusCode,200)
    await status(handoff.json().delivery.id,'delivered')
    assert.deepEqual(calls.map(call=>[call.ctx.session.boxId,call.text]),[['shape:B','Composer message'],['shape:A','Composer handoff']])
    assert.match(calls[0]!.context.combinedMarkdown,/cobalt[\s\S]*Requirements for shape:B/)
    assert.doesNotMatch(calls[0]!.context.combinedMarkdown,/amber|Requirements for shape:A/)
    assert.match(calls[1]!.context.combinedMarkdown,/amber[\s\S]*Requirements for shape:A/)
    assert.doesNotMatch(calls[1]!.context.combinedMarkdown,/cobalt|Requirements for shape:B/)
    write(graph())
    const rejected=await send('shape:B','shape:A','handoff','Preserved draft','composer-retry')
    assert.equal(rejected.statusCode,409)
    assert.equal(calls.length,2)
    write(graph('arrow','arrow'))
    const retried=await send('shape:B','shape:A','handoff','Preserved draft','composer-retry')
    assert.equal(retried.statusCode,200)
    await status(retried.json().delivery.id,'delivered')
    const conversation=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B')
    assert.deepEqual(conversation.entries.map(entry=>[entry.delivery.fromBoxId,entry.delivery.toBoxId,entry.delivery.kind]),[
      ['shape:A','shape:B','message'],['shape:B','shape:A','handoff'],['shape:B','shape:A','handoff'],
    ])
    assert.ok(conversation.entries.every(entry=>entry.delivery.origin==='user'&&entry.results.length===1))
  })
  it('shows only this pair’s requests and their recipient results in both directions',async()=>{
    write(graph('arrow','arrow'))
    handler=(_ctx,sink,text)=>queueMicrotask(()=>{sink.message(`Reply to ${text}`);sink.status('idle')})
    const privateTurn=async(text:string)=>{
      const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'Reviewer',color:'violet'})
      const done=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='session.status'&&event.sessionId===session.id&&event.status==='idle'){off();resolve()}})})
      app.ctx.sessions.send(session.id,text);await done
    }
    await privateTurn('PRIVATE_BEFORE')
    const first=enqueue('PAIR_HANDOFF','handoff');await status(first.id,'delivered')
    await privateTurn('PRIVATE_AFTER')
    const reverse=app.ctx.communications.enqueue(workspaceId,'shape:B',{to:'shape:A',kind:'message',message:'PAIR_REPLY'},'user','reverse-pair')
    await status(reverse.id,'delivered')
    write([box('shape:C'),{...arrow(),id:'shape:C-link'},
      {...binding('start','shape:C'),id:'binding:C-start',fromId:'shape:C-link'},
      {...binding('end','shape:B'),id:'binding:C-end',fromId:'shape:C-link'}])
    const unrelated=app.ctx.communications.enqueue(workspaceId,'shape:C',{to:'shape:B',kind:'message',message:'OTHER_AGENT_SECRET'},'user','other-pair')
    await status(unrelated.id,'delivered')
    const response=await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:B`})
    assert.equal(response.statusCode,200)
    const result=response.json()
    assert.deepEqual(result.entries.map((entry:any)=>entry.delivery.id),[first.id,reverse.id])
    assert.deepEqual(result.entries.map((entry:any)=>entry.results.map((reply:any)=>reply.content)),[['Reply to PAIR_HANDOFF'],['Reply to PAIR_REPLY']])
    assert.doesNotMatch(response.body,/PRIVATE_BEFORE|PRIVATE_AFTER|OTHER_AGENT_SECRET|Requirements for/)
    assert.equal(result.nextBefore,null)
    assert.deepEqual(app.ctx.communications.conversation(workspaceId,'shape:B','shape:A').entries.map(entry=>entry.delivery.id),[first.id,reverse.id])
    const saved=app.ctx.sessionRepo.listMessages(calls[1]!.ctx.session.id).find(message=>message.content==='Reply to PAIR_HANDOFF')!
    assert.equal(saved.deliveryId,first.id)
    assert.equal(saved.peer,undefined)
  })
  it('backfills legacy replies at peer-turn boundaries without including ordinary chat or another workspace',async()=>{
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'Reviewer',color:'violet'})
    const delivery=enqueue('Historical handoff','handoff');await status(delivery.id,'delivered')
    const now=Date.now()
    app.ctx.sessionRepo.addMessage({id:'private-user',sessionId:session.id,role:'user',content:'PRIVATE_CHAT',createdAt:now})
    app.ctx.sessionRepo.addMessage({id:'private-reply',sessionId:session.id,role:'agent',content:'PRIVATE_RESULT',createdAt:now})
    const other=app.ctx.workspaces.create('Other results')
    const foreign=app.ctx.sessionRepo.create({id:'foreign-session',workspaceId:other.id,boxId:'shape:B',title:'B',color:'violet',cliProvider:null})
    app.ctx.sessionRepo.addMessage({id:'foreign-user',sessionId:foreign.id,role:'user',content:'Forged peer',createdAt:now,peer:{deliveryId:delivery.id,fromBoxId:'shape:A',fromTitle:'A',kind:'handoff'}})
    app.ctx.sessionRepo.addMessage({id:'foreign-output',sessionId:foreign.id,role:'agent',content:'FOREIGN_RESULT',createdAt:now})
    // Recreate the actual v5 schema before exercising all later migrations.
    const latestVersion = runMigrations(app.ctx.db)
    app.ctx.db.exec("DROP INDEX one_selected_session_per_box; DROP INDEX sessions_box; ALTER TABLE agent_sessions DROP COLUMN selected; ALTER TABLE agent_sessions DROP COLUMN conversation_title; CREATE UNIQUE INDEX one_active_session_per_box ON agent_sessions(workspace_id,box_id) WHERE status='active';")
    app.ctx.db.exec('DROP TABLE task_action_receipts; DROP TABLE project_tasks; DROP TABLE agent_roles; DROP TABLE role_presets;')
    app.ctx.db.exec('ALTER TABLE messages DROP COLUMN prompt_receipt_json;')
    app.ctx.db.exec('DROP TABLE project_chat_replies; DROP INDEX project_chat_deliveries; ALTER TABLE agent_deliveries DROP COLUMN project_chat_id; DROP TABLE project_chat_messages;')
    app.ctx.db.exec('ALTER TABLE workspaces DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile; ALTER TABLE agent_sessions DROP COLUMN hermes_profile_key; ALTER TABLE agent_sessions DROP COLUMN hermes_history_after; ALTER TABLE agent_context_captures DROP COLUMN hermes_profile; ALTER TABLE workspaces DROP COLUMN hermes_model; DROP TABLE bridge_receipts; DROP TABLE dashboard_widgets; DROP TABLE dashboards;')
    app.ctx.db.exec('DROP TABLE native_controls; DROP TABLE widget_action_runs; ALTER TABLE agent_sessions DROP COLUMN context_usage_json; DROP TABLE subagent_tasks; DROP TABLE widget_covers; DROP TABLE widgets; DROP TABLE agent_context_captures; ALTER TABLE agent_deliveries DROP COLUMN source_request_id; DROP INDEX messages_delivery; DROP INDEX agent_deliveries_pair; ALTER TABLE messages DROP COLUMN delivery_id; PRAGMA user_version=5;')
    assert.equal(runMigrations(app.ctx.db),latestVersion)
    assert.equal(runMigrations(app.ctx.db),latestVersion)
    const result=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B')
    assert.deepEqual(result.entries[0]!.results.map(reply=>reply.content),['Done'])
    assert.equal(app.ctx.sessionRepo.listMessages(session.id).find(message=>message.id==='private-reply')?.deliveryId,undefined)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_CHAT|PRIVATE_RESULT|FOREIGN_RESULT/)
  })
  it('paginates pair history without losing same-time deliveries or accepting another pair’s cursor',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const ids:string[]=[]
    for(let i=0;i<65;i++) {
      const delivery=enqueue(`Exchange ${i}`);ids.push(delivery.id)
      app.ctx.communications.cancel(workspaceId,'shape:A',delivery.id)
    }
    app.ctx.db.prepare('UPDATE agent_deliveries SET created_at=1,updated_at=1 WHERE workspace_id=?').run(workspaceId)
    const first=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B')
    const second=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B',first.nextBefore!)
    const third=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B',second.nextBefore!)
    assert.deepEqual([...third.entries,...second.entries,...first.entries].map(entry=>entry.delivery.id),ids)
    assert.equal(third.nextBefore,null)
    assert.equal(first.entries.length,30)
    assert.throws(()=>app.ctx.communications.conversation(workspaceId,'shape:A','shape:B','unknown'),/cursor not found/)
    assert.throws(()=>app.ctx.communications.conversation(workspaceId,'shape:A','shape:A'),/two different/)
    const other=app.ctx.workspaces.create('Other pair')
    app.ctx.canvas.applyChanges(other.id,{schema:{},put:[box('shape:A'),box('shape:B')],removed:[]})
    assert.equal(app.ctx.communications.conversation(other.id,'shape:A','shape:B').entries.length,0)
    assert.throws(()=>app.ctx.communications.conversation(other.id,'shape:A','shape:B',ids[0]),/cursor not found/)
    assert.equal((await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/boxes/shape:A/conversation/shape:missing`})).statusCode,404)
  })
  it('includes partial failed output and empty queued/cancelled exchanges without borrowing other results',async()=>{
    handler=(_ctx,sink)=>queueMicrotask(()=>{sink.message('PARTIAL_REVIEW');sink.error?.('Review failed');sink.status('needs_attention')})
    const failed=enqueue('Fail this handoff','handoff');await status(failed.id,'failed')
    const queued=enqueue('Waiting'),cancelled=enqueue('Cancel this')
    app.ctx.communications.cancel(workspaceId,'shape:A',cancelled.id)
    const result=app.ctx.communications.conversation(workspaceId,'shape:A','shape:B')
    assert.deepEqual(result.entries.map(entry=>[entry.delivery.status,entry.results.map(reply=>reply.content)]),[['failed',['PARTIAL_REVIEW']],['queued',[]],['cancelled',[]]])
    assert.equal(result.entries[1]!.delivery.id,queued.id)
  })
  it('captures dispatch-time context after queueing and keeps it immutable across later context edits',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const delivery=enqueue('Only this exact handoff text','handoff')
    assert.equal(app.ctx.contextInspection.inspect(workspaceId,'shape:B').captures.length,0)
    assert.equal(app.ctx.contextInspection.inspect(workspaceId,'shape:B').comparison,null)
    assert.equal(app.ctx.contextInspection.delivery(workspaceId,'shape:A','shape:B',delivery.id).recipientCaptures.length,0)
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Recipient pane: cobalt-v2')
    handler=(ctx,sink)=>queueMicrotask(()=>{ctx.capturePrompt?.(calls.at(-1)!.prompt,false);sink.message('Done');sink.status('idle')})
    app.ctx.communications.pause(workspaceId,'shape:B',false)
    await status(delivery.id,'delivered')
    const inspection=app.ctx.contextInspection.inspect(workspaceId,'shape:B'),capture=app.ctx.contextInspection.get(workspaceId,'shape:B',inspection.captures[0]!.id)
    assert.deepEqual(capture.context,calls[0]!.context)
    assert.equal(capture.prompt,calls[0]!.prompt)
    assert.equal(capture.requestText,delivery.content)
    assert.equal(capture.deliveryId,delivery.id)
    assert.equal(capture.hasPrompt,true)
    app.ctx.workspaces.writeContext(workspaceId,'Project changed after dispatch')
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Recipient pane: cobalt-v3')
    assert.match(app.ctx.contextInspection.inspect(workspaceId,'shape:B').current!.combinedMarkdown,/Project changed[\s\S]*cobalt-v3/)
    const responseDiff=await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/boxes/shape:B/context-inspection`})
    assert.equal(responseDiff.statusCode,200)
    assert.equal(responseDiff.json().comparison.capture.id,capture.id)
    assert.ok(responseDiff.json().comparison.changes.sources.some((source:any)=>source.scope==='pane'&&source.kind==='changed'))
    assert.match(app.ctx.contextInspection.get(workspaceId,'shape:B',capture.id).context.combinedMarkdown,/coral[\s\S]*cobalt-v2/)
    assert.doesNotMatch(capture.context.combinedMarkdown,/amber|Requirements for shape:A/)
    // Prompt receipts are write-once even if a callback repeats unexpectedly.
    app.ctx.contextInspection.prompt(workspaceId,'shape:B',capture.id,'Changed prompt',true)
    assert.equal(app.ctx.contextInspection.get(workspaceId,'shape:B',capture.id).prompt,capture.prompt)
    const response=await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/boxes/shape:A/deliveries/${delivery.id}/context`})
    assert.equal(response.statusCode,200)
    assert.equal(response.json().delivery.content,delivery.content)
    assert.equal(response.json().senderCapture,null)
    assert.equal(response.json().recipientCaptures[0].id,capture.id)
    write([box('shape:C')])
    assert.equal((await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/boxes/shape:C/deliveries/${delivery.id}/context`})).statusCode,404)
    const other=app.ctx.workspaces.create('Private context')
    assert.throws(()=>app.ctx.contextInspection.get(other.id,'shape:B',capture.id),/not found/)
    assert.throws(()=>app.ctx.contextInspection.get(workspaceId,'shape:A',capture.id),/not found/)
  })
  it('separates an agent-generated handoff’s sender context from the exact forwarded text and recipient context',async()=>{
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:A',title:'Sender',color:'violet'})
    handler=(ctx,sink)=>queueMicrotask(()=>{
      ctx.capturePrompt?.(calls.at(-1)!.prompt,false)
      sink.message(ctx.session.boxId==='shape:A'?`Delegating.\n${action(ctx,'shape:B')}`:'Complete')
      sink.status('idle')
    })
    const done=new Promise<AgentDelivery>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='agent.delivery'&&event.delivery.status==='delivered'){off();resolve(event.delivery)}})})
    app.ctx.sessions.send(session.id,'PRIVATE_ORIGINAL_REQUEST: delegate only the specific peer task')
    const delivery=await done
    const audit=app.ctx.contextInspection.delivery(workspaceId,'shape:A','shape:B',delivery.id)
    assert.ok(audit.senderCapture)
    const sender=app.ctx.contextInspection.get(workspaceId,'shape:A',audit.senderCapture.id)
    const recipient=app.ctx.contextInspection.get(workspaceId,'shape:B',audit.recipientCaptures[0]!.id)
    assert.match(sender.context.combinedMarkdown,/amber[\s\S]*Requirements for shape:A/)
    assert.match(sender.requestText,/PRIVATE_ORIGINAL_REQUEST/)
    assert.equal(delivery.content,'Continue the peer task')
    assert.equal(recipient.requestText,delivery.content)
    assert.match(recipient.prompt!,/cobalt[\s\S]*Requirements for shape:B/)
    assert.doesNotMatch(recipient.prompt!,/PRIVATE_ORIGINAL_REQUEST|amber|Requirements for shape:A/)
  })
  it('records each fallback attempt separately and leaves historical exchanges without invented captures',async()=>{
    app.ctx.quotas.list=async provider=>({provider,status:'available',checkedAt:Date.now(),groups:[]})
    const record=app.ctx.canvas.getRecord(workspaceId,'shape:B')!
    write([{...record,props:{...record['props'] as Record<string,unknown>,fallbackProvider:'claude',fallbackModel:'sonnet'}}])
    handler=(ctx,sink)=>queueMicrotask(()=>{
      if(ctx.session.cliProvider==='codex') {
        app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Pane changed before fallback')
        sink.error?.('Usage limit reached','quota');sink.status('needs_attention')
      }else{sink.message('Fallback complete');sink.status('idle')}
    })
    const delivery=enqueue('Continue using own context','handoff');await status(delivery.id,'delivered')
    const audit=app.ctx.contextInspection.delivery(workspaceId,'shape:A','shape:B',delivery.id)
    assert.deepEqual(audit.recipientCaptures.map(item=>item.provider),['codex','claude'])
    assert.equal(audit.recipientCaptures[0]!.requestId,audit.recipientCaptures[1]!.requestId)
    assert.match(app.ctx.contextInspection.get(workspaceId,'shape:B',audit.recipientCaptures[0]!.id).context.combinedMarkdown,/cobalt/)
    assert.match(app.ctx.contextInspection.get(workspaceId,'shape:B',audit.recipientCaptures[1]!.id).context.combinedMarkdown,/changed before fallback/)
    app.ctx.db.prepare('DELETE FROM agent_context_captures WHERE workspace_id=?').run(workspaceId)
    assert.deepEqual(app.ctx.contextInspection.delivery(workspaceId,'shape:A','shape:B',delivery.id),{senderCapture:null,recipientCaptures:[]})
  })
  it('compares against the most recent attempt rather than an older capture with the same timestamp',()=>{
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'Reviewer',color:'violet'})
    const first=app.ctx.contextInspection.capture(session,'first',undefined,'request',app.ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:B',app.ctx.canvas))
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Second captured rule')
    const second=app.ctx.contextInspection.capture(session,'second',undefined,'request',app.ctx.workspaces.resolveBoxEffectiveContext(workspaceId,'shape:B',app.ctx.canvas))
    app.ctx.db.prepare('UPDATE agent_context_captures SET captured_at=1 WHERE workspace_id=?').run(workspaceId)
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),'Current rule before next turn')
    const inspection=app.ctx.contextInspection.inspect(workspaceId,'shape:B')
    assert.equal(inspection.comparison!.capture.id,second)
    assert.notEqual(inspection.comparison!.capture.id,first)
    const removed=inspection.comparison!.changes.sources.flatMap(source=>source.chunks.filter(chunk=>chunk.kind==='removed').flatMap(chunk=>chunk.lines))
    assert.deepEqual(removed,['Second captured rule'])
    const secondSaved=app.ctx.contextInspection.get(workspaceId,'shape:B',second)
    app.ctx.workspaces.writeSubcontext(workspaceId,paneContextSlug('shape:recipient-pane'),secondSaved.context.subcontext!)
    assert.equal(app.ctx.contextInspection.inspect(workspaceId,'shape:B').comparison!.changes.sources.length,0)
  })
  it('restores arrow activity from durable history, keeps every pending delivery, and omits message bodies',async()=>{
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const first=enqueue('Private queued task','handoff'),second=enqueue('Second queued task')
    let response=await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/communication-activity`})
    assert.equal(response.statusCode,200)
    let body=response.json()
    assert.equal(body.routes.length,1)
    assert.equal(body.routes[0].queued,2)
    assert.equal(body.routes[0].active.id,first.id)
    assert.equal(body.counts['shape:B'],2)
    assert.doesNotMatch(response.body,/Private queued task|Second queued task|content|requirements/i)
    app.ctx.communications.cancel(workspaceId,'shape:A',second.id)
    handler=()=>{} // Keep the first delivery running long enough to inspect the snapshot.
    app.ctx.communications.pause(workspaceId,'shape:B',false)
    await status(first.id,'running')
    body=(await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/communication-activity`})).json()
    assert.equal(body.routes[0].running,1)
    assert.equal(body.routes[0].queued,0)
    assert.equal(body.routes[0].active.status,'running')
    calls[0]!.sink.message('Completed');calls[0]!.sink.status('idle')
    await status(first.id,'delivered')
    // A long history must not truncate an older pending delivery as box inbox history does.
    app.ctx.communications.pause(workspaceId,'shape:B',true)
    const waiting=enqueue('Still waiting')
    for(let i=0;i<105;i++) {
      const delivery=enqueue(`History ${i}`)
      app.ctx.communications.cancel(workspaceId,'shape:A',delivery.id)
    }
    body=(await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/communication-activity`})).json()
    assert.equal(body.routes[0].queued,1)
    assert.equal(body.routes[0].active.id,waiting.id)
    app.ctx.communications.cancel(workspaceId,'shape:A',waiting.id)
    body=(await app.app.inject({method:'GET',url:`/api/workspaces/${workspaceId}/communication-activity`})).json()
    assert.equal(body.routes[0].active,null)
    assert.equal(body.routes[0].latest.status,'cancelled')
    const other=app.ctx.workspaces.create('Unrelated')
    assert.deepEqual((await app.app.inject({method:'GET',url:`/api/workspaces/${other.id}/communication-activity`})).json(),{routes:[],counts:{}})
    assert.equal((await app.app.inject({method:'GET',url:'/api/workspaces/unknown/communication-activity'})).statusCode,404)
  })

  it('uses the recovered primary rather than starting the next inbox turn on fallback',async()=>{
    let exhausted=true
    app.ctx.quotas.list=async provider=>({provider,status:'available',checkedAt:Date.now(),groups:[{id:provider==='codex'?'codex':'all',label:'Account',windows:[{id:'5h',label:'5-hour',remainingPercent:provider==='codex'&&exhausted?0:100,resetsAt:Date.now()+60_000}]}]})
    const record=app.ctx.canvas.getRecord(workspaceId,'shape:B')!
    write([{...record,props:{...record['props'] as Record<string,unknown>,fallbackProvider:'claude',fallbackModel:'sonnet'}}])
    const {session}=app.ctx.sessions.open({workspaceId,boxId:'shape:B',title:'shape:B',color:'violet'})
    const finished=new Promise<void>(resolve=>{const off=app.ctx.bus.subscribe(event=>{if(event.type==='session.status'&&event.sessionId===session.id&&event.status==='idle'){off();resolve()}})})
    app.ctx.sessions.send(session.id,'Original user turn');await finished
    assert.equal(calls[0]?.ctx.session.cliProvider,'claude')
    exhausted=false
    const delivery=enqueue('Next inbox turn')
    await status(delivery.id,'delivered')
    assert.equal(calls[1]?.ctx.session.cliProvider,'codex')
    assert.equal(app.ctx.sessionRepo.get(session.id)?.usingFallback,false)
  })
})
