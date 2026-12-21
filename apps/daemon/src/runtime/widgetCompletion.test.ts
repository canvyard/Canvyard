import assert from 'node:assert/strict'
import { it } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process'
import type { ServerMsg } from '@canvyard/shared'
import { createApp } from '../server'
import { loadConfig } from '../config'
import { CodexAppServerRuntime } from './CodexAppServerRuntime'

it('holds actual Codex final-answer deltas and messages until its later widget item is staged', { timeout: 5000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-widget-completion-'))
  const script = String.raw`
    import readline from 'node:readline';
    const emit = frame => console.log(JSON.stringify(frame));
    const notify = (method, extra) => emit({method, params: {threadId:'root', turnId:'turn', ...extra}});
    const message = (id, text) => {
      notify('item/started', {item:{id,type:'agentMessage',phase:'final_answer',text:''}});
      notify('item/agentMessage/delta', {itemId:id,delta:text});
      notify('item/completed', {item:{id,type:'agentMessage',phase:'final_answer',text}});
    };
    readline.createInterface({input:process.stdin}).on('line', line => {
      const frame = JSON.parse(line);
      if(frame.method === 'initialize') emit({id:frame.id,result:{}});
      if(frame.method === 'thread/start') emit({id:frame.id,result:{thread:{id:'root'}}});
      if(frame.method === 'turn/start') {
        emit({id:frame.id,result:{}});
        notify('turn/started', {turn:{id:'turn'}});
        notify('item/started', {item:{id:'check',type:'commandExecution',command:'node check-widget.mjs --key PRIVATE'}});
        notify('item/completed', {item:{id:'check',type:'commandExecution',exitCode:0}});
        message('summary', 'Built **Warsaw**. Review the preview.');
        const requestId = JSON.parse(frame.params.input[0].text.match(/widget requestId is ("[^"]+")/)[1]);
        setTimeout(() => {
          message('widget', '\x60\x60\x60agentcanvas-widget\n' + JSON.stringify({requestId,title:'Warsaw',icon:'🌡️',html:'<main>Warsaw</main>'}) + '\n\x60\x60\x60');
          notify('turn/completed', {turn:{id:'turn',status:'completed'}});
        }, 80);
      }
    });
  `
  const app = await createApp(loadConfig({ CANVYARD_HOME: path.join(directory, 'data') }), { runtimeFactory: { create: (ctx, sink) => new CodexAppServerRuntime(ctx, sink, {
    executable: process.execPath,
    spawn: (_command, _args, options) => spawn(process.execPath, ['--input-type=module', '-e', script], options as SpawnOptionsWithoutStdio),
  }) } })
  try {
    const workspace = app.ctx.workspaces.list()[0]!
    app.ctx.canvas.applyChanges(workspace.id, { schema: {}, put: [{ id: 'shape:weather', typeName: 'shape', type: 'agent-box', parentId: 'page:main', props: { title: 'Weather', provider: 'codex' } }], removed: [] })
    const session = app.ctx.sessions.open({ workspaceId: workspace.id, boxId: 'shape:weather', title: 'Weather', color: 'violet' }).session
    const events: ServerMsg[] = []
    let finalizing!: () => void, completed!: () => void
    const pending = new Promise<void>(resolve => { finalizing = resolve })
    const done = new Promise<void>(resolve => { completed = resolve })
    app.ctx.bus.subscribe(event => {
      events.push(event)
      if (event.type === 'session.activity' && event.activity.phase === 'finalizing') finalizing()
      if (event.type === 'agent.task.completed') completed()
    })
    app.ctx.sessions.send(session.id, 'Build a weather widget')
    await pending
    assert.ok(!app.ctx.sessions.history(session.id).messages.some(message => message.content.includes('Built')))
    assert.ok(!events.some(event => event.type === 'chat.stream' && event.text.includes('Built')))
    assert.equal(app.ctx.widgets.list(workspace.id).widgets.length, 0)
    await done
    assert.equal(app.ctx.widgets.list(workspace.id).widgets[0]!.status, 'pending')
    const previewIndex = events.findIndex(event => event.type === 'widget.updated')
    const replyIndex = events.findIndex(event => event.type === 'chat.message' && event.message.content.startsWith('Built'))
    assert.ok(replyIndex > previewIndex)
    assert.ok(events.findIndex(event => event.type === 'agent.task.completed') > replyIndex)
    assert.equal(app.ctx.sessions.states(workspace.id)[0]!.activity.steps![0]!.summary, 'Running check-widget.mjs')
    assert.equal(app.ctx.sessions.states(workspace.id)[0]!.activity.steps![0]!.state, 'completed')
    assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
  } finally {
    await app.app.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
