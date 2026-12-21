import { nanoid } from 'nanoid'
import {
  DEFAULT_BACKGROUND,
  paneContextSlug,
  type BackgroundStyle,
  type CanvasRecord,
  type EffectiveContext,
  type ListSubcontextsResponse,
  type SubcontextSummary,
  type Workspace,
  type ContextResponse,
} from '@canvyard/shared'
import fs from 'node:fs'
import path from 'node:path'
import type { CanvasRepo } from '../db/repos/canvas'
import type { WorkspaceRepo } from '../db/repos/workspaces'
import { slugify, type WorkspaceFs } from '../fs/workspaceFs'
import { notFound } from '../errors'
import { projectContextPath, readProjectContext, resolveProjectDirectory } from '../fs/localProjects'
import { readProjectEnv, writeProjectEnv } from '../fs/projectEnv'

export function deriveFrameSubcontextSlug(frameRecord: CanvasRecord): {
  slug: string
  frameName: string
} {
  const props =
    typeof frameRecord['props'] === 'object' && frameRecord['props'] !== null
      ? (frameRecord['props'] as Record<string, unknown>)
      : {}
  const meta =
    typeof frameRecord['meta'] === 'object' && frameRecord['meta'] !== null
      ? (frameRecord['meta'] as Record<string, unknown>)
      : {}
  const frameName = typeof props['name'] === 'string' && props['name'].trim() ? props['name'].trim() : 'Sub-Context'
  return { slug: paneContextSlug(frameRecord.id, meta['subcontextSlug']), frameName }
}

/** Coordinates the SQLite row and the on-disk directory of a workspace. */
export class WorkspaceService {
  constructor(
    private readonly repo: WorkspaceRepo,
    private readonly fs: WorkspaceFs,
    private readonly roleForBox?: (workspaceId: string, boxId: string) => EffectiveContext['rolePreset'],
  ) {}

  list(): Workspace[] {
    return this.repo.list()
  }

  require(id: string): Workspace {
    const ws = this.repo.get(id)
    if (!ws) throw notFound('Workspace')
    return ws
  }

  create(name: string, background: BackgroundStyle = DEFAULT_BACKGROUND, projectDir: string | null = null): Workspace {
    const resolved = projectDir === null ? null : resolveProjectDirectory(projectDir)
    const slug = this.uniqueSlug(slugify(name))
    this.fs.ensure(slug, name)
    return this.repo.create({ id: nanoid(12), slug, name, background, projectDir: resolved })
  }

  update(
    id: string,
    patch: { hermesProfile?: string | undefined; hermesModel?: string | undefined; name?: string | undefined; background?: BackgroundStyle | undefined; touchOpened?: boolean | undefined; projectDir?: string | null | undefined },
  ): Workspace {
    const normalized = patch.projectDir === undefined || patch.projectDir === null ? patch : { ...patch, projectDir: resolveProjectDirectory(patch.projectDir) }
    const updated = this.repo.update(id, normalized)
    if (!updated) throw notFound('Workspace')
    return updated
  }

  dirFor(ws: Workspace): string {
    return ws.projectDir ? resolveProjectDirectory(ws.projectDir) : this.fs.ensure(ws.slug, ws.name)
  }

  /** Delete app data only. Project files, including managed folders, are retained. */
  delete(id: string): void {
    this.require(id)
    this.repo.delete(id)
  }

  readContext(id: string): ContextResponse {
    const ws = this.require(id)
    if (ws.projectDir) {
      const directory = this.dirFor(ws)
      const projectSources = readProjectContext(directory)
      return { content: projectSources.find(file => file.name === 'CONTEXT.md')?.content ?? '', path: projectContextPath(directory, 'CONTEXT.md'), projectSources }
    }
    return { content: this.fs.readContext(ws.slug, ws.name), path: this.fs.contextPath(ws.slug) }
  }

  readEnv(id: string) {
    return readProjectEnv(this.dirFor(this.require(id)))
  }

  writeEnv(id: string, content: string) {
    return writeProjectEnv(this.dirFor(this.require(id)), content)
  }

  writeContext(id: string, content: string): ContextResponse {
    const ws = this.require(id)
    if (ws.projectDir) {
      const file = projectContextPath(this.dirFor(ws), 'CONTEXT.md')
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      try { fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, file) }
      finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) }
      return this.readContext(id)
    }
    this.fs.writeContext(ws.slug, content)
    return { content, path: this.fs.contextPath(ws.slug) }
  }

  listSubcontexts(id: string): ListSubcontextsResponse {
    const ws = this.require(id)
    const workspaceDir = this.dirFor(ws)
    return {
      workspaceDir,
      contextPath: ws.projectDir ? path.join(workspaceDir, 'CONTEXT.md') : this.fs.contextPath(ws.slug),
      subcontextsDir: this.fs.subcontextsDir(ws.slug),
      subcontexts: this.fs.listSubcontexts(ws.slug),
    }
  }

  readSubcontext(id: string, subSlug: string, frameName = 'Sub-Context'): SubcontextSummary {
    const ws = this.require(id)
    this.fs.ensure(ws.slug, ws.name)
    return this.fs.readSubcontext(ws.slug, subSlug, frameName, true)
  }

  writeSubcontext(id: string, subSlug: string, content: string): SubcontextSummary {
    const ws = this.require(id)
    this.fs.ensure(ws.slug, ws.name)
    return this.fs.writeSubcontext(ws.slug, subSlug, content)
  }

  ensurePaneFiles(id: string, records: CanvasRecord[]): void {
    for (const record of records) {
      if (record.typeName !== 'shape' || record['type'] !== 'frame') continue
      const { slug, frameName } = deriveFrameSubcontextSlug(record)
      this.readSubcontext(id, slug, frameName)
    }
  }

  readSoul(id: string, boxId: string, canvas: CanvasRepo): ContextResponse {
    const ws = this.require(id)
    const record = canvas.getRecord(id, boxId)
    if (record?.['type'] !== 'agent-box') throw notFound('Agent card')
    const props = record['props'] as Record<string, unknown> | undefined
    return this.fs.readSoul(ws.slug, boxId, typeof props?.['requirements'] === 'string' ? props['requirements'] : '')
  }

  writeSoul(id: string, boxId: string, content: string, canvas: CanvasRepo): ContextResponse {
    const ws = this.require(id)
    if (canvas.getRecord(id, boxId)?.['type'] !== 'agent-box') throw notFound('Agent card')
    return this.fs.writeSoul(ws.slug, boxId, content)
  }

  /** Preserve canvas edits and undo while leaving disk edits intact during moves/renames. */
  syncAgentSouls(id: string, records: CanvasRecord[], canvas: CanvasRepo): void {
    const ws = this.require(id)
    for (const record of records) {
      if (record.typeName !== 'shape' || record['type'] !== 'agent-box') continue
      const props = record['props'] as Record<string, unknown> | undefined
      const previous = canvas.getRecord(id, record.id)?.['props'] as Record<string, unknown> | undefined
      const content = typeof props?.['requirements'] === 'string' ? props['requirements'] : ''
      if (content !== (previous?.['requirements'] ?? '')) this.fs.writeSoul(ws.slug, record.id, content)
      else this.fs.readSoul(ws.slug, record.id, content)
    }
  }

  /** The canvas keeps a preview cache; the Markdown file supplies current instructions. */
  withAgentSoul(id: string, record: CanvasRecord, canvas: CanvasRepo): CanvasRecord {
    if (record.typeName !== 'shape' || record['type'] !== 'agent-box') return record
    const soul = this.readSoul(id, record.id, canvas)
    return { ...record, props: { ...record['props'] as object, requirements: soul.content } }
  }

  /**
   * Computes the combined Markdown context (`CONTEXT.md` + parent Frame `subcontexts/<slug>.md`)
   * inherited by an Agent card based on its current spatial parent on the canvas.
   */
  resolveBoxEffectiveContext(id: string, boxId: string, canvas: CanvasRepo): EffectiveContext {
    const ws = this.require(id)
    const workspaceDir = this.dirFor(ws)
    const root = this.readContext(id)
    const workspaceContextPath = root.path
    const workspaceContext = root.projectSources
      ? root.projectSources.map(file => `<!-- Project context: ${file.name} (${file.path}) -->\n${file.content.trimEnd()}`).join('\n\n---\n\n')
      : root.content

    const boxRecord = canvas.getRecord(ws.id, boxId)
    if (!boxRecord || boxRecord['type'] !== 'agent-box') throw notFound('Agent card')
    const boxProps = typeof boxRecord['props'] === 'object' && boxRecord['props'] !== null
      ? boxRecord['props'] as Record<string, unknown> : {}
    const agentName = typeof boxProps['title'] === 'string' && boxProps['title'].trim()
      ? boxProps['title'].trim() : 'Agent Session'
    const soul = this.readSoul(id, boxId, canvas)
    const agentRequirements = soul.content
    const rolePreset = this.roleForBox?.(id, boxId)
    const roleMarkdown = rolePreset ? `\n\n---\n\n## Role preset: ${rolePreset.name}\n\n${rolePreset.instructions}\n` : ''
    const agentMarkdown = roleMarkdown + (agentRequirements.trim()
      ? `\n\n---\n\n## Agent: ${agentName}\n\n### SOUL.md\n\n${agentRequirements.trimEnd()}\n`
      : '')
    let parentId = typeof boxRecord['parentId'] === 'string' ? boxRecord['parentId'] : null
    let parentRecord: CanvasRecord | null = null
    const visited = new Set<string>([boxId])
    while (parentId?.startsWith('shape:') && !visited.has(parentId)) {
      visited.add(parentId)
      const ancestor = canvas.getRecord(ws.id, parentId)
      if (!ancestor) break
      if (ancestor['type'] === 'frame') { parentRecord = ancestor; break }
      parentId = typeof ancestor['parentId'] === 'string' ? ancestor['parentId'] : null
    }

    if (parentRecord && parentRecord['type'] === 'frame') {
      const { slug: subSlug, frameName } = deriveFrameSubcontextSlug(parentRecord)
      const sub = this.fs.readSubcontext(ws.slug, subSlug, frameName, true)
      const combinedMarkdown = `${workspaceContext.trimEnd()}\n\n---\n\n<!-- Inherited from pane "${frameName}" (${sub.path}) -->\n${sub.content.trimEnd()}${agentMarkdown || '\n'}`
      return {
        ...(rolePreset ? { rolePreset } : {}),
        agentName,
        agentRequirements,
        agentSoulPath: soul.path,
        workspaceDir,
        workspaceContextPath,
        workspaceContext,
        ...(root.projectSources ? { projectSources: root.projectSources } : {}),
        frameId: parentRecord.id,
        frameName,
        subcontextSlug: sub.slug,
        subcontextPath: sub.path,
        subcontext: sub.content,
        combinedMarkdown,
      }
    }

    return {
      ...(rolePreset ? { rolePreset } : {}),
      agentName,
      agentRequirements,
      agentSoulPath: soul.path,
      workspaceDir,
      workspaceContextPath,
      workspaceContext,
      ...(root.projectSources ? { projectSources: root.projectSources } : {}),
      frameId: null,
      frameName: null,
      subcontextSlug: null,
      subcontextPath: null,
      subcontext: null,
      combinedMarkdown: `${workspaceContext.trimEnd()}${agentMarkdown || '\n'}`,
    }
  }

  /** Creates the default workspace on first run. */
  ensureDefault(): void {
    if (this.repo.count() === 0) this.create('My First Canvas')
  }

  private uniqueSlug(base: string): string {
    let slug = base
    for (let n = 2; this.repo.slugExists(slug) || this.fs.exists(slug); n++) slug = `${base}-${n}`
    return slug
  }
}
