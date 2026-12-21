import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { queryCli } from './cliQuery'

describe('prompt-free CLI queries', { timeout: 5000 }, () => {
  it('completes a control handshake and handles Unicode split across stdout chunks', async () => {
    const script = `let input=''; process.stdin.on('data', chunk=>{input+=chunk; let n; while((n=input.indexOf('\\n'))>=0){const value=JSON.parse(input.slice(0,n)); input=input.slice(n+1); if(value.method==='initialize') process.stdout.write(JSON.stringify({id:1,result:{}})+'\\n'); else if(value.method==='quota/read'){const b=Buffer.from(JSON.stringify({id:2,result:{label:'🌍',remaining:0}})+'\\n');const split=b.indexOf(Buffer.from('🌍'))+1;process.stdout.write(b.subarray(0,split));setTimeout(()=>process.stdout.write(b.subarray(split)),10)}}});`
    const result = await queryCli<{ label: string; remaining: number }>({ executable: process.execPath, args: ['-e', script], cwd: os.tmpdir(), initialMessages: [{ method: 'initialize' }], onEvent: (event, send) => {
      if (event['id'] === 1) send({ method: 'quota/read' })
      if (event['id'] === 2) return event['result'] as { label: string; remaining: number }
      return undefined
    } })
    assert.deepEqual(result, { label: '🌍', remaining: 0 })
  })

  it('terminates a hanging query after its timeout', async () => {
    await assert.rejects(queryCli({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: os.tmpdir(), timeoutMs: 40, onText: text => text }), /timed out/)
  })

  it('reports process failures without returning raw stderr', async () => {
    await assert.rejects(queryCli({ executable: process.execPath, args: ['-e', 'process.stderr.write("private-key");process.exit(1)'], cwd: os.tmpdir(), onText: text => text }), error => error instanceof Error && !error.message.includes('private-key'))
  })
})
