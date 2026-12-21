import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createApp } from './server'
import { loadConfig } from './config'

describe('project file browser', () => {
  let home: string
  let project: string
  let created: Awaited<ReturnType<typeof createApp>>
  let base: string
  beforeEach(async () => {
    home=fs.mkdtempSync(path.join(os.tmpdir(),'project-files-'))
    project=path.join(home,'project');fs.mkdirSync(project)
    fs.mkdirSync(path.join(project,'notes'))
    fs.writeFileSync(path.join(project,'notes','example.md'),'# Synthetic example\n')
    fs.writeFileSync(path.join(project,'.env'),'SECRET=synthetic')
    fs.writeFileSync(path.join(home,'outside.txt'),'Outside project')
    fs.symlinkSync(path.join(home,'outside.txt'),path.join(project,'link.txt'))
    fs.symlinkSync(home,path.join(project,'external'))
    created=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}))
    const workspace=created.ctx.workspaces.create('File review',undefined,project)
    base=`/api/workspaces/${workspace.id}/files`
  })
  afterEach(async () => {await created.app.close();fs.rmSync(home,{recursive:true,force:true})})
  const upload=(file: string,payload: Buffer)=>created.app.inject({method:'POST',url:`${base}?path=${encodeURIComponent(file)}`,headers:{'content-type':'application/octet-stream'},payload})

  it('lists nested files, uploads binary data, downloads exactly and never overwrites',async()=>{
    const root=await created.app.inject({url:base})
    assert.equal(root.statusCode,200)
    assert.deepEqual(root.json().entries.map((file:{name:string})=>file.name),['notes'])
    const data=Buffer.from([0,1,128,255,42])
    assert.equal((await upload('notes/data.bin',data)).statusCode,201)
    const downloaded=await created.app.inject({url:`${base}/content?path=notes/data.bin`})
    assert.equal(downloaded.statusCode,200);assert.deepEqual(downloaded.rawPayload,data)
    assert.match(downloaded.headers['content-disposition'] as string,/attachment/)
    assert.equal((await upload('notes/data.bin',Buffer.from('replacement'))).statusCode,409)
    assert.deepEqual(fs.readFileSync(path.join(project,'notes','data.bin')),data)
    const listing=await created.app.inject({url:`${base}?path=notes`})
    assert.equal(listing.json().entries.length,2)
  })

  it('previews text safely and restricts unsupported and oversized previews',async()=>{
    fs.writeFileSync(path.join(project,'page.html'),'<script>alert("example")</script>')
    const preview=await created.app.inject({url:`${base}/content?path=page.html&preview=1`})
    assert.equal(preview.statusCode,200)
    assert.match(preview.headers['content-type'] as string,/text\/plain/)
    assert.match(preview.headers['content-security-policy'] as string,/sandbox/)
    fs.writeFileSync(path.join(project,'large.txt'),Buffer.alloc(1024*1024+1))
    assert.equal((await created.app.inject({url:`${base}/content?path=large.txt&preview=1`})).statusCode,413)
    fs.writeFileSync(path.join(project,'file.bin'),'example')
    assert.equal((await created.app.inject({url:`${base}/content?path=file.bin&preview=1`})).statusCode,415)
    assert.equal((await created.app.inject({url:`${base}/content?path=notes`})).statusCode,400)
  })

  it('rejects traversal, hidden files, symlinks, unknown projects and disallowed origins',async()=>{
    for(const file of ['../outside.txt','notes/../../outside.txt','.env','/etc/passwd','notes\\file','link.txt','external/outside.txt']){
      assert.ok((await created.app.inject({url:`${base}/content?path=${encodeURIComponent(file)}`})).statusCode>=400,file)
      assert.ok((await upload(file,Buffer.from('example'))).statusCode>=400,file)
    }
    assert.equal(fs.readFileSync(path.join(home,'outside.txt'),'utf8'),'Outside project')
    assert.equal((await created.app.inject({url:'/api/workspaces/missing/files'})).statusCode,404)
    assert.equal((await created.app.inject({url:base,headers:{origin:'https://example.com'}})).statusCode,403)
  })

  it('enforces the upload limit and supports managed project folders',async()=>{
    const tooBig=await upload('large.bin',Buffer.alloc(25*1024*1024+1))
    assert.equal(tooBig.statusCode,413)
    assert.ok(!fs.existsSync(path.join(project,'large.bin')))
    const managed=created.ctx.workspaces.create('Managed file review')
    const listing=await created.app.inject({url:`/api/workspaces/${managed.id}/files`})
    assert.equal(listing.statusCode,200)
  })
})
