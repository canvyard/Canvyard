import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compareAgentContext, diffContextLines, type EffectiveContext } from '@canvyard/shared'

const context = (patch: Partial<EffectiveContext> = {}): EffectiveContext => ({
  agentName:'Reviewer',agentRequirements:'Report blockers.',workspaceDir:'/project',workspaceContextPath:'/project/CONTEXT.md',
  workspaceContext:'Shared project rules',projectSources:[{name:'AGENTS.md',path:'/project/AGENTS.md',content:'- Keep APIs stable.\n- Use TypeScript.\n'}],
  frameId:'shape:pane',frameName:'Review',subcontextSlug:'review',subcontextPath:'/canvas/review.md',subcontext:'- Cite evidence.\n',combinedMarkdown:'Shared project rules\n- Cite evidence.\nReport blockers.',...patch,
})

describe('inherited context changes',()=>{
  it('distinguishes added/removed project sources, changed rules, and requirements',()=>{
    const before=context(), after=context({
      projectSources:[{name:'AGENTS.md',path:'/project/AGENTS.md',content:'- Keep APIs stable.\n- Use strict TypeScript.\n- Run checks.\n'},{name:'CONTEXT.md',path:'/project/CONTEXT.md',content:'- New project rule.\n'}],
      subcontext:'- Cite primary evidence.\n',agentRequirements:'Report blockers first.\nInclude file paths.',combinedMarkdown:'New context',
    })
    const changes=compareAgentContext(before,after)
    assert.deepEqual(changes.sources.map(source=>[source.scope,source.label,source.kind]),[
      ['project','AGENTS.md','changed'],['project','CONTEXT.md','added'],['pane','Review','changed'],['requirements','SOUL.md','changed'],
    ])
    assert.deepEqual(changes.sources[0]!.chunks.filter(chunk=>chunk.kind!=='unchanged').map(chunk=>[chunk.kind,chunk.lines]),[
      ['removed',['- Use TypeScript.']],['added',['- Use strict TypeScript.','- Run checks.']],
    ])
    assert.equal(changes.addedLines,6)
    assert.equal(changes.removedLines,3)
    assert.equal(changes.combinedMarkdownChanged,true)
    const removed=compareAgentContext(after,context({projectSources:[],frameId:null,subcontext:null,subcontextPath:null,frameName:null,agentRequirements:'',combinedMarkdown:''}))
    assert.ok(removed.sources.every(source=>source.kind==='removed'))
    assert.ok(removed.sources.some(source=>source.scope==='pane'))
    assert.ok(removed.sources.some(source=>source.scope==='requirements'))
  })
  it('records scope, folder, and name changes even when the rules are identical',()=>{
    const before=context(), after=context({workspaceDir:'/new-project',agentName:'Architect',frameId:'shape:new-pane',frameName:'Architecture',subcontextPath:'/canvas/architecture.md'})
    const changes=compareAgentContext(before,after)
    assert.deepEqual(changes.sources.map(source=>[source.scope,source.kind]),[['pane','removed'],['pane','added']])
    assert.deepEqual(changes.metadata.map(item=>item.label),['Working folder','Agent name'])
    assert.equal(changes.combinedMarkdownChanged,false)
    const moved=compareAgentContext(before,context({projectSources:[{...before.projectSources![0]!,path:'/new-project/AGENTS.md'}]}))
    assert.equal(moved.sources[0]!.kind,'changed')
    assert.equal(moved.sources[0]!.chunks.length,0)
    assert.equal(moved.sources[0]!.previousPath,'/project/AGENTS.md')
  })
  it('uses the workspace CONTEXT.md fallback, handles empty files, and reports formatting separately',()=>{
    const before=context()
    delete before.projectSources
    const added=compareAgentContext(before,context({projectSources:[{name:'EMPTY.md',path:'/project/EMPTY.md',content:''}]}))
    assert.deepEqual(added.sources.map(source=>[source.label,source.kind]),[['CONTEXT.md','removed'],['EMPTY.md','added']])
    const formatting=compareAgentContext(context({agentRequirements:'Report blockers.\r\n'}),context({agentRequirements:'Report blockers.\n'}))
    assert.equal(formatting.sources[0]!.formattingOnly,true)
    assert.equal(formatting.addedLines,0)
    assert.equal(formatting.removedLines,0)
    const indentation=compareAgentContext(context({agentRequirements:'Report blockers.  '}),context({agentRequirements:'Report blockers.'}))
    assert.equal(indentation.sources[0]!.formattingOnly,false)
    assert.equal(indentation.addedLines,1)
    assert.deepEqual(compareAgentContext(context(),context()),{sources:[],metadata:[],addedLines:0,removedLines:0,combinedMarkdownChanged:false})
  })
  it('detects changed injection order and generated combined text',()=>{
    const sources=[{name:'AGENTS.md',path:'/p/AGENTS.md',content:'A'},{name:'CLAUDE.md',path:'/p/CLAUDE.md',content:'B'}]
    const changes=compareAgentContext(context({projectSources:sources}),context({projectSources:[...sources].reverse(),combinedMarkdown:'B then A'}))
    assert.equal(changes.metadata[0]!.label,'Project source order')
    assert.equal(changes.sources[0]!.scope,'combined')
    assert.ok(changes.sources[0]!.chunks.some(chunk=>chunk.kind==='added'))
  })
  it('anchors distant edits in large files and collapses unchanged regions with accurate line numbers',()=>{
    const old=Array.from({length:3000},(_,index)=>`Rule ${index}`), next=[...old]
    next[1]='First updated rule';next[2998]='Last updated rule'
    const raw=diffContextLines(old.join('\n'),next.join('\n'))
    assert.equal(raw.coarse,false)
    assert.equal(raw.chunks.filter(chunk=>chunk.kind==='removed').flatMap(chunk=>chunk.lines).length,2)
    const change=compareAgentContext(context({agentRequirements:old.join('\n')}),context({agentRequirements:next.join('\n')})).sources[0]!
    assert.ok(change.chunks.some(chunk=>chunk.kind==='omitted'&&chunk.omitted>2900))
    assert.deepEqual(change.chunks.filter(chunk=>chunk.kind==='removed').map(chunk=>chunk.oldLine),[2,2999])
    assert.equal(change.addedLines,2)
    assert.equal(change.removedLines,2)
  })
  it('bounds large repetitive replacements without losing either side of the change',()=>{
    const before=Array(4000).fill('Old rule').join('\n'),after=Array(4000).fill('New rule').join('\n')
    const result=diffContextLines(before,after)
    assert.equal(result.coarse,true)
    assert.deepEqual(result.chunks.map(chunk=>[chunk.kind,chunk.lines.length]),[['removed',4000],['added',4000]])
  })
  it('reconstructs both inputs across repeated lines, empty lines, and randomized insertions/deletions',()=>{
    let seed=8123
    const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed}
    for(let iteration=0;iteration<200;iteration++) {
      const old=Array.from({length:next()%30},()=>String(next()%7)),updated=[...old]
      for(let edit=0;edit<8;edit++)updated.splice(next()%(updated.length+1),next()%3,...(next()%2?[String(next()%7)]:[]))
      const result=diffContextLines(old.join('\n'),updated.join('\n'))
      assert.deepEqual(result.chunks.filter(chunk=>chunk.kind!=='added').flatMap(chunk=>chunk.lines),old)
      assert.deepEqual(result.chunks.filter(chunk=>chunk.kind!=='removed').flatMap(chunk=>chunk.lines),updated)
    }
    const blanks=diffContextLines('a\n\nb\n','a\nb\n\nc\n')
    assert.deepEqual(blanks.chunks.filter(chunk=>chunk.kind!=='added').flatMap(chunk=>chunk.lines),['a','','b'])
    assert.deepEqual(blanks.chunks.filter(chunk=>chunk.kind!=='removed').flatMap(chunk=>chunk.lines),['a','b','','c'])
  })
})
