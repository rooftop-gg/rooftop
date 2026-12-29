/** How long the media library may keep trying by itself; past it, the room lets go and the server is asked for a new way in. */
const GIVES_UP_MS = 100_000
const FIRST_WAITS_MS = [300, 800, 1500]
const NEXT_WAIT_MS = 2000
/**
 * After half a minute it is not a blink any more: a little slower, for the battery and for the server. On Firefox at
 * once: it holds a page back after each line that failed, longer each time.
 */
const LONG_AFTER_MS = 30_000
const LONG_WAIT_MS = 4000

/**
 * The wait before each new try at the media server. The library's own goes up to 10 s between two tries: a media server
 * back after 5 s was found again after 20. Always a part of chance, so that a whole room does not knock at once.
 */
export function nextTryIn(tries: number, elapsedMs: number, chance: () => number = Math.random, firefox = /Firefox\//.test(globalThis.navigator?.userAgent ?? '')): number | null {
  if (elapsedMs >= GIVES_UP_MS) return null
  if (tries <= 0) return Math.round(chance() * FIRST_WAITS_MS[0]!)
  const wait = FIRST_WAITS_MS[tries - 1] ?? (elapsedMs < LONG_AFTER_MS && !firefox ? NEXT_WAIT_MS : LONG_WAIT_MS)
  return Math.round(wait * (0.5 + chance()))
}

/**
 * The same waits, and when to stop taking the call up again. A media server that has forgotten someone tells them to
 * start over and hangs up in the same breath; Firefox at times only tells of the hanging up, and the library then asks
 * for a call that is no more, on and on. So once the server answers a plain request, a call that still cannot be taken
 * up again is started over.
 */
export function comesBack(answers: () => Promise<boolean>, startOver: () => void): (tries: number, elapsedMs: number) => number | null {
  let there = false
  let asking = false
  return (tries, elapsedMs) => {
    if (tries <= 0) there = false
    else if (there) {
      there = false
      startOver()
      return nextTryIn(0, elapsedMs)
    } else if (!asking) {
      asking = true
      void answers().then((yes) => { there = yes }, () => undefined).finally(() => { asking = false })
    }
    return nextTryIn(tries, elapsedMs)
  }
}
