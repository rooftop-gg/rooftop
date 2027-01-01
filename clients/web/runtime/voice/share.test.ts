import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appErrorDedupKey } from '../../../../server/services/zenhook'
import { codecImplTag, formatPerfDecHealth, formatPerfEncHealth, formatPerfEncInit, isHwCodecImpl } from './codecs'
import { askScreenNow, grownBy, keyTroubleOf, rxBlackWords, type ScreenAsk, sendingPaused, shouldAskFrozenScreen, shouldAskScreenAgain, shouldReportScreenRxBlack, shouldReportScreenTxFreeze, txFreezeWords } from './health'
import { hasVoiceChannel, isRoomDeletedReason } from './media'
import { computeFitConstraints, displayPixelHeight, probeWebHardwareEncoder, resolveWebScreenChoice, retuneScreenSender, screenHintFor, screenKeeps, type ScreenSender } from './quality'
import { endedSurface, SHARE_AUDIO } from './sharing'
import { offeredSizes, screenLayers } from '../../../../shared/screen-quality'

describe('browser screen share: the sound follows what is shown', () => {
  test('asks for the sound of what is chosen, never of Rooftop itself', () => {
    // A window: its own sound. A whole screen: the whole computer. A tab: its own. The browser's box decides.
    expect(SHARE_AUDIO.windowAudio).toBe('window')
    expect(SHARE_AUDIO.systemAudio).toBe('include')
    expect(SHARE_AUDIO.audio.restrictOwnAudio).toBe(true)
    expect(SHARE_AUDIO.audio.echoCancellation).toBe(false)
  })
  test('a whole screen or a tab goes out as text, a window as a game', () => {
    expect(screenHintFor('monitor')).toBe('text')
    expect(screenHintFor('browser')).toBe('text')
    expect(screenHintFor('window')).toBe('motion')
    expect(screenHintFor(undefined)).toBe('motion')
  })
  test('30 picked keeps the letters sharp, 60 picked keeps the frames, whatever is shown', () => {
    // « 30 images/s · texte net »: a game shown at 30 still keeps its sharpness first.
    expect(screenHintFor('window', 30)).toBe('text')
    expect(screenKeeps(screenHintFor('window', 30))).toBe('maintain-resolution')
    // « 60 images/s · mouvement fluide »: a whole screen at 60 keeps its frames first.
    expect(screenHintFor('monitor', 60)).toBe('motion')
    expect(screenKeeps(screenHintFor('monitor', 60))).toBe('maintain-framerate')
    // Nothing picked: what is shown decides at 30 fps, while default 60 fps protects framerate.
    expect(screenHintFor('monitor', 0)).toBe('text')
    expect(screenHintFor('window', 0)).toBe('motion')
    expect(screenHintFor('monitor', 0, 60)).toBe('motion')
    expect(screenKeeps(screenHintFor('monitor', 0, 60))).toBe('maintain-framerate')
    expect(screenHintFor('monitor', 0, 30)).toBe('text')
    expect(screenHintFor('window', 0, 30)).toBe('motion')
    expect(screenHintFor('monitor', 30, 60)).toBe('text')
  })
})

describe('browser screen share: a new quality goes out in place', () => {
  const fakeSender = (encodings: RTCRtpEncodingParameters[], refuse = false) => {
    const sent: RTCRtpSendParameters[] = []
    const sender: ScreenSender = {
      getParameters: () => ({ transactionId: 't', encodings: encodings.map((one) => ({ ...one })), codecs: [], headerExtensions: [], rtcp: {} }) as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        if (refuse) throw new Error('refused')
        sent.push(params)
      },
    }
    return { sender, sent }
  }

  test('each sent layer takes its new size, frame rate and bitrate, nothing unpublished', async () => {
    // Was 720p30 in two layers (360p, 720p) from a 1440p screen; now 1080p60 in three.
    const { sender, sent } = fakeSender([
      { rid: 'q', active: true, scaleResolutionDownBy: 4, maxBitrate: 400_000, maxFramerate: 15 },
      { rid: 'h', active: false, scaleResolutionDownBy: 2, maxBitrate: 1_500_000, maxFramerate: 30 },
    ])
    const layers = screenLayers(1080, 60, true, 1440)
    // Two layers go out, the two largest: only those are offered to viewers.
    expect(await retuneScreenSender(sender, layers, 1440)).toEqual(layers.slice(-2))
    expect(sent).toHaveLength(1)
    const [small, top] = sent[0]!.encodings
    const want = layers.slice(-2)
    expect(top!.scaleResolutionDownBy).toBeCloseTo(1440 / want[1]!.height)
    expect(top!.maxFramerate).toBe(want[1]!.fps)
    expect(top!.maxBitrate).toBe(want[1]!.kbps * 1000)
    expect(small!.scaleResolutionDownBy).toBeCloseTo(1440 / want[0]!.height)
    // What the media server turned off for lack of viewers stays off.
    expect(top!.active).toBe(false)
    expect(small!.rid).toBe('q')
  })

  test('one AV1 layer takes the top; fewer new layers send the smallest twice; never enlarged', async () => {
    const one = fakeSender([{ active: true, maxBitrate: 1, maxFramerate: 30 }])
    const av1 = screenLayers(720, 30, true, 1080)
    expect(await retuneScreenSender(one.sender, av1, 1080)).toEqual(av1.slice(-1))
    expect(one.sent[0]!.encodings[0]!.scaleResolutionDownBy).toBeCloseTo(1080 / 720)
    const three = fakeSender([{ scaleResolutionDownBy: 4 }, { scaleResolutionDownBy: 2 }, { scaleResolutionDownBy: 1 }])
    const two = screenLayers(480, 30, true, 480)
    // The smallest goes out twice but is offered once.
    expect(await retuneScreenSender(three.sender, two, 480)).toEqual(two)
    const heights = three.sent[0]!.encodings.map((e) => 480 / e.scaleResolutionDownBy!)
    expect(heights).toEqual([two[0]!.height, two[0]!.height, two[two.length - 1]!.height])
    expect(three.sent[0]!.encodings.every((e) => e.scaleResolutionDownBy! >= 1)).toBe(true)
  })

  test('what to give up first changes in place too, and a browser that does not take it still takes the layers', async () => {
    const { sender, sent } = fakeSender([{ scaleResolutionDownBy: 2 }, { scaleResolutionDownBy: 1 }])
    const layers = screenLayers(1080, 30, true, 1080)
    expect(await retuneScreenSender(sender, layers, 1080, 'maintain-resolution')).not.toBeNull()
    expect((sent[0] as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference).toBe('maintain-resolution')
    // Refused with it, taken without it.
    const picky: RTCRtpSendParameters[] = []
    const old: ScreenSender = {
      getParameters: () => ({ transactionId: 't', encodings: [{ scaleResolutionDownBy: 1 }], codecs: [], headerExtensions: [], rtcp: {} }) as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        if ('degradationPreference' in params) throw new Error('unknown member')
        picky.push(params)
      },
    }
    expect(await retuneScreenSender(old, layers, 1080, 'maintain-framerate')).not.toBeNull()
    expect(picky).toHaveLength(1)
  })

  test('a browser that refuses, or no sender: nothing, the screen goes out again', async () => {
    expect(await retuneScreenSender(fakeSender([{}], true).sender, screenLayers(720, 30, true, 0), 720)).toBeNull()
    expect(await retuneScreenSender(undefined, screenLayers(720, 30, true, 0), 720)).toBeNull()
  })
})

describe('browser voice teardown on deleted rooms', () => {
  test('treats LiveKit ROOM_DELETED as terminal and ignores other/unknown reasons', () => {
    expect(isRoomDeletedReason(5, 5)).toBe(true)
    expect(isRoomDeletedReason(1, 5)).toBe(false)
    expect(isRoomDeletedReason(undefined, 5)).toBe(false)
    expect(isRoomDeletedReason(5, undefined)).toBe(false)
  })

  test('requires the channel id to still exist as a voice room', () => {
    const channels = [
      { id: '3c7101a8', kind: 'voice' },
      { id: '965ac392', kind: 'text' },
    ]
    expect(hasVoiceChannel(channels, '3c7101a8')).toBe(true)
    expect(hasVoiceChannel(channels, '965ac392')).toBe(false)
    expect(hasVoiceChannel(channels, '6b00abb4')).toBe(false)
    expect(hasVoiceChannel(channels, null)).toBe(false)
  })
})

describe('cross-platform streaming perf telemetry formatters', () => {
  test('distinguishes hardware encoders/decoders from software implementations', () => {
    expect(isHwCodecImpl('ExternalEncoder', false)).toBe(true)
    expect(isHwCodecImpl('MediaFoundation H264 HW Encoder', false)).toBe(true)
    expect(isHwCodecImpl('VideoToolbox', false)).toBe(true)
    expect(isHwCodecImpl('OpenH264', false)).toBe(false)
    expect(isHwCodecImpl('libaom', false)).toBe(false)
    expect(isHwCodecImpl('dav1d', false)).toBe(false)
    expect(isHwCodecImpl('', true)).toBe(true)
  })

  test('formats bounded allowlisted telemetry tokens matching server/counts/steps.ts', () => {
    expect(formatPerfEncInit('H264', true, 3, 1080, 60)).toBe('h264_hw_3l_1080p60')
    expect(formatPerfEncInit('H264', false, 1, 1080, 30)).toBe('h264_sw_1l_1080p30')
    expect(formatPerfEncHealth(true, 59.8, 'none')).toBe('hw_fps50plus_limnone_capna')
    expect(formatPerfEncHealth(false, 20, 'cpu')).toBe('sw_fps15_29_limcpu_capna')
    expect(formatPerfDecHealth('video/H264', true, 59.9, 0, 1800)).toBe('h264_hw_fps50plus_dropok')
    expect(formatPerfDecHealth('video/AV1', false, 34, 30, 970)).toBe('av1_sw_fps30_49_dropwarn')
  })

  test('a share nobody watches is paused, not frozen', () => {
    const sender = (...active: (boolean | undefined)[]) => ({ getParameters: () => ({ encodings: active.map((one) => ({ active: one })) }) as unknown as RTCRtpSendParameters })
    expect(sendingPaused(sender(false))).toBe(true)
    expect(sendingPaused(sender(false, false, false))).toBe(true)
    // One layer still asked for, or a browser that does not say: it goes out.
    expect(sendingPaused(sender(false, true))).toBe(false)
    expect(sendingPaused(sender(undefined))).toBe(false)
    expect(sendingPaused(sender())).toBe(false)
  })

  test('shouldReportScreenTxFreeze flags startup/limited stalls and ignores static screens or muted tracks', () => {
    // 0 frames ever encoded while live & unmuted -> genuine startup freeze.
    expect(shouldReportScreenTxFreeze(0, 0, 'none', false, false)).toBe(true)
    expect(shouldReportScreenTxFreeze(0, 0, undefined, false, false)).toBe(true)
    // Already encoded frames, now 0 new frames with no limitation -> static desktop/window, NOT a freeze.
    expect(shouldReportScreenTxFreeze(120, 120, 'none', false, false)).toBe(false)
    expect(shouldReportScreenTxFreeze(120, 120, undefined, false, false)).toBe(false)
    // Mid-stream 0 fps while actively limited by CPU or bandwidth -> genuine freeze.
    expect(shouldReportScreenTxFreeze(120, 120, 'cpu', false, false)).toBe(true)
    expect(shouldReportScreenTxFreeze(120, 120, 'bandwidth', false, false)).toBe(true)
    // Active frames advancing or muted track -> never a freeze.
    expect(shouldReportScreenTxFreeze(125, 120, 'cpu', false, false)).toBe(false)
    expect(shouldReportScreenTxFreeze(0, 0, 'none', true, false)).toBe(false)
    expect(shouldReportScreenTxFreeze(0, 0, 'none', false, true)).toBe(false)
  })

  test('shouldReportScreenRxBlack ignores static screen shares and flags stuck/undecodable streams', () => {
    // Startup black screen (0 total decoded) -> true.
    expect(shouldReportScreenRxBlack(0, 0, 0, 0, 0, 0, 0, 0)).toBe(true)
    // Static screen share: already decoded frames, 0 new frames, small keepalive bytes -> false.
    expect(shouldReportScreenRxBlack(300, 300, 300, 300, 0, 0, 500_512, 500_000)).toBe(false)
    // Stuck decoder: new frames arrived with 0 decoded -> true.
    expect(shouldReportScreenRxBlack(300, 300, 310, 300, 0, 0, 502_000, 500_000)).toBe(true)
    // Dropping frames with 0 decoded -> true.
    expect(shouldReportScreenRxBlack(300, 300, 300, 300, 4, 0, 501_000, 500_000)).toBe(true)
    // Substantial media bytes arriving with 0 decoded (e.g. broken decryption) -> true.
    expect(shouldReportScreenRxBlack(300, 300, 300, 300, 0, 0, 520_000, 500_000)).toBe(true)
    // Advancing playback -> false.
    expect(shouldReportScreenRxBlack(360, 300, 360, 300, 0, 0, 700_000, 500_000)).toBe(false)
  })

  test('a stream report says what helps, in steps: two alike are one for the server, two causes are two', () => {
    const key = (words: string): string => appErrorDedupKey('stream_web', words)
    const black = { secs: 10, decodedBefore: 0, bytes: 180_000, received: 0, dropped: 0, codec: 'video/H264', decoder: undefined, e2ee: 'active', keyTrouble: 'missing', asked: 1 } as const
    expect(rxBlackWords(black)).toBe('stream_rx_black: 0dec for 10s, never started, data 4k+, frames 0, dropped 0, codec h264, decoder none, e2ee active, key trouble missing, asked again 1')
    expect(key(rxBlackWords({ ...black, secs: 15, bytes: 912_345 }))).toBe(key(rxBlackWords(black)))
    expect(key(rxBlackWords({ ...black, received: 40, keyTrouble: undefined }))).not.toBe(key(rxBlackWords(black)))
    const freeze = { secs: 10, limit: 'cpu', sentBefore: 312, viewers: 1, layersActive: 2, layers: 3, captured: 0, encoder: 'SimulcastEncoderAdapter (OpenH264, OpenH264)', sharedForMs: 90_000, network: 40_000 }
    expect(txFreezeWords(freeze)).toBe('stream_tx_freeze: 0fps for 10s, limit cpu, 100+ sent before, watched by 1, layers 2/3, captured 0, encoder openh264, shared 1_10m, network lt100k')
    expect([undefined, 400_000, 9_000_000].map((network) => txFreezeWords({ ...freeze, network }).split(', ').at(-1))).toEqual(['network unknown', 'network lt1m', 'network 1m+'])
    expect(key(txFreezeWords({ ...freeze, secs: 14, sentBefore: 5021, sharedForMs: 200_000 }))).toBe(key(txFreezeWords(freeze)))
    // A stream taken again counts from zero: what came before still counts.
    expect([grownBy(900, 300), grownBy(40, 900), grownBy(7, 7)]).toEqual([600, 40, 0])
    // A name the browser made up never goes out as it is.
    expect(codecImplTag('Some Vendor Thing 12.4')).toBe('other')
    expect(['missing key at index 2 for participant m_1', 'key set not found for m_1 at index 0', 'Decryption failed: OperationError', 'no active decrypt transform'].map(keyTroubleOf)).toEqual(['missing', 'missing', 'invalid', 'other'])
  })

  test('every trouble the media library blames on a key is known as one, in the words of the version we ship', () => {
    const source = readFileSync(join(import.meta.dir, '../../../../node_modules/livekit-client/src/e2ee/worker/FrameCryptor.ts'), 'utf8')
    const said = [...source.matchAll(/new CryptorError\(\s*`((?:[^`$]|\$\{[^}]*\})*)`,\s*CryptorErrorReason\.(\w+)/g)].map(([, words, reason]) => ({ words: words!.replace(/\$\{[^}]*\}/g, 'x'), reason: reason! }))
    const blamed = said.filter((one) => one.reason !== 'InternalError')
    expect(blamed.length).toBeGreaterThanOrEqual(5)
    expect(blamed.filter((one) => keyTroubleOf(one.words) === 'other')).toEqual([])
    expect(said.filter((one) => one.reason === 'InternalError' && keyTroubleOf(one.words) !== 'other')).toEqual([])
  })

  test('a screen that played and froze while its data comes is asked again, later each time, three times at most', () => {
    expect([5_000, 10_000].map((ms) => shouldAskFrozenScreen(ms, 0, undefined))).toEqual([false, true])
    expect([10_000, 20_000].map((ms) => shouldAskFrozenScreen(ms, 1, undefined))).toEqual([false, true])
    expect([20_000, 40_000].map((ms) => shouldAskFrozenScreen(ms, 2, undefined))).toEqual([false, true])
    expect(shouldAskFrozenScreen(600_000, 3, undefined)).toBe(false)
    // Asking again brings no key.
    expect((['missing', 'invalid', 'other'] as const).map((trouble) => shouldAskFrozenScreen(10_000, 0, trouble))).toEqual([false, false, true])
  })

  test('asked again and still without a picture, a screen that played keeps its long waits; one that never did, its short ones', () => {
    // A check every 5 s, frozen since 0; what comes after it is asked again counts its pictures from zero.
    const asks = (played: boolean): number[] => {
      const ask: ScreenAsk = { since: null, asked: 0, played: false }
      const at: number[] = []
      let decoded = played ? 300 : 0
      for (let now = 0; now <= 300_000; now += 5_000) if (askScreenNow(ask, now, decoded, played ? 0 : null, undefined)) { at.push(now / 1000); decoded = 0 }
      return at
    }
    expect(asks(true)).toEqual([10, 30, 70])
    expect(asks(false)).toEqual([5, 10, 15])
  })

  test('a screen that never gave a picture is asked again three times at most, one that played is not taken for it', () => {
    expect(shouldAskScreenAgain(0, 5_000, 0)).toBe(true)
    expect(shouldAskScreenAgain(0, 5_000, 2)).toBe(true)
    expect(shouldAskScreenAgain(0, 60_000, 3)).toBe(false)
    expect(shouldAskScreenAgain(0, 1_000, 0)).toBe(false)
    expect(shouldAskScreenAgain(1, 60_000, 0)).toBe(false)
  })

  test('a share the browser ended is counted by what was shown, nothing else', () => {
    expect(['window', 'monitor', 'browser', 'My bank', undefined].map(endedSurface)).toEqual(['window', 'monitor', 'browser', 'unknown', 'unknown'])
  })

  test('probeWebHardwareEncoder probes profiled H.264 strings and does not falsely lock capable browsers to 1080p30', async () => {
    // Chromium/Edge rejecting bare `video/h264` but confirming profiled H.264 is hardware-accelerated
    const chromium = await probeWebHardwareEncoder(async (cfg) => {
      const ct = cfg.video?.contentType ?? ''
      if (ct === 'video/h264') return { supported: true, powerEfficient: false }
      if (ct.includes('profile-level-id=42e01f')) return { supported: true, powerEfficient: true }
      return { supported: false, powerEfficient: false }
    })
    expect(chromium).toBe(true)

    // Truly software-only browser (supported, never powerEfficient) or browser without H.264 support -> false
    const swOnly = await probeWebHardwareEncoder(async () => ({ supported: true, powerEfficient: false }))
    expect(swOnly).toBe(false)
    expect(await probeWebHardwareEncoder(async () => ({ supported: false, powerEfficient: false }))).toBe(false)

    // Missing API or throwing browser -> null (keeps default true)
    expect(await probeWebHardwareEncoder(async () => { throw new Error('unsupported') })).toBeNull()
    expect(await probeWebHardwareEncoder(undefined)).toBeNull()
  })

  test('web 1440p choice sticks before sharing on 1440p/4K displays and caps cleanly on 1080p sources', () => {
    // 1440p display before sharing (`screenSource = 0`): picking 1440p sticks even with unmeasured upload.
    expect(displayPixelHeight(1440, 1)).toBe(1440)
    expect(displayPixelHeight(1440, 0.9)).toBe(1440) // browser zoomed out to 90% still recognizes 1440p display
    expect(displayPixelHeight(1152, 1.25)).toBe(1440) // Windows 125% DPI on 1440p monitor
    expect(displayPixelHeight(1080, 2)).toBe(2160) // macOS 4K Retina
    expect(displayPixelHeight(1080, 1)).toBe(1080)

    expect(offeredSizes(1440)).toEqual([480, 720, 1080, 1440])
    expect(resolveWebScreenChoice(1440, 60, 0, 1440, 0, true, null)).toEqual({ size: 1440, fps: 60 })
    // High upload recommends 1440p60 even before manual pick on a 1440p display.
    expect(resolveWebScreenChoice(0, 0, 0, 1440, 50_000, true, null)).toEqual({ size: 1440, fps: 60 })
    // Sharing a 1080p window caps choice to 1080p60 without losing saved 1440p preference.
    expect(resolveWebScreenChoice(1440, 60, 1080, 1440, 50_000, true, null)).toEqual({ size: 1080, fps: 60 })
    // On a 1080p-only display, 1440p stays unavailable.
    expect(resolveWebScreenChoice(1440, 60, 0, 1080, 50_000, true, null)).toEqual({ size: 1080, fps: 60 })
  })

  test('web 4K (2160p) and 120 fps choices stick on 4K displays, cap on smaller sources, and keep 60 fps as auto recommendation', () => {
    expect(offeredSizes(2160)).toEqual([480, 720, 1080, 1440, 2160])
    expect(resolveWebScreenChoice(2160, 120, 0, 2160, 0, true, null)).toEqual({ size: 2160, fps: 120 })
    // High upload recommends 4K 60 fps (120 fps stays explicit opt-in).
    expect(resolveWebScreenChoice(0, 0, 0, 2160, 50_000, true, null)).toEqual({ size: 2160, fps: 60 })
    // Explicit 120 fps works on 1080p displays too (e.g. 144 Hz / 240 Hz esports monitors).
    expect(resolveWebScreenChoice(1080, 120, 0, 1080, 50_000, true, null)).toEqual({ size: 1080, fps: 120 })
    // Sharing a 1440p window on a 4K display caps resolution to 1440p while preserving 120 fps.
    expect(resolveWebScreenChoice(2160, 120, 1440, 2160, 50_000, true, null)).toEqual({ size: 1440, fps: 120 })
    // 4K120 simulcast layers preserve all 3 layers (360p30, 720p60, 2160p120) and fit on 4K source.
    const layers = screenLayers(2160, 120, true, 2160)
    expect(layers.map((l) => `${l.height}p${l.fps}`)).toEqual(['360p30', '720p60', '2160p120'])
    expect(layers.at(-1)?.kbps).toBe(24_000)

    // Telemetry and framerate hints recognize 4K 120 fps cleanly.
    expect(formatPerfEncInit('H264', true, 3, 2160, 120)).toBe('h264_hw_3l_2160p120')
    expect(formatPerfEncInit('AV1', true, 3, 1080, 120)).toBe('av1_hw_3l_1080p120')
    expect(screenHintFor('monitor', 120)).toBe('motion')
    expect(screenKeeps(screenHintFor('monitor', 120))).toBe('maintain-framerate')

    // Upgrading mid-share from 1080p60 to 4K 120 fps without getCapabilities() restores 3840x2160 bounds.
    const upgraded = computeFitConstraints({ size: 2160, fps: 120 }, undefined, { width: 1920, height: 1080 }, 2160)
    expect(upgraded).toEqual({ frameRate: { ideal: 120 }, width: { max: 3840 }, height: { max: 2160 } })
    const capped = computeFitConstraints({ size: 1080, fps: 60 }, undefined, { width: 3840, height: 2160 }, 2160)
    expect(capped).toEqual({ frameRate: { ideal: 60 }, width: { max: 1920 }, height: { max: 1080 } })
  })

  test('retuneScreenSender upgrades a live 3-layer sender in place to 4K 120 fps (24 Mbps)', async () => {
    const sent: RTCRtpSendParameters[] = []
    const sender: ScreenSender = {
      getParameters: () => ({
        transactionId: 't4k',
        encodings: [
          { rid: 'q', active: true, scaleResolutionDownBy: 6, maxBitrate: 500_000, maxFramerate: 30 },
          { rid: 'h', active: true, scaleResolutionDownBy: 3, maxBitrate: 4_000_000, maxFramerate: 60 },
          { rid: 'f', active: true, scaleResolutionDownBy: 2, maxBitrate: 8_000_000, maxFramerate: 60 },
        ],
        codecs: [],
        headerExtensions: [],
        rtcp: {},
      }) as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => { sent.push(params) },
    }
    const layers = screenLayers(2160, 120, true, 2160)
    expect(await retuneScreenSender(sender, layers, 2160, 'maintain-framerate')).toEqual(layers)
    expect(sent).toHaveLength(1)
    const [low, mid, top] = sent[0]!.encodings
    expect(low).toMatchObject({ maxBitrate: 500_000, maxFramerate: 30, scaleResolutionDownBy: 6 })
    expect(mid).toMatchObject({ maxBitrate: 4_000_000, maxFramerate: 60, scaleResolutionDownBy: 3 })
    expect(top).toMatchObject({ maxBitrate: 24_000_000, maxFramerate: 120, scaleResolutionDownBy: 1 })
    expect((sent[0] as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference).toBe('maintain-framerate')
  })
})
