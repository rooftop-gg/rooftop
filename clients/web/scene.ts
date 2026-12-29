/**
 * The app's one clock. Everything timed goes through it, so a film can step it frame by frame.
 * While the window is not in front or a game runs (`calm`), it ticks slower: only who talks moves.
 */
const $ = <T extends Element>(s: string): T => document.querySelector(s) as T
export const win = $<HTMLElement>('#win')

export const clock = { t: 0, timers: [] as { at: number; fn: () => void }[] }
export const after = (ms: number, fn: () => void): void => { clock.timers.push({ at: clock.t + ms, fn }) }
let seed = 7
export const rnd = (a = 1, b?: number): number => { // mulberry32, so a film is the same every time
  seed = (seed + 0x6d2b79f5) | 0
  let z = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z
  const r = ((z ^ (z >>> 14)) >>> 0) / 4294967296
  return b === undefined ? r * a : a + r * (b - a)
}
export const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))

export const calm = (): boolean => win.classList.contains('calm')

document.addEventListener('pointermove', (event) => {
  const card = (event.target as Element).closest?.('.card') as HTMLElement | null
  if (card) {
    const c = card.getBoundingClientRect()
    card.style.setProperty('--tx', `${((event.clientX - c.left) / c.width - .5) * -12}px`)
    card.style.setProperty('--ty', `${((event.clientY - c.top) / c.height - .5) * -8}px`)
  }
})

/** Who talks, once per image. */
let voices: (t: number) => unknown = () => 0
export const onVoices = (handler: (t: number) => unknown): void => { voices = handler }

const update = (): void => { voices(clock.t / 1000) }

const advance = (ms: number): void => {
  clock.t += ms
  const due = clock.timers.filter((x) => x.at <= clock.t)
  clock.timers = clock.timers.filter((x) => x.at > clock.t)
  due.forEach((x) => x.fn())
  update()
}
let last = 0, filming = false
const loop = (ts: number): void => {
  if (filming) return
  requestAnimationFrame(loop)
  if (document.hidden) { last = ts; return }
  // Twenty images a second (who talks and the timers); eight when calm.
  if (ts - last < (calm() ? 120 : 50)) return
  advance(Math.min(ts - last, 200))
  last = ts
}

/** Everything is there from the first image: no opening to wait through, no closing to sit through. */
export const startLoop = (): void => { requestAnimationFrame(loop) }

// a film steps the same clock, and every CSS animation with it
declare global { interface Window { __film: { on(): void; step(ms: number): void } } }
window.__film = {
  on () { filming = true },
  step (ms) {
    advance(ms)
    for (const a of document.getAnimations()) {
      if (a.playState !== 'paused') a.pause()
      a.currentTime = Number(a.currentTime ?? 0) + ms
    }
  },
}
