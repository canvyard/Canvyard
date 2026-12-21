import type { TLDefaultColorStyle } from '../canvas/engine/index.ts'

export interface BoxColorTokens {
  headerBg: string
  headerText: string
  border: string
  dot: string
  cardBg: string
}

/**
 * Maps every saved canvas color to crisp visual tokens so changing
 * the canvas color themes the Canvyard consistently.
 */
const PALETTE: Record<TLDefaultColorStyle, BoxColorTokens> = {
  black: {
    headerBg: '#1e293b',
    headerText: '#f8fafc',
    border: '#334155',
    dot: '#94a3b8',
    cardBg: '#ffffff',
  },
  grey: {
    headerBg: '#f1f5f9',
    headerText: '#1e293b',
    border: '#cbd5e1',
    dot: '#64748b',
    cardBg: '#ffffff',
  },
  'light-violet': {
    headerBg: '#f3e8ff',
    headerText: '#581c87',
    border: '#d8b4fe',
    dot: '#a855f7',
    cardBg: '#fdfaff',
  },
  violet: {
    headerBg: '#ede9fe',
    headerText: '#4c1d95',
    border: '#a78bfa',
    dot: '#7c3aed',
    cardBg: '#ffffff',
  },
  blue: {
    headerBg: '#dbeafe',
    headerText: '#1e3a8a',
    border: '#60a5fa',
    dot: '#2563eb',
    cardBg: '#ffffff',
  },
  'light-blue': {
    headerBg: '#e0f2fe',
    headerText: '#0c4a6e',
    border: '#7dd3fc',
    dot: '#0284c7',
    cardBg: '#ffffff',
  },
  yellow: {
    headerBg: '#fef3c7',
    headerText: '#78350f',
    border: '#fbbf24',
    dot: '#d97706',
    cardBg: '#fffdf7',
  },
  orange: {
    headerBg: '#ffedd5',
    headerText: '#7c2d12',
    border: '#fb923c',
    dot: '#ea580c',
    cardBg: '#ffffff',
  },
  green: {
    headerBg: '#dcfce7',
    headerText: '#14532d',
    border: '#4ade80',
    dot: '#16a34a',
    cardBg: '#ffffff',
  },
  'light-green': {
    headerBg: '#ecfccb',
    headerText: '#365314',
    border: '#a3e635',
    dot: '#65a30d',
    cardBg: '#ffffff',
  },
  'light-red': {
    headerBg: '#ffe4e6',
    headerText: '#881337',
    border: '#fda4af',
    dot: '#e11d48',
    cardBg: '#ffffff',
  },
  red: {
    headerBg: '#fee2e2',
    headerText: '#7f1d1d',
    border: '#f87171',
    dot: '#dc2626',
    cardBg: '#ffffff',
  },
  white: {
    headerBg: '#f8fafc',
    headerText: '#0f172a',
    border: '#cbd5e1',
    dot: '#64748b',
    cardBg: '#ffffff',
  },
}

export function getBoxPalette(color: string): BoxColorTokens {
  return PALETTE[color as TLDefaultColorStyle] ?? PALETTE.violet
}
