import { DEVICES_KEY, keep } from './kept'
import type { Call, CamQuality } from './types'

export const CAM_PRESETS: Record<CamQuality, { width: number; height: number; fps: number; bitrate: number }> = {
  '360': { width: 640, height: 360, fps: 24, bitrate: 650_000 },
  '720': { width: 1280, height: 720, fps: 30, bitrate: 2_200_000 },
  '1080': { width: 1920, height: 1080, fps: 30, bitrate: 4_000_000 },
}

export const CAM_LAYERS = [
  [480, 270, 360_000, 24],
  [854, 480, 950_000, 30],
] as const

/** Our camera: opened, turned around, swapped, and its preview in the settings. */
export const openCamera = (call: Call) => {
  const { devices, phone, settings, changed, reportDeviceOpenError } = call

  let stopCamBlur: (() => void) | null = null
  let wantPreview = false
  let previewOpening: Promise<MediaStream | null> | null = null

  const cameraConstraints = (deviceId?: string): MediaTrackConstraints => {
    const preset = CAM_PRESETS[settings.camQuality] ?? CAM_PRESETS['720']
    const chosenId = deviceId !== undefined ? deviceId : devices.camera
    return {
      width: { ideal: preset.width },
      height: { ideal: preset.height },
      frameRate: { ideal: preset.fps },
      ...(chosenId ? { deviceId: { ideal: chosenId } } : phone ? { facingMode: call.facing } : {}),
    }
  }

  /**
   * Open a webcam stream robustly across desktop & mobile browsers:
   * - releases any lingering Settings preview stream first (avoids Windows NotReadableError),
   * - retries without a stale saved deviceId,
   * - falls back to bare `{ video: true }` when resolution/fps/facingMode constraints fail.
   */
  async function openCameraStream(deviceId?: string): Promise<MediaStream> {
    if (call.previewStream && call.previewStream !== call.camera) {
      for (const t of call.previewStream.getTracks()) t.stop()
      call.previewStream = null
    }
    const md = navigator.mediaDevices
    if (!md?.getUserMedia) {
      const err = new Error('MediaDevices unavailable')
      err.name = 'NotFoundError'
      throw err
    }
    try {
      try {
        return await md.getUserMedia({ video: cameraConstraints(deviceId), audio: false })
      } catch (firstErr) {
        const name = firstErr instanceof Error ? firstErr.name : ''
        if (/NotAllowed|Permission|Security/i.test(name)) throw firstErr
        // Retry without a stale/busy saved deviceId when using the stored preference.
        if (deviceId === undefined && devices.camera) {
          try {
            const opened = await md.getUserMedia({ video: cameraConstraints(''), audio: false })
            devices.camera = ''
            keep(DEVICES_KEY, devices)
            return opened
          } catch (secondErr) {
            const name2 = secondErr instanceof Error ? secondErr.name : ''
            if (/NotAllowed|Permission|Security|NotReadable|TrackStart/i.test(name2)) throw secondErr
          }
        } else if (/NotReadable|TrackStart/i.test(name)) {
          throw firstErr
        }
        // Final minimal fallback for USB cameras / OBS Virtual Cam / Firefox rejecting ideal constraints.
        return await md.getUserMedia({ video: true, audio: false })
      }
    } catch (error) {
      reportDeviceOpenError('cam', error)
      throw error
    }
  }

  async function publishOrSwapCameraStream(nextStream: MediaStream, previousPublished: MediaStream | null): Promise<void> {
    const track = nextStream.getVideoTracks()[0]
    if (!track) return
    call.camera = nextStream
    if (!call.cameraVideo) {
      call.cameraVideo = document.createElement('video')
      call.cameraVideo.muted = true
      call.cameraVideo.defaultMuted = true
      call.cameraVideo.volume = 0
      call.cameraVideo.playsInline = true
      call.cameraVideo.autoplay = true
    }
    call.cameraVideo.srcObject = call.camera
    void call.cameraVideo.play().catch(() => undefined)
    if (previousPublished) {
      const local = call.room?.state === 'connected' ? call.room.localParticipant : null
      const camPub = local && call.kit ? [...local.trackPublications.values()].find((p) => p.source === call.kit!.Track.Source.Camera) : undefined
      let replaced = false
      if (camPub?.track) {
        try { await camPub.track.replaceTrack(track, true); replaced = true } catch { replaced = false }
      }
      if (!replaced) {
        call.sending.unpublish(previousPublished)
        await call.sending.publish(track, 'cam')
      }
    } else {
      await call.sending.publish(track, 'cam')
    }
  }

  async function applyCameraBlurLive(): Promise<void> {
    if (!call.on || !call.rawCamera) return
    const previousPublished = call.camera
    const prevStopBlur = stopCamBlur
    stopCamBlur = null
    let nextStream: MediaStream = call.rawCamera
    if (settings.camBgBlur) {
      const blurred = call.blur.createBlurredCameraStream(call.rawCamera)
      if (blurred) {
        nextStream = blurred.stream
        stopCamBlur = blurred.stop
      }
    }
    await publishOrSwapCameraStream(nextStream, previousPublished)
    if (prevStopBlur) prevStopBlur()
    changed()
  }

  async function replaceCameraTrack(opened: MediaStream): Promise<void> {
    const rawTrack = opened.getVideoTracks()[0]
    if (!rawTrack || !call.on) { for (const item of opened.getTracks()) item.stop(); return }
    const previousPublished = call.camera
    const previousRaw = call.rawCamera
    const prevStopBlur = stopCamBlur
    call.rawCamera = opened
    stopCamBlur = null
    const inferred = rawTrack.getSettings?.().facingMode
    if (inferred === 'user' || inferred === 'environment') call.facing = inferred
    rawTrack.addEventListener('ended', () => { if (call.rawCamera === opened) void setCamera(false) })

    let outbound: MediaStream = opened
    if (settings.camBgBlur) {
      const blurred = call.blur.createBlurredCameraStream(opened)
      if (blurred) {
        outbound = blurred.stream
        stopCamBlur = blurred.stop
      }
    }

    await publishOrSwapCameraStream(outbound, previousPublished)
    if (prevStopBlur) prevStopBlur()
    if (previousRaw && previousRaw !== opened) {
      for (const oldTrack of previousRaw.getTracks()) oldTrack.stop()
    }
    call.seat.announce()
    changed()
  }

  async function setCamera(next: boolean, tell = true): Promise<void> {
    if (!next) {
      if (!call.camera && !call.rawCamera) return
      if (call.camera) call.sending.unpublish(call.camera)
      if (stopCamBlur) { stopCamBlur(); stopCamBlur = null }
      if (call.rawCamera) {
        for (const track of call.rawCamera.getTracks()) track.stop()
        call.rawCamera = null
      }
      if (call.camera) {
        for (const track of call.camera.getTracks()) track.stop()
        call.camera = null
      }
      if (call.cameraVideo) call.cameraVideo.srcObject = null
      call.cameraVideo = null
      if (call.on && tell) call.seat.announce()
      changed()
      return
    }
    if (!call.on || call.camera) return
    const opened = await openCameraStream()
    await replaceCameraTrack(opened)
  }

  async function flipCamera(): Promise<boolean> {
    if (!call.on || !call.camera) return false
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
    const cams = all.filter((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== 'default')
    if (phone || cams.length <= 1) {
      const prevFacing = call.facing
      const nextFacing = call.facing === 'user' ? 'environment' : 'user'
      // Mobile OSes (iOS Safari / WKWebView / Android Chrome) lock the camera ISP while an active
      // track is open: release the current video tracks FIRST, then open the opposite lens (with rollback).
      if (stopCamBlur) { stopCamBlur(); stopCamBlur = null }
      if (call.rawCamera) for (const t of call.rawCamera.getTracks()) t.stop()
      for (const t of call.camera.getTracks()) t.stop()
      const openFacing = async (mode: 'user' | 'environment'): Promise<MediaStream | null> => {
        try {
          return await navigator.mediaDevices.getUserMedia({ video: { ...cameraConstraints(''), facingMode: { exact: mode } }, audio: false })
        } catch {
          try {
            return await navigator.mediaDevices.getUserMedia({ video: { ...cameraConstraints(''), facingMode: mode }, audio: false })
          } catch {
            return null
          }
        }
      }
      const opened = await openFacing(nextFacing)
      if (opened) {
        call.facing = nextFacing
        devices.camera = ''
        keep(DEVICES_KEY, devices)
        await replaceCameraTrack(opened)
        return true
      }
      const restored = await openFacing(prevFacing)
      if (restored) await replaceCameraTrack(restored)
      else await setCamera(false)
      return false
    }
    const currentId = call.camera.getVideoTracks()[0]?.getSettings?.().deviceId || devices.camera
    const idx = cams.findIndex((c) => c.deviceId === currentId)
    const nextCam = cams[(idx + 1 + cams.length) % cams.length]
    if (!nextCam) return false
    devices.camera = nextCam.deviceId
    keep(DEVICES_KEY, devices)
    try {
      const opened = await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(nextCam.deviceId), audio: false })
      await replaceCameraTrack(opened)
      return true
    } catch {
      for (const t of call.camera.getTracks()) t.stop()
      try {
        const opened = await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(nextCam.deviceId), audio: false })
        await replaceCameraTrack(opened)
        return true
      } catch {
        return false
      }
    }
  }

  async function previewCamera(want: boolean): Promise<MediaStream | null> {
    wantPreview = want
    if (!want) {
      if (call.stopPreviewBlur) { call.stopPreviewBlur(); call.stopPreviewBlur = null }
      if (call.previewRawStream) {
        for (const t of call.previewRawStream.getTracks()) t.stop()
        call.previewRawStream = null
      }
      if (call.previewStream) {
        for (const t of call.previewStream.getTracks()) t.stop()
        call.previewStream = null
      }
      return null
    }
    if (call.camera) return call.camera
    if (call.previewStream && call.previewStream.getVideoTracks().some((t) => t.readyState === 'live')) return call.previewStream
    if (previewOpening) return previewOpening
    const opening = (async (): Promise<MediaStream | null> => {
      const opened = await openCameraStream()
      if (!wantPreview) {
        for (const t of opened.getTracks()) t.stop()
        return null
      }
      if (call.camera) {
        for (const t of opened.getTracks()) t.stop()
        return call.camera
      }
      if (call.stopPreviewBlur) { call.stopPreviewBlur(); call.stopPreviewBlur = null }
      if (call.previewRawStream && call.previewRawStream !== opened) {
        for (const t of call.previewRawStream.getTracks()) t.stop()
      }
      if (call.previewStream && call.previewStream !== opened) {
        for (const t of call.previewStream.getTracks()) t.stop()
      }
      call.previewRawStream = opened
      if (settings.camBgBlur) {
        const blurred = call.blur.createBlurredCameraStream(opened)
        if (blurred) {
          call.stopPreviewBlur = blurred.stop
          call.previewStream = blurred.stream
          return call.previewStream
        }
      }
      call.previewStream = opened
      return call.previewStream
    })()
    previewOpening = opening
    try {
      return await opening
    } finally {
      if (previewOpening === opening) previewOpening = null
    }
  }

  return { cameraConstraints, applyCameraBlurLive, replaceCameraTrack, setCamera, flipCamera, previewCamera }
}
