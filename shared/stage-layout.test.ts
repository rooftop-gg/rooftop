import { describe, expect, test } from 'bun:test'
import {
  STAGE_SPLITTER_PX,
  chunkStageRows,
  resizePairWeights,
  sanitizeStageWeight,
  stageGridColumns,
} from './stage-layout'

describe('stage-layout', () => {
  test('computes grid columns for wide and narrow viewports', () => {
    expect(stageGridColumns(0, false)).toBe(1)
    expect(stageGridColumns(1, false)).toBe(1)
    expect(stageGridColumns(2, false)).toBe(2)
    expect(stageGridColumns(3, false)).toBe(2)
    expect(stageGridColumns(4, false)).toBe(2)
    expect(stageGridColumns(5, false)).toBe(3)
    expect(stageGridColumns(9, false)).toBe(3)
    expect(stageGridColumns(3, true)).toBe(1)
    expect(stageGridColumns(6, true)).toBe(1)
    expect(STAGE_SPLITTER_PX).toBe(10)
  })

  test('chunks rows cleanly without empty filler cells', () => {
    expect(chunkStageRows(['a', 'b'], 2)).toEqual([['a', 'b']])
    expect(chunkStageRows(['a', 'b', 'c'], 2)).toEqual([['a', 'b'], ['c']])
    expect(chunkStageRows(['a', 'b', 'c', 'd'], 2)).toEqual([['a', 'b'], ['c', 'd']])
    expect(chunkStageRows(['a', 'b', 'c', 'd', 'e'], 3)).toEqual([['a', 'b', 'c'], ['d', 'e']])
    expect(chunkStageRows(['a', 'b', 'c'], 1)).toEqual([['a'], ['b'], ['c']])
    expect(chunkStageRows([], 2)).toEqual([])
  })

  test('resizes adjacent pair while conserving weight budget and clamping extremes', () => {
    // Two equal tiles across 1000px dragged +250px right -> 1.5 / 0.5 (75% / 25%).
    const [a, b] = resizePairWeights(1, 1, 250, 2, 1000)
    expect(a).toBeCloseTo(1.5, 4)
    expect(b).toBeCloseTo(0.5, 4)
    expect(a + b).toBeCloseTo(2, 5)

    // Extreme right drag clamps smaller tile to >= 18% of pair.
    const [hiA, loB] = resizePairWeights(1, 1, 10_000, 2, 1000)
    expect(hiA + loB).toBeCloseTo(2, 5)
    expect(loB / (hiA + loB)).toBeGreaterThanOrEqual(0.1799)

    // Extreme left drag clamps first tile symmetrically.
    const [loA, hiB] = resizePairWeights(1, 1, -10_000, 2, 1000)
    expect(loA + hiB).toBeCloseTo(2, 5)
    expect(loA / (loA + hiB)).toBeGreaterThanOrEqual(0.1799)

    // Three-column row: dragging divider 0-1 preserves their combined weight.
    const [c0, c1] = resizePairWeights(1, 1, 150, 3, 900)
    expect(c0).toBeCloseTo(1.5, 4)
    expect(c1).toBeCloseTo(0.5, 4)

    // Zero span or NaN delta is a safe no-op.
    expect(resizePairWeights(1.2, 0.8, 120, 2, 0)).toEqual([1.2, 0.8])
    expect(resizePairWeights(1.2, 0.8, Number.NaN, 2, 800)).toEqual([1.2, 0.8])
  })

  test('sanitizes invalid or extreme weights', () => {
    expect(sanitizeStageWeight(undefined)).toBe(1)
    expect(sanitizeStageWeight(Number.NaN)).toBe(1)
    expect(sanitizeStageWeight(-3)).toBe(1)
    expect(sanitizeStageWeight(0)).toBe(1)
    expect(sanitizeStageWeight(0.05)).toBe(0.35)
    expect(sanitizeStageWeight(25)).toBe(4)
    expect(sanitizeStageWeight(1.75)).toBe(1.75)
  })
})
