import {
  BackgroundStyleSchema,
  DEFAULT_BACKGROUND,
  type BackgroundStyle,
  type Workspace,
} from '@canvyard/shared'
import type { Db } from '../connection'

interface WorkspaceRow {
  id: string
  slug: string
  name: string
  project_dir: string | null
  hermes_profile: string
  hermes_model: string
  background_json: string
  created_at: number
  updated_at: number
  last_opened_at: number | null
}

function parseBackground(json: string): BackgroundStyle {
  try {
    const parsed = BackgroundStyleSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : DEFAULT_BACKGROUND
  } catch {
    return DEFAULT_BACKGROUND
  }
}

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    projectDir: row.project_dir,
    background: parseBackground(row.background_json),
    hermesModel: row.hermes_model,
    hermesProfile: row.hermes_profile,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at,
  }
}

export interface NewWorkspace {
  id: string
  slug: string
  name: string
  background: BackgroundStyle
  projectDir?: string | null
}

export interface WorkspacePatch {
  hermesProfile?: string | undefined
  hermesModel?: string | undefined
  projectDir?: string | null | undefined
  name?: string | undefined
  background?: BackgroundStyle | undefined
  touchOpened?: boolean | undefined
}

export class WorkspaceRepo {
  constructor(private readonly db: Db) {}

  list(): Workspace[] {
    return this.db
      .prepare<[], WorkspaceRow>(
        `SELECT * FROM workspaces
         ORDER BY last_opened_at IS NULL, last_opened_at DESC, created_at ASC`,
      )
      .all()
      .map(toWorkspace)
  }

  get(id: string): Workspace | null {
    const row = this.db.prepare<[string], WorkspaceRow>('SELECT * FROM workspaces WHERE id = ?').get(id)
    return row ? toWorkspace(row) : null
  }

  slugExists(slug: string): boolean {
    return this.db.prepare<[string], { one: 1 }>('SELECT 1 AS one FROM workspaces WHERE slug = ?').get(slug) !== undefined
  }

  count(): number {
    return this.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM workspaces').get()?.n ?? 0
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
  }

  create(input: NewWorkspace, now = Date.now()): Workspace {
    this.db
      .prepare(
        `INSERT INTO workspaces (id, slug, name, project_dir, background_json, created_at, updated_at, last_opened_at)
         VALUES (@id, @slug, @name, @projectDir, @background_json, @now, @now, NULL)`,
      )
      .run({
        id: input.id,
        slug: input.slug,
        name: input.name,
        projectDir: input.projectDir ?? null,
        background_json: JSON.stringify(input.background),
        now,
      })
    const created = this.get(input.id)
    if (!created) throw new Error('Workspace insert failed')
    return created
  }

  update(id: string, patch: WorkspacePatch, now = Date.now()): Workspace | null {
    const existing = this.get(id)
    if (!existing) return null
    this.db
      .prepare(
        `UPDATE workspaces
         SET hermes_profile = @hermesProfile, hermes_model = @hermesModel, name = @name, project_dir = @projectDir, background_json = @background_json, updated_at = @now,
             last_opened_at = CASE WHEN @touch = 1 THEN @now ELSE last_opened_at END
         WHERE id = @id`,
      )
      .run({
        id,
        name: patch.name ?? existing.name,
        hermesModel: patch.hermesModel ?? existing.hermesModel ?? '',
        hermesProfile: patch.hermesProfile ?? existing.hermesProfile ?? '',
        projectDir: patch.projectDir === undefined ? existing.projectDir : patch.projectDir,
        background_json: JSON.stringify(patch.background ?? existing.background),
        touch: patch.touchOpened ? 1 : 0,
        now,
      })
    return this.get(id)
  }
}
