import { expect, test } from 'bun:test'
// @ts-expect-error plain ESM tool script
import { runStaticAudit } from './check-glyph-parity.mjs'

test('check-glyph-parity.mjs static audit passes across all 4 clients with 0px channel-icon spread', () => {
  const matrix = runStaticAudit() as Array<{
    platform: string
    textPx: number
    iconPx: number
    headerPx: number
    scales: boolean
    containFit: boolean
    sidebarEmojiBound: boolean
  }>
  expect(matrix.map((r) => r.platform)).toEqual(['Web', 'Desktop', 'iOS', 'Android'])
  for (const row of matrix) {
    expect(Math.abs(row.iconPx - row.textPx)).toBeLessThanOrEqual(1.0)
    expect(row.scales).toBe(true)
    expect(row.containFit).toBe(true)
    expect(row.sidebarEmojiBound).toBe(true)
  }
  const icons = matrix.map((r) => r.iconPx)
  expect(Math.max(...icons) - Math.min(...icons)).toBe(0)
})
