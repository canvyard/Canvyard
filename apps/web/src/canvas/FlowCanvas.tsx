import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Handle, Position, NodeResizer, BaseEdge, EdgeLabelRenderer,
  ConnectionMode, SelectionMode, MarkerType, useReactFlow, useReactFlowStoreApi,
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
import { agentRouteKey, paneContextSlug, placePane } from '@canvyard/shared'
import { agentRouteActivityAtom, openAgentConversationAtom, openChatForBox, openPaneContextIdAtom, openWidgetIdAtom } from '../state/appState'
import { arrowGeometry, constrainContextPane, finishNodeDrop } from './engine/geometry.ts'
import { CanvasAnnotation } from './CanvasAnnotation.tsx'
import { CanvasLine } from './CanvasLine.tsx'
import { ArrowBendHandle } from './ArrowBendHandle.tsx'
import { marqueeArrowIds } from './canvasSelection.ts'
import { beginCanvasText, createCanvasText, textFor } from './canvasText.ts'
import { canvasInk, canvasStrokeWidth } from './canvasStyles.ts'
import { CanvasMoveGesture, snapCanvasMove, normalizeStroke, type AlignmentGuide } from './canvasGestures.ts'
import { CanvasPanGesture, shiftWheelDelta } from './canvasPan.ts'
import { CanvasContextMenu } from './ui/CanvasContextMenu'
import { isAgentCardCollapsed, toggleAgentCardDisplay } from './agentCardDisplay'
import { isWidgetCardCollapsed } from './widgetCardDisplay'

export type CanvasNode = Node<{ shape: TLShape | null }, 'item' | 'endpoint'>
export type CanvasEdge = Edge<{ shape: TLArrowShape }, 'connection'>
const EMPTY_NODES: CanvasNode[] = []
const NODE_TYPES = { item: CanvasItem, endpoint: Endpoint }
const EDGE_TYPES = { connection: ConnectionEdge }

function shapeSize(shape: TLShape) {
  return { width: Math.max(1, Number(shape.props['w']) || (shape.type === 'note' ? 200 : 240)), height: Math.max(1, Number(shape.props['h']) || (shape.type === 'text' ? 25 : 200)) }
}
function Endpoint() { return <><Handle type="source" position={Position.Right} /><Handle type="target" position={Position.Left} /></> }

function CanvasItem({ data, selected }: NodeProps<CanvasNode>) {
  const editor = useEditor()
  const shape = data.shape!
  const locked = useValue('node locked', () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape), [editor, shape])
  const editing = useValue('node editing', () => editor.getEditingShapeId() === shape.id, [editor, shape.id])
  const collapsed = shape.type === 'agent-box' && isAgentCardCollapsed(shape as AgentCardShape)
    || shape.type === 'widget-box' && isWidgetCardCollapsed(shape as WidgetBoxShape)
  const line = shape.type === 'line'
  const textResize=useRef<{pointer:number;x:number;width:number;zoom:number}|null>(null)
  const resizable = selected && !editing && !locked && !collapsed && !line && shape.type !== 'group'
  const startResize = useCallback(() => {
    editor.beginHistoryGroup('resize canvas item')
    editor.setInputState({ isDragging: true })
  }, [editor])
  const finishResize = useCallback(() => {
    if (shape.type === 'frame') constrainContextPane(editor, shape.id)
    editor.setInputState({ isDragging: false })
    editor.endHistoryGroup()
  }, [editor, shape.id, shape.type])
  return <div data-canvas-shape={shape.id} data-shape-type={shape.type} className={`canvas-item h-full w-full ${line?'canvas-line-item':''} ${selected && !editing && !line ? 'canvas-item-selected' : ''}`} style={{ opacity: shape.opacity, transform: editor.getShapePageTransform(shape).rotation ? `rotate(${editor.getShapePageTransform(shape).rotation}rad)` : undefined, transformOrigin: '0 0', pointerEvents:line?'none':undefined }}>
    {shape.type==='text'?resizable&&<button type="button" aria-label="Resize text width" className="canvas-text-width-handle nodrag nopan absolute right-0 top-1/2 z-10 -translate-y-1/2 translate-x-1/2"
      onPointerDown={event=>{event.preventDefault();event.stopPropagation();textResize.current={pointer:event.pointerId,x:event.clientX,width:Number(shape.props['w']),zoom:editor.getZoomLevel()};event.currentTarget.setPointerCapture(event.pointerId);editor.beginHistoryGroup('wrap canvas text');editor.updateShape({id:shape.id,type:shape.type,props:{autoSize:false}})}}
      onPointerMove={event=>{event.stopPropagation();const resize=textResize.current;if(resize&&resize.pointer===event.pointerId)editor.updateShape({id:shape.id,type:shape.type,props:{w:Math.max(24,resize.width+(event.clientX-resize.x)/resize.zoom)}})}}
      onPointerUp={event=>{event.stopPropagation();textResize.current=null;editor.endHistoryGroup();if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)}}
      onPointerCancel={()=>{textResize.current=null;editor.endHistoryGroup()}} onLostPointerCapture={()=>{if(textResize.current){textResize.current=null;editor.endHistoryGroup()}}}
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{event.stopPropagation();if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();editor.markHistoryStoppingPoint('wrap canvas text');editor.updateShape({id:shape.id,type:shape.type,props:{autoSize:false,w:Math.max(24,Number(shape.props['w'])+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?40:10))}})}}}/>:<NodeResizer nodeId={shape.id} isVisible={resizable} minWidth={shape.type === 'agent-box' || shape.type === 'frame' || shape.type === 'widget-box' ? 240 : 40} minHeight={shape.type === 'frame' ? 180 : shape.type === 'agent-box' ? shape.meta['subagentTaskId'] ? 160 : 190 : shape.type === 'widget-box' ? 150 : 32}
      onResizeStart={startResize} onResizeEnd={finishResize} />}
    {shape.type === 'agent-box' ? <AgentCardNode shape={shape as AgentCardShape} />
      : shape.type === 'widget-box' ? <WidgetBoxNode shape={shape as WidgetBoxShape} />
        : shape.type === 'frame' ? <ContextPaneNode shape={shape as TLFrameShape} />
          : shape.type === 'group' ? <div className="h-full w-full rounded border border-dashed border-slate-300/50" /> : line ? <CanvasLine shape={shape} selected={selected}/> : <CanvasAnnotation shape={shape} />}
    {!editing && <>
      <Handle id="in" type="target" position={Position.Left} isConnectable={!locked&&!line} className={`canvas-handle ${line?'canvas-line-connection-handle':''}`} />
      <Handle id="out" type="source" position={Position.Right} isConnectable={!locked&&!line} className={`canvas-handle ${line?'canvas-line-connection-handle':''}`} />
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
  const color = ({running:'#6366f1',queued:'#b77907',delivered:'#059669',failed:'#e11d48',cancelled:'#64748b'} as Record<string,string>)[status] ?? canvasInk(arrow.props.color)
  return <>
    <g data-canvas-shape={id}><BaseEdge id={id} path={path} {...(markerStart ? {markerStart} : {})} {...(markerEnd ? {markerEnd} : {})} style={{ stroke: color, strokeWidth: canvasStrokeWidth(arrow.props.size), filter:selected?'drop-shadow(0 0 2px #818cf8)':undefined, opacity: arrow.opacity, strokeDasharray: status === 'running' || status === 'queued' || arrow.props.dash === 'dashed' ? '7 5' : undefined }} className={status === 'running' ? 'agent-arrow-running' : undefined} /></g>
    <EdgeLabelRenderer>{selected && !locked && (['start','end'] as const).map(terminal => {
      const point = terminal === 'start' ? start : end
      return <button key={terminal} type="button" aria-label={`Move arrow ${terminal}`} className="canvas-arrow-endpoint nodrag nopan absolute h-3 w-3 cursor-crosshair rounded-full border-2 border-indigo-500 bg-white"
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
    })}{selected&&!locked&&<ArrowBendHandle key="midpoint" arrow={arrow} point={middle}/>}{activity.map((direction, index) => {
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
    const {opacity,...style}=editor.getStyleForNextShape('arrow')
    editor.createShape<TLArrowShape>({ id, type:'arrow',x:start.x,y:start.y,opacity,props:{...style,start:{x:0,y:0},end:{x:end.x-start.x,y:end.y-start.y}} })
    editor.createBindings([
      { id:createBindingId(),type:'arrow',fromId:id,toId:from,props:{terminal:'start',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true} },
      { id:createBindingId(),type:'arrow',fromId:id,toId:to,props:{terminal:'end',normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true} },
    ])
  })
  editor.select(id)
}

function FlowSurface({ editor, locked, onMount }: {editor:Editor;locked:boolean;onMount:(editor:Editor|null)=>void}) {
  const pan = useMemo(() => new CanvasPanGesture(editor), [editor])
  const move = useMemo(() => new CanvasMoveGesture(editor), [editor])
  const moveCapture = useRef<Element | null>(null)
  const flow = useReactFlow<CanvasNode,CanvasEdge>()
  const {selectionStore,viewportStore}=useReactFlowStoreApi<CanvasNode,CanvasEdge>()
  const flowRef = useRef(flow)
  flowRef.current = flow
  const ref = useRef<HTMLDivElement>(null)
  const groupDrag = useRef<{ id: string; point: Point; x: number; y: number; pointer: number } | null>(null)
  const [arrowStart, setArrowStart] = useState<{id:string|null;point:Point}|null>(null)
  const [pointer, setPointer] = useState<Point|null>(null)
  const [guides, setGuides] = useState<AlignmentGuide[]>([])
  const [stroke, setStroke] = useState<Point[]>([])
  const [contextMenu, setContextMenu] = useState<{x:number;y:number;point:Point}|null>(null)
  const closeContextMenu = useCallback(() => { setContextMenu(null); ref.current?.focus({preventScroll:true}) }, [])
  type Gesture = { pointer:number; start:Point; screen:Point; points:Point[]; tool:string; id:string|null; completing:boolean }
  const gesture = useRef<Gesture|null>(null)
  const suppressClick = useRef(false)
  const altPressed = useRef(false)
  const spaceTool = useRef<string|null>(null)
  const shapes = useValue('canvas records', () => editor.getCurrentPageShapes(), [editor])
  const selected = useValue('canvas selection', () => editor.getSelectedShapeIds(), [editor])
  const editingId = useValue('canvas editing shape', () => editor.getEditingShapeId(), [editor])
  const tool = useValue('active tool', () => editor.getCurrentToolId(), [editor])
  const viewport = useValue('canvas viewport', () => editor.getViewport(), [editor])
  const nextStyle = useValue('drawing style', () => editor.getStyleForNextShape(tool), [editor,tool])
  const revision = useValue('canvas records revision', () => editor.store.revision.get(), [editor])
  useEffect(()=>{
    if(tool!=='select')return
    // React Flow derives marquee edges from selected nodes, which misses free
    // arrows. Select arrows by their visible curve whenever the rectangle changes.
    return selectionStore.subscribe((state,previous)=>{
      const rect=state.userSelectionRect
      if(!rect||rect===previous.userSelectionRect||!rect.width||!rect.height)return
      const [x,y,zoom]=viewportStore.getState().transform
      const nodes=editor.getSelectedShapeIds().filter(id=>editor.getShape(id)?.type!=='arrow')
      editor.select(...nodes,...marqueeArrowIds(editor,rect,{x,y,zoom}))
    })
  },[editor,selectionStore,viewportStore,tool])
  useLayoutEffect(() => {
    editor.attachContainer(ref.current)
    editor.options.onBeforeCopyToClipboard = ({content}) => canvasClipboardContent(editor,content)
    editor.setViewportHandler((next,duration) => flowRef.current.setViewport(next,{duration:duration??0}))
    void flowRef.current.setViewport(editor.getViewport())
    onMount(editor)
    return () => {onMount(null);editor.setViewportHandler(null);editor.attachContainer(null)}
  }, [editor,onMount])
  useEffect(() => { editor.updateInstanceState({isReadonly:locked}); if(locked)setArrowStart(null) },[editor,locked])
  useEffect(() => {setArrowStart(null);setPointer(null)},[tool])
  useEffect(()=>{
    const container=ref.current
    if(!container)return
    const wheel=(event:WheelEvent)=>{
      if(!(event.target instanceof Element)||!event.target.closest('.react-flow')||event.target.closest('.nowheel,input,textarea,select,iframe,[contenteditable="true"]'))return
      const delta=shiftWheelDelta(event,container.clientWidth)
      if(delta===null)return
      event.preventDefault();event.stopPropagation()
      const viewport=editor.getViewport()
      editor.panTo({x:viewport.x-delta,y:viewport.y})
    }
    container.addEventListener('wheel',wheel,{capture:true,passive:false})
    return()=>container.removeEventListener('wheel',wheel,true)
  },[editor])

  const {nodes,edges} = useMemo(() => {
    const selection = new Set(selected)
    const nodes:CanvasNode[] = shapes.filter(shape=>shape.type!=='arrow').map(shape=>{
      const transform=editor.getShapePageTransform(shape)
      const position=transform.applyToPoint({x:0,y:0})
      const size=shapeSize(shape)
      // These handles have fixed positions. Supplying their bounds keeps edges
      // mounted during record updates and while text editing hides the DOM handles.
      // The resizer reads measured dimensions even when explicit handle bounds
      // let React Flow skip DOM measurement. Keep both sets of bounds in sync.
      return {id:shape.id,type:'item',position,data:{shape},...size,measured:{width:size.width,height:size.height},
        handles:[{id:'in',type:'target',position:Position.Left,x:-5,y:size.height/2-5,width:10,height:10},{id:'out',type:'source',position:Position.Right,x:size.width-5,y:size.height/2-5,width:10,height:10}],
        selected:selection.has(shape.id)&&shape.id!==editingId,draggable:!locked&&!editor.isShapeOrAncestorLocked(shape)&&tool==='select'&&shape.id!==editingId,selectable:tool==='select'&&shape.id!==editingId,connectable:!locked&&shape.id!==editingId,
        zIndex:shape.type==='frame'?-100:shape.type==='group'?-50:1, ...(shape.type==='line'?{className:'canvas-line-node',style:{pointerEvents:'none'}}:{}), ...(shape.type==='frame'?{dragHandle:'.canvas-pane-drag-handle'}:{})}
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
        // Free arrow anchors have fixed dimensions and need no DOM measurement.
        nodes.push({id,type:'endpoint',position,data:{shape:null},width:1,height:1,
          handles:[{type:'source',position:Position.Right,x:1,y:0,width:1,height:1},{type:'target',position:Position.Left,x:0,y:0,width:1,height:1}],
          draggable:false,selectable:false,connectable:false,style:{opacity:0,pointerEvents:'none'}})
        return id
      })
      const marker=(head:string)=>head==='none'?undefined:{type:head==='arrow'?MarkerType.Arrow:MarkerType.ArrowClosed,color:canvasInk(arrow.props.color),width:18,height:18}
      edges.push({id:shape.id,type:'connection',source:ends[0]!,target:ends[1]!,sourceHandle:ends[0]!.startsWith('endpoint:')?null:'out',targetHandle:ends[1]!.startsWith('endpoint:')?null:'in',data:{shape:arrow},selected:selection.has(shape.id),selectable:tool==='select',...(marker(arrow.props.arrowheadStart)?{markerStart:marker(arrow.props.arrowheadStart)!}:{}),...(marker(arrow.props.arrowheadEnd)?{markerEnd:marker(arrow.props.arrowheadEnd)!}:{})})
    }
    return {nodes,edges}
  },[editor,shapes,selected,editingId,locked,tool,revision])

  const onNodesChange=useCallback((changeset:NodeChangeset<CanvasNode>)=>{
    const changes = [...changeset]
    const selectChanges=changes.filter(change=>change.type==='select')
    if(selectChanges.length){const ids=new Set(editor.getSelectedShapeIds());for(const change of selectChanges)if(change.type==='select'){if(change.selected)ids.add(change.id);else ids.delete(change.id)}editor.select(...ids)}
    if(editor.getIsReadonly())return
    const positions = changes.filter(change => change.type === 'position' && change.position && change.dragging !== undefined)
    const first = positions[0]
    const movingIds = positions.map(change => change.id)
    const snap = first?.type === 'position' && first.position && !altPressed.current
      ? snapCanvasMove(editor, first.id, first.position, movingIds, editor.getViewport().zoom) : {dx:0,dy:0,guides:[]}
    if (positions.length) setGuides(positions.some(change=>change.type==='position'&&change.dragging) ? snap.guides : [])
    editor.run(()=>{
      for(const change of changes){
        if(change.type==='position'&&change.position){const shape=editor.getShape(change.id);if(!shape||editor.isShapeOrAncestorLocked(shape))continue
          const point=editor.getShapePageTransform(shape.parentId).invert().applyToPoint({x:change.position.x+(change.dragging!==undefined?snap.dx:0),y:change.position.y+(change.dragging!==undefined?snap.dy:0)})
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
    if(type==='text'){const id=createCanvasText(editor,point);if(id)dropIntoPane(id);return}
    const id=createShapeId()
    const style=editor.getStyleForNextShape(type)
    const {opacity,...styleProps}=style
    const size=type==='frame'?{w:560,h:360}:type==='note'?{w:200,h:200}:type==='text'?{w:240,h:72}:{w:320,h:260}
    let position=type==='text'?{x:point.x-12,y:point.y-12}:{x:point.x-size.w/2,y:point.y-size.h/2}
    if(type==='frame')position=placePane({...position,...size},editor.getCurrentPageShapes().filter(s=>s.type==='frame').map(s=>({x:s.x,y:s.y,w:Number(s.props['w']),h:Number(s.props['h'])})))
    editor.markHistoryStoppingPoint('create canvas item')
    editor.run(() => { editor.createShape({id,type,...position,opacity,props:{...size,...styleProps,...(type==='frame'?{name:'Sub-context'}:type==='agent-box'?{title:`Agent Session ${editor.getCurrentPageShapes().filter(s=>s.type==='agent-box').length+1}`}:{text:'',color:style.color})},meta:type==='frame'?{subcontextSlug:paneContextSlug(id)}:{}})
      if(type==='frame') {
        const paneBounds = editor.getShapePageBounds(id)!
        for (const shape of editor.getCurrentPageShapes()) {
          if (shape.id !== id && shape.parentId === editor.getCurrentPageId() && !['frame','arrow'].includes(shape.type) && paneBounds.containsPoint(editor.getShapePageBounds(shape)!.center)) finishNodeDrop(editor,shape.id)
        }
      } else dropIntoPane(id)
      editor.select(id)
    })
    if(type!=='note'||!editor.getIsToolLocked())editor.setCurrentTool('select')
    if(type==='note')beginCanvasText(editor,id)
  }
  const dropIntoPane=(id:string) => finishNodeDrop(editor,id)
  const targetAt=(point:Point)=>editor.getCurrentPageShapes().reverse()
    .sort((a,b)=>Number(a.type==='frame'||a.type==='group')-Number(b.type==='frame'||b.type==='group'))
    .find(shape=>shape.type!=='arrow'&&!editor.isShapeOrAncestorLocked(shape)&&editor.getShapePageBounds(shape)?.containsPoint(point))?.id??null
  const finishArrow=(start:{point:Point;id:string|null},point:Point,id:string|null)=>{
    if(editor.getIsReadonly())return
    if(start.id&&start.id===id)return
    const arrow=createShapeId();editor.markHistoryStoppingPoint('draw arrow');editor.run(()=>{
      const {opacity,...style}=editor.getStyleForNextShape('arrow')
      editor.createShape<TLArrowShape>({id:arrow,type:'arrow',x:start.point.x,y:start.point.y,opacity,props:{...style,start:{x:0,y:0},end:{x:point.x-start.point.x,y:point.y-start.point.y}}})
      for(const [terminal,target] of [['start',start.id],['end',id]] as const)if(target)editor.createBindings([{id:createBindingId(),type:'arrow',fromId:arrow,toId:target,props:{terminal,normalizedAnchor:{x:.5,y:.5},isExact:false,isPrecise:true}}])
    });editor.select(arrow)
    setArrowStart(null);setPointer(null);if(!editor.getIsToolLocked())editor.setCurrentTool('select')
  }
  const cancelGesture=()=>{
    const movePointer=move.pointerId
    if(movePointer!==undefined){
      suppressClick.current=move.end(movePointer)
      if(moveCapture.current?.hasPointerCapture(movePointer))moveCapture.current.releasePointerCapture(movePointer)
    }
    moveCapture.current=null
    const panPointer=pan.pointerId
    pan.cancel()
    if(panPointer!==undefined&&ref.current?.hasPointerCapture(panPointer))ref.current.releasePointerCapture(panPointer)
    const current=gesture.current
    if(current&&ref.current?.hasPointerCapture(current.pointer))ref.current.releasePointerCapture(current.pointer)
    gesture.current=null;setStroke([]);setArrowStart(null);setPointer(null);setGuides([])
    groupDrag.current=null;editor.setInputState({isDragging:false,isPanning:false});editor.endHistoryGroup()
  }

  useEffect(()=>{
    const container=ref.current
    if(!container)return
    const editable=(target:EventTarget|null)=>target instanceof Element&&Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="dialog"],[role="combobox"],[role="menu"],[data-chat-surface]'))
    const keydown=(event:KeyboardEvent)=>{
      altPressed.current=event.altKey
      const active=container.ownerDocument.activeElement
      if(!container.contains(active)&&!(active===container.ownerDocument.body&&editor.getInstanceState().isFocused))return
      if(editable(event.target)||editor.getEditingShapeId()||editor.menus.hasAnyOpenMenus())return
      const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey
      if(key.startsWith('arrow')&&event.target instanceof Element&&event.target.closest('[data-canvas-point-handle]'))return
      if(key==='escape'){event.preventDefault();cancelGesture();setContextMenu(null);editor.cancel();editor.setCurrentTool('select');editor.select();return}
      if(key===' '){if(event.target instanceof Element&&event.target.closest('button,a,[role="button"]'))return;event.preventDefault();if(!event.repeat&&spaceTool.current===null)spaceTool.current=editor.getCurrentToolId();editor.setCurrentTool('hand');return}
      if(mod&&key==='a'){event.preventDefault();editor.select(...editor.getCurrentPageShapes().map(s=>s.id));return}
      if(mod&&key==='c'){event.preventDefault();void handleNativeOrMenuCopy(editor);return}
      if(editor.getIsReadonly())return
      if(key==='delete'||key==='backspace'){event.preventDefault();requestCanvasDeletion(editor,editor.getSelectedShapeIds());return}
      if(mod&&key==='z'){event.preventDefault();if(event.shiftKey)editor.redo();else editor.undo();return}
      if(mod&&key==='y'){event.preventDefault();editor.redo();return}
      if(mod&&key==='d'){event.preventDefault();editor.duplicateShapes(editor.getSelectedShapeIds());return}
      if(mod&&key==='g'){event.preventDefault();if(event.shiftKey)editor.ungroupShapes(editor.getSelectedShapeIds());else editor.groupShapes(editor.getSelectedShapeIds());return}
      if(!mod&&!event.altKey){const next=({v:'select',h:'hand',b:'agent-box',n:'note',t:'text',f:'frame',a:'arrow',d:'draw',l:'line',p:'highlight',e:'eraser'} as Record<string,string>)[key];if(next){event.preventDefault();editor.setCurrentTool(next);return}}
      if(key.startsWith('arrow')){event.preventDefault();const step=event.shiftKey?10:1;const dx=key==='arrowleft'?-step:key==='arrowright'?step:0,dy=key==='arrowup'?-step:key==='arrowdown'?step:0;editor.markHistoryStoppingPoint('nudge selection');editor.updateShapes(editor.getSelectedShapes().map(s=>({id:s.id,type:s.type,x:s.x+dx,y:s.y+dy})))}
    }
    const keyup=(event:KeyboardEvent)=>{altPressed.current=event.altKey;if(event.key===' '&&spaceTool.current!==null){editor.setCurrentTool(spaceTool.current);spaceTool.current=null}}
    const paste=(event:ClipboardEvent)=>{if(editable(event.target)||editor.getIsReadonly())return;const text=event.clipboardData?.getData('text/plain');if(!text)return;if(pasteCanvasContent(editor,text))event.preventDefault()}
    const document=container.ownerDocument
    document.addEventListener('keydown',keydown,true);document.addEventListener('keyup',keyup);container.addEventListener('paste',paste)
    return()=>{document.removeEventListener('keydown',keydown,true);document.removeEventListener('keyup',keyup);container.removeEventListener('paste',paste)}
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
    onContextMenuCapture={event=>{
      if(!(event.target instanceof Element)||event.target.closest('button,input,textarea,select,[contenteditable="true"],iframe,[role="toolbar"],[role="menu"],[data-chat-surface]'))return
      if(event.ctrlKey){event.preventDefault();return}
      event.preventDefault();event.stopPropagation();ref.current?.focus({preventScroll:true})
      const shapeId=event.target.closest('[data-canvas-shape]')?.getAttribute('data-canvas-shape')??event.target.closest('.react-flow__edge')?.getAttribute('data-id')
      if(shapeId&&!editor.getSelectedShapeIds().includes(shapeId))editor.select(shapeId)
      else if(!shapeId)editor.select()
      const rect=event.currentTarget.getBoundingClientRect()
      setContextMenu({x:Math.max(4,Math.min(event.clientX-rect.left,rect.width-216)),y:Math.max(4,Math.min(event.clientY-rect.top,rect.height-330)),point:editor.screenToPage({x:event.clientX,y:event.clientY})})
    }}
    onClickCapture={event=>{if(suppressClick.current){suppressClick.current=false;if(!(event.target instanceof Element)||!event.target.closest('button,input,textarea,select,[role="toolbar"],[role="menu"],[data-chat-surface]')){event.preventDefault();event.stopPropagation()}}}}
    onPointerDownCapture={event => {
      editor.updateInstanceState({isFocused:true})
      if((event.button!==0&&!(event.ctrlKey&&event.button===2))||!(event.target instanceof Element)||event.target.closest('button,input,textarea,select,[contenteditable="true"],iframe,[role="toolbar"],[role="menu"],[data-chat-surface],.react-flow__resize-control'))return
      event.currentTarget.focus({preventScroll:true})
      altPressed.current=event.altKey
      if(pan.begin(event)){event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);return}
      if(!locked&&['draw','line','highlight','arrow'].includes(tool)){
        event.preventDefault();event.stopPropagation();suppressClick.current=false
        const point=editor.screenToPage({x:event.clientX,y:event.clientY})
        const start=tool==='arrow'&&arrowStart?arrowStart:{point,id:targetAt(point)}
        gesture.current={pointer:event.pointerId,start:start.point,screen:{x:event.clientX,y:event.clientY},points:[point],tool,id:start.id,completing:!!arrowStart}
        event.currentTarget.setPointerCapture(event.pointerId)
        if(tool==='arrow'){setArrowStart(start);setPointer(point)}else setStroke([point])
        return
      }
      if (locked || tool !== 'select' || event.target.closest('.react-flow__handle')) return
      const id = event.target.closest('[data-canvas-shape]')?.getAttribute('data-canvas-shape')
      let shape = id ? editor.getShape(id) : undefined
      if (!shape) return
      if(shape.type==='arrow'&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey&&move.begin(shape.id,{pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY})){
        event.preventDefault();event.stopPropagation()
        moveCapture.current=event.target;event.target.setPointerCapture(event.pointerId)
        return
      }
      let group = shape.type === 'group' ? shape : undefined
      const seen = new Set<string>()
      while (shape && !seen.has(shape.id)) {
        seen.add(shape.id)
        if (shape.type === 'group') group = shape
        shape = editor.getShape(shape.parentId)
      }
      if (!group || editor.isShapeOrAncestorLocked(group)) return
      event.stopPropagation();event.preventDefault();editor.select(group.id)
      editor.beginHistoryGroup('move group')
      groupDrag.current = {id:group.id,x:group.x,y:group.y,point:editor.screenToPage({x:event.clientX,y:event.clientY}),pointer:event.pointerId}
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      altPressed.current=event.altKey
      if(pan.move(event)||move.move(event))return
      const point=editor.screenToPage({x:event.clientX,y:event.clientY})
      if (arrowStart) setPointer(point)
      const current=gesture.current
      if(current){
        if(current.tool==='arrow'){setPointer(point);return}
        if(current.tool==='line')current.points=[current.start,event.shiftKey?Math.abs(point.x-current.start.x)>Math.abs(point.y-current.start.y)?{x:point.x,y:current.start.y}:{x:current.start.x,y:point.y}:point]
        else if(Math.hypot(point.x-current.points.at(-1)!.x,point.y-current.points.at(-1)!.y)*viewport.zoom>=1)current.points.push(point)
        setStroke([...current.points]);return
      }
      const drag = groupDrag.current
      const group = drag ? editor.getShape(drag.id) : undefined
      if (!drag || !group) return
      const inverse = editor.getShapePageTransform(group.parentId).invert()
      const start = inverse.applyToPoint(drag.point)
      const local = inverse.applyToPoint(point)
      const next={x:drag.x+local.x-start.x,y:drag.y+local.y-start.y}
      const page=editor.getShapePageTransform(group.parentId).applyToPoint(next)
      const snap=event.altKey?{dx:0,dy:0,guides:[]}:snapCanvasMove(editor,group.id,page,[group.id],viewport.zoom)
      const snapped=inverse.applyToPoint({x:page.x+snap.dx,y:page.y+snap.dy})
      setGuides(snap.guides);editor.updateShape({id:group.id,type:'group',...snapped})
    }}
    onPointerUp={event => {
      if(move.pointerId===event.pointerId){
        suppressClick.current=move.end(event.pointerId)
        if(moveCapture.current?.hasPointerCapture(event.pointerId))moveCapture.current.releasePointerCapture(event.pointerId)
        moveCapture.current=null;return
      }
      if(pan.end(event.pointerId)){suppressClick.current=true;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);return}
      const current=gesture.current
      if(current){
        gesture.current=null;suppressClick.current=true
        if(event.currentTarget.hasPointerCapture(current.pointer))event.currentTarget.releasePointerCapture(current.pointer)
        const point=editor.screenToPage({x:event.clientX,y:event.clientY})
        if(current.tool==='arrow'){
          if(current.completing||Math.hypot(event.clientX-current.screen.x,event.clientY-current.screen.y)>4)finishArrow({point:current.start,id:current.id},point,targetAt(point))
          return
        }
        if(!editor.getIsReadonly()){
          if(current.points.length===1)current.points.push({x:current.start.x+.1,y:current.start.y+.1})
          const normalized=normalizeStroke(current.points)
          const id=createShapeId();editor.markHistoryStoppingPoint('draw on canvas')
          const {opacity,...style}=editor.getStyleForNextShape(current.tool)
          editor.createShape({id,type:current.tool,x:normalized.x,y:normalized.y,opacity,props:{...style,w:normalized.w,h:normalized.h,drawWidth:normalized.w,drawHeight:normalized.h,...(current.tool==='line'?{points:normalized.points}:{segments:[{type:'free',points:normalized.points}]}),fill:'none'}})
          dropIntoPane(id);editor.select(id)
        }
        setStroke([]);if(!editor.getIsToolLocked())editor.setCurrentTool('select');return
      }
      const drag = groupDrag.current
      if (!drag) return
      groupDrag.current = null;suppressClick.current=true;setGuides([])
      if (event.currentTarget.hasPointerCapture(drag.pointer)) event.currentTarget.releasePointerCapture(drag.pointer)
      finishNodeDrop(editor,drag.id);editor.endHistoryGroup()
    }}
    onPointerCancel={cancelGesture} onLostPointerCapture={event=>{pan.end(event.pointerId);if(move.pointerId===event.pointerId){suppressClick.current=move.end(event.pointerId);moveCapture.current=null}}}>
    <CanvasBackground />
    <CanvasGrid x={viewport.x/viewport.zoom} y={viewport.y/viewport.zoom} z={viewport.zoom} size={20} />
    <ReactFlow<CanvasNode,CanvasEdge> nodes={nodes.length?nodes:EMPTY_NODES} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
      defaultViewport={editor.getViewport()} onViewportChange={next=>editor.setViewport(next)} minZoom={.05} maxZoom={4} deleteKeyCode={null} connectionMode={ConnectionMode.Loose}
      elevateNodesOnSelect={false} nodesDraggable={!locked&&tool==='select'} nodesConnectable={!locked} elementsSelectable={tool==='select'} selectionOnDrag={tool==='select'} selectionMode={SelectionMode.Partial} multiSelectionKeyCode={['Meta','Control','Shift']}
      panOnDrag={tool==='hand'?[0,1,2]:[1,2]} panOnScroll panOnScrollSpeed={1} zoomOnScroll={false} zoomActivationKeyCode="Control" zoomOnDoubleClick={false} zoomOnPinch preventScrolling
      onConnect={(connection:Connection)=>{if(connection.source&&connection.target)createConnection(editor,connection.source,connection.target)}}
      onPaneClick={event=>{ref.current?.focus({preventScroll:true});if(event.detail>1)return;const point=flow.screenToFlowPosition({x:event.clientX,y:event.clientY});if(!['select','hand','eraser','arrow','draw','line','highlight'].includes(tool))placeShape(tool,point)}}
      onNodeClick={(event,node)=>{
        const shape=node.data.shape;if(!shape)return
        const point=flow.screenToFlowPosition({x:event.clientX,y:event.clientY})
        if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable="true"],button'))return
        ref.current?.focus({preventScroll:true})
        if(['arrow','draw','line','highlight'].includes(tool))return
        if(tool==='eraser'&&!locked){requestCanvasDeletion(editor,[shape.id]);return}
        if(tool==='text'&&['text','note','geo'].includes(shape.type)){beginCanvasText(editor,shape.id);return}
        if(!['select','hand'].includes(tool)){placeShape(tool,point);return}
        if(tool!=='select')return
        if(shape.type==='widget-box'&&!isWidgetCardCollapsed(shape as WidgetBoxShape)&&(Number(shape.props['w'])<480||Number(shape.props['h'])<320))openWidgetIdAtom.set(String(shape.props['widgetId']))
        if(shape.type==='agent-box'&&shape.meta['subagentTaskId'])openChatForBox(shape.id)
      }}
      onDoubleClick={event=>{if(tool!=='select'||locked||!(event.target instanceof Element)||!event.target.closest('.react-flow__pane'))return;event.preventDefault();placeShape('text',editor.screenToPage({x:event.clientX,y:event.clientY}))}}
      onNodeDoubleClick={(_event,node)=>{
        const shape=node.data.shape;if(!shape)return
        if(shape.type==='frame'){if(!locked)openPaneContextIdAtom.set(shape.id)}
        else if(shape.type==='agent-box'&&isAgentCardCollapsed(shape as AgentCardShape)&&!locked){const change=toggleAgentCardDisplay(shape as AgentCardShape);if(change){editor.markHistoryStoppingPoint('expand agent');editor.updateShape({id:shape.id,type:shape.type,...change})}}
      }}
      onEdgeClick={(_event,edge)=>{
        ref.current?.focus({preventScroll:true})
        if(tool==='eraser'){if(!locked)requestCanvasDeletion(editor,[edge.id]);return}
        const arrow=edge.data?.shape;if(!arrow)return
        const info=getArrowInfo(editor,arrow),from=info.bindings.start?.toId,to=info.bindings.end?.toId
        if(from&&to&&from!==to&&editor.getShape(from)?.type==='agent-box'&&editor.getShape(to)?.type==='agent-box'&&(arrow.props.arrowheadStart!=='none'||arrow.props.arrowheadEnd!=='none'))openAgentConversationAtom.set({boxId:from,peerBoxId:to})
      }}
      onNodeDragStart={()=>{editor.beginHistoryGroup('move canvas items');editor.setInputState({isDragging:true})}}
      onNodeDragStop={(_event,node,dragged)=>{setGuides([]);editor.run(()=>{for(const item of dragged.length?dragged:[node])dropIntoPane(item.id)});editor.setInputState({isDragging:false});editor.endHistoryGroup()}}
      onMoveStart={()=>editor.setInputState({isPanning:true})} onMoveEnd={()=>{if(pan.pointerId===undefined)editor.setInputState({isPanning:false})}}
    />
    {arrowStart&&pointer&&<svg className="pointer-events-none absolute inset-0 z-[200] h-full w-full"><line x1={arrowStart.point.x*viewport.zoom+viewport.x} y1={arrowStart.point.y*viewport.zoom+viewport.y} x2={pointer.x*viewport.zoom+viewport.x} y2={pointer.y*viewport.zoom+viewport.y} stroke={canvasInk(nextStyle.color)} strokeWidth={canvasStrokeWidth(nextStyle.size)*viewport.zoom} opacity={nextStyle.opacity} strokeDasharray="6 4" /></svg>}
    {tool==='arrow'&&<div role="status" className="pointer-events-none absolute top-3 left-1/2 z-[310] -translate-x-1/2 rounded-lg bg-white px-3 py-2 text-xs text-slate-600 shadow-sm">{arrowStart?'Choose the destination · Esc to cancel':'Drag an arrow between items or anywhere on the canvas'}</div>}
    {(stroke.length>0||guides.length>0)&&<svg className="pointer-events-none absolute inset-0 z-[200] h-full w-full overflow-visible" aria-label="Canvas guides and drawing preview">
      {stroke.length>0&&<polyline points={stroke.map(point=>`${point.x*viewport.zoom+viewport.x},${point.y*viewport.zoom+viewport.y}`).join(' ')} fill="none" stroke={canvasInk(nextStyle.color)} strokeWidth={canvasStrokeWidth(nextStyle.size,tool==='highlight')*viewport.zoom} opacity={nextStyle.opacity*(tool==='highlight'?.4:1)} strokeLinecap="round" strokeLinejoin="round" />}
      {guides.map(guide=><line key={guide.axis} data-testid="alignment-guide" x1={(guide.axis==='x'?guide.value:guide.from)*viewport.zoom+viewport.x} y1={(guide.axis==='y'?guide.value:guide.from)*viewport.zoom+viewport.y} x2={(guide.axis==='x'?guide.value:guide.to)*viewport.zoom+viewport.x} y2={(guide.axis==='y'?guide.value:guide.to)*viewport.zoom+viewport.y} stroke="#f43f5e" strokeWidth={1} strokeDasharray="4 3" />)}
    </svg>}
    {contextMenu&&<CanvasContextMenu x={contextMenu.x} y={contextMenu.y} onClose={closeContextMenu} actions={[
      ...(!locked?[{label:'Add text',run:()=>placeShape('text',contextMenu.point)},{label:'Add sticky note',run:()=>placeShape('note',contextMenu.point)},{label:'Add agent card',run:()=>placeShape('agent-box',contextMenu.point)},{label:'Draw',run:()=>editor.setCurrentTool('draw')},{label:'Arrow',run:()=>editor.setCurrentTool('arrow')}]:[]),
      ...(selected.length?[{label:'Copy',run:()=>{void handleNativeOrMenuCopy(editor)}},...(!locked?[{label:'Duplicate',run:()=>{editor.duplicateShapes(selected)}},{label:'Delete…',run:()=>requestCanvasDeletion(editor,selected)}]:[])]:[]),
      {label:'Select all',run:()=>{editor.select(...shapes.map(shape=>shape.id))}},{label:'Fit canvas',run:()=>{editor.zoomToFit()}}
    ]} />}
    <CanvasToolbar /><SelectionOnlyStylePanel /><CanvasNavigationPanel /><CanvasDeletionDialog />
  </div>
}

export function FlowCanvas(props:{editor:Editor;locked:boolean;onMount:(editor:Editor|null)=>void}) {
  return <EditorContext.Provider value={props.editor}><ReactFlowProvider><FlowSurface {...props}/></ReactFlowProvider></EditorContext.Provider>
}
