import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Handle, Position, NodeResizer, BaseEdge, EdgeLabelRenderer,
  ConnectionMode, SelectionMode, MarkerType, useReactFlow,
  type Node, type Edge, type NodeProps, type EdgeProps, type NodeChangeset, type EdgeChangeset, type Connection,
} from '@xyflow/react'
import {
  EditorContext, useEditor, useValue, createShapeId, createBindingId, getArrowInfo,
  handleNativeOrMenuCopy, pasteCanvasContent, type Editor, type TLShape, type TLArrowShape, type TLFrameShape, type Point,
} from './engine/index.ts'
import { AgentCardNode, type AgentCardShape } from './shapes/AgentCardShapeUtil'
import { WidgetBoxNode, type WidgetBoxShape } from './shapes/WidgetBoxShapeUtil'
import { ContextPaneNode } from './shapes/GroupingFrameShapeUtil'
import { CanvasToolbar, SelectionOnlyStylePanel } from './ui/CanvasToolbar'
import { CanvasNavigationPanel } from './ui/CanvasNavigationPanel'
import { CanvasDeletionDialog } from './ui/CanvasDeletionDialog'
import { CanvasBackground, CanvasGrid } from './background/CanvasBackground'
import { requestCanvasDeletion, canvasClipboardContent } from './canvasDeletion'
import { getBoxPalette } from '../lib/palette'
import { agentRouteKey, paneContextSlug, placePane } from '@canvyard/shared'
import { agentRouteActivityAtom, openAgentConversationAtom, openChatForBox, openPaneContextIdAtom, openWidgetIdAtom } from '../state/appState'
import { arrowGeometry, constrainContextPane, finishNodeDrop } from './engine/geometry.ts'
import { drawingPaths } from './legacyDrawing.ts'
import { isAgentCardCollapsed, toggleAgentCardDisplay } from './agentCardDisplay'

export type CanvasNode = Node<{ shape: TLShape | null }, 'item' | 'endpoint'>
export type CanvasEdge = Edge<{ shape: TLArrowShape }, 'connection'>
const EMPTY_NODES: CanvasNode[] = []
const NODE_TYPES = { item: CanvasItem, endpoint: Endpoint }
const EDGE_TYPES = { connection: ConnectionEdge }

function richTextText(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const node = value as { text?: string; content?: unknown[]; type?: string }
  if (typeof node.text === 'string') return node.text
  return (Array.isArray(node.content) ? node.content : []).map(richTextText).join(node.type === 'doc' ? '\n' : '')
}
function textFor(shape: TLShape) { return String(shape.props['text'] ?? richTextText(shape.props['richText'])) }
function shapeSize(shape: TLShape) {
  return { width: Math.max(1, Number(shape.props['w']) || (shape.type === 'note' ? 200 : 240)), height: Math.max(1, Number(shape.props['h']) || (shape.type === 'text' ? 72 : 200)) }
}
function Endpoint() { return <><Handle type="source" position={Position.Right} /><Handle type="target" position={Position.Left} /></> }

function Annotation({ shape }: { shape: TLShape }) {
  const editor = useEditor()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const locked = useValue('annotation lock', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  const palette = getBoxPalette(String(shape.props['color'] ?? 'black'))
  const text = textFor(shape)
  const ink = shape.props['color'] === 'black' ? '#1e293b' : shape.props['color'] === 'white' ? '#ffffff' : palette.dot
  const finish = () => {
    setEditing(false)
    editor.setEditingShape(null)
    if (locked || draft === text) return
    editor.markHistoryStoppingPoint('edit annotation')
    const richText = { type: 'doc', content: draft.split('\n').map(line => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) }
    editor.updateShape({ id: shape.id, type: shape.type, props: { text: draft, richText } })
  }
  const size = ({ s: 14, m: 20, l: 28, xl: 36 } as Record<string, number>)[String(shape.props['size'])] ?? 20
  const asset = shape.props['assetId'] ? editor.store.get(String(shape.props['assetId'])) : undefined
  const assetProps = asset?.['props'] as Record<string, unknown> | undefined
  if (shape.type === 'image' && typeof assetProps?.['src'] === 'string') return <img alt={String(assetProps['name'] ?? 'Canvas image')} src={assetProps['src']} className="h-full w-full object-contain" draggable={false} />
  if (shape.type === 'video' && typeof assetProps?.['src'] === 'string') return <video src={assetProps['src']} controls className="nodrag nowheel h-full w-full" />
  if (shape.type === 'draw' || shape.type === 'line' || shape.type === 'highlight') {
    const paths = drawingPaths(shape)
    return <svg className="h-full w-full overflow-visible" aria-label="Saved drawing">{paths.map((points, i) => <polyline key={i} points={points.map(point => `${point.x},${point.y}`).join(' ')} fill={shape.props['isClosed'] && shape.props['fill'] !== 'none' ? palette.headerBg : 'none'} stroke={palette.dot} strokeWidth={shape.type === 'highlight' ? 12 : 3} strokeLinecap="round" strokeLinejoin="round" opacity={shape.type === 'highlight' ? .4 : 1} />)}</svg>
  }
  const note = shape.type === 'note'
  const geometric = shape.type === 'geo'
  const ellipse = shape.props['geo'] === 'ellipse' || shape.props['geo'] === 'oval'
  return <div onDoubleClick={event => {
    event.stopPropagation()
    if (locked) return
    setDraft(text); setEditing(true); editor.setEditingShape(shape.id)
  }} className={`flex h-full w-full items-center justify-center whitespace-pre-wrap break-words p-3 ${note ? 'rounded-sm shadow-md' : geometric ? 'border-2' : ''}`}
    style={{ color: note ? palette.headerText : ink, backgroundColor: note ? palette.headerBg : geometric && shape.props['fill'] !== 'none' ? palette.headerBg : 'transparent', borderColor: palette.dot, borderRadius: ellipse ? '50%' : undefined, fontSize: size, textAlign: String(shape.props['textAlign'] ?? 'start') as 'start', fontFamily: shape.props['font'] === 'mono' ? 'monospace' : 'inherit' }}>
    {editing ? <textarea autoFocus aria-label="Edit canvas text" className="nodrag nowheel h-full w-full resize-none bg-transparent outline-none" value={draft} onChange={event => setDraft(event.target.value)} onBlur={finish} onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { setEditing(false); editor.setEditingShape(null) }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) finish()
    }} /> : text || <span className="text-slate-400">{shape.type === 'bookmark' || shape.type === 'embed' ? String(shape.props['url'] ?? 'Saved link') : locked ? '' : 'Double-click to edit'}</span>}
  </div>
}

function CanvasItem({ data, selected }: NodeProps<CanvasNode>) {
  const editor = useEditor()
  const shape = data.shape!
  const locked = useValue('node locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  const collapsed = shape.type === 'agent-box' && isAgentCardCollapsed(shape as AgentCardShape)
  const resizable = selected && !locked && !collapsed && shape.type !== 'group'
  return <div data-canvas-shape={shape.id} data-shape-type={shape.type} className={`canvas-item h-full w-full ${selected ? 'canvas-item-selected' : ''}`} style={{ opacity: shape.opacity, transform: editor.getShapePageTransform(shape).rotation ? `rotate(${editor.getShapePageTransform(shape).rotation}rad)` : undefined, transformOrigin: '0 0' }}>
    <NodeResizer isVisible={resizable} minWidth={shape.type === 'agent-box' || shape.type === 'frame' || shape.type === 'widget-box' ? 240 : 40} minHeight={shape.type === 'frame' ? 180 : shape.type === 'agent-box' ? shape.meta['subagentTaskId'] ? 160 : 190 : shape.type === 'widget-box' ? 150 : 32}
      onResizeStart={() => editor.beginHistoryGroup('resize canvas item')} onResizeEnd={() => { if (shape.type === 'frame') constrainContextPane(editor, shape.id); editor.endHistoryGroup() }} />
    {shape.type === 'agent-box' ? <AgentCardNode shape={shape as AgentCardShape} />
      : shape.type === 'widget-box' ? <WidgetBoxNode shape={shape as WidgetBoxShape} />
        : shape.type === 'frame' ? <ContextPaneNode shape={shape as TLFrameShape} />
          : shape.type === 'group' ? <div className="h-full w-full rounded border border-dashed border-slate-300/50" /> : <Annotation shape={shape} />}
    {<>
      <Handle id="in" type="target" position={Position.Left} isConnectable={!locked} className="canvas-handle" />
      <Handle id="out" type="source" position={Position.Right} isConnectable={!locked} className="canvas-handle" />
    </>}
  </div>
}

function ConnectionEdge({ id, data, markerStart, markerEnd, selected }: EdgeProps<CanvasEdge>) {
  const editor = useEditor()
  const arrow = data!.shape
  const locked = useValue('connection editing locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(arrow), [editor, arrow])
  const activity = useValue('connection activity', () => {
    const info = getArrowInfo(editor, arrow)
    const from = info.bindings.start?.toId, to = info.bindings.end?.toId
    if (!from || !to) return []
    const routes = agentRouteActivityAtom.get()
    return [
      ...(arrow.props.arrowheadEnd !== 'none' && routes[agentRouteKey(from,to)] ? [{ from, to, route: routes[agentRouteKey(from,to)]!, reverse: false }] : []),
      ...(arrow.props.arrowheadStart !== 'none' && routes[agentRouteKey(to,from)] ? [{ from: to, to: from, route: routes[agentRouteKey(to,from)]!, reverse: true }] : []),
    ]
  }, [editor, arrow])
  const { start, end, middle, path } = arrowGeometry(editor, arrow)
  const labelX = middle.x, labelY = middle.y
  const dominant = activity.toSorted((a,b) => b.route.running - a.route.running || b.route.queued - a.route.queued)[0]
  const status = dominant ? (dominant.route.active ?? dominant.route.latest).status : ''
  const color = ({running:'#6366f1',queued:'#b77907',delivered:'#059669',failed:'#e11d48',cancelled:'#64748b'} as Record<string,string>)[status] ?? getBoxPalette(arrow.props.color).dot
  return <>
    <BaseEdge id={id} path={path} {...(markerStart ? {markerStart} : {})} {...(markerEnd ? {markerEnd} : {})} style={{ stroke: selected ? '#4f46e5' : color, strokeWidth: selected ? 3 : 2, opacity: arrow.opacity, strokeDasharray: status === 'running' || status === 'queued' || arrow.props.dash === 'dashed' ? '7 5' : undefined }} className={status === 'running' ? 'agent-arrow-running' : undefined} />
    <EdgeLabelRenderer>{selected && !locked && (['start','end'] as const).map(terminal => {
      const point = terminal === 'start' ? start : end
      return <button key={terminal} type="button" aria-label={`Move arrow ${terminal}`} className="nodrag nopan absolute h-3 w-3 cursor-crosshair rounded-full border-2 border-indigo-500 bg-white"
        style={{ transform:`translate(-50%, -50%) translate(${point.x}px,${point.y}px)`, pointerEvents:'all' }}
        onPointerDown={event => {
          event.preventDefault(); event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          editor.beginHistoryGroup('move arrow endpoint')
        }}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const point = editor.screenToPage({x:event.clientX,y:event.clientY})
          const local = editor.getShapePageTransform(arrow).invert().applyToPoint(point)
          editor.run(() => {
            editor.deleteBindings(editor.getBindingsFromShape(arrow,'arrow').filter(binding => binding.props.terminal === terminal).map(binding => binding.id))
            editor.updateShape<TLArrowShape>({id:arrow.id,type:'arrow',props:{[terminal]:local}})
          })
        }}
        onPointerUp={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          event.currentTarget.releasePointerCapture(event.pointerId)
          const point = editor.screenToPage({x:event.clientX,y:event.clientY})
          const target = editor.getCurrentPageShapes().reverse().find(shape => shape.type !== 'arrow' && !editor.isShapeOrAncestorLocked(shape) && editor.getShapePageBounds(shape)?.containsPoint(point))
          if (target) {
            editor.deleteBindings(editor.getBindingsFromShape(arrow,'arrow').filter(binding => binding.props.terminal === terminal).map(binding => binding.id))
            editor.createBindings([{id:createBindingId(),type:'arrow',fromId:arrow.id,toId:target.id,props:{terminal,normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true}}])
          }
          editor.endHistoryGroup()
        }} onPointerCancel={() => editor.endHistoryGroup()} />
    })}{activity.map((direction, index) => {
      const delivery = direction.route.active ?? direction.route.latest
      const from = editor.getShape(direction.from), to = editor.getShape(direction.to)
      return <button key={direction.from} type="button" data-testid="arrow-activity" data-arrow-id={arrow.id} data-from-box={direction.from} data-to-box={direction.to} data-status={delivery.status}
        aria-label={`${String(from?.props['title'] ?? 'Agent')} → ${String(to?.props['title'] ?? 'Agent')}: ${delivery.status}`}
        className="nodrag nopan agent-arrow-activity" style={{ position:'absolute', transform:`translate(-50%, -50%) translate(${labelX}px,${labelY + (index ? 36 : -36)}px)`, pointerEvents:'all', color }}
        onClick={event => {event.stopPropagation();openAgentConversationAtom.set({boxId:direction.from,peerBoxId:direction.to})}}>
        <span className="agent-arrow-peers">{String(from?.props['title'] ?? 'Agent')} → {String(to?.props['title'] ?? 'Agent')}</span>
        <span className="agent-arrow-state">{delivery.kind === 'handoff' ? 'Handoff' : 'Message'} · {delivery.status}{direction.route.queued > 1 ? ` · ${direction.route.queued} queued` : ''}</span>
      </button>
    })}{textFor(arrow) && <div className="nodrag nopan rounded bg-white px-2 py-1 text-xs" style={{position:'absolute',transform:`translate(-50%, -50%) translate(${labelX}px,${labelY}px)`}}>{textFor(arrow)}</div>}</EdgeLabelRenderer>
  </>
}

function createConnection(editor: Editor, from: string, to: string) {
  if (editor.getIsReadonly() || from === to || !editor.getShape(from) || !editor.getShape(to)) return
  const start = editor.getShapePageBounds(from)?.center, end = editor.getShapePageBounds(to)?.center
  if (!start || !end) return
  const id = createShapeId()
  editor.markHistoryStoppingPoint('connect canvas items')
  editor.run(() => {
    editor.createShape<TLArrowShape>({ id, type:'arrow',x:start.x,y:start.y,props:{start:{x:0,y:0},end:{x:end.x-start.x,y:end.y-start.y},color:'violet'} })
    editor.createBindings([
      { id:createBindingId(),type:'arrow',fromId:id,toId:from,props:{terminal:'start',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true} },
      { id:createBindingId(),type:'arrow',fromId:id,toId:to,props:{terminal:'end',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true} },
    ])
  })
  editor.select(id)
}

function FlowSurface({ editor, locked, onMount }: {editor:Editor;locked:boolean;onMount:(editor:Editor|null)=>void}) {
  const flow = useReactFlow<CanvasNode,CanvasEdge>()
  const flowRef = useRef(flow)
  flowRef.current = flow
  const ref = useRef<HTMLDivElement>(null)
  const groupDrag = useRef<{ id: string; point: Point; x: number; y: number; pointer: number } | null>(null)
  const [arrowStart, setArrowStart] = useState<{id:string|null;point:Point}|null>(null)
  const [pointer, setPointer] = useState<Point|null>(null)
  const shapes = useValue('canvas records', () => editor.getCurrentPageShapes(), [editor])
  const selected = useValue('canvas selection', () => editor.getSelectedShapeIds(), [editor])
  const tool = useValue('active tool', () => editor.getCurrentToolId(), [editor])
  const viewport = useValue('canvas viewport', () => editor.getViewport(), [editor])
  const revision = useValue('canvas records revision', () => editor.store.revision.get(), [editor])
  useLayoutEffect(() => {
    editor.attachContainer(ref.current)
    editor.options.onBeforeCopyToClipboard = ({content}) => canvasClipboardContent(editor,content)
    editor.setViewportHandler((next,duration) => flowRef.current.setViewport(next,{duration:duration??0}))
    void flowRef.current.setViewport(editor.getViewport())
    onMount(editor)
    return () => {onMount(null);editor.setViewportHandler(null);editor.attachContainer(null)}
  }, [editor,onMount])
  useEffect(() => { editor.updateInstanceState({isReadonly:locked}); if(locked)setArrowStart(null) },[editor,locked])
  useEffect(() => {setArrowStart(null)},[tool])

  const {nodes,edges} = useMemo(() => {
    const selection = new Set(selected)
    const nodes:CanvasNode[] = shapes.filter(shape=>shape.type!=='arrow').map(shape=>{
      const transform=editor.getShapePageTransform(shape)
      const position=transform.applyToPoint({x:0,y:0})
      return {id:shape.id,type:'item',position,data:{shape},...shapeSize(shape),selected:selection.has(shape.id),draggable:!locked&&!editor.isShapeOrAncestorLocked(shape)&&tool==='select',selectable:tool==='select',connectable:!locked,
        zIndex:shape.type==='frame'?-100:shape.type==='group'?-50:1, ...(shape.type==='frame'?{dragHandle:'.canvas-pane-drag-handle'}:{})}
    })
    const edges:CanvasEdge[]=[]
    for (const shape of shapes) {
      if(shape.type!=='arrow')continue
      const arrow=shape as TLArrowShape, info=getArrowInfo(editor,arrow)
      const transform=editor.getShapePageTransform(shape)
      const ends = (['start','end'] as const).map(terminal=>{
        const binding=info.bindings[terminal]
        if(binding&&nodes.some(node=>node.id===binding.toId))return binding.toId
        const id=`endpoint:${shape.id}:${terminal}`
        const position=transform.applyToPoint(arrow.props[terminal]??{x:0,y:0})
        nodes.push({id,type:'endpoint',position,data:{shape:null},width:1,height:1,draggable:false,selectable:false,connectable:false,style:{opacity:0,pointerEvents:'none'}})
        return id
      })
      const marker=(head:string)=>head==='none'?undefined:{type:head==='arrow'?MarkerType.Arrow:MarkerType.ArrowClosed,color:getBoxPalette(arrow.props.color).dot,width:18,height:18}
      edges.push({id:shape.id,type:'connection',source:ends[0]!,target:ends[1]!,sourceHandle:ends[0]!.startsWith('endpoint:')?null:'out',targetHandle:ends[1]!.startsWith('endpoint:')?null:'in',data:{shape:arrow},selected:selection.has(shape.id),selectable:tool==='select',...(marker(arrow.props.arrowheadStart)?{markerStart:marker(arrow.props.arrowheadStart)!}:{}),...(marker(arrow.props.arrowheadEnd)?{markerEnd:marker(arrow.props.arrowheadEnd)!}:{})})
    }
    return {nodes,edges}
  },[editor,shapes,selected,locked,tool,revision])

  const onNodesChange=useCallback((changeset:NodeChangeset<CanvasNode>)=>{
    const changes = [...changeset]
    const selectChanges=changes.filter(change=>change.type==='select')
    if(selectChanges.length){const ids=new Set(editor.getSelectedShapeIds());for(const change of selectChanges)if(change.type==='select'){if(change.selected)ids.add(change.id);else ids.delete(change.id)}editor.select(...ids)}
    if(editor.getIsReadonly())return
    editor.run(()=>{
      for(const change of changes){
        if(change.type==='position'&&change.position){const shape=editor.getShape(change.id);if(!shape||editor.isShapeOrAncestorLocked(shape))continue
          const point=editor.getShapePageTransform(shape.parentId).invert().applyToPoint(change.position)
          editor.updateShape({id:shape.id,type:shape.type,x:point.x,y:point.y})
        }else if(change.type==='dimensions'&&change.dimensions&&change.resizing){const shape=editor.getShape(change.id);if(shape&&!editor.isShapeOrAncestorLocked(shape))editor.updateShape({id:shape.id,type:shape.type,props:{w:change.dimensions.width,h:change.dimensions.height}})}
      }
    })
  },[editor])
  const onEdgesChange=useCallback((changeset:EdgeChangeset<CanvasEdge>)=>{
    const changes = [...changeset]
    const ids=new Set(editor.getSelectedShapeIds());for(const change of changes)if(change.type==='select'){if(change.selected)ids.add(change.id);else ids.delete(change.id)}editor.select(...ids)
  },[editor])

  const placeShape=(type:string,point:Point)=>{
    if(editor.getIsReadonly())return
    const id=createShapeId()
    const size=type==='frame'?{w:560,h:360}:type==='note'?{w:200,h:200}:type==='text'?{w:240,h:72}:{w:320,h:260}
    let position={x:point.x-size.w/2,y:point.y-size.h/2}
    if(type==='frame')position=placePane({...position,...size},editor.getCurrentPageShapes().filter(s=>s.type==='frame').map(s=>({x:s.x,y:s.y,w:Number(s.props['w']),h:Number(s.props['h'])})))
    editor.markHistoryStoppingPoint('create canvas item')
    editor.run(() => { editor.createShape({id,type,...position,props:{...size,...(type==='frame'?{name:'Sub-context'}:type==='agent-box'?{title:`Agent Session ${editor.getCurrentPageShapes().filter(s=>s.type==='agent-box').length+1}`}:{text:'',color:type==='note'?'yellow':'black'})},meta:type==='frame'?{subcontextSlug:paneContextSlug(id)}:{}})
      if(type==='frame') {
        const paneBounds = editor.getShapePageBounds(id)!
        for (const shape of editor.getCurrentPageShapes()) {
          if (shape.id !== id && shape.parentId === editor.getCurrentPageId() && !['frame','arrow'].includes(shape.type) && paneBounds.containsPoint(editor.getShapePageBounds(shape)!.center)) finishNodeDrop(editor,shape.id)
        }
      } else dropIntoPane(id)
      editor.select(id)
    })
    editor.setCurrentTool('select')
  }
  const dropIntoPane=(id:string) => finishNodeDrop(editor,id)
  const arrowClick=(point:Point,id:string|null)=>{
    if(!arrowStart){setArrowStart({point,id});return}
    if(arrowStart.id&&id)createConnection(editor,arrowStart.id,id)
    else{
      const arrow=createShapeId();editor.markHistoryStoppingPoint('draw arrow');editor.run(()=>{
        editor.createShape<TLArrowShape>({id:arrow,type:'arrow',x:arrowStart.point.x,y:arrowStart.point.y,props:{start:{x:0,y:0},end:{x:point.x-arrowStart.point.x,y:point.y-arrowStart.point.y}}})
        for(const [terminal,target] of [['start',arrowStart.id],['end',id]] as const)if(target)editor.createBindings([{id:createBindingId(),type:'arrow',fromId:arrow,toId:target,props:{terminal,normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true}}])
      });editor.select(arrow)
    }
    setArrowStart(null);editor.setCurrentTool('select')
  }

  useEffect(()=>{
    const container=ref.current
    if(!container)return
    const editable=(target:EventTarget|null)=>target instanceof Element&&Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="dialog"],[role="combobox"]'))
    const keydown=(event:KeyboardEvent)=>{
      if(editable(event.target)||editor.menus.hasAnyOpenMenus())return
      const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey
      if(key==='escape'){setArrowStart(null);editor.cancel();editor.select();return}
      if(key===' '){if(event.target instanceof Element&&event.target.closest('button,a,[role="button"]'))return;event.preventDefault();editor.setCurrentTool('hand');return}
      if(mod&&key==='a'){event.preventDefault();editor.select(...editor.getCurrentPageShapes().map(s=>s.id));return}
      if(mod&&key==='c'){event.preventDefault();void handleNativeOrMenuCopy(editor);return}
      if(editor.getIsReadonly())return
      if(key==='delete'||key==='backspace'){event.preventDefault();requestCanvasDeletion(editor,editor.getSelectedShapeIds());return}
      if(mod&&key==='z'){event.preventDefault();if(event.shiftKey)editor.redo();else editor.undo();return}
      if(mod&&key==='y'){event.preventDefault();editor.redo();return}
      if(mod&&key==='d'){event.preventDefault();editor.duplicateShapes(editor.getSelectedShapeIds());return}
      if(mod&&key==='g'){event.preventDefault();if(event.shiftKey)editor.ungroupShapes(editor.getSelectedShapeIds());else editor.groupShapes(editor.getSelectedShapeIds());return}
      if(!mod&&!event.altKey){const next=({v:'select',h:'hand',b:'agent-box',n:'note',t:'text',f:'frame',a:'arrow',e:'eraser'} as Record<string,string>)[key];if(next){event.preventDefault();editor.setCurrentTool(next);return}}
      if(key.startsWith('arrow')){event.preventDefault();const step=event.shiftKey?10:1;const dx=key==='arrowleft'?-step:key==='arrowright'?step:0,dy=key==='arrowup'?-step:key==='arrowdown'?step:0;editor.markHistoryStoppingPoint('nudge selection');editor.updateShapes(editor.getSelectedShapes().map(s=>({id:s.id,type:s.type,x:s.x+dx,y:s.y+dy})))}
    }
    const keyup=(event:KeyboardEvent)=>{if(event.key===' '&&!editable(event.target))editor.setCurrentTool('select')}
    const paste=(event:ClipboardEvent)=>{if(editable(event.target)||editor.getIsReadonly())return;const text=event.clipboardData?.getData('text/plain');if(!text)return;if(pasteCanvasContent(editor,text))event.preventDefault()}
    container.addEventListener('keydown',keydown);container.addEventListener('keyup',keyup);container.addEventListener('paste',paste)
    return()=>{container.removeEventListener('keydown',keydown);container.removeEventListener('keyup',keyup);container.removeEventListener('paste',paste)}
  },[editor])

  useEffect(() => {
    const query=new URLSearchParams(window.location.search)
    if(query.get('canvyardCapture')!=='1')return
    const target=query.get('captureBox')
    const timer=window.setTimeout(()=>{
      let shape=target?editor.getShape(target):undefined
      const visited=new Set<string>()
      while(shape?.parentId.startsWith('shape:') && !visited.has(shape.id)){
        visited.add(shape.id)
        shape=editor.getShape(shape.parentId)
      }
      if(shape?.parentId.startsWith('page:'))editor.setCurrentPage(shape.parentId)
      const bounds=target?editor.getShapePageBounds(target):null
      if(bounds)editor.zoomToBounds(bounds,{animation:{duration:0}})
      else editor.zoomToFit({animation:{duration:0}})
      window.requestAnimationFrame(()=>window.requestAnimationFrame(()=>{if(ref.current)ref.current.dataset['captureReady']='true'}))
    },150)
    return()=>window.clearTimeout(timer)
  },[editor])

  return <div ref={ref} data-testid="flow-canvas" className={`relative h-full w-full outline-none canvas-tool-${tool}`} tabIndex={0}
    onPointerDownCapture={event => {
      editor.updateInstanceState({isFocused:true})
      if (locked || tool !== 'select' || event.button !== 0 || !(event.target instanceof Element) || event.target.closest('button,input,textarea,select,[contenteditable="true"],.react-flow__handle')) return
      const id = event.target.closest('[data-canvas-shape]')?.getAttribute('data-canvas-shape')
      let shape = id ? editor.getShape(id) : undefined
      if (!shape) return
      let group = shape.type === 'group' ? shape : undefined
      const seen = new Set<string>()
      while (shape && !seen.has(shape.id)) {
        seen.add(shape.id)
        if (shape.type === 'group') group = shape
        shape = editor.getShape(shape.parentId)
      }
      if (!group || editor.isShapeOrAncestorLocked(group)) return
      event.stopPropagation()
      event.preventDefault()
      event.currentTarget.focus({preventScroll:true})
      editor.select(group.id)
      editor.beginHistoryGroup('move group')
      groupDrag.current = {id:group.id,x:group.x,y:group.y,point:editor.screenToPage({x:event.clientX,y:event.clientY}),pointer:event.pointerId}
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      if (arrowStart) setPointer(flow.screenToFlowPosition({x:event.clientX,y:event.clientY}))
      const drag = groupDrag.current
      const group = drag ? editor.getShape(drag.id) : undefined
      if (!drag || !group) return
      const inverse = editor.getShapePageTransform(group.parentId).invert()
      const start = inverse.applyToPoint(drag.point)
      const point = inverse.applyToPoint(editor.screenToPage({x:event.clientX,y:event.clientY}))
      editor.updateShape({id:group.id,type:'group',x:drag.x+point.x-start.x,y:drag.y+point.y-start.y})
    }}
    onPointerUp={event => {
      const drag = groupDrag.current
      if (!drag) return
      groupDrag.current = null
      if (event.currentTarget.hasPointerCapture(drag.pointer)) event.currentTarget.releasePointerCapture(drag.pointer)
      finishNodeDrop(editor,drag.id)
      editor.endHistoryGroup()
    }}
    onPointerCancel={() => { groupDrag.current = null; editor.endHistoryGroup() }}>
    <CanvasBackground />
    <CanvasGrid x={viewport.x/viewport.zoom} y={viewport.y/viewport.zoom} z={viewport.zoom} size={20} />
    <ReactFlow<CanvasNode,CanvasEdge> nodes={nodes.length?nodes:EMPTY_NODES} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
      defaultViewport={editor.getViewport()} onMove={(_event,next)=>editor.setViewport(next)} minZoom={.05} maxZoom={4} deleteKeyCode={null} connectionMode={ConnectionMode.Loose}
      elevateNodesOnSelect={false} nodesDraggable={!locked&&tool==='select'} nodesConnectable={!locked} elementsSelectable={tool==='select'} selectionOnDrag={tool==='select'} selectionMode={SelectionMode.Partial} multiSelectionKeyCode={['Meta','Control','Shift']}
      panOnDrag={tool==='hand'?[0,1,2]:[1,2]} panOnScroll={false} zoomOnScroll zoomOnDoubleClick={false} zoomOnPinch preventScrolling
      onConnect={(connection:Connection)=>{if(connection.source&&connection.target)createConnection(editor,connection.source,connection.target)}}
      onPaneClick={event=>{ref.current?.focus({preventScroll:true});const point=flow.screenToFlowPosition({x:event.clientX,y:event.clientY});if(tool==='arrow')arrowClick(point,null);else if(!['select','hand','eraser'].includes(tool))placeShape(tool,point)}}
      onNodeClick={(event,node)=>{
        const shape=node.data.shape;if(!shape)return
        const point=flow.screenToFlowPosition({x:event.clientX,y:event.clientY})
        if(tool==='arrow'){arrowClick(point,shape.id);return}
        if(tool==='eraser'&&!locked){requestCanvasDeletion(editor,[shape.id]);return}
        if(!['select','hand'].includes(tool)){placeShape(tool,point);return}
        if(tool!=='select')return
        if(shape.type==='widget-box'&&(Number(shape.props['w'])<480||Number(shape.props['h'])<320))openWidgetIdAtom.set(String(shape.props['widgetId']))
        if(shape.type==='agent-box'&&shape.meta['subagentTaskId'])openChatForBox(shape.id)
      }}
      onNodeDoubleClick={(_event,node)=>{
        const shape=node.data.shape;if(!shape)return
        if(shape.type==='frame'){if(!locked)openPaneContextIdAtom.set(shape.id)}
        else if(shape.type==='agent-box'&&isAgentCardCollapsed(shape as AgentCardShape)&&!locked){const change=toggleAgentCardDisplay(shape as AgentCardShape);if(change){editor.markHistoryStoppingPoint('expand agent');editor.updateShape({id:shape.id,type:shape.type,...change})}}
      }}
      onEdgeClick={(_event,edge)=>{
        if(tool==='eraser'){if(!locked)requestCanvasDeletion(editor,[edge.id]);return}
        const arrow=edge.data?.shape;if(!arrow)return
        const info=getArrowInfo(editor,arrow),from=info.bindings.start?.toId,to=info.bindings.end?.toId
        if(from&&to&&from!==to&&editor.getShape(from)?.type==='agent-box'&&editor.getShape(to)?.type==='agent-box'&&(arrow.props.arrowheadStart!=='none'||arrow.props.arrowheadEnd!=='none'))openAgentConversationAtom.set({boxId:from,peerBoxId:to})
      }}
      onNodeDragStart={()=>{editor.beginHistoryGroup('move canvas items');editor.setInputState({isDragging:true})}}
      onNodeDragStop={(_event,node,dragged)=>{editor.run(()=>{for(const item of dragged.length?dragged:[node])dropIntoPane(item.id)});editor.setInputState({isDragging:false});editor.endHistoryGroup()}}
      onMoveStart={()=>editor.setInputState({isPanning:true})} onMoveEnd={()=>editor.setInputState({isPanning:false})}
    />
    {arrowStart&&pointer&&<svg className="pointer-events-none absolute inset-0 z-[200] h-full w-full"><line x1={arrowStart.point.x*viewport.zoom+viewport.x} y1={arrowStart.point.y*viewport.zoom+viewport.y} x2={pointer.x*viewport.zoom+viewport.x} y2={pointer.y*viewport.zoom+viewport.y} stroke="#7c3aed" strokeWidth={2} strokeDasharray="6 4" /></svg>}
    {tool==='arrow'&&<div role="status" className="pointer-events-none absolute top-3 left-1/2 z-[310] -translate-x-1/2 rounded-lg bg-white px-3 py-2 text-xs text-slate-600 shadow-sm">{arrowStart?'Choose the destination · Esc to cancel':'Choose the source, then the destination'}</div>}
    <CanvasToolbar /><SelectionOnlyStylePanel /><CanvasNavigationPanel /><CanvasDeletionDialog />
  </div>
}

export function FlowCanvas(props:{editor:Editor;locked:boolean;onMount:(editor:Editor|null)=>void}) {
  return <EditorContext.Provider value={props.editor}><ReactFlowProvider><FlowSurface {...props}/></ReactFlowProvider></EditorContext.Provider>
}
