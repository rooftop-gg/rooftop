import type { Call } from './types'

/** The camera with its background blurred. */
export const openBlur = (call: Call) => {
  const { phone } = call

  function createBlurredCameraStream(source: MediaStream): { stream: MediaStream; stop: () => void } | null {
    if (typeof document === 'undefined') return null
    const outCanvas = document.createElement('canvas')
    if (typeof outCanvas.captureStream !== 'function') return null
    const outCtx = outCanvas.getContext('2d')
    const sharpCanvas = document.createElement('canvas')
    const sharpCtx = sharpCanvas.getContext('2d')
    if (!outCtx || !sharpCtx) return null

    const srcVideo = document.createElement('video')
    srcVideo.muted = true
    srcVideo.defaultMuted = true
    srcVideo.volume = 0
    srcVideo.playsInline = true
    srcVideo.autoplay = true
    srcVideo.srcObject = source
    void srcVideo.play().catch(() => undefined)

    const computeCanvasSize = (rawW: number, rawH: number): { w: number; h: number } => {
      let w = Math.max(16, rawW)
      let h = Math.max(16, rawH)
      if (phone) {
        const longEdge = Math.max(w, h)
        if (longEdge > 480) {
          const scale = 480 / longEdge
          w = Math.max(16, Math.round((w * scale) / 2) * 2)
          h = Math.max(16, Math.round((h * scale) / 2) * 2)
        }
      }
      return { w, h }
    }

    const initialTrack = source.getVideoTracks()[0]
    const initialSettings = initialTrack?.getSettings?.()
    const initSize = computeCanvasSize(initialSettings?.width ?? 640, initialSettings?.height ?? 360)
    outCanvas.width = initSize.w
    outCanvas.height = initSize.h
    sharpCanvas.width = initSize.w
    sharpCanvas.height = initSize.h

    const blurPx = phone ? 8 : 10
    const blurPad = blurPx + 4
    let stopped = false
    const drawFrame = (): void => {
      if (stopped) return
      if (srcVideo.readyState < 2 || !srcVideo.videoWidth || !srcVideo.videoHeight) return
      const { w, h } = computeCanvasSize(srcVideo.videoWidth, srcVideo.videoHeight)
      if (outCanvas.width !== w || outCanvas.height !== h) {
        outCanvas.width = w
        outCanvas.height = h
        sharpCanvas.width = w
        sharpCanvas.height = h
      }

      // 1) Blurred background (overscaled slightly to avoid dark edge bleed from blur kernel).
      outCtx.save()
      outCtx.filter = `blur(${blurPx}px)`
      outCtx.drawImage(srcVideo, -blurPad, -blurPad, w + blurPad * 2, h + blurPad * 2)
      outCtx.restore()

      // 2) Sharp centered face/torso oval with smooth radial gradient feathering (adapted for portrait mobile cameras).
      sharpCtx.globalCompositeOperation = 'source-over'
      sharpCtx.clearRect(0, 0, w, h)
      sharpCtx.drawImage(srcVideo, 0, 0, w, h)
      sharpCtx.globalCompositeOperation = 'destination-in'
      sharpCtx.save()
      const portrait = h > w
      const cx = w * 0.50
      const cy = h * (portrait ? 0.48 : 0.56)
      const rx = w * (portrait ? 0.38 : 0.30)
      const ry = h * (portrait ? 0.34 : 0.42)
      sharpCtx.translate(cx, cy)
      sharpCtx.scale(1, ry / rx)
      const grad = sharpCtx.createRadialGradient(0, 0, rx * 0.78, 0, 0, rx * 1.38)
      grad.addColorStop(0, 'rgba(0,0,0,1)')
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      sharpCtx.fillStyle = grad
      sharpCtx.fillRect(-w, -h * (rx / ry), w * 2, h * 2 * (rx / ry))
      sharpCtx.restore()

      // 3) Composite sharp subject over blurred background.
      outCtx.drawImage(sharpCanvas, 0, 0)
    }

    const targetFps = phone ? 24 : 30
    const minFrameIntervalMs = 1000 / targetFps
    let rafId = 0
    let lastDrawTs = 0
    const loop = (ts: number): void => {
      if (stopped) return
      if (!lastDrawTs || ts - lastDrawTs >= minFrameIntervalMs) {
        lastDrawTs = ts
        drawFrame()
      }
      rafId = requestAnimationFrame(loop)
    }
    drawFrame()
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(loop)
    }
    const stream = outCanvas.captureStream(targetFps)

    const stop = (): void => {
      if (stopped) return
      stopped = true
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      for (const t of stream.getTracks()) t.stop()
      srcVideo.srcObject = null
    }
    return { stream, stop }
  }

  return { createBlurredCameraStream }
}
