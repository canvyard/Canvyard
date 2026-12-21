import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { boxExecutionConfig } from './fallback'
import { hermesAcpLaunch, hermesProfileRegistry, resolveHermesProfile } from './hermesProfiles'

describe('Hermes profile selection', () => {
  let home:string, root:string
  beforeEach(()=>{
    home=fs.mkdtempSync(path.join(os.tmpdir(),'canvyard-profile-registry-'));root=path.join(home,'.hermes')
    fs.mkdirSync(root);fs.writeFileSync(path.join(root,'config.yaml'),'sensitive configuration is never read')
    for (const id of ['work','review','ghost','deleted']) fs.mkdirSync(path.join(root,'profiles',id),{recursive:true})
    for (const id of ['work','review','deleted']) fs.writeFileSync(path.join(root,'profiles',id,'SOUL.md'),'PRIVATE_IDENTITY_MARKER')
    fs.mkdirSync(path.join(root,'profiles','.deleted'));fs.writeFileSync(path.join(root,'profiles','.deleted','deleted'),'tombstone')
  })
  afterEach(()=>fs.rmSync(home,{recursive:true,force:true}))
  it('lists only existing profiles, reads no private contents and follows the selected service home',()=>{
    const env={HERMES_HOME:path.join(root,'profiles','work')}
    const registry=hermesProfileRegistry(env,home)
    assert.equal(registry.root,root);assert.equal(registry.current,'work')
    assert.deepEqual(registry.profiles.map(p=>p.id),['default','review','work'])
    assert.doesNotMatch(JSON.stringify(registry.profiles),/PRIVATE|sensitive|SOUL|config.yaml/)
    assert.equal(resolveHermesProfile('',env,home).id,'work')
    assert.equal(resolveHermesProfile('default',env,home).home,root)
  })
  it('pins sticky selection in child arguments and environment without changing the parent',()=>{
    fs.writeFileSync(path.join(root,'active_profile'),'review\n')
    const env={HERMES_HOME:root}
    const scope=resolveHermesProfile('',env,home)
    assert.equal(scope.id,'review')
    assert.deepEqual(hermesAcpLaunch(scope),{args:['--profile','review','acp'],env:{HERMES_HOME:path.join(root,'profiles','review'),HERMES_PROFILE:'review',HERMES_PROFILE_NAME:'review'}})
    assert.deepEqual(env,{HERMES_HOME:root})
    assert.equal(fs.readFileSync(path.join(root,'active_profile'),'utf8'),'review\n')
    fs.writeFileSync(path.join(root,'active_profile'),'missing')
    assert.throws(()=>resolveHermesProfile('',env,home),/unavailable/)
  })
  it('rejects invalid, absent and deleted profiles without falling back to default',()=>{
    for (const profile of ['../review','/tmp/review','--profile','work\n--help','missing','ghost','deleted']) assert.throws(()=>resolveHermesProfile(profile,{HERMES_HOME:root},home))
    assert.equal(resolveHermesProfile('Work',{HERMES_HOME:root},home).id,'work')
  })
  it('supports custom roots and keeps same-named profiles in different roots distinct',()=>{
    const custom=path.join(home,'custom-data');fs.mkdirSync(path.join(custom,'profiles','work'),{recursive:true})
    fs.writeFileSync(path.join(custom,'config.yaml'),'marker');fs.writeFileSync(path.join(custom,'profiles','work','.env'),'PRIVATE_AUTH_MARKER')
    const first=resolveHermesProfile('work',{HERMES_HOME:root},home),second=resolveHermesProfile('work',{HERMES_HOME:custom},home)
    assert.notEqual(first.key,second.key)
    assert.equal(hermesProfileRegistry({HERMES_HOME:second.home},home).root,custom)
  })
  it('inherits project profiles and permits a different profile as fallback on the same model',()=>{
    const config=boxExecutionConfig({props:{provider:'hermes',model:'shared-model',fallbackProvider:'hermes',fallbackModel:'shared-model',fallbackHermesProfile:'review'}},undefined,'','work')
    assert.equal(config.primary.hermesProfile,'work')
    assert.equal(config.fallback?.hermesProfile,'review')
    assert.notEqual(config.key,boxExecutionConfig({props:{provider:'hermes',model:'shared-model'}},undefined,'','review').key)
  })

})
