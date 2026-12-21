import { getBoxPalette } from '../lib/palette.ts'

export interface CanvasToolStyle {
  color: string
  opacity: number
  size: string
  font: string
  textAlign: string
}
export const CANVAS_COLORS = {
  black: '#1e293b', grey: '#64748b', white: '#ffffff', 'light-violet': '#a855f7', violet: '#7c3aed',
  blue: '#2563eb', 'light-blue': '#0284c7', yellow: '#d97706', orange: '#ea580c', green: '#16a34a',
  'light-green': '#65a30d', 'light-red': '#e11d48', red: '#dc2626',
}
export const STYLED_TOOLS = ['text', 'note', 'arrow', 'draw', 'line', 'highlight']
export function defaultCanvasStyle(tool: string): CanvasToolStyle {
  return {color:tool==='note'||tool==='highlight'?'yellow':'black',opacity:1,size:'m',font:'draw',textAlign:'start'}
}
export function canvasInk(color: string) {
  return CANVAS_COLORS[color as keyof typeof CANVAS_COLORS] ?? getBoxPalette(color).dot
}
export function canvasFont(font: unknown) {
  return font==='mono'?'monospace':font==='sans'?'sans-serif':font==='serif'?'serif':'"Shantell Sans", cursive'
}
export function canvasFontSize(size: unknown) {
  return ({s:14,m:20,l:28,xl:36} as Record<string,number>)[String(size)]??20
}
export function canvasStrokeWidth(size: unknown, highlight = false) {
  return (({s:1.5,m:3,l:5,xl:8} as Record<string,number>)[String(size)]??3)*(highlight?4:1)
}
