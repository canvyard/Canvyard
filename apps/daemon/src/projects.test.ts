import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { ContextResponse, LocalFolderResponse, WorkspaceResponse } from '@canvyard/shared'
import { createApp } from './server'
import { loadConfig } from './config'
import { LocalCliRuntime } from './runtime/LocalCliRuntime'
import { resolveProjectDirectory } from './fs/localProjects'

const RESUME_ID = '12345678-1234-1234-1234-123456789abc'

describe('local project workspaces', { timeout: 10_000 }, () => {
  let home: string
  let project: string
  let created: Awaited<ReturnType<typeof createApp>>
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-project-'))
    project = path.join(home, 'real project')
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Use the existing TypeScript code.\n')
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), 'Keep the API stable.\n')
    fs.writeFileSync(path.join(project, '.claude', 'CLAUDE.md'), 'Keep changes small.\n')
    fs.writeFileSync(path.join(project, 'CONTEXT.md'), 'Project marker: real-code.\n')
    fs.writeFileSync(path.join(project, '.env'), 'PRIVATE_VALUE=never-in-context')
    const script = path.join(home, 'cli.mjs')
    fs.writeFileSync(script, `
      let input = ''; for await (const chunk of process.stdin) input += chunk;
      const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
      emit({type:'thread.started',thread_id:'${RESUME_ID}'});
      if(input.includes('<user_request>\\n\\nwait-for-stop')) setInterval(() => {}, 1000);
      else { emit({type:'item.completed',item:{id:'reply',type:'agent_message',text:JSON.stringify({cwd:process.cwd(),input,args:process.argv.slice(2)})}}); emit({type:'turn.completed'}); }
    `)
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }), {
      runtimeFactory: { create: (ctx, sink) => new LocalCliRuntime(ctx, sink, {
        provider: 'codex', executable: process.execPath,
        spawn: (_command, args, options) => spawn(process.execPath, [script, ...args], options),
      }) },
    })
  })
  afterEach(async () => { await created.app.close(); fs.rmSync(home, { recursive: true, force: true }) })
  const create = async () => {
    const response = await created.app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Code', projectDir: project } })
    assert.equal(response.statusCode, 201)
    return response.json<WorkspaceResponse>().workspace
  }
  const addBox = (workspaceId: string) => {
    const pane = { id: 'shape:pane', typeName: 'shape', type: 'frame', parentId: 'page:main', props: { name: 'Frontend' } }
    const box = { id: 'shape:agent', typeName: 'shape', type: 'agent-box', parentId: pane.id, props: { title: 'Reviewer', provider: 'codex', requirements: 'Agent marker: careful-review.' } }
    created.ctx.canvas.applyChanges(workspaceId, { schema: {}, put: [pane, box], removed: [] })
    return box
  }
  const run = async (sessionId: string) => {
    const done = new Promise<void>(resolve => { const off = created.ctx.bus.subscribe(event => { if (event.type === 'session.status' && event.sessionId === sessionId && event.status !== 'working') { off(); resolve() } }) })
    created.ctx.sessions.send(sessionId, 'Report context.')
    await done
    return JSON.parse(created.ctx.sessions.history(sessionId).messages.at(-1)!.content) as { cwd: string; input: string; args: string[] }
  }

  it('browses local folders and rejects invalid paths without creating them', async () => {
    const response = await created.app.inject({ url: `/api/local-folders?path=${encodeURIComponent(home)}` })
    assert.equal(response.statusCode, 200)
    assert.ok(response.json<LocalFolderResponse>().folders.some(folder => folder.name === 'real project'))
    assert.equal(resolveProjectDirectory('~'), fs.realpathSync(os.homedir()))
    for (const invalid of ['relative/path', path.join(home, 'missing'), path.join(project, 'AGENTS.md')]) {
      const result = await created.app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'Invalid', projectDir: invalid } })
      assert.equal(result.statusCode, 400)
    }
    assert.ok(!fs.existsSync(path.join(home, 'missing')))
  })

  it('keeps existing project Markdown intact and reads current files plus pane rules and requirements', async () => {
    const original = fs.readdirSync(project)
    const workspace = await create()
    assert.equal(workspace.projectDir, fs.realpathSync(project))
    assert.deepEqual(fs.readdirSync(project), original)
    const box = addBox(workspace.id)
    const initial = created.ctx.workspaces.resolveBoxEffectiveContext(workspace.id, box.id, created.ctx.canvas)
    assert.deepEqual(initial.projectSources?.map(file => file.name), ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CONTEXT.md'])
    assert.doesNotMatch(initial.combinedMarkdown, /never-in-context/)
    assert.match(initial.combinedMarkdown, /existing TypeScript[\s\S]*API stable[\s\S]*changes small[\s\S]*real-code[\s\S]*Frontend[\s\S]*careful-review/)
    fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Updated on disk: new-rules.')
    const { session } = created.ctx.sessions.open({ workspaceId: workspace.id, boxId: box.id, title: 'Reviewer', color: 'violet' })
    const reply = await run(session.id)
    assert.equal(reply.cwd, fs.realpathSync(project))
    assert.match(reply.input, /new-rules/)
    assert.match(reply.input, /careful-review/)
    assert.equal(fs.readFileSync(path.join(project, 'CONTEXT.md'), 'utf8'), 'Project marker: real-code.\n')
  })

  it('does not create CONTEXT.md on attach; an explicit save writes it to the selected project', async () => {
    fs.unlinkSync(path.join(project, 'CONTEXT.md'))
    const workspace = await create()
    const root = (await created.app.inject({ url: `/api/workspaces/${workspace.id}/context` })).json<ContextResponse>()
    assert.equal(root.content, '')
    assert.ok(!fs.existsSync(root.path))
    const saved = await created.app.inject({ method: 'PUT', url: `/api/workspaces/${workspace.id}/context`, payload: { content: 'New project notes.' } })
    assert.equal(saved.statusCode, 200)
    assert.equal(fs.readFileSync(path.join(project, 'CONTEXT.md'), 'utf8'), 'New project notes.')
  })

  it('keeps exact captured CLI context available when the current project folder becomes unavailable',async()=>{
    const workspace=await create(),box=addBox(workspace.id)
    const {session}=created.ctx.sessions.open({workspaceId:workspace.id,boxId:box.id,title:'Reviewer',color:'violet'})
    const reply=await run(session.id)
    const capture=created.ctx.contextInspection.inspect(workspace.id,box.id).captures[0]!
    const saved=created.ctx.contextInspection.get(workspace.id,box.id,capture.id)
    assert.equal(saved.prompt,reply.input)
    assert.equal(saved.resuming,false)
    assert.deepEqual(saved.context.projectSources?.map(file=>file.name),['AGENTS.md','CLAUDE.md','.claude/CLAUDE.md','CONTEXT.md'])
    fs.renameSync(project,`${project}-moved`)
    const response=await created.app.inject({method:'GET',url:`/api/workspaces/${workspace.id}/boxes/${box.id}/context-inspection`})
    assert.equal(response.statusCode,200)
    assert.equal(response.json().current,null)
    assert.equal(response.json().comparison,null)
    assert.ok(response.json().currentError)
    assert.equal(response.json().captures[0].id,capture.id)
    const historical=await created.app.inject({method:'GET',url:`/api/workspaces/${workspace.id}/boxes/${box.id}/context-captures/${capture.id}`})
    assert.equal(historical.statusCode,200)
    assert.equal(historical.json().prompt,reply.input)
  })

  it('persists project bindings, prevents changes during runs, and replaces old-cwd runtimes and resume IDs', async () => {
    const workspace = await create()
    const box = addBox(workspace.id)
    const { session } = created.ctx.sessions.open({ workspaceId: workspace.id, boxId: box.id, title: 'Reviewer', color: 'violet' })
    await run(session.id)
    assert.equal(created.ctx.sessionRepo.getResumeId(session.id), RESUME_ID)
    const next = path.join(home, 'next project')
    fs.mkdirSync(next)
    created.ctx.sessions.send(session.id, 'wait-for-stop')
    const blocked = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspace.id}`, payload: { projectDir: next } })
    assert.equal(blocked.statusCode, 409)
    assert.equal(created.ctx.workspaces.require(workspace.id).projectDir, fs.realpathSync(project))
    await created.ctx.sessions.stop(session.id)
    const changed = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspace.id}`, payload: { projectDir: next } })
    assert.equal(changed.statusCode, 200)
    assert.equal(created.ctx.sessionRepo.getResumeId(session.id), null)
    const reply = await run(session.id)
    assert.equal(reply.cwd, fs.realpathSync(next))
    assert.ok(!reply.args.includes('resume'))
    await created.app.close()
    created = await createApp(loadConfig({ CANVYARD_HOME: path.join(home, 'data') }))
    assert.equal(created.ctx.workspaces.require(workspace.id).projectDir, fs.realpathSync(next))
    const unlinked = await created.app.inject({ method: 'PATCH', url: `/api/workspaces/${workspace.id}`, payload: { projectDir: null } })
    assert.equal(unlinked.statusCode, 200)
    assert.equal(created.ctx.workspaces.require(workspace.id).projectDir, null)
    assert.notEqual(created.ctx.workspaces.dirFor(created.ctx.workspaces.require(workspace.id)), next)
  })

  it('does not read linked context outside the selected project', async () => {
    fs.writeFileSync(path.join(home, 'outside.md'), 'Outside context')
    fs.unlinkSync(path.join(project, 'CLAUDE.md'))
    fs.symlinkSync(path.join(home, 'outside.md'), path.join(project, 'CLAUDE.md'))
    const workspace = await create()
    const response = await created.app.inject({ url: `/api/workspaces/${workspace.id}/context` })
    assert.equal(response.statusCode, 400)
    assert.match(response.json<{ error: string }>().error, /outside the selected project/)
  })
})
