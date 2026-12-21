import { z } from 'zod'
import { TaskActionSchema, type TaskAction } from '@canvyard/shared'

/** Board actions use the same successful-turn boundary as peer and widget actions. */
export function parseTaskActions(output:string,requestId:string):{text:string;actions:TaskAction[];errors:string[]} {
  const actions:TaskAction[]=[],errors:string[]=[]
  const normalized=output.replace(/\r\n/g,'\n')
  let text=normalized.replace(/^```agentcanvas-task\s*\n([\s\S]*?)^```[ \t]*$/gm,(_block,json:string)=>{
    try{
      const {requestId:actual,...raw}=z.looseObject({requestId:z.string().min(1)}).parse(JSON.parse(json))
      if(actual!==requestId)throw new Error('Stale request')
      actions.push(TaskActionSchema.parse(raw))
    }catch{errors.push('Invalid or stale task action. Use this turn’s requestId and the current task revision.')}
    return ''
  }).trim()
  if(/^```agentcanvas-task\b/m.test(text)){
    errors.push('Incomplete task action.')
    text=text.replace(/^```agentcanvas-task[^\n]*\n[\s\S]*$/gm,'').trim()
  }
  const keys=actions.filter(action=>action.action==='create').map(action=>action.key)
  if(actions.length>5||new Set(keys).size!==keys.length)errors.push('Use at most five task actions per turn, with unique create keys.')
  return {text,actions:errors.length?[]:actions,errors}
}
