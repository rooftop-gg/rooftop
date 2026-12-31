import { afterAll, expect, test } from 'bun:test'
import { appError, appErrorDedupKey, classifyErrorStream, incidentResolved, isSuppressedAudioOutputAlert, maskedKeyReport, pushFailed, reported, safetyAction, serverError } from './zenhook'

const heard: { title: string; level?: string; message: string; fields?: { label: string; value: string }[] }[] = []
const channel = Bun.serve({ port: 0, async fetch(request) { heard.push(await request.json() as { title: string; level?: string; message: string; fields?: { label: string; value: string }[] }); return new Response('{}') } })
process.env.ZENHOOK_ERRORS_URL = `http://127.0.0.1:${channel.port}/`
process.env.ZENHOOK_URL = `http://127.0.0.1:${channel.port}/`
afterAll(() => { delete process.env.ZENHOOK_ERRORS_URL; delete process.env.ZENHOOK_URL; void channel.stop(true) })
/** Every alert on its way: a send is waited for, not given a fixed moment, so a busy machine fails nothing. */
const onTheWay = new Set<Promise<unknown>>()
const real = globalThis.fetch
globalThis.fetch = ((...sent: Parameters<typeof fetch>) => {
  const one = real(...sent)
  const done = one.catch(() => {}).finally(() => onTheWay.delete(done))
  onTheWay.add(done)
  return one
}) as typeof fetch
afterAll(() => { globalThis.fetch = real })
/** What was just reported has arrived, or was kept quiet. */
const arrived = async (): Promise<void> => {
  do { await new Promise((resolve) => setTimeout(resolve, 0)); await Promise.all(onTheWay) } while (onTheWay.size)
}

test('report hides PII/raw text on push body, while serverError and pushFailed carry product-prefixed context', async () => {
  const start = heard.length
  reported({ id: 42, why: 'abuse', byName: 'Alex', aboutName: 'Heri', place: 'home', text: 'private abusive quote', files: [] })
  // reported() fires a separate HTTP request. Observe it before sending the
  // next one so that the privacy checks below always inspect the report.
  await arrived()
  expect(heard[start]?.title).toBe('Rooftop · User report')
  await serverError('scan', new Error('clamd scan timed out'))
  pushFailed('ios', 'TopicDisallowed')
  await arrived()
  expect(heard.slice(start).map((h) => [h.title, h.message])).toEqual([
    ['Rooftop · User report', '[abuse] Report #42 filed in home. Open admin to review.'],
    ['Rooftop · Server error', 'scan: clamd scan timed out'],
    ['Rooftop · Push failed', 'ios: TopicDisallowed'],
  ])
  expect(heard[start]!.message).not.toContain('Alex')
  expect(heard[start]!.message).not.toContain('Heri')
  expect(heard[start]!.message).not.toContain('private abusive quote')
})

test('an error on a screen arrives without an invitation key or a person\'s folder, and once', async () => {
  const before = heard.length
  const report = { where: 'page', version: '0.8.0', system: 'linux', message: 'cannot read https://rooftop.gg/i/night?lang=fr#i=SECRET from /home/ada/rooftop and C:\\Users\\ada\\rooftop' }
  appError(report)
  appError(report)
  await arrived()
  expect(heard.length).toBe(before + 1)
  expect(heard[before]!.title).toBe('Rooftop · App error')
  expect(heard[before]!.message).toBe('cannot read https://rooftop.gg/i/night from ~/rooftop and ~\\rooftop')
})

test('transient client network changes, empty/garbage errors, and single closed-before-welcome drops do not wake the errors channel', async () => {
  const before = heard.length
  appError({ where: 'page', version: '1207', system: 'linux', message: 'x' })
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed:' })
  appError({ where: 'main', version: '227.0.0', system: 'linux', message: 'net::ERR_NETWORK_CHANGED' })
  appError({ where: 'update', version: '227.0.0', system: 'win32', message: 'net::ERR_CONNECTION_CLOSED' })
  appError({ where: 'home_ws', version: '625.0.0', system: 'rust-windows-x86_64', message: 'url=https://hub.rooftop.gg err=timeout home ws wss://hub.rooftop.gg/home' })
  appError({ where: 'net_ws', version: '625.0.0', system: 'rust-windows-x86_64', message: 'url=https://alpha.rooftop.gg err=timeout connexion wss://alpha.rooftop.gg/ws' })
  appError({ where: 'net_ws', version: '788.0.0', system: 'rust-windows-x86_64', message: 'url=https://alpha.rooftop.gg err=connect_ws: failed to lookup address information' })
  appError({ where: 'home_pass', version: '2724', system: 'rust-windows-x86_64', message: 'url=https://new.rooftop.gg err=POST /account/token: client error (Connect): operation timed out' })
  appError({ where: 'livekit_connect', version: '2724', system: 'rust-windows-x86_64', message: 'err=engine: signal failure: transport timed out' })
  appError({ where: 'home_ws', version: '1207', system: 'rust-windows-x86_64', message: 'url=https://new.rooftop.gg closed before welcome' })
  appError({ where: 'home_ws', version: '1207', system: 'rust-windows-x86_64', message: 'url=https://new.rooftop.gg closed before welcome' })
  await arrived()
  expect(heard.length).toBe(before)
  // 3rd closed-before-welcome within 10 min escalates, and real server/TLS failures still alert immediately.
  appError({ where: 'home_ws', version: '1207', system: 'rust-windows-x86_64', message: 'url=https://new.rooftop.gg closed before welcome' })
  appError({ where: 'home_ws', version: '788.0.0', system: 'rust-windows-x86_64', message: 'url=https://hub.rooftop.gg err=HTTP error: 502 Bad Gateway' })
  await arrived()
  expect(heard.length).toBe(before + 2)
})

test('an upload refused because the antivirus is away is told by the server, not again by each phone', async () => {
  const before = heard.length
  appError({ where: 'ios_upload', version: '3306', system: 'ios', message: 'upload /api/files HTTP 503: antivirus unavailable' })
  await arrived()
  expect(heard.length).toBe(before)
})

test('user-environment audio_mic errors do not wake the errors channel while internal audio errors still do', async () => {
  const before = heard.length
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed: missing' })
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed: denied' })
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed: audio_service' })
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed: failed to get audio client: le service sp cifi n existe pas en t' })
  await arrived()
  expect(heard.length).toBe(before)
  appError({ where: 'audio_mic', version: '1207', system: 'rust-windows-x86_64', message: 'mic_open_failed: format' })
  await arrived()
  expect(heard.length).toBe(before + 1)
})

test('livekit_media, stream_publish, voice_web, and stream_web permission rejections do not wake the errors channel while real errors still do', async () => {
  const before = heard.length
  appError({ where: 'livekit_media', version: '1230', system: 'rust-windows-x86_64', message: 'Échec publication micro : engine: internal error: track microphone rejected by the server: NOT_ALLOWED:' })
  appError({ where: 'livekit_media', version: '1230', system: 'rust-windows-x86_64', message: 'no permission to publish track' })
  appError({ where: 'stream_publish', version: '1230', system: 'rust-windows-x86_64', message: 'track screen rejected by the server: NOT_ALLOWED' })
  appError({ where: 'voice_web', version: '1230', system: 'web', message: 'no permission to publish audio' })
  appError({ where: 'stream_web', version: '1230', system: 'web', message: 'publish failed: NOT_ALLOWED' })
  await arrived()
  expect(heard.length).toBe(before)
  appError({ where: 'livekit_media', version: '1230', system: 'rust-windows-x86_64', message: 'Échec publication micro : publish time out' })
  appError({ where: 'stream_publish', version: '1230', system: 'rust-windows-x86_64', message: 'encoder init failed: unsupported pixel format' })
  appError({ where: 'stream_capture', version: '1230', system: 'rust-windows-x86_64', message: 'DXGI Desktop Duplication lost unexpectedly' })
  appError({ where: 'voice_web', version: '1230', system: 'web', message: 'ICE connection failed after candidate timeout' })
  appError({ where: 'stream_web', version: '1230', system: 'web', message: 'getDisplayMedia threw AbortError' })
  await arrived()
  expect(heard.length).toBe(before + 5)
})

test('updater transient network errors and audio_output device/service errors are suppressed while real errors still alert', async () => {
  const before = heard.length
  appError({ where: 'updater', version: '1230', system: 'rust-windows-x86_64', message: 'check_update failed: failed to lookup address information' })
  appError({ where: 'updater', version: '1230', system: 'rust-windows-x86_64', message: 'check_update failed: operation timed out (os error 11001)' })
  appError({ where: 'audio_output', version: '1230', system: 'rust-windows-x86_64', message: 'No audio output device available' })
  appError({ where: 'audio_output', version: '1230', system: 'rust-windows-x86_64', message: 'WASAPI init failed: 0x80070424' })
  appError({ where: 'audio_output', version: '1230', system: 'rust-windows-x86_64', message: 'WASAPI init failed: 0x88890010' })
  appError({ where: 'audio_output', version: '1230', system: 'rust-windows-x86_64', message: 'WASAPI render failed: 0x88890004 (AUDCLNT_E_DEVICE_INVALIDATED)' })
  appError({ where: 'audio_output', version: '1555', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=false: outage 3015ms: cpal_stream: Windows Error: -2004287484' })
  await arrived()
  expect(heard.length).toBe(before)
  appError({ where: 'updater', version: '1230', system: 'rust-windows-x86_64', message: 'check_update failed: invalid manifest signature' })
  appError({ where: 'audio_output', version: '1230', system: 'rust-windows-x86_64', message: 'WASAPI render thread panicked: ring buffer corrupt' })
  await arrived()
  expect(heard.length).toBe(before + 2)
})

test('legacy audio_output stream configuration error is suppressed (<1304) while sustained audio, streaming, livekit, and updater reliability events forward', async () => {
  const before = heard.length
  // Legacy (< 1304) single transient stream configuration invalidation is suppressed
  appError({ where: 'audio_output', version: '1303', system: 'rust-windows-x86_64', message: 'cpal output stream error: The stream configuration is no longer valid' })
  appError({ where: 'audio_output', version: '1230.0.0', system: 'rust-windows-x86_64', message: 'The stream configuration is no longer valid' })
  await arrived()
  expect(heard.length).toBe(before)

  // Sustained audio_output faults ALWAYS pass through (even on < 1304 or when mentioning stream config / device invalidated)
  appError({ where: 'audio_output', version: '1303', system: 'rust-windows-x86_64', message: 'audio_output flapping (4x/30s): The stream configuration is no longer valid' })
  appError({ where: 'audio_output', version: '1304', system: 'rust-windows-x86_64', message: 'audio_output stalled >3s in_call=true: AUDCLNT_E_DEVICE_INVALIDATED' })
  appError({ where: 'audio_output', version: '1304', system: 'rust-linux-x86_64', message: 'audio_output xrun_burst (12 underruns/5s)' })
  // Upgraded clients (>= 1304) have client-side 3s/flapping detector, so their stream configuration errors forward
  appError({ where: 'audio_output', version: '1304', system: 'rust-windows-x86_64', message: 'cpal output stream error: The stream configuration is no longer valid' })
  // Mic, updater, streaming, livekit, and web reliability events all forward cleanly
  appError({ where: 'audio_mic', version: '1304', system: 'rust-windows-x86_64', message: 'mic_flapping: 4 device restarts in 30s' })
  appError({ where: 'audio_mic', version: '1304', system: 'rust-darwin-aarch64', message: 'mic_stalled: 0 frames for 5s in_call=true' })
  appError({ where: 'updater', version: '1304', system: 'rust-windows-x86_64', message: 'post_quit_install_failed: installer timed out' })
  appError({ where: 'stream_tx_freeze', version: '1304', system: 'rust-windows-x86_64', message: 'encoder produced 0 frames for 6s' })
  appError({ where: 'stream_rx_black', version: '1304', system: 'web', message: 'remote video track black frames for 5s' })
  appError({ where: 'livekit_flapping', version: '1304', system: 'rust-linux-x86_64', message: '3 livekit reconnect cycles in 60s' })
  appError({ where: 'voice_web', version: '1304', system: 'web', message: 'AudioContext suspended persistently during call' })
  appError({ where: 'stream_web', version: '1304', system: 'web', message: 'screen share track ended unexpectedly' })
  await arrived()
  expect(heard.length).toBe(before + 12)
})

test('idle disconnected/default_config audio_output and pre-1322 updater finalize errors stay silent while in-call and current errors still alert', async () => {
  const before = heard.length
  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=false: outage 3041ms: default_config' })
  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=false: outage 34516ms: cpal_stream: The requested audio device is not available. It may have been disconnected.' })
  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_stream_error in_call=false: The stream configuration is no longer valid' })
  appError({ where: 'audio_output', version: '1301', system: 'rust-windows-x86_64', message: 'output_open_failed: default_config: 4 - LM24-A200Y' })
  appError({ where: 'updater', version: '1301', system: 'rust-windows-x86_64', message: 'download: finalize update artifact' })
  await arrived()
  expect(heard.length).toBe(before)

  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=true: outage 3041ms: default_config' })
  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=true: outage 3041ms: cpal_stream: The requested audio device is not available.' })
  appError({ where: 'audio_output', version: '1325', system: 'rust-windows-x86_64', message: 'output_open_failed: outage 3041ms: default_config' })
  appError({ where: 'audio_output', version: '1325', system: 'rust-linux-x86_64', message: 'output_open_failed in_call=false: outage 3041ms: pipewire_open: permission denied' })
  appError({ where: 'updater', version: '1322', system: 'rust-windows-x86_64', message: 'download: finalize update artifact' })
  appError({ where: 'updater', version: '1325', system: 'rust-windows-x86_64', message: 'download: finalize update artifact after 5 attempts (PermissionDenied, os=Some(5))' })
  await arrived()
  expect(heard.length).toBe(before + 6)
})

test('pre-2556 idle audio stall spam, idle AUDCLNT_E_DEVICE_IN_USE, and varying ms/s durations are deduplicated cleanly', async () => {
  // Legacy pre-2556 macOS wake spam (`in_call=false` + `stalled:`) is suppressed.
  expect(isSuppressedAudioOutputAlert('output_stream_error in_call=false: stalled: 3501ms', '2448')).toBe(true)
  expect(isSuppressedAudioOutputAlert('output_flapping in_call=false: flapping: 3/60s (last=stalled: 3502ms)', '2448')).toBe(true)
  // Windows exclusive-mode device-in-use (`AUDCLNT_E_DEVICE_IN_USE` / -2004287478) when idle is suppressed.
  expect(isSuppressedAudioOutputAlert('output_open_failed in_call=false: outage 3150ms: build(rate=48000,ch=2,fmt=F32): OS Error -2004287478', '2724')).toBe(true)
  // Current version (>= 2556) and `in_call=true` faults ALWAYS alert.
  expect(isSuppressedAudioOutputAlert('output_flapping in_call=false: flapping: 3/60s (last=stalled: 3546ms)', '2563')).toBe(false)
  expect(isSuppressedAudioOutputAlert('output_stream_error in_call=true: stalled: 3501ms', '2448')).toBe(false)
  expect(isSuppressedAudioOutputAlert('output_open_failed in_call=true: outage 3150ms: OS Error -2004287478', '2724')).toBe(false)

  // Volatile timing/ratio suffixes collapse to one dedup key per hour while preserving raw alert text.
  expect(appErrorDedupKey('audio_output', 'output_flapping in_call=false: flapping: 3/60s (last=stalled: 3546ms)'))
    .toBe(appErrorDedupKey('audio_output', 'output_flapping in_call=false: flapping: 4/60s (last=stalled: 3599ms)'))
  expect(appErrorDedupKey('stream_web', 'stream_rx_black: 0dec for 8s'))
    .toBe(appErrorDedupKey('stream_web', 'stream_rx_black: 0dec for 15s'))
  const timeout = (last: string, rest: string) => appErrorDedupKey('voice_web', `mls_handshake_timeout: last=${last} wasm=yes ${rest}`)
  expect(timeout('mls_rejected_exhausted', 'seen=yes committer=no rekeys=3 group=2-4 pending=0 (index-a.js:1:2)'))
    .toBe(timeout('mls_rejected_exhausted', 'seen=yes committer=no rekeys=5 group=5-9 pending=0 (index-b.js:3:4)'))
  expect(timeout('mls_rejected_exhausted', 'rekeys=3')).not.toBe(timeout('mls_welcome_timeout', 'rekeys=3'))
  const keys = (rest: string) => appErrorDedupKey('voice_keys', rest)
  expect(keys('mls_back_unanswered more: seen=yes committer=no rekeys=0 group=2-4 pending=0 back=3002ms said=0 states=0 backs=1 open=312s')).toBe(keys('mls_back_unanswered'))
  expect(keys('mls_unreadable more: seen=yes committer=no rekeys=3 group=2-4 pending=0 back=6080472ms said=26 states=1 backs=3 open=9373s word=1200ms keys=9010ms unread=mic:missing:4120b,screen:failed:0b')).toBe(keys('mls_unreadable'))
  const black = (key: string, rest: string) => appErrorDedupKey('stream_rx_black', `0dec/10s streams=1 codec=video/H264 data=4k+ frames=0 dropped=0 decoder=mediafoundation key=${key} more: ${rest}`)
  expect(black('Ok', 'lost=0 pli=1_99 asked_again=0')).toBe(black('Ok', 'lost=1_99 pli=100+ asked_again=2'))
  expect(black('Ok', 'lost=0')).not.toBe(black('MissingKey', 'lost=0'))
  expect(keys('mls_unreadable seen=yes')).not.toBe(keys('mls_back_unanswered seen=yes'))

  // Live `appError` path drops suppressed idle errors and non-blocking `tech_anomaly` bursts without waking `#errors`,
  // while deduplicating real in-call `user_fault` varying ms durations to 1 alert.
  const before = heard.length
  appError({ where: 'audio_output', version: '2448', system: 'rust-macos-aarch64', message: 'output_stream_error in_call=false: stalled: 3501ms' })
  appError({ where: 'audio_output', version: '2724', system: 'rust-windows-x86_64', message: 'output_open_failed in_call=false: outage 3150ms: OS Error -2004287478' })
  appError({ where: 'audio_output', version: '2563', system: 'rust-macos-aarch64', message: 'output_flapping in_call=false: flapping: 3/60s (last=stalled: 3546ms)' })
  appError({ where: 'audio_output', version: '2563', system: 'rust-macos-aarch64', message: 'output_flapping in_call=false: flapping: 4/60s (last=stalled: 3599ms)' })
  await arrived()
  expect(heard.length).toBe(before)

  appError({ where: 'audio_output', version: '2563', system: 'rust-macos-aarch64', message: 'output_flapping in_call=true: flapping: 3/60s (last=stalled: 3546ms)' })
  appError({ where: 'audio_output', version: '2563', system: 'rust-macos-aarch64', message: 'output_flapping in_call=true: flapping: 4/60s (last=stalled: 3599ms)' })
  await arrived()
  expect(heard.length).toBe(before + 1)
})

test('whatever someone sends, an hour holds a limited number of lines', async () => {
  const before = heard.length
  for (let one = 0; one < 100; one += 1) appError({ where: 'page', version: '0', system: 'x', message: `noise ${one}` })
  await arrived()
  expect(heard.length - before).toBeLessThanOrEqual(30)
})

test('safetyAction sends metadata-only Auto-Guard alert and deduplicates bursts', async () => {
  const before = heard.length
  safetyAction({ place: 'https://hub.rooftop.gg', category: 'self_harm', action: 'shadowban', source: 'local' })
  safetyAction({ place: 'https://hub.rooftop.gg', category: 'self_harm', action: 'shadowban', source: 'local' })
  await arrived()
  expect(heard.length).toBe(before + 1)
  expect(heard[before]!.title).toBe('Rooftop · Auto-Guard')
  expect(heard[before]!.message).toContain('[self_harm] shadowban (local)')
})

test('appError suppresses transient updater TLS handshake EOF while keeping post_quit_install_failed', async () => {
  const prevUrl = process.env.ZENHOOK_ERRORS_URL
  const prevNodeEnv = process.env.NODE_ENV
  const sent: string[] = []
  const origFetch = globalThis.fetch
  process.env.ZENHOOK_ERRORS_URL = 'https://alerts.test/rooftop-errors'
  process.env.NODE_ENV = 'production'
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { sent.push(String(init?.body ?? '')); return new Response('ok') }) as typeof fetch
  try {
    appError({ where: 'updater', message: 'check(kind=Background): fetch update feed https://dl.rooftop.gg/latest.yml: error sending request for url (https://dl.rooftop.gg/latest.yml client error (Connect): tls handshake eof', version: '2752.0.0', system: 'rust-windows-x86_64' })
    await new Promise((r) => setTimeout(r, 10))
    expect(sent.length).toBe(0)
  } finally {
    globalThis.fetch = origFetch
    if (prevUrl === undefined) delete process.env.ZENHOOK_ERRORS_URL
    else process.env.ZENHOOK_ERRORS_URL = prevUrl
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prevNodeEnv
  }
})

test('what a phone says of its keys arrives without a device or account id, and another device signing in is no error', async () => {
  const phone = 'android-0123456789abcdef01234567'
  const said: [string, string | null][] = [
    [`e2ee_kt_alert: New device detected on your account in Key Transparency: ${phone}, desktop-aa`, null],
    [`place_kt_alert: Nouvel appareil détecté sur votre compte dans Key Transparency : ${phone}`, null],
    [`kt_alert: acc-1: device ${phone} key missing or mismatched in KT log`, 'kt_alert: mismatch'],
    [`place_kt_alert: acc-1: MLS group leaf key for acc-1/${phone} does not match Key Transparency log`, 'place_kt_alert: mismatch'],
    ['e2ee_kt_alert: acc-1: E2EE (rate_limited)', 'e2ee_kt_alert: proof_refused'],
    [`home_blocked: Send blocked: Key Transparency verification failed (device ${phone} key missing)`, 'home_blocked: kt_check_failed'],
    ['e2ee_home_blocked: acc-1: Welcome/Commit rejected (MLS key inconsistent with Key Transparency)', 'e2ee_home_blocked: kt_check_failed'],
    ['place_blocked: Send blocked: could not sync E2EE devices.', 'place_blocked: device_sync_failed'],
    ['e2ee_place_blocked: No startup key available for the recipient.', 'e2ee_place_blocked: recipient_no_device'],
    ['home_blocked: E2EE (unauthorized): device_revoked', 'home_blocked: server_refused'],
    ['home_blocked: E2EE encrypt failed: acc-1', 'home_blocked: mls_failed'],
    // What the phones send from now on, and everything else, goes through as it is.
    ['e2ee_kt_alert: mismatch', 'e2ee_kt_alert: mismatch'],
    ['e2ee_kt_alert: new_device', null],
    ['init_home_engine | crypto_ffi_failed', 'init_home_engine | crypto_ffi_failed'],
  ]
  for (const [message, expected] of said) expect(maskedKeyReport(message)).toBe(expected)

  // Its own hourly budget, away from the tests above.
  const { appError: isolated }: typeof import('./zenhook') = await import('./zenhook.ts?keys-test' as './zenhook')
  const before = heard.length
  for (const [message] of said.slice(0, 3)) isolated({ where: 'android_e2ee', version: '2846', system: 'android-native', message })
  await arrived()
  expect(heard.slice(before).map((h) => h.message)).toEqual(['kt_alert: mismatch'])
})

test('crash reports use a dedicated hourly budget and are never dropped when non-crash errors exhaust the 30/h cap', async () => {
  const { appError: isolated, resetAppErrorBudgetsForTest }: typeof import('./zenhook') = await import('./zenhook.ts?crash-budget' as './zenhook')
  resetAppErrorBudgetsForTest()
  const before = heard.length
  // Exhaust the 30/h non-crash appError budget with distinct noisy messages.
  for (let i = 0; i < 35; i += 1) {
    isolated({ where: 'stream_rx_black', version: '3235', system: 'rust-windows-x86_64', message: `noisy non-crash error #${i}` })
  }
  await arrived()
  expect(heard.length - before).toBe(30)

  // Real crashes on every platform must still go through on their dedicated budget.
  const afterNoise = heard.length
  isolated({ where: 'native_crash', version: '3250', system: 'rust-windows-x86_64', message: 'exception=0xC0000005 view=room in_call=true' })
  isolated({ where: 'dirty_exit', version: '3250', system: 'rust-linux-x86_64', message: 'unclean previous exit view=room in_call=true' })
  isolated({ where: 'android_native_crash', version: '3250', system: 'android-native', message: 'REASON_CRASH_NATIVE sig=11' })
  isolated({ where: 'ios_foom', version: '3250', system: 'ios-native', message: 'foreground termination without clean exit' })
  await arrived()
  expect(heard.length - afterNoise).toBe(4)
})

test('repaired stream_rx_relaunch is tech_anomaly (silent on #errors) while still_frozen stays user_fault', async () => {
  expect(classifyErrorStream('stream_rx_relaunch', 'repaired played=yes asked_again=1 codec=video/H264 decoder=mediafoundation', '3581')).toBe('tech_anomaly')
  expect(classifyErrorStream('stream_rx_relaunch', 'still_frozen played=yes asked_again=2 codec=video/H264 decoder=mediafoundation', '3581')).toBe('user_fault')

  const { appError: isolated, resetAppErrorBudgetsForTest }: typeof import('./zenhook') = await import('./zenhook.ts?relaunch-test' as './zenhook')
  resetAppErrorBudgetsForTest()
  const before = heard.length
  expect(isolated({ where: 'stream_rx_relaunch', version: '3587', system: 'rust-windows-x86_64', message: 'repaired played=yes asked_again=1 codec=video/H264 decoder=mediafoundation' })).toBe(false)
  // A stale `user_fault` stream from the incident ledger must never re-escalate a reclassified `repaired` report.
  expect(
    isolated(
      { where: 'stream_rx_relaunch', version: '3673', system: 'rust-windows-x86_64', message: 'repaired played=yes asked_again=1 codec=video/H264 decoder=mediafoundation key=Ok' },
      { stream: 'user_fault', liveVersion: '3673', status: 'open' },
    ),
  ).toBe(false)
  expect(isolated({ where: 'stream_rx_relaunch', version: '3587', system: 'rust-windows-x86_64', message: 'still_frozen played=yes asked_again=2 codec=video/H264 decoder=mediafoundation' })).toBe(true)
  await arrived()
  expect(heard.length - before).toBe(1)
  expect(heard[before]!.message).toContain('still_frozen')
})

test('appError mutes resolved incidents and outdated builds, tags live/pre-release, and incidentResolved sends green confirmation', async () => {
  const { appError: isolated, resetAppErrorBudgetsForTest }: typeof import('./zenhook') = await import('./zenhook.ts?live-filter' as './zenhook')
  resetAppErrorBudgetsForTest()
  const before = heard.length

  // Already resolved (not a regression) -> muted even on live build.
  expect(isolated(
    { where: 'dirty_exit', version: '3587', system: 'rust-windows-x86_64', message: 'unclean previous exit prev_v=3587 view=room' },
    { status: 'resolved', resolvedVersion: '3588', liveVersion: '3587' },
  )).toBe(false)

  // Outdated build (strictly older than live version) -> muted (including crashes like android_oom/dirty_exit).
  expect(isolated(
    { where: 'ios_e2ee', version: '27', system: 'ios-native', message: 'keychain_place_storage_key_unavailable' },
    { status: 'open', liveVersion: '3493' },
  )).toBe(false)
  expect(isolated(
    { where: 'android_oom', version: '3376', system: 'android-native', message: 'imp=400 | pss=0MB | rss=96MB' },
    { status: 'open', liveVersion: '3558' },
  )).toBe(false)

  // Current live build -> alerts with Live + Status=live.
  expect(isolated(
    { where: 'dirty_exit', version: '3587.0.0', system: 'rust-windows-x86_64', message: 'unclean previous exit prev_v=3587 view=room' },
    { status: 'open', liveVersion: '3587' },
  )).toBe(true)

  // Pre-release build (e.g. TestFlight newer than live store) -> alerts with Status=pre-release.
  expect(isolated(
    { where: 'ios_callkit', version: '3553', system: 'ios-native', message: 'report_incoming failed code=99' },
    { status: 'open', liveVersion: '3493' },
  )).toBe(true)

  // Regression after fix -> always alerts as Rooftop · Regression with Status=regressed.
  expect(isolated(
    { where: 'dirty_exit', version: '3588', system: 'rust-windows-x86_64', message: 'unclean previous exit prev_v=3588 view=room' },
    { status: 'regressed', regressed: true, resolvedVersion: '3588', liveVersion: '3588', fingerprint: '01467f00895f1298' },
  )).toBe(true)

  // Resolution confirmation posts a green success alert carrying the exact fingerprint.
  incidentResolved({
    fingerprint: '01467f00895f1298',
    where: 'dirty_exit',
    platform: 'rust-windows-x86_64',
    resolvedVersion: '3588',
    note: 'Mark clean exit before updater launch token=secret123',
    uniqueDevices: 6,
    occurrences: 9,
  })

  await arrived()
  const sent = heard.slice(before)
  expect(sent.length).toBe(4)

  const fieldMap = (a: (typeof sent)[number]) => Object.fromEntries((a.fields ?? []).map((f) => [f.label, f.value]))
  expect(sent[0]!.title).toBe('Rooftop · App error')
  expect(fieldMap(sent[0]!)).toMatchObject({ Impact: 'Prod live · Windows v3587', Platform: 'Windows', Version: '3587.0.0', Live: '3587', Status: 'live' })
  expect((sent[0] as { collapseKey?: string }).collapseKey).toMatch(/^err:/)

  expect(sent[1]!.title).toBe('Rooftop · App error')
  expect(fieldMap(sent[1]!)).toMatchObject({ Impact: 'Pré-version · iOS v3553', Platform: 'iOS', Version: '3553', Live: '3493', Status: 'pre-release' })

  expect(sent[2]!.title).toBe('Rooftop · Regression')
  expect(fieldMap(sent[2]!)).toMatchObject({ Impact: 'Régression prod · Windows v3588', Platform: 'Windows', Version: '3588', Live: '3588', ResolvedIn: '3588', Status: 'regressed (fixed in 3588)' })
  expect((sent[2] as { collapseKey?: string }).collapseKey).toBe('err:01467f00895f1298')

  expect(sent[3]!.title).toBe('Rooftop · App error resolved')
  expect(sent[3]!.level).toBe('success')
  expect((sent[3] as { collapseKey?: string }).collapseKey).toBe('err:01467f00895f1298')
  expect(sent[3]!.message).toContain('Fixed in v3588: dirty_exit (rust-windows-x86_64)')
  expect(sent[3]!.message).not.toContain('secret123')
  expect(fieldMap(sent[3]!)).toMatchObject({ Impact: 'Corrigé en v3588 · Windows', Fingerprint: '01467f00895f1298', 'Resolved in': '3588', Status: 'resolved' })
})

test('appErrorDedupKey collapses varying stream resolutions and Android PSS/RSS memory sizes into one incident family', () => {
  expect(
    appErrorDedupKey('stream_rx_black', '0dec/10s streams=1 codec=video/H264 res=1920x1080 data=4k+ decoder=mediafoundation more: lost=0'),
  ).toBe(
    appErrorDedupKey('stream_rx_black', '0dec/10s streams=1 codec=video/H264 res=1276x720 data=4k+ decoder=mediafoundation more: lost=1_99'),
  )
  expect(
    appErrorDedupKey('android_oom', 'imp=400 | pss=0MB | rss=96MB'),
  ).toBe(
    appErrorDedupKey('android_oom', 'imp=400 | pss=72MB | rss=103MB'),
  )
})

test('scrubSensitiveText preserves WebRTC E2EE key state enums while still redacting real secrets', async () => {
  const { incidentFingerprint, scrubSensitiveText } = await import('./zenhook')
  const okLine = '0dec/10s streams=1 codec=video/H264 res=1280x720 data=4k+ frames=0 dropped=0 decoder=mediafoundation key=Ok more: lost=0'
  const missingLine = '0dec/10s streams=1 codec=video/H264 res=1280x720 data=4k+ frames=0 dropped=0 decoder=mediafoundation key=MissingKey more: lost=0'
  expect(scrubSensitiveText(okLine)).toContain('key=Ok')
  expect(scrubSensitiveText(missingLine)).toContain('key=MissingKey')
  expect(incidentFingerprint('stream_rx_black', okLine, 'rust-windows-x86_64')).not.toBe(
    incidentFingerprint('stream_rx_black', missingLine, 'rust-windows-x86_64'),
  )
  // Real secrets under `key=`, `apikey=`, `secret=`, or JSON `"key":` MUST remain redacted.
  expect(scrubSensitiveText('err key=sk_live_abc123456')).toBe('err key=<redacted>')
  expect(scrubSensitiveText('err key=OkSecretValue')).toBe('err key=<redacted>')
  expect(scrubSensitiveText('err apikey=Ok token=Ok secret=Ok')).toBe('err apikey=<redacted> token=<redacted> secret=<redacted>')
  expect(scrubSensitiveText('{"key":"Ok"}')).toBe('{"key":"<redacted>"}')
})
