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
    fs.mkdirSync(path.join(project,'library','notes'),{recursive:true})
    fs.writeFileSync(path.join(project,'library','notes','example.md'),'# Synthetic example\n')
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
    assert.deepEqual(root.json().entries.map((file:{name:string})=>file.name),['Agent workspace','Project library'])
    const data=Buffer.from([0,1,128,255,42])
    assert.equal((await upload('library/notes/data.bin',data)).statusCode,201)
    const downloaded=await created.app.inject({url:`${base}/content?path=library/notes/data.bin`})
    assert.equal(downloaded.statusCode,200);assert.deepEqual(downloaded.rawPayload,data)
    assert.match(downloaded.headers['content-disposition'] as string,/attachment/)
    assert.equal((await upload('library/notes/data.bin',Buffer.from('replacement'))).statusCode,409)
    assert.deepEqual(fs.readFileSync(path.join(project,'library','notes','data.bin')),data)
    const listing=await created.app.inject({url:`${base}?path=library/notes`})
    assert.equal(listing.json().entries.length,2)
  })

  it('previews text safely and restricts unsupported and oversized previews',async()=>{
    fs.writeFileSync(path.join(project,'page.html'),'<script>alert("example")</script>')
    const preview=await created.app.inject({url:`${base}/content?path=agent-workspace/page.html&preview=1`})
    assert.equal(preview.statusCode,200)
    assert.match(preview.headers['content-type'] as string,/text\/plain/)
    assert.match(preview.headers['content-security-policy'] as string,/sandbox/)
    fs.writeFileSync(path.join(project,'large.txt'),Buffer.alloc(1024*1024+1))
    assert.equal((await created.app.inject({url:`${base}/content?path=agent-workspace/large.txt&preview=1`})).statusCode,413)
    fs.writeFileSync(path.join(project,'file.bin'),'example')
    assert.equal((await created.app.inject({url:`${base}/content?path=agent-workspace/file.bin&preview=1`})).statusCode,415)
    assert.equal((await created.app.inject({url:`${base}/content?path=library/notes`})).statusCode,400)
  })

  it('rejects traversal, hidden files, symlinks, unknown projects and disallowed origins',async()=>{
    for(const file of ['../outside.txt','notes/../../outside.txt','.env','/etc/passwd','notes\\file','link.txt','external/outside.txt','agent-workspace/../outside.txt','agent-workspace/.env','agent-workspace/link.txt','agent-workspace/external/outside.txt','library/../CONTEXT.md','library/.env','agent-workspace/library/notes/example.md']){
      assert.ok((await created.app.inject({url:`${base}/content?path=${encodeURIComponent(file)}`})).statusCode>=400,file)
      assert.ok((await upload(file,Buffer.from('example'))).statusCode>=400,file)
    }
    assert.equal(fs.readFileSync(path.join(home,'outside.txt'),'utf8'),'Outside project')
    assert.equal((await created.app.inject({url:'/api/workspaces/missing/files'})).statusCode,404)
    assert.equal((await created.app.inject({url:base,headers:{origin:'https://example.com'}})).statusCode,403)
  })

  it('enforces the upload limit and supports managed project folders',async()=>{
    const tooBig=await upload('library/large.bin',Buffer.alloc(25*1024*1024+1))
    assert.equal(tooBig.statusCode,413)
    assert.ok(!fs.existsSync(path.join(project,'library','large.bin')))
    const managed=created.ctx.workspaces.create('Managed file review')
    const listing=await created.app.inject({url:`/api/workspaces/${managed.id}/files`})
    assert.equal(listing.statusCode,200)
  })

  it('groups runtime files in a protected view without moving them',async()=>{
    fs.writeFileSync(path.join(project,'CONTEXT.md'),'# Synthetic context')
    fs.writeFileSync(path.join(project,'fetcher.mjs'),'export default {}')
    const listing=await created.app.inject({url:`${base}?path=agent-workspace`})
    assert.equal(listing.statusCode,200)
    assert.equal(listing.json().readOnly,true)
    assert.deepEqual(listing.json().entries.map((file:{name:string})=>file.name),['CONTEXT.md','fetcher.mjs'])
    assert.ok(listing.json().entries.every((file:{readOnly:boolean})=>file.readOnly))
    const preview=await created.app.inject({url:`${base}/content?path=agent-workspace/CONTEXT.md&preview=1`})
    assert.equal(preview.body,'# Synthetic context')
    assert.ok(fs.existsSync(path.join(project,'CONTEXT.md')))
    for (const file of ['agent-workspace','agent-workspace/CONTEXT.md','agent-workspace/new.md','library','']) {
      assert.equal((await upload(file,Buffer.from('replacement'))).statusCode,file ? 403 : 400)
      for (const method of ['POST','DELETE'] as const) {
        const response=await created.app.inject({method,url:`${base}${method==='POST'?'/folders':''}?path=${encodeURIComponent(file)}`})
        assert.ok(response.statusCode>=400,`${method} ${file}`)
      }
    }
    assert.equal(fs.readFileSync(path.join(project,'CONTEXT.md'),'utf8'),'# Synthetic context')
  })

  it('creates library folders, removes only user files or empty folders and preserves existing content',async()=>{
    const folder=await created.app.inject({method:'POST',url:`${base}/folders?path=library/references`})
    assert.equal(folder.statusCode,201)
    assert.equal((await created.app.inject({method:'POST',url:`${base}/folders?path=library/references`})).statusCode,409)
    assert.equal((await upload('library/references/guide.md',Buffer.from('# Guide'))).statusCode,201)
    const listing=await created.app.inject({url:`${base}?path=library/references`})
    assert.equal(listing.json().readOnly,false)
    assert.equal(listing.json().entries[0].readOnly,false)
    const remove=(file:string)=>created.app.inject({method:'DELETE',url:`${base}?path=${encodeURIComponent(file)}`})
    assert.equal((await remove('library/references')).statusCode,409)
    assert.equal((await remove('library/references/guide.md')).statusCode,204)
    assert.equal((await remove('library/references')).statusCode,204)
    assert.ok(fs.existsSync(path.join(project,'library','notes','example.md')))
  })

  it('opens an empty library without creating files and initializes it on first write',async()=>{
    fs.rmSync(path.join(project,'library'),{recursive:true})
    const listing=await created.app.inject({url:`${base}?path=library`})
    assert.equal(listing.statusCode,200)
    assert.deepEqual(listing.json().entries,[])
    assert.ok(!fs.existsSync(path.join(project,'library')))
    assert.equal((await upload('library/reference.md',Buffer.from('# Reference'))).statusCode,201)
    assert.equal(fs.readFileSync(path.join(project,'library','reference.md'),'utf8'),'# Reference')
  })

  it('rejects symlink libraries and unsafe folder or delete paths',async()=>{
    fs.rmSync(path.join(project,'library'),{recursive:true})
    fs.symlinkSync(home,path.join(project,'library'))
    assert.equal((await created.app.inject({url:`${base}?path=library`})).statusCode,403)
    assert.equal((await upload('library/new.txt',Buffer.from('example'))).statusCode,403)
    assert.equal((await created.app.inject({method:'POST',url:`${base}/folders?path=library/new`})).statusCode,403)
    for (const file of ['library/../outside.txt','library/.env','agent-workspace/../outside.txt','agent-workspace/.env']) {
      for (const method of ['POST','DELETE'] as const) {
        assert.equal((await created.app.inject({method,url:`${base}${method==='POST'?'/folders':''}?path=${encodeURIComponent(file)}`})).statusCode,400)
      }
    }
    assert.equal(fs.readFileSync(path.join(home,'outside.txt'),'utf8'),'Outside project')
  })
})
