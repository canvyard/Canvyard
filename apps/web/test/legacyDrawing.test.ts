import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { drawingPaths } from '../src/canvas/legacyDrawing.ts'

const fixture = (hex: string) => Buffer.from(hex.replaceAll(' ', ''), 'hex').toString('base64')

describe('stored canvas drawing paths', () => {
  it('decodes two-coordinate paths with negative and subnormal offsets', () => {
    const path = fixture('0000a040 000080bf 003e 00c0 0100 0038')
    assert.deepEqual(drawingPaths({ type: 'draw', props: { segments: [{ path, dim: 2 }] } }), [
      [{ x: 5, y: -1 }, { x: 6.5, y: -3 }, { x: 6.5 + 2 ** -24, y: -2.5 }],
    ])
  })

  it('skips the pressure component in default three-coordinate paths', () => {
    const path = fixture('000080bf 00000040 0000003f 0042 0044 0034')
    assert.deepEqual(drawingPaths({ type: 'highlight', props: { segments: [{ path }] } }), [
      [{ x: -1, y: 2 }, { x: 2, y: 6 }],
    ])
  })

  it('decodes older absolute coordinates and point arrays', () => {
    const points = fixture('003c 00c0 0038 0042 00c4 0038')
    assert.deepEqual(drawingPaths({ type: 'draw', props: { segments: [{ points }, { points: [{ x: 9, y: 7 }, false] }] } }), [
      [{ x: 1, y: -2 }, { x: 3, y: -4 }],
      [{ x: 9, y: 7 }],
    ])
  })

  it('orders line points by fractional index', () => {
    assert.deepEqual(drawingPaths({ type: 'line', props: {
      points: { p1: { index: 'a2', x: 3, y: 4 }, p2: { index: 'a1', x: -1, y: -2 } },
    } }), [[{ x: -1, y: -2 }, { x: 3, y: 4 }]])
  })

  it('ignores malformed and truncated paths without breaking adjacent segments', () => {
    const valid = fixture('0000803f 00000040')
    const truncated = fixture('0000803f 00000040 003c')
    const nonfinite = fixture('0000807f 00000040')
    assert.deepEqual(drawingPaths({ type: 'draw', props: {
      segments: ['bad segment', { path: '#' }, { path: truncated, dim: 2 }, { path: nonfinite, dim: 2 }, { path: valid, dim: 2 }],
    } }), [[{ x: 1, y: 2 }]])
    assert.deepEqual(drawingPaths({ type: 'draw', props: { segments: { bad: true } } }), [])
  })
})
