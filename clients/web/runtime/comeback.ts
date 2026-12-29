/**
 * How long before trying a server that went away again. It is nearly always an update, over in seconds: asked each
 * second at first, so that the people of a call come back together (after a crash, those already back speak with new
 * keys that the others do not have yet), then at leisure and never everyone at the same instant.
 */
export function comeBackIn(tries: number, chance = Math.random()): number {
  if (tries < 30) return Math.round(950 + chance * 100)
  return Math.round((tries < 45 ? 4000 : 15_000) * (0.75 + chance / 2))
}

/**
 * Calls `back` once the server answers again, and says how to stop waiting. A plain request is made before the line is
 * opened: Firefox makes a page wait longer and longer, up to a minute, after lines that failed, and never after those.
 * `tries` (since the server last knew us) goes on from one wait to the next.
 */
export function whenBack(base: string, tries: { count: number }, back: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>
  let stopped = false
  const later = (): void => {
    timer = setTimeout(async () => {
      tries.count += 1
      const there = await fetch(`${base}/api/info`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }).then((r) => r.status < 500, () => false)
      if (stopped) return
      // Now and then the line itself, in case only the request cannot pass.
      if (there || tries.count % 10 === 0) back()
      else later()
    }, comeBackIn(tries.count))
  }
  later()
  return () => { stopped = true; clearTimeout(timer) }
}
