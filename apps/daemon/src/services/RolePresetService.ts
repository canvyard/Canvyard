import { nanoid } from 'nanoid'
import type { RolePreset, RolePresetInput, RoleAssignment } from '@canvyard/shared'
import type { Db } from '../db/connection'
import type { CanvasRepo } from '../db/repos/canvas'
import type { EventBus } from '../events/bus'
import { conflict, notFound } from '../errors'

interface Row { workspace_id: string | null; id: string; name: string; description: string; instructions: string; revision: number; created_at: number; updated_at: number }
const convert = (row: Row): RolePreset => ({ workspaceId: row.workspace_id, id: row.id, name: row.name, description: row.description, instructions: row.instructions, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at })

export class RolePresetService {
  constructor(private readonly db: Db, private readonly canvas: CanvasRepo, private readonly bus: EventBus) {}
  list(workspaceId: string | null = null): RolePreset[] {
    return this.db.prepare<[string | null], Row>('SELECT * FROM role_presets WHERE workspace_id IS ? ORDER BY name,id').all(workspaceId).map(convert)
  }
  available(workspaceId: string): RolePreset[] {
    return this.db.prepare<[string], Row>('SELECT * FROM role_presets WHERE workspace_id IS NULL OR workspace_id=? ORDER BY workspace_id,name,id').all(workspaceId).map(convert)
  }
  requireScoped(id: string, workspaceId: string | null): RolePreset {
    const role = this.require(id)
    if (role.workspaceId !== workspaceId) throw notFound('Role preset')
    return role
  }
  require(id: string): RolePreset {
    const row = this.db.prepare<[string], Row>('SELECT * FROM role_presets WHERE id=?').get(id)
    if (!row) throw notFound('Role preset')
    return convert(row)
  }
  create(input: RolePresetInput, workspaceId: string | null = null): RolePreset {
    if (this.list(workspaceId).length >= 100) throw conflict('The role library is full. Delete an unused role first.')
    const id = nanoid(16), now = Date.now()
    this.db.prepare('INSERT INTO role_presets(id,name,description,instructions,created_at,updated_at,workspace_id) VALUES(?,?,?,?,?,?,?)').run(id,input.name,input.description,input.instructions,now,now,workspaceId)
    this.bus.publish({ type: 'roles.updated' })
    return this.require(id)
  }
  update(id: string, input: RolePresetInput, revision: number, workspaceId: string | null = null): RolePreset {
    this.requireScoped(id, workspaceId)
    const result = this.db.prepare('UPDATE role_presets SET name=?,description=?,instructions=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?').run(input.name,input.description,input.instructions,Date.now(),id,revision)
    if (!result.changes) throw conflict('This role changed elsewhere. Reload it before saving.')
    this.bus.publish({ type: 'roles.updated' })
    return this.require(id)
  }
  delete(id: string, revision: number, workspaceId: string | null = null): void {
    this.requireScoped(id, workspaceId)
    if (!this.db.prepare('DELETE FROM role_presets WHERE id=? AND revision=?').run(id,revision).changes) throw conflict('This role changed elsewhere. Reload it before deleting.')
    this.bus.publish({ type: 'roles.updated' })
  }
  assignments(workspaceId: string): RoleAssignment[] {
    return this.db.prepare<[string], {box_id:string;role_id:string}>('SELECT box_id,role_id FROM agent_roles WHERE workspace_id=?').all(workspaceId).map(row => ({boxId:row.box_id,roleId:row.role_id}))
  }
  forBox(workspaceId: string, boxId: string): RolePreset | undefined {
    const row = this.db.prepare<[string,string], Row>('SELECT r.* FROM role_presets r JOIN agent_roles a ON a.role_id=r.id WHERE a.workspace_id=? AND a.box_id=? AND (r.workspace_id IS NULL OR r.workspace_id=a.workspace_id)').get(workspaceId,boxId)
    return row ? convert(row) : undefined
  }
  assign(workspaceId: string, boxId: string, roleId: string | null): void {
    const box = this.canvas.getRecord(workspaceId,boxId)
    if (box?.['type'] !== 'agent-box') throw notFound('Agent card')
    if ((box['meta'] as Record<string,unknown> | undefined)?.['nativeSubagent']) throw conflict('Native child instructions are controlled by their parent CLI.')
    if (roleId) {
      const role = this.require(roleId)
      if (role.workspaceId !== null && role.workspaceId !== workspaceId) throw notFound('Role preset in this project')
      this.db.prepare('INSERT INTO agent_roles(workspace_id,box_id,role_id) VALUES(?,?,?) ON CONFLICT(workspace_id,box_id) DO UPDATE SET role_id=excluded.role_id').run(workspaceId,boxId,roleId)
    } else this.db.prepare('DELETE FROM agent_roles WHERE workspace_id=? AND box_id=?').run(workspaceId,boxId)
    this.bus.publish({type:'collaboration.updated',workspaceId})
  }
  /** App-managed children inherit the same reusable role; native children retain CLI ownership. */
  inherit(workspaceId: string, parentBoxId: string, childBoxId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_roles(workspace_id,box_id,role_id) SELECT workspace_id,?,role_id FROM agent_roles WHERE workspace_id=? AND box_id=?').run(childBoxId,workspaceId,parentBoxId)
  }
}
