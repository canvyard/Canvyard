import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { dropdownSurfaceClassName } from './dropdownStyles'

/** Escape clipping ancestors and keep every popup inside the available viewport. */
export function DropdownPopover({ className = '', onCanvasPointerDownOutside, onCloseAutoFocus, ref, ...props }: ComponentProps<typeof Popover.Content> & {
  onCanvasPointerDownOutside: () => void
}) {
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const dismissedByCanvas = useRef(false)
  const contentRef = useCallback((node: HTMLDivElement | null) => {
    setContent(node)
    if (typeof ref === 'function') return ref(node)
    if (ref) ref.current = node
  }, [ref])

  useEffect(() => {
    if (!content) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || content.contains(target) || !target.closest('[data-testid="flow-canvas"]')) return
      dismissedByCanvas.current = true
      onCanvasPointerDownOutside()
    }
    // Canvas cards stop bubbling pointer events, so Radix cannot see canvas presses.
    const ownerDocument = content.ownerDocument
    ownerDocument.addEventListener('pointerdown', handlePointerDown, true)
    return () => ownerDocument.removeEventListener('pointerdown', handlePointerDown, true)
  }, [content, onCanvasPointerDownOutside])

  return <Popover.Portal>
    <Popover.Content
      align="start"
      sideOffset={6}
      collisionPadding={8}
      {...props}
      ref={contentRef}
      onCloseAutoFocus={event => {
        // Keep focus on the canvas instead of returning it to a menu trigger.
        if (dismissedByCanvas.current) event.preventDefault()
        else onCloseAutoFocus?.(event)
        dismissedByCanvas.current = false
      }}
      className={`${dropdownSurfaceClassName} z-[700] max-h-[var(--radix-popover-content-available-height)] min-w-[min(var(--radix-popover-trigger-width),calc(100vw-16px))] max-w-[calc(100vw-16px)] overflow-y-auto outline-none ${className}`}
    />
  </Popover.Portal>
}
