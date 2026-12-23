import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { CreateProjectTaskSchema, UpdateProjectTaskSchema, RolePresetInputSchema, type CollaborationState } from '@canvyard/shared'
import type { AppContext } from '../context'
import { parseWith } from '../validation'

const revisionSchema=z.object({expectedRevision:z.number().int().positive()}).strict()
export function registerCollaborationRoutes(app:FastifyInstance,ctx:AppContext):void {
  app.get('/api/roles',()=>({roles:ctx.roles.list()}))
  app.post('/api/roles',(req,reply)=>{
    reply.code(201)
    return {role:ctx.roles.create(parseWith(RolePresetInputSchema,req.body))}
  })
  app.patch<{Params:{roleId:string}}>('/api/roles/:roleId',req=>{
    const {expectedRevision,...input}=parseWith(RolePresetInputSchema.extend({expectedRevision:z.number().int().positive()}).strict(),req.body)
    return {role:ctx.roles.update(req.params.roleId,input,expectedRevision)}
  })
  app.delete<{Params:{roleId:string}}>('/api/roles/:roleId',(req,reply)=>{
    const {expectedRevision}=parseWith(revisionSchema,req.body)
    ctx.roles.delete(req.params.roleId,expectedRevision)
    return reply.code(204).send()
  })
  app.get<{Params:{id:string}}>('/api/workspaces/:id/roles',req=>{
    ctx.workspaces.require(req.params.id)
    return {roles:ctx.roles.list(req.params.id)}
  })
  app.post<{Params:{id:string}}>('/api/workspaces/:id/roles',(req,reply)=>{
    ctx.workspaces.require(req.params.id)
    reply.code(201)
    return {role:ctx.roles.create(parseWith(RolePresetInputSchema,req.body),req.params.id)}
  })
  app.patch<{Params:{id:string;roleId:string}}>('/api/workspaces/:id/roles/:roleId',req=>{
    ctx.workspaces.require(req.params.id)
    const {expectedRevision,...input}=parseWith(RolePresetInputSchema.extend({expectedRevision:z.number().int().positive()}).strict(),req.body)
    return {role:ctx.roles.update(req.params.roleId,input,expectedRevision,req.params.id)}
  })
  app.delete<{Params:{id:string;roleId:string}}>('/api/workspaces/:id/roles/:roleId',(req,reply)=>{
    ctx.workspaces.require(req.params.id)
    const {expectedRevision}=parseWith(revisionSchema,req.body)
    ctx.roles.delete(req.params.roleId,expectedRevision,req.params.id)
    return reply.code(204).send()
  })
  app.get<{Params:{id:string}}>('/api/workspaces/:id/collaboration',(req):CollaborationState=>{
    const workspaceId=req.params.id
    ctx.workspaces.require(workspaceId)
    return {roles:ctx.roles.available(workspaceId),assignments:ctx.roles.assignments(workspaceId),tasks:ctx.tasks.list(workspaceId),agents:ctx.tasks.agents(workspaceId)}
  })
  app.put<{Params:{id:string;boxId:string}}>('/api/workspaces/:id/boxes/:boxId/role',req=>{
    ctx.workspaces.require(req.params.id)
    const {roleId}=parseWith(z.object({roleId:z.string().min(1).max(256).nullable()}).strict(),req.body)
    ctx.roles.assign(req.params.id,req.params.boxId,roleId)
    return {role:ctx.roles.forBox(req.params.id,req.params.boxId)??null}
  })
  app.get<{Params:{id:string}}>('/api/workspaces/:id/tasks',req=>{
    ctx.workspaces.require(req.params.id)
    return {tasks:ctx.tasks.list(req.params.id)}
  })
  app.post<{Params:{id:string}}>('/api/workspaces/:id/tasks',(req,reply)=>{
    ctx.workspaces.require(req.params.id)
    const {requestId,...fields}=parseWith(CreateProjectTaskSchema,req.body)
    reply.code(201)
    return {task:ctx.tasks.create(req.params.id,fields,requestId)}
  })
  app.patch<{Params:{id:string;taskId:string}}>('/api/workspaces/:id/tasks/:taskId',req=>{
    ctx.workspaces.require(req.params.id)
    return {task:ctx.tasks.update(req.params.id,req.params.taskId,parseWith(UpdateProjectTaskSchema,req.body))}
  })
  app.delete<{Params:{id:string;taskId:string}}>('/api/workspaces/:id/tasks/:taskId',(req,reply)=>{
    ctx.workspaces.require(req.params.id)
    ctx.tasks.delete(req.params.id,req.params.taskId,parseWith(revisionSchema,req.body).expectedRevision)
    return reply.code(204).send()
  })
  app.post<{Params:{id:string;taskId:string}}>('/api/workspaces/:id/tasks/:taskId/send',req=>{
    ctx.workspaces.require(req.params.id)
    const {requestId,expectedRevision}=parseWith(revisionSchema.extend({requestId:z.string().uuid()}).strict(),req.body)
    const task=ctx.tasks.readyToSend(req.params.id,req.params.taskId,expectedRevision)
    return {entry:ctx.projectChat.send(req.params.id,{
      requestId,text:`Work on shared task ${JSON.stringify(task.title)} (ID ${task.id}, revision ${task.revision}). Read its latest board state before updating it.\n\n${task.description}\n\nUpdate your task status explicitly and report the result. Task completion requires verified acceptance criteria.`,
      recipients:[task.ownerBoxId!],bindings:[],
    },true)}
  })
}
