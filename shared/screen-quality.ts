/**
 * Screen share quality, the same in the native app and the browser: both read screen-quality.json. The streamer picks a
 * size (480p to 4K / 2160p) and a frame rate (30, 60 or 120); the picture leaves their computer in simulcast layers
 * (when hardware-encoded), which the media server only relays. Viewers pick among the layers really sent.
 */
import table from './screen-quality.json'

export type ScreenSize = 480 | 720 | 1080 | 1440 | 2160
export type ScreenFps = 30 | 60 | 120
/** One layer as it goes out: its height and frame rate, and the most it may spend, in kb/s. */
export interface ScreenLayer { height: number; fps: number; kbps: number }

export const SCREEN_SIZES = table.sizes as ScreenSize[]
export const SCREEN_FPS = table.fps as ScreenFps[]
export const DEFAULT_SCREEN = table.default as { size: ScreenSize; fps: ScreenFps }

/** Display label for a screen share height (`2160` -> `4K`, others -> `<height>p`). */
export const sizeLabel = (size: number): string => (size >= 2160 ? '4K' : `${size}p`)

/** The most a layer of this height and frame rate may spend: exact row/rate, or nearest smaller one. */
export function layerKbps(height: number, fps: number): number {
  const rows = Object.keys(table.kbps).map(Number).sort((a, b) => a - b)
  const row = [...rows].reverse().find((h) => h <= height) ?? rows[0]!
  const rates = (table.kbps as Record<string, Record<string, number>>)[String(row)]!
  const keys = Object.keys(rates).map(Number).sort((a, b) => a - b)
  const rate = [...keys].reverse().find((f) => f <= fps) ?? keys[0]!
  return rates[String(rate)]!
}

/** The sizes a streamer may pick: 1440p and 4K (2160p) only when what they show is at least that tall (`source` 0: not known yet). */
export function offeredSizes(source: number): ScreenSize[] {
  return SCREEN_SIZES.filter((size) => !table.onlyFromSource.includes(size) || source >= size)
}

/**
 * The layers that go out for a size and frame rate. Without a hardware encoder: 30 images a second and a single layer
 * (zero duplicate CPU encode tax). Intermediate layers cap at `middleLayerMaxFps` (60) so 120 fps shares never waste
 * upload/GPU bandwidth on a 720p120 middle layer. A source smaller than a layer sends that layer at its own height (never enlarged).
 */
export function screenLayers(size: ScreenSize, fps: ScreenFps, encoder: boolean, source: number): ScreenLayer[] {
  const top = encoder ? fps : Math.min(fps, table.withoutEncoder.maxFps)
  let heights = [...(table.ladder as Record<string, number[]>)[String(size)]!]
  if (!encoder && heights.length > table.withoutEncoder.layers) {
    heights = table.withoutEncoder.layers <= 1
      ? [heights[heights.length - 1]!]
      : [heights[0]!, heights[heights.length - 1]!]
  }
  const midMax = table.middleLayerMaxFps ?? 60
  let layers = heights.map((height, i) => {
    const isSmallest = i === 0 && heights.length > 1
    const isMiddle = i > 0 && i + 1 < heights.length
    const layerFps = isSmallest ? Math.min(top, table.smallestLayerFps) : isMiddle ? Math.min(top, midMax) : top
    return { height, fps: layerFps }
  })
  if (source > 0) {
    const over = layers.find((layer) => layer.height > source)
    // A source between two heights goes out at its own height, once: the layer it equals takes the top's frame rate.
    layers = layers.filter((layer) => layer.height < source || (!over && layer.height === source))
    if (over) layers.push({ height: source, fps: over.fps })
  }
  return layers.map((layer) => ({ ...layer, kbps: layerKbps(layer.height, layer.fps) }))
}

export const layerLabel = (layer: { height: number; fps: number }): string => `${layer.height}p${layer.fps}`
export const totalKbps = (layers: ScreenLayer[]): number => layers.reduce((sum, layer) => sum + layer.kbps, 0)

/**
 * « Recommandé »: the largest size, then frame rate (up to `recommendedMaxFps`, keeping 120 fps opt-in), whose layers
 * all fit in the headroom of the measured upload, as OBS's setup wizard or Twitch's Enhanced Broadcasting do. Without
 * a measure (0), the default; without an encoder, never above 30 fps.
 */
export function recommendScreen(uploadKbps: number, encoder: boolean, source: number): { size: ScreenSize; fps: ScreenFps } {
  const recMaxFps = table.recommendedMaxFps ?? 60
  const fpsChoices = SCREEN_FPS
    .filter((fps) => (encoder ? fps <= recMaxFps : fps <= table.withoutEncoder.maxFps))
    .sort((a, b) => b - a)
  if (uploadKbps <= 0) return { size: DEFAULT_SCREEN.size, fps: fpsChoices.includes(DEFAULT_SCREEN.fps) ? DEFAULT_SCREEN.fps : fpsChoices[0]! }
  for (const size of [...offeredSizes(source)].sort((a, b) => b - a)) {
    for (const fps of fpsChoices) {
      if (totalKbps(screenLayers(size, fps, encoder, source)) <= uploadKbps * table.headroom) return { size, fps }
    }
  }
  return { size: SCREEN_SIZES[0]!, fps: [...fpsChoices].sort((a, b) => a - b)[0]! }
}

/** While streaming: the recommendation when the upload measured no longer holds what was chosen, else null. */
export function tighterScreen(size: ScreenSize, fps: ScreenFps, uploadKbps: number, encoder: boolean, source: number): string | null {
  if (uploadKbps <= 0) return null
  const fit = recommendScreen(uploadKbps, encoder, source)
  const chosen = totalKbps(screenLayers(size, fps, encoder, source))
  const better = totalKbps(screenLayers(fit.size, fit.fps, encoder, source))
  return better < chosen ? `${fit.size}p${fit.fps}` : null
}

/** What a streamer announces it sends, as « 360p30,720p60,2160p120 » (smallest first), and back. Anything else reads as nothing. */
export const announceLayers = (layers: { height: number; fps: number }[]): string => layers.map(layerLabel).join(',')
const LAYER_RE = /^(\d{3,4})p(\d{2,3})$/
/** What a server relays of an announcement: the same written again, or nothing (never free text). */
export const cleanLayers = (raw: unknown): string | undefined => {
  const layers = readLayers(raw)
  return layers.length ? announceLayers(layers) : undefined
}
export function readLayers(raw: unknown): { height: number; fps: number }[] {
  if (typeof raw !== 'string' || raw.length > 48) return []
  const out: { height: number; fps: number }[] = []
  for (const part of raw.split(',')) {
    const m = LAYER_RE.exec(part)
    if (!m) return []
    out.push({ height: Number(m[1]), fps: Number(m[2]) })
  }
  return out.length <= 3 ? out : []
}
