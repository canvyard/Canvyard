import { useId } from 'react'
import { useValue } from '../engine/index.ts'
import { activeBackgroundAtom } from '../../state/appState'

export function CanvasBackground() {
  const bg = useValue('canvasBg', () => activeBackgroundAtom.get(), [])
  return (
    <div
      data-testid="canvas-background"
      data-pattern={bg.pattern}
      style={{ backgroundColor: bg.color }}
      className="canvas-background"
    />
  )
}

/**
 * Canvas grid supporting `dots` (default), `lines`, and `blank`.
 * Scales smoothly across camera zoom levels (`z`).
 */
export function CanvasGrid({ x, y, z, size }: { x: number; y: number; z: number; size: number }) {
  const bg = useValue('canvasGridBg', () => activeBackgroundAtom.get(), [])
  const patternId = useId()

  if (bg.pattern === 'blank') return null

  // Pick a pleasant step multiple when zoomed far out or far in
  let step = size
  while (step * z < 14) step *= 4
  while (step * z > 96) step /= 2

  const scaledStep = step * z
  const offsetX = ((x * z) % scaledStep + scaledStep) % scaledStep
  const offsetY = ((y * z) % scaledStep + scaledStep) % scaledStep

  const isDark = isDarkHex(bg.color)
  const strokeColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.11)'
  const dotColor = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.22)'

  return (
    <svg className="canvas-grid" version="1.1" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern
          id={patternId}
          width={scaledStep}
          height={scaledStep}
          patternUnits="userSpaceOnUse"
          x={offsetX}
          y={offsetY}
        >
          {bg.pattern === 'dots' ? (
            <circle cx={1.5} cy={1.5} r={Math.max(1, Math.min(2, 1.35 * Math.sqrt(z)))} fill={dotColor} />
          ) : (
            <path
              d={`M ${scaledStep} 0 L 0 0 0 ${scaledStep}`}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1}
            />
          )}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
    </svg>
  )
}

function isDarkHex(color: string): boolean {
  const hex = color.trim().replace(/^#/, '')
  if (hex.length !== 6) return false
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.45
}
