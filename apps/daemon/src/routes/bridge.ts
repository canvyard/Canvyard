import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { nanoid } from 'nanoid'
import { CLI_PROVIDERS, REASONING_EFFORTS, HermesProfileSchema, type CanvasRecord } from '@canvyard/shared'
import type { AppContext } from '../context'
import { conflict, notFound } from '../errors'
import { parseWith } from '../validation'
import { listLocalAgents } from '../runtime/localAgents'
import { BridgeCaptureService, type CaptureRenderer } from '../services/BridgeCaptureService'

const id = z.string().min(1).max(256)
const requestId = z.string().uuid()
const projectInput = z.object({requestId, name:z.string().trim().min(1).max(120), projectDir:z.string().min(1).max(4096).optional(), context:z.string().max(100_000).optional()}).strict()
const agentInput = z.object({
  requestId, title:z.string().trim().min(1).max(120), provider:z.enum(CLI_PROVIDERS), model:z.string().max(256).default(''),
  hermesProfile:HermesProfileSchema.optional(),
  reasoningEffort:z.enum(REASONING_EFFORTS).or(z.literal('')).default(''), soul:z.string().max(20_000).default(''),
  roleId:id.optional(), frameId:id.optional(), x:z.number().finite().min(-100_000).max(100_000).optional(), y:z.number().finite().min(-100_000).max(100_000).optional(),
}).strict()

/** Local, deliberately bounded orchestration API. No generic HTTP, filesystem or secret access. */
export function registerBridgeRoutes(app:FastifyInstance, ctx:AppContext, renderer?:CaptureRenderer) {
  const captures = new BridgeCaptureService(ctx,renderer)
  app.addHook('onClose',async()=>{await captures.close()})
  function once<T>(key:string, payload:unknown, create:()=>T):T {
    return ctx.db.transaction(()=>{
      const text=JSON.stringify(payload)
      const previous=ctx.db.prepare<[string],{payload:string;result:string}>('SELECT payload,result FROM bridge_receipts WHERE request_id=?').get(key)
      if(previous){if(previous.payload!==text)throw conflict('This bridge request ID has a different payload.');return JSON.parse(previous.result) as T}
      const result=create()
      ctx.db.prepare('INSERT INTO bridge_receipts VALUES(?,?,?)').run(key,text,JSON.stringify(result))
      return result
    })()
  }
  const mainAgent=(workspaceId:string,boxId:string)=>{
    if(!ctx.projectChat.agents(workspaceId).some(agent=>agent.boxId===boxId))throw notFound('Main agent card')
    return ctx.canvas.getRecord(workspaceId,boxId)!
  }
  app.get('/api/bridge/discovery',()=>({
    name:'Canvyard',version:'1',projects:ctx.workspaces.list(),providers:listLocalAgents(),roles:ctx.roles.list(),dashboards:ctx.widgets.dashboards().dashboards,
    capabilities:['discover','create_project','create_agent','context','dispatch','results','stop','capture','add_to_dashboard'],
  }))
  app.get<{Params:{id:string}}>('/api/bridge/projects/:id',req=>{
    const workspace=ctx.workspaces.require(req.params.id)
    const records=ctx.canvas.getSnapshot(workspace.id).records
    const states=new Map(ctx.sessions.states(workspace.id).map(state=>[state.boxId,state]))
    return {workspace,roles:ctx.roles.available(workspace.id),agents:ctx.projectChat.agents(workspace.id).map(agent=>{
      const props=ctx.canvas.getRecord(workspace.id,agent.boxId)?.['props'] as Record<string,unknown>
      return {...agent,provider:props['provider'],model:props['model'],...states.get(agent.boxId),role:ctx.roles.forBox(workspace.id,agent.boxId)??null}
    }),frames:records.filter(record=>record['type']==='frame').map(record=>({id:record.id,props:record['props']})),
    widgets:ctx.widgets.list(workspace.id).widgets,tasks:ctx.tasks.list(workspace.id)}
  })
  app.post('/api/bridge/projects',(req,reply)=>{
    const input=parseWith(projectInput,req.body)
    const result=once(input.requestId,{operation:'project',...input},()=>{
      const workspace=ctx.workspaces.create(input.name,undefined,input.projectDir??null)
      if(input.context!==undefined)ctx.workspaces.writeContext(workspace.id,input.context)
      return {workspace}
    })
    const workspace=ctx.workspaces.require(result.workspace.id)
    ctx.bus.publish({type:'workspace.updated',workspace})
    return reply.code(201).send({workspace})
  })
  app.post<{Params:{id:string}}>('/api/bridge/projects/:id/agents',(req,reply)=>{
    const workspaceId=req.params.id
    ctx.workspaces.require(workspaceId)
    const input=parseWith(agentInput,req.body)
    const result=once(input.requestId,{operation:'agent',workspaceId,...input},()=>{
      if(input.frameId && ctx.canvas.getRecord(workspaceId,input.frameId)?.['type']!=='frame')throw notFound('Context frame')
      if(input.roleId && !ctx.roles.available(workspaceId).some(role=>role.id===input.roleId))throw notFound('Role')
      const snapshot=ctx.canvas.getSnapshot(workspaceId)
      const existing=snapshot.records.filter(record=>record['type']==='agent-box').length
      if(existing>=200)throw conflict('This project already has 200 agent cards.')
      const record:CanvasRecord={id:`shape:${nanoid(16)}`,typeName:'shape',type:'agent-box',parentId:input.frameId??'page:main',
        index:`a${Date.now()}${nanoid(5)}`,x:input.x??40+(existing%4)*350,y:input.y??40+Math.floor(existing/4)*290,
        rotation:0,isLocked:false,opacity:1,meta:{},props:{w:320,h:260,title:input.title,color:'violet',status:'idle',sessionId:'',lastPreview:'',
          hermesProfile:input.hermesProfile ?? '',fallbackHermesProfile:'',requirements:input.soul,provider:input.provider,model:input.model,reasoningEffort:input.reasoningEffort,fallbackProvider:'',fallbackModel:'',fallbackReasoningEffort:''}}
      ctx.canvas.applyChanges(workspaceId,{schema:snapshot.schema??{},put:[record],removed:[]})
      ctx.workspaces.writeSoul(workspaceId,record.id,input.soul,ctx.canvas)
      if(input.roleId)ctx.roles.assign(workspaceId,record.id,input.roleId)
      return {record:ctx.workspaces.withAgentSoul(workspaceId,record,ctx.canvas)}
    })
    // On retry publish the current record, never overwrite edits with the old receipt.
    const current=ctx.canvas.getRecord(workspaceId,result.record.id)
    if(!current)throw conflict('The previously created agent was removed. Use a new request ID to create another.')
    ctx.bus.publish({type:'canvas.changed',workspaceId,records:[ctx.workspaces.withAgentSoul(workspaceId,current,ctx.canvas)]})
    return reply.code(201).send({record:current})
  })
  app.get<{Params:{id:string;boxId:string}}>('/api/bridge/projects/:id/agents/:boxId/context',req=>{
    ctx.workspaces.require(req.params.id);mainAgent(req.params.id,req.params.boxId)
    return ctx.workspaces.resolveBoxEffectiveContext(req.params.id,req.params.boxId,ctx.canvas)
  })
  app.post<{Params:{id:string}}>('/api/bridge/projects/:id/dispatch',req=>{
    ctx.workspaces.require(req.params.id)
    const input=parseWith(z.object({requestId,text:z.string().trim().min(1).max(20_000),recipients:z.array(id).min(1).max(100)}).strict(),req.body)
    return {entry:ctx.projectChat.send(req.params.id,{...input,bindings:[]},true)}
  })
  app.get<{Params:{id:string;requestId:string}}>('/api/bridge/projects/:id/requests/:requestId',req=>{
    ctx.workspaces.require(req.params.id)
    const entry=ctx.projectChat.get(req.params.id,req.params.requestId)
    const terminal=entry.deliveries.every(item=>['delivered','failed','cancelled'].includes(item.delivery.status))
    const attention=entry.deliveries.flatMap(item=>ctx.sessions.listPrompts(req.params.id,item.delivery.toBoxId).prompts
      .filter(prompt=>prompt.status==='pending').map(prompt=>({boxId:item.delivery.toBoxId,kind:prompt.kind,title:prompt.title})))
    return {entry,terminal,attention}
  })
  app.post<{Params:{id:string;requestId:string}}>('/api/bridge/projects/:id/requests/:requestId/stop',async req=>{
    ctx.workspaces.require(req.params.id)
    const entry=ctx.projectChat.get(req.params.id,req.params.requestId)
    for(const item of entry.deliveries){
      const current=ctx.communications.get(item.delivery.id)
      if(current?.status==='queued')ctx.communications.cancel(req.params.id,current.toBoxId,current.id)
      else if(current?.status==='running'){
        const sessionId=ctx.sessions.projectDeliveryStream(current.id).sessionId
        if(sessionId)await ctx.sessions.stop(sessionId)
      }
    }
    return {entry:ctx.projectChat.get(req.params.id,req.params.requestId)}
  })
  app.post<{Params:{id:string}}>('/api/bridge/projects/:id/capture',async req=>{
    const input=parseWith(z.object({boxId:id.optional(),widgetId:id.optional(),width:z.number().int().min(320).max(1600).optional()}).strict()
      .refine(input=>!(input.boxId&&input.widgetId),{message:'Choose a box or a widget, not both.'})
      .refine(input=>input.width===undefined || Boolean(input.widgetId),{message:'Width is available for widget captures only.'}),req.body??{})
    return captures.capture(req.params.id,input)
  })
  app.post<{Params:{id:string;widgetId:string}}>('/api/bridge/projects/:id/widgets/:widgetId/dashboard',req=>{
    ctx.workspaces.require(req.params.id)
    const input=parseWith(z.object({expectedRevision:z.number().int().positive(),dashboardId:z.string().min(1).max(80).default('default')}).strict(),req.body)
    return ctx.db.transaction(()=>{
      const widget=ctx.widgets.get(req.params.id,req.params.widgetId)
      if(widget.revision!==input.expectedRevision)throw conflict('The widget changed. Inspect its latest revision before adding it to a dashboard.')
      if(widget.status==='pending' && (widget.fetcherScript || widget.actions.length))throw conflict('This widget includes backend code. Review and approve it in Canvyard before adding it through the bridge.')
      ctx.widgets.dashboard(input.dashboardId) // Validate the destination before publishing.
      const published=ctx.widgets.approve(req.params.id,widget.id,ctx.canvas.getSnapshot(req.params.id).schema??{})
      const pinned=ctx.widgets.setPinned(req.params.id,published.widget.id,true,undefined,input.dashboardId)
      return {widget:pinned,record:published.record,...ctx.widgets.widgetDashboards(req.params.id,published.widget.id)}
    })()
  })
  app.get<{Params:{captureId:string}}>('/api/bridge/captures/:captureId',async(req,reply)=>{
    const png=await captures.read(req.params.captureId)
    return reply.header('Cache-Control','no-store').type('image/png').send(png)
  })
}
