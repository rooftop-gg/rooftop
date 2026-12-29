/** A short, horizontal one-finger gesture. Ignore flings after vertical scroll or pinch. */
export function navigationSwipe(host: HTMLElement, start: (target: Element) => ((dx: number) => void) | undefined): void {
  let gesture: { touch: Touch; run: (dx: number) => void } | undefined
  host.addEventListener('touchstart', event => {
    gesture = undefined
    if (event.touches.length !== 1 || !(event.target instanceof Element)) return
    const run = start(event.target)
    if (run) gesture = { touch: event.touches[0]!, run }
  }, { passive: true })
  host.addEventListener('touchmove', event => {
    if (!gesture) return
    const pt = event.touches[0]
    if (event.touches.length !== 1 || !pt || Math.abs(pt.clientY - gesture.touch.clientY) > 36) gesture = undefined
  }, { passive: true })
  host.addEventListener('touchcancel', () => { gesture = undefined }, { passive: true })
  host.addEventListener('touchend', event => {
    const current = gesture
    gesture = undefined
    const pt = event.changedTouches[0]
    if (!current || !pt || event.touches.length || pt.identifier !== current.touch.identifier) return
    const dx = pt.clientX - current.touch.clientX
    const dy = Math.abs(pt.clientY - current.touch.clientY)
    if (Math.abs(dx) < 64 || dy > 36 || dy * 2 >= Math.abs(dx)) return
    current.run(dx)
  }, { passive: true })
}
