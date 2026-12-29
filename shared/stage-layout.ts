/** Shared layout and proportional resize math for multi-tile voice/video stage grids. */

const MIN_TILE_WEIGHT = 0.35
const MAX_TILE_WEIGHT = 4.0
const MIN_PAIR_SHARE = 0.18
export const STAGE_SPLITTER_PX = 10

/** Columns of the stage grid: 1 alone or narrow, 2 up to 4 tiles, 3 beyond. */
export function stageGridColumns(tiles: number, narrow: boolean): number {
  if (tiles <= 1 || narrow) return 1
  if (tiles <= 4) return 2
  return 3
}

/** Group stage tiles into rows of at most `cols` items without empty filler slots. */
export function chunkStageRows<T>(items: readonly T[], cols: number): T[][] {
  const step = Math.max(1, Math.floor(cols))
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += step) {
    rows.push(items.slice(i, i + step))
  }
  return rows
}

/** Clamp a stored tile or row weight to a safe finite positive range. */
export function sanitizeStageWeight(weight: number | undefined): number {
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) return 1
  return Math.min(MAX_TILE_WEIGHT, Math.max(MIN_TILE_WEIGHT, weight))
}

/**
 * Resize two adjacent tiles or rows while preserving their combined weight budget so unrelated
 * siblings stay completely still.
 */
export function resizePairWeights(
  firstStart: number,
  secondStart: number,
  deltaPx: number,
  totalWeight: number,
  spanPx: number,
): [number, number] {
  const a0 = sanitizeStageWeight(firstStart)
  const b0 = sanitizeStageWeight(secondStart)
  if (!Number.isFinite(deltaPx) || !Number.isFinite(spanPx) || spanPx < 1 || !Number.isFinite(totalWeight) || totalWeight <= 0) {
    return [a0, b0]
  }
  const pairSum = a0 + b0
  const deltaW = (deltaPx / spanPx) * totalWeight
  const minSide = Math.min(pairSum * 0.45, Math.max(MIN_TILE_WEIGHT, pairSum * MIN_PAIR_SHARE))
  const lo = Math.max(minSide, pairSum - MAX_TILE_WEIGHT)
  const hi = Math.min(pairSum - minSide, MAX_TILE_WEIGHT)
  if (lo > hi) return [a0, b0]
  const nextFirst = Math.min(hi, Math.max(lo, a0 + deltaW))
  const nextSecond = pairSum - nextFirst
  return [nextFirst, nextSecond]
}
