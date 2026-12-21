import { nanoid } from 'nanoid'
import { compareAgentContext } from '@canvyard/shared'
import type { AgentContextCapture, AgentContextCaptureSummary, AgentContextInspection, AgentSession, EffectiveContext } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import type { WorkspaceService } from './WorkspaceService'
import { notFound } from '../errors'

interface CaptureRow {
  id: string; box_id: string; request_id: string; delivery_id: string | null; provider: string | null
  hermes_profile:string; model: string; reasoning_effort: string; captured_at: number; has_prompt: number
}
const columns = 'hermes_profile,id,box_id,request_id,delivery_id,provider,model,reasoning_effort,captured_at,(prompt IS NOT NULL) AS has_prompt'
const summary = (row: CaptureRow): AgentContextCaptureSummary => ({ id:row.id,boxId:row.box_id,requestId:row.request_id,deliveryId:row.delivery_id,
  hermesProfile:row.hermes_profile,provider:row.provider,model:row.model,reasoningEffort:row.reasoning_effort,capturedAt:row.captured_at,hasPrompt:Boolean(row.has_prompt) })

export class ContextInspectionService {
  constructor(private readonly db:Db,private readonly workspaces:WorkspaceService,private readonly canvas:CanvasRepo,private readonly bus:EventBus) {}
  capture(session:AgentSession,requestId:string,deliveryId:string|undefined,requestText:string,context:EffectiveContext):string {
    const id=nanoid(16)
    this.db.prepare(`INSERT INTO agent_context_captures(id,workspace_id,session_id,box_id,request_id,delivery_id,provider,model,reasoning_effort,captured_at,context_json,request_text,hermes_profile)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,session.workspaceId,session.id,session.boxId,requestId,deliveryId??null,session.cliProvider,session.model??'',session.reasoningEffort??'',Date.now(),JSON.stringify(context),requestText,session.hermesProfile??'')
    this.bus.publish({type:'context.captured',workspaceId:session.workspaceId,boxId:session.boxId,captureId:id})
    return id
  }
  prompt(workspaceId:string,boxId:string,id:string,prompt:string,resuming:boolean):void {
    // Store exactly the string passed to the native CLI adapter, once per attempt.
    this.db.prepare('UPDATE agent_context_captures SET prompt=?,resuming=? WHERE id=? AND workspace_id=? AND box_id=? AND prompt IS NULL').run(prompt,resuming?1:0,id,workspaceId,boxId)
    this.bus.publish({type:'context.captured',workspaceId,boxId,captureId:id})
  }
  inspect(workspaceId:string,boxId:string):AgentContextInspection {
    this.workspaces.require(workspaceId)
    if(this.canvas.getRecord(workspaceId,boxId)?.['type']!=='agent-box')throw notFound('Agent card')
    let current:EffectiveContext|null=null,currentError:string|null=null
    try {current=this.workspaces.resolveBoxEffectiveContext(workspaceId,boxId,this.canvas)}
    catch(error){currentError=error instanceof Error?error.message:'Current context is unavailable'}
    const captures=this.db.prepare<[string,string],CaptureRow>(`SELECT ${columns} FROM agent_context_captures WHERE workspace_id=? AND box_id=? ORDER BY rowid DESC LIMIT 20`).all(workspaceId,boxId).map(summary)
    const latest=captures[0]
    const saved=latest&&current?this.db.prepare<[string,string,string],{context_json:string}>('SELECT context_json FROM agent_context_captures WHERE workspace_id=? AND box_id=? AND id=?').get(workspaceId,boxId,latest.id):null
    const comparison=latest&&saved&&current?{capture:latest,changes:compareAgentContext(JSON.parse(saved.context_json) as EffectiveContext,current)}:null
    return {current,currentError,captures,comparison}
  }
  get(workspaceId:string,boxId:string,id:string):AgentContextCapture {
    const row=this.db.prepare<[string,string,string],CaptureRow & {context_json:string;request_text:string;prompt:string|null;resuming:number|null}>(`SELECT ${columns},context_json,request_text,prompt,resuming FROM agent_context_captures WHERE workspace_id=? AND box_id=? AND id=?`).get(workspaceId,boxId,id)
    if(!row)throw notFound('Context capture')
    return {...summary(row),context:JSON.parse(row.context_json) as EffectiveContext,requestText:row.request_text,prompt:row.prompt,resuming:row.resuming===null?null:Boolean(row.resuming)}
  }
  delivery(workspaceId:string,fromBoxId:string,toBoxId:string,id:string):{senderCapture:AgentContextCaptureSummary|null;recipientCaptures:AgentContextCaptureSummary[]} {
    const row=this.db.prepare<[string,string,string,string],CaptureRow>(`SELECT ${columns} FROM agent_context_captures WHERE workspace_id=? AND box_id=?
      AND request_id=(SELECT source_request_id FROM agent_deliveries WHERE workspace_id=? AND id=?) ORDER BY rowid DESC LIMIT 1`).get(workspaceId,fromBoxId,workspaceId,id)
    const recipients=this.db.prepare<[string,string,string],CaptureRow>(`SELECT ${columns} FROM agent_context_captures WHERE workspace_id=? AND box_id=? AND delivery_id=? ORDER BY rowid`).all(workspaceId,toBoxId,id)
    return {senderCapture:row?summary(row):null,recipientCaptures:recipients.map(summary)}
  }
}
