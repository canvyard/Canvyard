import {it} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createApp} from './server'
import {loadConfig} from './config'

it('serves the production SPA and assets on the daemon without masking API errors or exposing outside files',async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'canvyard-static-'))
  const webRoot=path.join(home,'web')
  fs.mkdirSync(webRoot)
  fs.writeFileSync(path.join(webRoot,'index.html'),'<!doctype html><title>Canvyard</title>')
  fs.writeFileSync(path.join(webRoot,'app.js'),'console.log("Canvyard")')
  fs.writeFileSync(path.join(home,'private.txt'),'must not be served')
  const {app}=await createApp(loadConfig({CANVYARD_HOME:path.join(home,'data')}),{webRoot})
  try{
    for(const url of ['/','/w/website','/dashboard']){
      const response=await app.inject(url)
      assert.equal(response.statusCode,200,response.body);assert.match(response.body,/<title>Canvyard/)
    }
    const asset=await app.inject('/app.js')
    assert.equal(asset.statusCode,200);assert.match(asset.headers['content-type']!,/javascript/)
    assert.equal((await app.inject('/api/health')).json().ok,true)
    assert.equal((await app.inject('/api/does-not-exist')).statusCode,404)
    assert.equal((await app.inject('/assets/missing.js')).statusCode,404)
    const outside=await app.inject('/%2e%2e/private.txt')
    assert.notEqual(outside.statusCode,200);assert.doesNotMatch(outside.body,/must not be served/)
  }finally{await app.close();fs.rmSync(home,{recursive:true,force:true})}
})
