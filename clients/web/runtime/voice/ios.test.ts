import { describe, expect, test } from 'bun:test'
import { isIosDevice, needsGainNodeRouting, prepareCaptureSession, safeCloseAudioContext, safeResumeAudioContext } from './audio'
import { buildMicConstraints, openDefaultMicStream, openMicStreamForDevice } from './capture'
import { shouldCheckAudioTx } from './health'
import { micLostWords } from './mics'
import { buildMicPublishOptions } from './sending'
import { prepareClientErrorReport } from '../error-filter'
import { iosAudioSessionType, shouldEagerUnlockAudio, syncIosAudioSession } from '../sounds'

describe('iOS WebRTC audio pipeline safeguards', () => {
  test('isIosDevice matches iPhone, iPad, iPod, and iPadOS desktop-mode UAs only', () => {
    expect(isIosDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15', 'iPhone', 5)).toBe(true)
    expect(isIosDevice('Mozilla/5.0 (iPad; CPU OS 18_3 like Mac OS X) AppleWebKit/605.1.15', 'iPad', 5)).toBe(true)
    expect(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'MacIntel', 5)).toBe(true)
    expect(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'MacIntel', 0)).toBe(false)
    expect(isIosDevice('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36', 'Linux armv8l', 5)).toBe(false)
    expect(isIosDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Win32', 0)).toBe(false)
  })

  test('buildMicConstraints omits forced sampleRate/sampleSize/latency on iOS and keeps native VoiceProcessingIO', () => {
    const iosAi = buildMicConstraints({ echo: true, noise: 'ai', gain: true }, false, true)
    expect(iosAi).toEqual({
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    })
    expect('sampleRate' in iosAi).toBe(false)
    expect('sampleSize' in iosAi).toBe(false)
    expect('latency' in iosAi).toBe(false)

    const iosOff = buildMicConstraints({ echo: false, noise: 'off', gain: false }, false, true)
    expect(iosOff.noiseSuppression).toBe(false)
    expect(iosOff.echoCancellation).toBe(false)
    expect(iosOff.autoGainControl).toBe(false)

    const desktopAi = buildMicConstraints({ echo: true, noise: 'ai', gain: true }, true, false)
    expect(desktopAi.sampleRate).toEqual({ ideal: 48_000 })
    expect(desktopAi.latency).toEqual({ ideal: 0.01 })
    expect(desktopAi.noiseSuppression).toBe(false)

    const desktopBrowser = buildMicConstraints({ echo: true, noise: 'browser', gain: true }, false, false)
    expect(desktopBrowser.noiseSuppression).toBe(true)
  })

  test('buildMicPublishOptions disables RED and caps mono Opus bitrate to 48 kbps on iOS', () => {
    expect(buildMicPublishOptions(true)).toEqual({
      forceStereo: false,
      audioPreset: { maxBitrate: 48_000, priority: 'high' },
      dtx: false,
      red: false,
    })
    expect(buildMicPublishOptions(false)).toEqual({
      forceStereo: false,
      audioPreset: { maxBitrate: 96_000, priority: 'high' },
      dtx: false,
      red: true,
    })
  })

  test('iOS audioSession stays ambient outside voice calls so background music (Spotify) never pauses', () => {
    expect(iosAudioSessionType(false)).toBe('ambient')
    expect(iosAudioSessionType(true)).toBe('play-and-record')
    expect(shouldEagerUnlockAudio(false, false)).toBe(false)
    expect(shouldEagerUnlockAudio(false, true)).toBe(true)
    expect(shouldEagerUnlockAudio(true, false)).toBe(true)

    const fakeSession = { type: 'auto' }
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5, audioSession: fakeSession },
    })
    try {
      syncIosAudioSession(false)
      expect(fakeSession.type).toBe('ambient')
      syncIosAudioSession(true)
      expect(fakeSession.type).toBe('play-and-record')
      syncIosAudioSession(false)
      expect(fakeSession.type).toBe('ambient')
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc)
      else Reflect.deleteProperty(globalThis, 'navigator')
    }
  })

  test('a microphone opens in play-and-record: Safari refuses to capture in ambient (iPhone 1341, 2026-12-18)', () => {
    const session = { type: 'ambient' }
    prepareCaptureSession({ audioSession: session })
    expect(session.type).toBe('play-and-record')
    prepareCaptureSession({ audioSession: session })
    expect(session.type).toBe('play-and-record')
    // No audio session (Chrome, Firefox, old WebKit), or one that refuses the change: nothing thrown.
    expect(() => prepareCaptureSession({})).not.toThrow()
    expect(() => prepareCaptureSession(undefined)).not.toThrow()
    const refusing = { get type() { return 'ambient' }, set type(_: string) { throw new Error('refused') } }
    expect(() => prepareCaptureSession({ audioSession: refusing })).not.toThrow()
  })

  test('needsGainNodeRouting routes iOS attenuation (0 < want < 1) and boost (> 1) through GainNode while muting at 0', () => {
    // iOS: HTMLAudioElement.volume is read-only (1.0), so any attenuation 0 < want < 1 MUST use GainNode.
    expect(needsGainNodeRouting(0.01, true)).toBe(true)
    expect(needsGainNodeRouting(0.5, true)).toBe(true)
    expect(needsGainNodeRouting(0.99, true)).toBe(true)
    expect(needsGainNodeRouting(1.5, true)).toBe(true)
    // At 0 (muted) or exact 1.0 (unity), direct element suffices.
    expect(needsGainNodeRouting(0, true)).toBe(false)
    expect(needsGainNodeRouting(1, true)).toBe(false)
    expect(needsGainNodeRouting(Number.NaN, true)).toBe(false)

    // Non-iOS: only boost > 1 needs GainNode; 0..1 uses native HTMLAudioElement.volume.
    expect(needsGainNodeRouting(0.01, false)).toBe(false)
    expect(needsGainNodeRouting(0.5, false)).toBe(false)
    expect(needsGainNodeRouting(0.99, false)).toBe(false)
    expect(needsGainNodeRouting(1, false)).toBe(false)
    expect(needsGainNodeRouting(0, false)).toBe(false)
    expect(needsGainNodeRouting(1.01, false)).toBe(true)
    expect(needsGainNodeRouting(2, false)).toBe(true)
  })

  test('openDefaultMicStream falls back to plain { audio: true } on iOS OverconstrainedError, never on permission denial', async () => {
    const calls: MediaStreamConstraints[] = []
    const fakeStream = { id: 'fallback' } as unknown as MediaStream
    const overErr = Object.assign(new Error('Invalid constraint'), { name: 'OverconstrainedError' })
    const result = await openDefaultMicStream({
      getUserMedia: async (c) => {
        calls.push(c!)
        if (calls.length === 1) throw overErr
        return fakeStream
      },
    }, { channelCount: 1, echoCancellation: true })
    expect(result).toBe(fakeStream)
    expect(calls).toEqual([{ audio: { channelCount: 1, echoCancellation: true } }, { audio: true }])

    const deniedCalls: MediaStreamConstraints[] = []
    const deniedErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    await expect(openDefaultMicStream({
      getUserMedia: async (c) => {
        deniedCalls.push(c!)
        throw deniedErr
      },
    }, { channelCount: 1 })).rejects.toThrow('Permission denied')
    expect(deniedCalls).toHaveLength(1)
  })

  test('openMicStreamForDevice retries plain exact deviceId on OverconstrainedError without falling back to default', async () => {
    const calls: MediaStreamConstraints[] = []
    const fakeStream = { id: 'exact-device-fallback' } as unknown as MediaStream
    const overErr = Object.assign(new Error('Invalid constraint'), { name: 'OverconstrainedError' })
    const result = await openMicStreamForDevice({
      getUserMedia: async (c) => {
        calls.push(c!)
        if (calls.length === 1) throw overErr
        return fakeStream
      },
    }, { channelCount: 1, sampleRate: { ideal: 48_000 }, echoCancellation: true }, 'mic-42')
    expect(result).toBe(fakeStream)
    expect(calls).toEqual([
      { audio: { channelCount: 1, sampleRate: { ideal: 48_000 }, echoCancellation: true, deviceId: { exact: 'mic-42' } } },
      { audio: { deviceId: { exact: 'mic-42' } } },
    ])

    const deniedCalls: MediaStreamConstraints[] = []
    const deniedErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    await expect(openMicStreamForDevice({
      getUserMedia: async (c) => {
        deniedCalls.push(c!)
        throw deniedErr
      },
    }, { channelCount: 1 }, 'mic-42')).rejects.toThrow('Permission denied')
    expect(deniedCalls).toHaveLength(1)
  })

  test('a lost microphone is reported only when it is wrong, without its name, and as one cause', () => {
    const lost = { why: 'NotReadableError', tries: 2, afterMs: 1300, mics: 2, allowed: 'granted', hidden: false }
    expect(micLostWords(lost)).toBe('mic_track_ended: not taken again more: why=NotReadable tries=2 after=1300ms mics=2 allowed=granted hidden=no')
    expect(micLostWords({ ...lost, why: 'ended', allowed: 'unknown', hidden: true })).toContain('why=ended tries=2 after=1300ms mics=2 allowed=unknown hidden=yes')
    // The last one unplugged, or the permission taken back: the app shows it, nothing is broken.
    expect(micLostWords({ ...lost, mics: 0 })).toBeNull()
    expect(micLostWords({ ...lost, allowed: 'denied' })).toBeNull()
    expect(micLostWords({ ...lost, why: 'NotAllowedError', allowed: 'unknown' })).toBeNull()
    // Asked again by the browser, and not answered yet; allowed and no answer, something is wrong.
    expect(micLostWords({ ...lost, why: 'TimeoutError', allowed: 'prompt' })).toBeNull()
    expect(micLostWords({ ...lost, why: 'TimeoutError' })).toContain('why=Timeout ')
    // The browser's own word would have the report dropped as noise.
    expect(prepareClientErrorReport('voice_web', new Error(micLostWords({ ...lost, why: 'AbortError' })!), undefined, '')).toContain('why=Abort ')
  })

  test('shouldCheckAudioTx ignores ended/muted mic tracks so a lost mic never cascades into audio_tx_silent', () => {
    const live = {
      on: true,
      hasMic: true,
      micAlive: true,
      muted: false,
      deafened: false,
      micTaken: false,
      hasSender: true,
      pubMuted: false,
      trackReadyState: 'live',
      trackMuted: false,
      alreadyReported: false,
    }
    expect(shouldCheckAudioTx(live)).toBe(true)
    expect(shouldCheckAudioTx({ ...live, micAlive: false })).toBe(false)
    expect(shouldCheckAudioTx({ ...live, trackReadyState: 'ended' })).toBe(false)
    expect(shouldCheckAudioTx({ ...live, trackMuted: true })).toBe(false)
    expect(shouldCheckAudioTx({ ...live, muted: true })).toBe(false)
  })

  test('safeResumeAudioContext and safeCloseAudioContext absorb AudioContext-is-closed races without unhandled rejections', async () => {
    let resumeCalls = 0
    let closeCalls = 0
    // Closed / running / null contexts never call resume or close.
    await safeResumeAudioContext(null)
    await safeResumeAudioContext({ state: 'closed', resume: async () => { resumeCalls += 1 } })
    await safeResumeAudioContext({ state: 'running', resume: async () => { resumeCalls += 1 } })
    safeCloseAudioContext(null)
    safeCloseAudioContext({ state: 'closed', close: async () => { closeCalls += 1 } })
    expect(resumeCalls).toBe(0)
    expect(closeCalls).toBe(0)

    // Suspended context whose pending resume() rejects when close() wins a race: cleanly absorbed.
    let rejectPending!: (err: Error) => void
    const racing = {
      state: 'suspended',
      resume: () => new Promise<void>((_res, rej) => { rejectPending = rej }),
      close: async () => {
        racing.state = 'closed'
        rejectPending(new DOMException('AudioContext is closed.', 'InvalidStateError'))
      },
    }
    const resumed = safeResumeAudioContext(racing)
    safeCloseAudioContext(racing)
    await expect(resumed).resolves.toBeUndefined()

    // Failing close() rejects cleanly without leaking an unhandled rejection.
    safeCloseAudioContext({
      state: 'running',
      close: () => Promise.reject(new DOMException('AudioContext is closed.', 'InvalidStateError')),
    })
    await Promise.resolve()
  })
})
