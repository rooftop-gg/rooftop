import { safeCloseAudioContext } from './audio'
import type { Call } from './types'

/** The test of your own voice comes back this late, so it is heard as a voice and not as an echo. */
const SELF_DELAY = 0.35

/** The settings' test of a microphone, and one's own voice back. */
export const openCheck = (call: Call) => {
  const { peers, ios, changed, reportDeviceOpenError } = call
  let testing = false
  let wantTest = false
  let selfLoop: (() => void) | null = null

  function stopTest(): void {
    wantTest = false
    hearSelf(false)
    call.test?.stop()
    call.test = null
    call.testLevel = null
  }

  async function checkMic(next: boolean): Promise<void> {
    wantTest = next
    if (!next) {
      if (call.mic) { hearSelf(false); return }
      stopTest()
      if (!call.on) { safeCloseAudioContext(call.context); call.context = null }
      return
    }
    if (call.mic || call.test || testing) return
    testing = true
    try {
      call.meters.prepare()
      const opened = await call.capture.openMic()
      call.micError = ''
      // A call started meanwhile, or the test was stopped while openMic was pending.
      if (!wantTest || call.mic) {
        opened.stop()
        if (!wantTest && !call.on && !call.mic) { safeCloseAudioContext(call.context); call.context = null }
        return
      }
      call.meters.prepare()
      call.test = opened
      call.testLevel = call.meters.analyser(opened.stream)
      changed()
    } catch (error) {
      const name = (error as { name?: string })?.name ?? ''
      const msg = error instanceof Error ? error.message : String(error)
      call.micError = /NotAllowed|Permission|Security/i.test(`${name} ${msg}`) ? 'denied' : 'missing'
      reportDeviceOpenError('mic', error)
      console.warn('[voice] no microphone to test', error)
      changed()
    } finally { testing = false }
  }

  function hearSelf(next: boolean): void {
    selfLoop?.()
    selfLoop = null
    const source = (call.mic ?? call.test?.stream)?.getAudioTracks()[0]
    if (!next || !source) {
      if (ios && call.on && !call.testLevel && call.context && ![...peers.values()].some((p) => p.audioBoost || p.screenBoost)) {
        safeCloseAudioContext(call.context)
        call.context = null
      }
      return
    }
    call.meters.prepare()
    if (!call.context || call.context.state === 'closed') return
    const copy = source.clone()
    copy.enabled = true
    const srcNode = call.context.createMediaStreamSource(new MediaStream([copy]))
    const late = call.context.createDelay(1)
    late.delayTime.value = SELF_DELAY
    const out = call.context.createMediaStreamDestination()
    srcNode.connect(late).connect(out)
    const ear = document.createElement('audio')
    ear.srcObject = out.stream
    call.hearing.sinkTo(ear)
    void ear.play().catch(() => undefined)
    selfLoop = () => {
      ear.srcObject = null
      try { srcNode.disconnect(); late.disconnect() } catch { /* ignore */ }
      copy.stop()
    }
  }

  return { stopTest, checkMic, hearSelf }
}
