import { useEffect, useId, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Bot, LocateFixed, Search } from 'lucide-react'
import { stopEventPropagation, useEditor, useValue } from '../engine/index.ts'
import { CanvasListButton } from './CanvasListButton'
import { DropdownPopover } from '../../ui/DropdownPopover'
import { getBoxPalette } from '../../lib/palette'
import { AgentActivityBadge } from '../../features/chat/AgentActivityBadge'
import { AGENT_CARD_TYPE, type AgentCardShape } from '../shapes/AgentCardShapeUtil'

/** Use every shape on the page, including agents outside the viewport or inside frames. */
export function AgentCardNavigator() {
  const editor = useEditor()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeBoxId, setActiveBoxId] = useState<string | null>(null)
  const listId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const boxes = useValue('canvas agent list', () => editor.getCurrentPageShapes()
    .filter((shape): shape is AgentCardShape => shape.type === AGENT_CARD_TYPE)
    .sort((a, b) => a.props.title.localeCompare(b.props.title) || a.id.localeCompare(b.id)), [editor])
  const query = search.trim().toLocaleLowerCase()
  const filteredBoxes = boxes.filter(box => (box.props.title || 'Untitled agent').toLocaleLowerCase().includes(query))
  const activeIndex = Math.max(0, filteredBoxes.findIndex(box => box.id === activeBoxId))
  const activeBox = filteredBoxes[activeIndex]

  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, activeBox?.id])

  const jumpToBox = (box: AgentCardShape) => {
    const bounds = editor.getShapePageBounds(box.id)
    if (!bounds) return
    editor.cancel()
    editor.setCurrentTool('select')
    editor.select(box.id)
    editor.zoomToBounds(bounds, { targetZoom: 1, animation: { duration: 250 } })
    setOpen(false)
  }

  return <div className="pointer-events-auto ml-3" onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation} onKeyDown={stopEventPropagation} onWheel={stopEventPropagation}>
    <Popover.Root open={open} onOpenChange={next => { if (next) { setSearch(''); setActiveBoxId(null) } setOpen(next) }}>
      <Popover.Trigger asChild><CanvasListButton
        data-testid="canvyard-list-trigger"
        label="Agents"
        count={boxes.length}
        countTestId="canvyard-list-count"
        open={open}
        icon={<Bot aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-600" />}
      /></Popover.Trigger>
      <DropdownPopover aria-label="Agents on canvas" data-testid="canvyard-list" side="top" align="start" className="w-80"
        onCanvasPointerDownOutside={() => setOpen(false)}>
        <div className="border-b border-slate-100 px-3 py-2.5">
          <div className="text-xs font-semibold text-slate-800">{boxes.length} {boxes.length === 1 ? 'agent' : 'agents'} on canvas</div>
          <p className="mt-1 text-[11px] text-slate-500">Use ↑ ↓ to select an agent, then Enter to jump to it.</p>
          <div className="relative mt-2">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input type="search" role="combobox" aria-label="Search agents by name" aria-autocomplete="list" aria-expanded={open}
              aria-controls={filteredBoxes.length ? listId : undefined} aria-activedescendant={activeBox ? `${listId}-${activeBox.id}` : undefined}
              placeholder="Search by name…" value={search} onChange={event => { setSearch(event.target.value); setActiveBoxId(null) }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (filteredBoxes.length) {
                    const direction = event.key === 'ArrowDown' ? 1 : -1
                    const nextIndex = (activeIndex + direction + filteredBoxes.length) % filteredBoxes.length
                    setActiveBoxId(filteredBoxes[nextIndex]!.id)
                  }
                  return
                }
                if (event.key !== 'Enter') return
                event.preventDefault()
                if (activeBox) jumpToBox(activeBox)
              }}
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-2.5 pl-8 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
          </div>
          {query && <p role="status" className="mt-2 text-[11px] text-slate-500">{filteredBoxes.length} of {boxes.length} agents</p>}
        </div>
        {boxes.length === 0 ? <p className="px-3 py-4 text-xs text-slate-500">No agents on this canvas yet.</p>
          : filteredBoxes.length === 0 ? <p className="px-3 py-4 text-xs text-slate-500">No agents match your search.</p>
          : <ul ref={listRef} id={listId} role="listbox" aria-label="Matching agents" className="max-h-72 overflow-y-auto py-1">
            {filteredBoxes.map(box => <li key={box.id} role="none">
              <button type="button" role="option" id={`${listId}-${box.id}`} aria-selected={box.id === activeBox?.id}
                data-testid="canvyard-list-item" data-box-id={box.id} onFocus={() => setActiveBoxId(box.id)} onClick={() => jumpToBox(box)}
                className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 aria-selected:bg-indigo-50 focus-visible:bg-indigo-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500">
                <span aria-hidden="true" style={{ backgroundColor: getBoxPalette(box.props.color).dot }} className="h-2.5 w-2.5 shrink-0 rounded-full" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800" title={box.props.title}>{box.props.title || 'Untitled agent'}</span>
                <AgentActivityBadge boxId={box.id} status={box.props.status} testId="canvyard-list-status" />
                <LocateFixed aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            </li>)}
          </ul>}
      </DropdownPopover>
    </Popover.Root>
  </div>
}
