import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ComponentProps, type ReactNode } from 'react'

type CanvasListButtonProps = Omit<ComponentProps<'button'>, 'children'> & {
  icon: ReactNode
  label: string
  count: number
  countTestId: string
  open: boolean
}

/** Reveal on hover or keyboard focus; touch gets a label before activation. */
export const CanvasListButton = forwardRef<HTMLButtonElement, CanvasListButtonProps>(function CanvasListButton({
  icon, label, count, countTestId, open, onClick, onPointerDown, className = '', ...props
}, forwardedRef) {
  const button = useRef<HTMLButtonElement>(null)
  const pointerType = useRef('mouse')
  const [revealed, setRevealed] = useState(false)
  useImperativeHandle(forwardedRef, () => button.current!, [])

  useEffect(() => {
    if (!revealed) return
    const dismiss = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node)) setRevealed(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [revealed])

  useEffect(() => { if (!open) setRevealed(false) }, [open])

  return <button
    {...props}
    ref={button}
    type="button"
    aria-label={`${label} (${count})`}
    aria-expanded={open}
    data-revealed={revealed || open}
    className={`canvas-list-button relative z-10 cursor-pointer rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 shadow-md hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-500 ${className}`}
    onPointerDown={event => { pointerType.current = event.pointerType; onPointerDown?.(event) }}
    onClick={event => {
      if (event.detail > 0 && pointerType.current !== 'mouse' && !revealed && !open) {
        event.preventDefault()
        setRevealed(true)
        return
      }
      onClick?.(event)
    }}
  >
    {icon}
    <span aria-hidden="true" className="canvas-list-button__details">
      <span className="flex items-center gap-2 pl-2 whitespace-nowrap">
        <span>{label}</span>
        <span data-testid={countTestId} className="inline-flex min-w-5 items-center justify-center rounded-full bg-indigo-50 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-indigo-700">{count}</span>
      </span>
    </span>
  </button>
})
