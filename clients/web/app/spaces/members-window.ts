/** Which rows of the members list are built: those around what one is looking at, whatever the size of the server. */

/** Rows built on each side of the first one in sight: two screens of the tallest monitor (2160 px of 44 px rows is 49). */
export const MEMBER_ROWS = 100
/** A row's height, until one is on screen to be measured. */
export const MEMBER_ROW_PX = 44

/** From one row to the next, the space between two (part of it), and a heading with what separates it from its rows. */
export interface MembersMeasure { pitch: number; gap: number; head: number }

/** What the rows on screen measure; null when there are none (hidden, never painted). */
export function measureMembers(host: HTMLElement): MembersMeasure | null {
  const row = host.querySelector<HTMLElement>('.mp-row')?.getBoundingClientRect()
  if (!row?.height) return null
  const second = host.querySelector<HTMLElement>('.mp-row + .mp-row')
  const pitch = second ? second.getBoundingClientRect().top - second.previousElementSibling!.getBoundingClientRect().top : row.height
  const cat = host.querySelector<HTMLElement>('.mp-cat')
  const head = cat?.nextElementSibling ? cat.nextElementSibling.getBoundingClientRect().top - cat.getBoundingClientRect().top : 0
  return { pitch, gap: pitch - row.height, head }
}

/** The rows to build (`to` not included) for a list scrolled by `scroll` px, its groups holding `counts` people each. */
export function membersWindow(scroll: number, counts: readonly number[], { pitch, head }: MembersMeasure): { from: number; to: number } {
  let top = 0
  let first = 0
  for (const count of counts) {
    top += head
    const past = Math.max(0, Math.floor((scroll - top) / pitch))
    first += Math.min(count, past)
    if (past < count) break
    top += count * pitch
  }
  return { from: Math.max(0, first - MEMBER_ROWS), to: first + MEMBER_ROWS }
}
