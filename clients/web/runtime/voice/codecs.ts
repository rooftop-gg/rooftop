/** The video codecs: what this computer can send, and how they are named in the counts. */

export function isHwCodecImpl(implName: string | undefined, powerEfficient = false): boolean {
  const lower = (implName ?? '').toLowerCase()
  if (!lower) return powerEfficient
  if (/mediafoundation|nvenc|nvdec|nvcuvid|vaapi|videotoolbox|externalencoder|mediacodec|jetson|amf|qsv/.test(lower)) return true
  if (/openh264|libvpx|libaom|ffmpeg|dav1d/.test(lower)) return false
  return powerEfficient
}

const IMPL_NAMES = ['mediafoundation', 'nvidia', 'nvenc', 'vaapi', 'videotoolbox', 'mediacodec', 'openh264', 'libvpx', 'libaom', 'dav1d', 'ffmpeg', 'external'] as const

/** Which encoder or decoder works, in one word of a short list (never the raw name, too varied to count). */
export function codecImplTag(implName: string | undefined): (typeof IMPL_NAMES)[number] | 'none' | 'other' {
  const lower = (implName ?? '').toLowerCase()
  if (!lower || lower === 'unknown') return 'none'
  return IMPL_NAMES.find((name) => lower.includes(name)) ?? 'other'
}

export function perfCodecTag(codecOrMime: string | undefined): 'av1' | 'h264' | 'vp8' | 'vp9' | 'other' {
  const lower = (codecOrMime ?? '').toLowerCase()
  if (lower.includes('av1')) return 'av1'
  if (lower.includes('h264') || lower.includes('avc')) return 'h264'
  if (lower.includes('vp8')) return 'vp8'
  if (lower.includes('vp9')) return 'vp9'
  return 'other'
}

function perfFpsBucket(fps: number): 'lt15' | '15_29' | '30_49' | '50plus' {
  if (fps >= 50) return '50plus'
  if (fps >= 30) return '30_49'
  if (fps >= 15) return '15_29'
  return 'lt15'
}

export function formatPerfEncInit(codec: string, hw: boolean, layers: number, height: number, fps: number): string {
  const c = perfCodecTag(codec)
  const mode = hw ? 'hw' : 'sw'
  const l = Math.min(3, Math.max(1, Math.round(layers)))
  const h = height === 360 || height === 480 || height === 720 || height === 1080 || height === 1440 || height === 2160 ? String(height) : 'other'
  const f = fps === 15 || fps === 30 || fps === 60 || fps === 120 ? String(fps) : 'other'
  return `${c}_${mode}_${l}l_${h}p${f}`
}

export function formatPerfEncHealth(hw: boolean, fps: number, limReason: string | undefined): string {
  const mode = hw ? 'hw' : 'sw'
  const lim = limReason === 'cpu' ? 'cpu' : limReason === 'bandwidth' ? 'bw' : 'none'
  return `${mode}_fps${perfFpsBucket(fps)}_lim${lim}_capna`
}

export function formatPerfDecHealth(codec: string | undefined, hw: boolean, fps: number, dropped: number, decoded: number): string {
  const c = perfCodecTag(codec)
  const mode = hw ? 'hw' : 'sw'
  const total = Math.max(0, dropped) + Math.max(0, decoded)
  const pct = total > 0 ? (Math.max(0, dropped) * 100) / total : 0
  const drop = pct >= 5 ? 'high' : pct >= 1 ? 'warn' : 'ok'
  return `${c}_${mode}_fps${perfFpsBucket(fps)}_drop${drop}`
}

const codecSupportCache = new Map<string, Promise<boolean>>()

/** Probe WebRTC MediaCapabilities to verify whether AV1 is supported, real-time smooth, and (for 60fps games/cams) GPU hardware-accelerated. */
export function canEncodeAv1(width: number, height: number, fps: number, bitrate: number, requireHardware: boolean): Promise<boolean> {
  const key = `${width}x${height}@${fps}:${bitrate}:${requireHardware ? 1 : 0}`
  const cached = codecSupportCache.get(key)
  if (cached) return cached
  const probe = (async (): Promise<boolean> => {
    try {
      const caps = typeof RTCRtpSender !== 'undefined' ? RTCRtpSender.getCapabilities?.('video') : null
      if (!caps?.codecs?.some((c) => c.mimeType.toLowerCase() === 'video/av1')) return false
      if (!navigator.mediaCapabilities?.encodingInfo) return !requireHardware
      const info = await navigator.mediaCapabilities.encodingInfo({
        type: 'webrtc',
        video: { contentType: 'video/av1', width: Math.max(640, width), height: Math.max(360, height), bitrate, framerate: fps },
      })
      if (!info.supported || !info.smooth) return false
      return requireHardware ? !!info.powerEfficient : true
    } catch {
      return false
    }
  })()
  codecSupportCache.set(key, probe)
  return probe
}
