import { useEffect, useRef } from 'react'

export interface CanvasMenuAction { label: string; run: () => void; disabled?: boolean }
export function CanvasContextMenu({ x, y, actions, onClose }: { x: number; y: number; actions: CanvasMenuAction[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const close = (event: PointerEvent) => { if (!ref.current?.contains(event.target as globalThis.Node)) onClose() }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [onClose])
  return <div ref={ref} role="menu" aria-label="Canvas actions" className="absolute z-[450] w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl" style={{ left: x, top: y }}
    onPointerDown={event => event.stopPropagation()} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      if (event.key === 'Tab') onClose()
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      }
    }}>
    {actions.map(action => <button key={action.label} role="menuitem" type="button" disabled={action.disabled} onClick={() => { onClose(); action.run() }} className="block w-full rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-indigo-50 focus:bg-indigo-50 focus:outline-none disabled:opacity-40">{action.label}</button>)}
  </div>
}
