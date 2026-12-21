import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AppContext } from '../context'
import { conflict, notFound } from '../errors'
import { brandEnv } from '../config'

export type CaptureRenderer = (input:{url:string;boxId?:string;widgetId?:string;width?:number})=>Promise<Buffer>

function webOrigin() {
  const url=new URL(brandEnv('WEB_ORIGIN')??'http://127.0.0.1:5173')
  if(url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password)throw conflict('CANVYARD_WEB_ORIGIN must be a loopback HTTP origin.')
  return url.origin
}

/** An isolated Canvyard page captures real rendered pixels, including widget iframes. */
export const renderCanvyardCapture:CaptureRenderer=async({url,boxId,widgetId,width=900})=>{
  const {chromium}=await import('playwright-core')
  const candidates=[brandEnv('CHROMIUM_PATH'),'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome',
    process.env['LOCALAPPDATA']?path.join(process.env['LOCALAPPDATA'],'Google/Chrome/Application/chrome.exe'):undefined]
  const executablePath=candidates.find(file=>file && existsSync(file))
  if(!executablePath)throw conflict('Install Chrome/Chromium or set CANVYARD_CHROMIUM_PATH to capture Canvyard screenshots.')
  const browser=await chromium.launch({executablePath,headless:true,timeout:15_000})
  try{
    const page=await browser.newPage({viewport:{width:1600,height:1000},deviceScaleFactor:1})
    page.setDefaultTimeout(20_000)
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:20_000})
    const canvas=page.locator('[data-testid="flow-canvas"][data-capture-ready="true"]')
    await canvas.waitFor()
    const expected=new URL(url).searchParams.get('captureWorkspace')
    if(expected && await page.locator('[data-workspace-id]').getAttribute('data-workspace-id')!==expected)throw conflict('The requested project is no longer available in Canvyard.')
    await page.evaluate('document.fonts.ready')
    if(widgetId){
      const frame=page.locator('[data-testid="widget-dialog"] [data-testid="widget-frame"]')
      await frame.waitFor()
      const content=await frame.elementHandle().then(handle=>handle?.contentFrame())
      await content?.waitForLoadState('load',{timeout:10_000})
      await content?.evaluate('document.fonts.ready')
      // Size the actual live iframe before measuring its content. Do not copy or
      // regenerate widget HTML: live state and data must match Canvyard.
      await page.setViewportSize({width:width+164,height:1200})
      await frame.evaluate((element,size)=>{
        element.style.setProperty('width',`${size}px`,'important')
        element.style.setProperty('max-width','none','important')
        element.style.setProperty('height','800px','important')
        element.style.setProperty('flex','none','important')
      },width)
      const height=await content?.evaluate<number>(`(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
        // Body/document scrollHeight includes min-height:100%, which retained
        // the old empty viewport. Measure visible content boxes instead.
        const nodes=[...document.body.children].filter(node=>!['SCRIPT','STYLE','LINK'].includes(node.tagName))
        const bottom=Math.max(0,...nodes.map(node=>node.getBoundingClientRect().bottom+scrollY))
        return Math.max(100,Math.min(4096,Math.ceil(bottom+parseFloat(getComputedStyle(document.body).paddingBottom||'0'))))
      })()`)??800
      await page.setViewportSize({width:width+164,height:Math.max(1200,Math.ceil((height+240)/0.8))})
      await frame.evaluate((element,size)=>element.style.setProperty('height',`${size}px`,'important'),height)
      await content?.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))')
      return await frame.screenshot({type:'png',animations:'disabled',timeout:10_000})
    }
    // Widget documents settle independently of the outer canvas; bound this wait.
    await Promise.all(page.frames().filter(frame=>frame!==page.mainFrame()).map(frame=>frame.waitForLoadState('load',{timeout:5000}).catch(()=>{})))
    if(boxId){
      // Attribute equality is evaluated as data, never interpolated into a selector.
      const handle=await page.locator('[data-canvas-shape]').evaluateAll((nodes,id)=>{
        const node=nodes.find(node=>node.getAttribute('data-canvas-shape')===id)
        if(node)node.setAttribute('data-capture-target','true')
        return Boolean(node)
      },boxId)
      if(!handle)throw notFound('Rendered canvas box')
      return await page.locator('[data-capture-target="true"]').screenshot({type:'png',animations:'disabled',timeout:10_000})
    }
    return await canvas.screenshot({type:'png',animations:'disabled',timeout:10_000})
  }finally{await browser.close()}
}

export class BridgeCaptureService {
  private busy=false
  private closed=false
  private readonly directory:string
  constructor(private readonly ctx:AppContext,private readonly render:CaptureRenderer=renderCanvyardCapture){this.directory=path.join(ctx.config.dataDir,'bridge-captures')}
  async close(){this.closed=true}
  async capture(workspaceId:string,input:{boxId?:string|undefined;widgetId?:string|undefined;width?:number|undefined}={}){
    if(this.closed || this.busy)throw conflict('A Canvyard capture is already in progress. Retry shortly.')
    const workspace=this.ctx.workspaces.require(workspaceId)
    const {boxId,widgetId}=input
    if(boxId && !this.ctx.canvas.getRecord(workspaceId,boxId))throw notFound('Canvas box')
    const widget=widgetId?this.ctx.widgets.get(workspaceId,widgetId):null
    if(widget && !['pending','published'].includes(widget.status))throw conflict('This widget is no longer available for capture.')
    this.busy=true
    try{
      const url=new URL(`/w/${encodeURIComponent(workspace.slug)}`,webOrigin())
      url.searchParams.set('canvyardCapture','1')
      url.searchParams.set('captureWorkspace',workspaceId)
      if(boxId)url.searchParams.set('captureBox',boxId)
      else if(widget)url.searchParams.set('captureBox',widget.status==='published'?widget.boxId:widget.sourceBoxId)
      if(widgetId)url.searchParams.set('captureWidget',widgetId)
      const png=await this.render({url:url.href,...(boxId?{boxId}:{}),...(widgetId?{widgetId}:{}),...(input.width?{width:input.width}:{})})
      if(png.length<24 || png.length>12*1024*1024 || !png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw conflict('Canvyard capture did not produce a valid PNG under 12 MiB.')
      await fs.mkdir(this.directory,{recursive:true,mode:0o700})
      // Captures are temporary artifacts, retained for one day, at most 50 per daemon.
      const files=await fs.readdir(this.directory)
      const retained=await Promise.all(files.filter(file=>/^[a-f0-9-]{36}\.png$/.test(file)).map(async file=>({file,time:(await fs.stat(path.join(this.directory,file))).mtimeMs})))
      retained.sort((a,b)=>b.time-a.time)
      await Promise.all(retained.filter((file,index)=>index>=49 || file.time<Date.now()-86_400_000).map(file=>fs.unlink(path.join(this.directory,file.file))))
      const captureId=randomUUID()
      await fs.writeFile(path.join(this.directory,`${captureId}.png`),png,{mode:0o600})
      return {captureId,workspaceId,boxId:boxId??null,widgetId:widgetId??null,mimeType:'image/png',bytes:png.length,downloadPath:`/api/bridge/captures/${captureId}`}
    }finally{this.busy=false}
  }
  async read(id:string){
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))throw notFound('Capture')
    try{return await fs.readFile(path.join(this.directory,`${id}.png`))}catch{throw notFound('Capture')}
  }
}
