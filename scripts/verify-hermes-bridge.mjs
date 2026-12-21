// Run from apps/daemon: node --import tsx ../../scripts/verify-hermes-bridge.mjs
// Uses isolated data, a simulated agent, and a real headless Chrome. No model or Discord messages.
import {mkdtemp,copyFile,mkdir,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createApp} from '../apps/daemon/src/server.ts'
import {loadConfig} from '../apps/daemon/src/config.ts'

const root=fileURLToPath(new URL('../',import.meta.url))
const home=await mkdtemp(path.join(tmpdir(),'canvyard-bridge-live-'))
const config=loadConfig({CANVYARD_HOME:home});config.port=0
const created=await createApp(config,{runtimeFactory:{create:(_ctx,sink)=>({provider:'codex',send:()=>{
  setTimeout(()=>{sink.message('Pricing page built. Verification passed.');sink.status('idle')},100)
},stop:async()=>({resumeId:null})})}})
let web
try{
  const daemon=await created.app.listen({host:'127.0.0.1',port:0})
  const require=createRequire(path.join(root,'apps/web/package.json'))
  const {createServer}=await import(require.resolve('vite'))
  process.chdir(path.join(root,'apps/web'))
  web=await createServer({root:path.join(root,'apps/web'),configFile:path.join(root,'apps/web/vite.config.ts'),server:{host:'127.0.0.1',port:0,strictPort:false,
    proxy:{'/api':{target:daemon},'/ws':{target:daemon,ws:true}}}})
  await web.listen()
  const address=web.httpServer.address()
  process.env.CANVYARD_WEB_ORIGIN=`http://127.0.0.1:${address.port}`
  const request=async(url,payload)=>{
    const response=await fetch(daemon+url,payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:undefined)
    if(!response.ok)throw new Error(await response.text())
    return response.json()
  }
  const {workspace}=await request('/api/bridge/projects',{requestId:crypto.randomUUID(),name:'Hermes bridge verification',context:'Verify the completed page.'})
  const {record}=await request(`/api/bridge/projects/${workspace.id}/agents`,{requestId:crypto.randomUUID(),title:'Website Builder',provider:'codex',soul:'Build and verify the requested page.',roleId:'role-builder'})
  const widget=created.ctx.widgets.propose(workspace.id,record.id,'fixture-widget',{title:'Pricing page',icon:'✨',html:'<style>body{margin:0;font:20px system-ui;background:#f3f5ff;color:#182348}main{padding:60px}h1{font-size:52px}section{display:flex;gap:24px}article{padding:28px;background:white;border-radius:20px;min-width:190px}button{background:#4f46e5;color:white;border:0;padding:14px 28px;border-radius:8px}</style><main><h1>Plans that grow with you</h1><p>Verified Canvyard widget capture</p><section><article><h2>Starter</h2><p>$12 / month</p><button>Get started</button></article><article><h2>Team</h2><p>$39 / month</p><button>Choose Team</button></article></section></main>'})
  created.ctx.widgets.approve(workspace.id,widget.id,{})
  const tall=created.ctx.widgets.propose(workspace.id,record.id,'fixture-tall-widget',{title:'Tall chart',icon:'📊',html:'<main style="height:1400px;background:linear-gradient(#eef2ff,#4f46e5);display:flex;flex-direction:column;justify-content:space-between"><h1>Long chart</h1><p>Last row must remain visible</p></main>'})
  created.ctx.widgets.approve(workspace.id,tall.id,{})
  const python=String.raw`
import importlib.util,json,sys,time,uuid
from pathlib import Path
spec=importlib.util.spec_from_file_location('canvyard',Path(sys.argv[1])/'integrations/hermes/__init__.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Context:
 def __init__(self):self.messages=[]
 def inject_message(self,text,**kw):self.messages.append((text,kw));return True
ctx=Context();bridge=m.Bridge(ctx,directory=Path(sys.argv[3])/'hermes-cache',origin=sys.argv[2])
bridge.route=lambda:'agent:main:discord:dm:fixture'
project=sys.argv[4];box=sys.argv[5];widget=sys.argv[6]
assert bridge.discover({'projectId':project})['agents'][0]['boxId']==box
entry=bridge.dispatch({'projectId':project,'requestId':str(uuid.uuid4()),'text':'Build a pricing page','recipients':[box]})['entry']
for _ in range(50):
 bridge.poll()
 if ctx.messages:break
 time.sleep(.1)
assert len(ctx.messages)==1 and ctx.messages[0][1]['session_key']=='agent:main:discord:dm:fixture'
assert 'Verification passed' in ctx.messages[0][0]
canvas=bridge.capture({'projectId':project})
artifact=bridge.capture({'projectId':project,'widgetId':widget,'width':900})
tall=bridge.capture({'projectId':project,'widgetId':sys.argv[7],'width':600})
assert Path(canvas['image_path']).stat().st_size>10000
assert Path(artifact['image_path']).stat().st_size>10000
print(json.dumps({'notifications':len(ctx.messages),'canvas':canvas['image_path'],'widget':artifact['image_path'],'tall':tall['image_path']}))
bridge.close()
`
  const {stdout}=await promisify(execFile)('python3',['-c',python,root,daemon,home,workspace.id,record.id,widget.id,tall.id],{timeout:100_000,maxBuffer:5000})
  const result=JSON.parse(stdout)
  const captured=await readFile(result.widget)
  // Centered dialogs can place the iframe on a fractional CSS pixel; Chromium
  // rounds its enclosing screenshot outwards by at most one device pixel.
  if(captured.readUInt32BE(16)<900 || captured.readUInt32BE(16)>901 || captured.readUInt32BE(20)>=759 || captured.readUInt32BE(20)<250)throw new Error(`Widget capture must fit the actual content at the requested width; got ${captured.readUInt32BE(16)} × ${captured.readUInt32BE(20)}`)
  const long=await readFile(result.tall)
  if(long.readUInt32BE(16)<600 || long.readUInt32BE(16)>601 || long.readUInt32BE(20)<1400 || long.readUInt32BE(20)>1401)throw new Error(`Tall widget capture clipped content: ${long.readUInt32BE(16)} × ${long.readUInt32BE(20)}`)
  const output=path.join(root,'.gstack/qa/hermes-bridge')
  await mkdir(output,{recursive:true})
  await copyFile(result.canvas,path.join(output,'canvas.png'))
  await copyFile(result.widget,path.join(output,'widget.png'))
  await copyFile(result.tall,path.join(output,'tall-widget.png'))
  console.log(JSON.stringify({ok:true,notifications:result.notifications,canvas:path.join(output,'canvas.png'),widget:path.join(output,'widget.png')}))
}finally{
  await web?.close()
  await created.app.close()
  await rm(home,{recursive:true,force:true})
}
