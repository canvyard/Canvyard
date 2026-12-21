import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Editor, TLArrowShape, TLShapeId } from '../src/canvas/engine/index.ts'
import { directedAgentLinks, type CanvasRecord } from '@canvyard/shared'
import { disconnectAgents } from '../src/canvas/agentConnections.ts'

const id=(name:string)=>`shape:${name}` as TLShapeId
function fixture() {
  const records=new Map<string,CanvasRecord>(['A','B','C'].map(name=>[id(name),{id:id(name),typeName:'shape',type:'agent-box'}]))
  const locked=new Set<string>()
  let readonly=false
  const add=(name:string,from='A',to='B',start='none',end='arrow')=>{
    const arrowId=id(name)
    records.set(arrowId,{id:arrowId,typeName:'shape',type:'arrow',props:{arrowheadStart:start,arrowheadEnd:end}})
    for (const [terminal,target] of [['start',from],['end',to]]) {
      const bindingId=`binding:${name}:${terminal}`
      records.set(bindingId,{id:bindingId,typeName:'binding',type:'arrow',fromId:arrowId,toId:id(target!),props:{terminal}})
    }
    return arrowId
  }
  const editor={
    getIsReadonly:()=>readonly,
    getCurrentPageShapes:()=>[...records.values()].filter(record=>record.typeName==='shape'),
    getBindingsFromShape:(shape:{id:string})=>[...records.values()].filter(record=>record.typeName==='binding'&&record['fromId']===shape.id),
    isShapeOrAncestorLocked:(id:string)=>locked.has(id),
    markHistoryStoppingPoint:()=>{},
    run:(fn:()=>void)=>fn(),
    updateShape:(update:Partial<TLArrowShape>)=>{
      const current=records.get(update.id!)!
      records.set(current.id,{...current,props:{...current['props'] as object,...update.props}})
    },
    deleteShapes:(ids:string[])=>{
      for (const record of records.values()) if (ids.includes(record.id)||ids.includes(record['fromId'] as string)) records.delete(record.id)
    },
  } as unknown as Editor
  return {editor,records,locked,add,links:()=>directedAgentLinks([...records.values()]),setReadonly:()=>{readonly=true}}
}

describe('disconnecting connected agents',()=>{
  it('removes all duplicate outgoing arrows and bindings while retaining agents and unrelated routes',()=>{
    const f=fixture()
    f.add('one');f.add('duplicate');f.add('opposite-orientation','B','A','arrow','none');f.add('other','A','C');f.add('reverse','B','A')
    disconnectAgents(f.editor,id('A'),id('B'))
    assert.deepEqual(f.links(),[{from:id('A'),to:id('C')},{from:id('B'),to:id('A')}])
    assert.equal(f.records.has(id('one')),false)
    assert.equal(f.records.has('binding:one:start'),false)
    assert.ok(['A','B','C'].every(name=>f.records.has(id(name))))
  })
  it('keeps the incoming route on bidirectional arrows in either orientation',()=>{
    const f=fixture()
    const first=f.add('both','A','B','arrow','arrow'),second=f.add('reversed','B','A','arrow','arrow')
    disconnectAgents(f.editor,id('A'),id('B'))
    assert.deepEqual(f.links(),[{from:id('B'),to:id('A')}])
    assert.equal((f.records.get(first)!['props'] as Record<string,unknown>)['arrowheadEnd'],'none')
    assert.equal((f.records.get(second)!['props'] as Record<string,unknown>)['arrowheadStart'],'none')
    assert.equal(f.records.size,9)
  })
  it('does not partially disconnect when any matching arrow is locked',()=>{
    const f=fixture()
    f.add('one');f.locked.add(f.add('locked'))
    const before=structuredClone([...f.records])
    assert.throws(()=>disconnectAgents(f.editor,id('A'),id('B')),/Unlock/)
    assert.deepEqual([...f.records],before)
  })
  it('rejects readonly edits and leaves loose arrows and nonmatching directions alone',()=>{
    const f=fixture()
    f.add('loose');f.records.delete('binding:loose:end')
    f.add('reverse','B','A');f.add('line','A','B','none','none')
    const before=structuredClone([...f.records])
    disconnectAgents(f.editor,id('A'),id('B'))
    assert.deepEqual([...f.records],before)
    f.setReadonly()
    assert.throws(()=>disconnectAgents(f.editor,id('A'),id('B')),/read-only/)
    assert.deepEqual([...f.records],before)
  })
})
