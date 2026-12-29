/**
 * Bounded banner load/failure state machine and DOM factory shared by server cards and unit tests.
 * Keeps failed banners collapsed across repaints (avoiding 96 px jumps) and retries off-screen after backoff.
 */

export interface BannerDomFactory {
  div(className: string): HTMLElement
  img(): HTMLImageElement
  probeImage?: () => HTMLImageElement
}

const LOADED_BANNER_URLS = new Set<string>()
const FAILED_BANNERS = new Map<string, number>()
const RETRYING_BANNERS = new Set<string>()
const MAX_TRACKED_BANNERS = 64
export const BANNER_RETRY_MS = 60_000

export function rememberBannerLoaded(src: string): void {
  if (!src) return
  FAILED_BANNERS.delete(src)
  RETRYING_BANNERS.delete(src)
  if (LOADED_BANNER_URLS.size >= MAX_TRACKED_BANNERS && !LOADED_BANNER_URLS.has(src)) {
    const first = LOADED_BANNER_URLS.values().next().value
    if (first !== undefined) LOADED_BANNER_URLS.delete(first)
  }
  LOADED_BANNER_URLS.add(src)
}

export function rememberBannerFailed(src: string, now = Date.now()): void {
  if (!src) return
  LOADED_BANNER_URLS.delete(src)
  RETRYING_BANNERS.delete(src)
  if (FAILED_BANNERS.size >= MAX_TRACKED_BANNERS && !FAILED_BANNERS.has(src)) {
    const first = FAILED_BANNERS.keys().next().value
    if (first !== undefined) FAILED_BANNERS.delete(first)
  }
  FAILED_BANNERS.set(src, now + BANNER_RETRY_MS)
}

function probeFailedBannerOffscreen(
  src: string,
  dom: BannerDomFactory,
  onReady: () => void,
  nowFn: () => number,
): void {
  if (RETRYING_BANNERS.has(src)) return
  const makeProbe = dom.probeImage ?? (typeof Image !== 'undefined' ? () => new Image() : undefined)
  if (!makeProbe) return
  RETRYING_BANNERS.add(src)
  const probe = makeProbe()
  probe.addEventListener('load', () => {
    rememberBannerLoaded(src)
    onReady()
  }, { once: true })
  probe.addEventListener('error', () => {
    rememberBannerFailed(src, nowFn())
  }, { once: true })
  probe.src = src
}

export function createBannerElement(
  src: string,
  dom: BannerDomFactory,
  opts: { now?: number; onRecovered?: () => void; nowFn?: () => number } = {},
): HTMLElement | null {
  if (!src) return null
  const now = opts.now ?? Date.now()
  const nowFn = opts.nowFn ?? (() => now)
  const retryAt = FAILED_BANNERS.get(src)
  if (retryAt !== undefined) {
    if (now >= retryAt) {
      probeFailedBannerOffscreen(src, dom, opts.onRecovered ?? (() => {}), nowFn)
    }
    return null
  }
  const alreadyLoaded = LOADED_BANNER_URLS.has(src)
  const wrap = dom.div(alreadyLoaded ? 'srv-card-banner' : 'srv-card-banner loading')
  const image = dom.img()
  image.alt = ''
  image.draggable = false
  let settled = false
  const markReady = (animate: boolean): void => {
    if (settled) return
    settled = true
    wrap.classList.remove('loading')
    rememberBannerLoaded(src)
    if (animate && !alreadyLoaded) wrap.classList.add('ready')
  }
  image.addEventListener('load', () => markReady(true), { once: true })
  image.addEventListener('error', () => {
    if (settled) return
    settled = true
    rememberBannerFailed(src, nowFn())
    wrap.remove()
  }, { once: true })
  image.src = src
  if (image.complete && image.naturalWidth > 0) markReady(false)
  wrap.append(image)
  return wrap
}

export function resetBannerLoadStateForTests(): void {
  LOADED_BANNER_URLS.clear()
  FAILED_BANNERS.clear()
  RETRYING_BANNERS.clear()
}
