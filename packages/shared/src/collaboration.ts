import { z } from 'zod'

const id = z.string().min(1).max(256)
export const RolePresetInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  instructions: z.string().trim().min(1).max(20_000),
}).strict()
export type RolePresetInput = z.infer<typeof RolePresetInputSchema>
export interface RolePreset extends RolePresetInput {
  /** Null for a global role; otherwise limited to this project. */
  workspaceId: string | null
  id: string
  revision: number
  createdAt: number
  updatedAt: number
}
export interface RoleAssignment { boxId: string; roleId: string }

export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' }
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const TaskFieldsSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(8_000).default(''),
  status: z.enum(TASK_STATUSES).default('todo'),
  ownerBoxId: id.nullable().default(null),
  blockedBy: z.array(id).max(30).default([]),
}).strict()
export const CreateProjectTaskSchema = TaskFieldsSchema.extend({ requestId: z.string().uuid() }).strict()
export const UpdateProjectTaskSchema = z.object({
  expectedRevision: z.number().int().positive(),
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(8_000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  ownerBoxId: id.nullable().optional(),
  blockedBy: z.array(id).max(30).optional(),
}).strict()
export type TaskFields = z.infer<typeof TaskFieldsSchema>
export type CreateProjectTask = z.infer<typeof CreateProjectTaskSchema>
export type UpdateProjectTask = z.infer<typeof UpdateProjectTaskSchema>
export interface ProjectTask extends TaskFields {
  id: string
  workspaceId: string
  revision: number
  createdAt: number
  updatedAt: number
}
export interface CollaborationState {
  roles: RolePreset[]
  assignments: RoleAssignment[]
  tasks: ProjectTask[]
  agents: { boxId: string; title: string }[]
}

export const TaskActionSchema = z.discriminatedUnion('action', [
  TaskFieldsSchema.extend({ action: z.literal('create'), key: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }).strict(),
  UpdateProjectTaskSchema.extend({ action: z.literal('update'), taskId: id }).strict(),
])
export type TaskAction = z.infer<typeof TaskActionSchema>

export function taskBlockers(task: ProjectTask, tasks: ProjectTask[]): ProjectTask[] {
  return tasks.filter(candidate => task.blockedBy.includes(candidate.id) && candidate.status !== 'done')
}
