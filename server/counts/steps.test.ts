import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSteps, TELEMETRY_EVENTS } from './steps'

test('openSteps accepts and records ux_translate telemetry details and strips unknown details', () => {
  expect(TELEMETRY_EVENTS).toContain('ux_translate')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-translate-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('ux_translate', 'server', 'cache')).toBe(true)
    expect(steps.telemetry('ux_translate', 'server', 'cache')).toBe(true)
    expect(steps.telemetry('ux_translate', 'server', 'api')).toBe(true)
    expect(steps.telemetry('ux_translate', 'server', 'quota')).toBe(true)
    expect(steps.telemetry('ux_translate', 'server', 'error')).toBe(true)
    // Arbitrary / PII detail must be stripped to '' rather than stored verbatim.
    expect(steps.telemetry('ux_translate', 'server', 'secret-user-text')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_translate).toBe(6)
    const buckets = (rep.telemetry?.recent ?? []).filter((b) => b.event === 'ux_translate')
    const byDetail = Object.fromEntries(buckets.map((b) => [b.detail, b.count]))
    expect(byDetail).toEqual({
      cache: 2,
      api: 1,
      quota: 1,
      error: 1,
      '': 1,
    })
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret-user-text')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps records audio friction events, strips PII details, and aggregates audioReport(7)', () => {
  expect(TELEMETRY_EVENTS).toContain('output_open_failed')
  expect(TELEMETRY_EVENTS).toContain('output_stream_error')
  expect(TELEMETRY_EVENTS).toContain('audio_underrun_burst')
  expect(TELEMETRY_EVENTS).toContain('audio_tx_stalled')

  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-audio-'))
  const steps = openSteps(dir)
  try {
    const now = Date.now()
    const old = now - 10 * 86_400_000

    expect(steps.telemetry('output_open_failed', 'native-linux', 'pipewire_open', now)).toBe(true)
    expect(steps.telemetry('output_open_failed', 'native-linux', 'busy', now)).toBe(true)
    expect(steps.telemetry('output_open_failed', 'native-win32', 'John AirPods Pro', now)).toBe(true)
    expect(steps.telemetry('audio_tx_stalled', 'native-win32', 'stalled', now)).toBe(true)
    expect(steps.telemetry('audio_underrun_burst', 'native-darwin', 'cpal_stream', now)).toBe(true)
    expect(steps.telemetry('mic_open_failed', 'web', 'denied', now)).toBe(true)
    // Non-audio event must be excluded from audioReport
    expect(steps.telemetry('ux_translate', 'server', 'cache', now)).toBe(true)
    // Stale audio event older than 7 days must be excluded from audioReport(7)
    expect(steps.telemetry('output_stream_error', 'native-linux', 'pipewire_stream', old)).toBe(true)

    const rep = steps.report()
    expect(JSON.stringify(rep.telemetry)).not.toContain('John AirPods Pro')

    const audio = steps.audioReport(7, now)
    expect(audio.totals).toEqual({
      output_open_failed: 3,
      audio_tx_stalled: 1,
      audio_underrun_burst: 1,
      mic_open_failed: 1,
    })
    expect(audio.bySystem).toEqual({
      'native-linux': { output_open_failed: 2 },
      'native-win32': { output_open_failed: 1, audio_tx_stalled: 1 },
      'native-darwin': { audio_underrun_burst: 1 },
      web: { mic_open_failed: 1 },
    })
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts ux_feed_loaded and ux_feed_action with safe details and strips unknown details', () => {
  expect(TELEMETRY_EVENTS).toContain('ux_feed_loaded')
  expect(TELEMETRY_EVENTS).toContain('ux_feed_action')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-feed-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('ux_feed_loaded', 'web', 'normal')).toBe(true)
    expect(steps.telemetry('ux_feed_loaded', 'web', 'returning')).toBe(true)
    expect(steps.telemetry('ux_feed_loaded', 'web', 'j0')).toBe(true)
    expect(steps.telemetry('ux_feed_loaded', 'web', 'secret-room-name')).toBe(true)

    expect(steps.telemetry('ux_feed_action', 'native-darwin', 'open_room')).toBe(true)
    expect(steps.telemetry('ux_feed_action', 'native-darwin', 'react')).toBe(true)
    expect(steps.telemetry('ux_feed_action', 'native-darwin', 'lobby_cta')).toBe(true)
    expect(steps.telemetry('ux_feed_action', 'native-darwin', 'pii-detail')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_feed_loaded).toBe(4)
    expect(rep.telemetry?.totals.ux_feed_action).toBe(4)

    const loadedDetails = Object.fromEntries(
      (rep.telemetry?.recent ?? []).filter((b) => b.event === 'ux_feed_loaded').map((b) => [b.detail, b.count]),
    )
    expect(loadedDetails).toEqual({
      normal: 1,
      returning: 1,
      j0: 1,
      '': 1,
    })

    const actionDetails = Object.fromEntries(
      (rep.telemetry?.recent ?? []).filter((b) => b.event === 'ux_feed_action').map((b) => [b.detail, b.count]),
    )
    expect(actionDetails).toEqual({
      open_room: 1,
      react: 1,
      lobby_cta: 1,
      '': 1,
    })

    expect(JSON.stringify(rep.telemetry)).not.toContain('secret-room-name')
    expect(JSON.stringify(rep.telemetry)).not.toContain('pii-detail')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts ux_lobby_guide_action with safe details and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('ux_lobby_guide_action')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-lobby-guide-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('ux_lobby_guide_action', 'web', 'open_lobby')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'web', 'toggle_guide')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'native-linux', 'profile')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'native-darwin', 'create_room')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'ios', 'feedback')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'android', 'join_voice')).toBe(true)
    // Arbitrary / PII detail must be stripped to '' rather than stored verbatim.
    expect(steps.telemetry('ux_lobby_guide_action', 'web', 'alice@example.com')).toBe(true)
    expect(steps.telemetry('ux_lobby_guide_action', 'native-win32', 'secret-lobby-handle')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_lobby_guide_action).toBe(8)

    const byDetail: Record<string, number> = {}
    for (const b of (rep.telemetry?.recent ?? []).filter((b) => b.event === 'ux_lobby_guide_action')) {
      byDetail[b.detail] = (byDetail[b.detail] ?? 0) + b.count
    }
    expect(byDetail).toEqual({
      open_lobby: 1,
      toggle_guide: 1,
      profile: 1,
      create_room: 1,
      feedback: 1,
      join_voice: 1,
      '': 2,
    })

    expect(JSON.stringify(rep.telemetry)).not.toContain('alice@example.com')
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret-lobby-handle')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts SOTA reliability events with safe details and strips arbitrary/PII details', () => {
  for (const ev of [
    'stream_tx_freeze',
    'stream_rx_black',
    'stream_track_ended',
    'livekit_flapping',
    'mic_flapping',
    'output_flapping',
    'updater_install_failed',
  ] as const) {
    expect(TELEMETRY_EVENTS).toContain(ev)
  }
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-reliability-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('stream_tx_freeze', 'native-win32', 'tx_freeze')).toBe(true)
    expect(steps.telemetry('stream_tx_freeze', 'native-win32', 'win32')).toBe(true)
    expect(steps.telemetry('stream_tx_freeze', 'native-win32', 'C:\\Users\\alice\\Desktop\\secret.mp4')).toBe(true)

    expect(steps.telemetry('stream_rx_black', 'web', 'rx_black')).toBe(true)
    expect(steps.telemetry('stream_rx_black', 'ios', 'ios')).toBe(true)
    expect(steps.telemetry('stream_rx_black', 'android', 'android')).toBe(true)
    expect(steps.telemetry('stream_rx_black', 'web', 'room-private-slug')).toBe(true)

    for (const surface of ['window', 'monitor', 'browser', 'unknown', 'Tab: my bank']) expect(steps.telemetry('stream_track_ended', 'web', surface)).toBe(true)

    expect(steps.telemetry('livekit_flapping', 'native-darwin', 'flapping')).toBe(true)
    expect(steps.telemetry('livekit_flapping', 'native-darwin', 'darwin')).toBe(true)
    expect(steps.telemetry('livekit_flapping', 'native-darwin', 'token=secret_jwt')).toBe(true)

    expect(steps.telemetry('mic_flapping', 'native-linux', 'stalled')).toBe(true)
    expect(steps.telemetry('mic_flapping', 'native-linux', 'linux')).toBe(true)
    expect(steps.telemetry('mic_flapping', 'native-linux', 'Alice Blue Yeti Pro')).toBe(true)

    expect(steps.telemetry('output_flapping', 'native-win32', 'xrun_burst')).toBe(true)
    expect(steps.telemetry('output_flapping', 'web', 'web')).toBe(true)
    expect(steps.telemetry('output_flapping', 'native-win32', 'Bob AirPods Max')).toBe(true)

    expect(steps.telemetry('updater_install_failed', 'native-win32', 'post_quit')).toBe(true)
    expect(steps.telemetry('updater_install_failed', 'native-win32', 'C:\\Users\\bob\\AppData\\Local\\rooftop.exe')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals).toEqual({
      stream_tx_freeze: 3,
      stream_rx_black: 4,
      stream_track_ended: 5,
      livekit_flapping: 3,
      mic_flapping: 3,
      output_flapping: 3,
      updater_install_failed: 2,
    })

    const detailsOf = (event: string): Record<string, number> => {
      const out: Record<string, number> = {}
      for (const b of (rep.telemetry?.recent ?? []).filter((r) => r.event === event)) {
        out[b.detail] = (out[b.detail] ?? 0) + b.count
      }
      return out
    }
    expect(detailsOf('stream_tx_freeze')).toEqual({ tx_freeze: 1, win32: 1, '': 1 })
    expect(detailsOf('stream_rx_black')).toEqual({ rx_black: 1, ios: 1, android: 1, '': 1 })
    expect(detailsOf('stream_track_ended')).toEqual({ window: 1, monitor: 1, browser: 1, unknown: 1, '': 1 })
    expect(detailsOf('livekit_flapping')).toEqual({ flapping: 1, darwin: 1, '': 1 })
    expect(detailsOf('mic_flapping')).toEqual({ stalled: 1, linux: 1, '': 1 })
    expect(detailsOf('output_flapping')).toEqual({ xrun_burst: 1, web: 1, '': 1 })
    expect(detailsOf('updater_install_failed')).toEqual({ post_quit: 1, '': 1 })

    const raw = JSON.stringify(rep.telemetry)
    for (const pii of ['secret.mp4', 'room-private-slug', 'secret_jwt', 'Alice Blue Yeti Pro', 'Bob AirPods Max', 'AppData']) {
      expect(raw).not.toContain(pii)
    }
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts ux_onboarding_choice actions and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('ux_onboarding_choice')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-onboarding-'))
  const steps = openSteps(dir)
  try {
    for (const action of ['shown', 'quick_voice', 'quick_voice_ready', 'pick_join', 'pick_create', 'pick_selfhost', 'joined', 'directory_join', 'created', 'explore', 'selfhost', 'skipped', 'error']) {
      expect(steps.telemetry('ux_onboarding_choice', 'web', action)).toBe(true)
    }
    expect(steps.telemetry('ux_onboarding_choice', 'native-win32', 'my-secret-server-name')).toBe(true)
    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_onboarding_choice).toBe(14)
    expect(JSON.stringify(rep.telemetry)).not.toContain('my-secret-server-name')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts feat_loot actions and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('feat_loot')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-loot-'))
  const steps = openSteps(dir)
  try {
    for (const action of ['loot_open', 'loot_crate_open', 'badge_equip', 'badge_hide']) {
      expect(steps.telemetry('feat_loot', 'web', action)).toBe(true)
    }
    expect(steps.telemetry('feat_loot', 'server', 'crate-secret-id')).toBe(true)
    const rep = steps.report()
    expect(rep.telemetry?.totals.feat_loot).toBe(5)
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret')
    const details = new Set((rep.telemetry?.recent ?? []).filter((b) => b.event === 'feat_loot').map((b) => b.detail))
    expect(details).toEqual(new Set(['loot_open', 'loot_crate_open', 'badge_equip', 'badge_hide', '']))
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps counts the private messages bubbles: opened, written in, grown into Messages, nothing else', () => {
  expect(TELEMETRY_EVENTS).toContain('feat_dm_bubble')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-bubble-'))
  const steps = openSteps(dir)
  try {
    for (const detail of ['bubble_open', 'bubble_send', 'bubble_grow', 'Ludus']) expect(steps.telemetry('feat_dm_bubble', 'web', detail)).toBe(true)
    const details = Object.fromEntries((steps.report().telemetry?.recent ?? []).filter((b) => b.event === 'feat_dm_bubble').map((b) => [b.detail, b.count]))
    expect(details).toEqual({ bubble_open: 1, bubble_send: 1, bubble_grow: 1, '': 1 })
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts safety_guard categories and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('safety_guard')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-safety-'))
  const steps = openSteps(dir)
  try {
    for (const detail of ['self_harm', 'hate_slur', 'scam', 'flood', 'duplicate', 'mention_bomb', 'llm_delete', 'llm_pause', 'llm_shadowban', 'raid_shield', 'raid_blocked']) {
      expect(steps.telemetry('safety_guard', 'server', detail)).toBe(true)
    }
    expect(steps.telemetry('safety_guard', 'server', 'raw_user_name_or_text')).toBe(true)
    const rep = steps.report()
    expect(rep.telemetry?.totals.safety_guard).toBe(12)
    expect(JSON.stringify(rep.telemetry)).not.toContain('raw_user_name_or_text')
    const details = new Set((rep.telemetry?.recent ?? []).filter((b) => b.event === 'safety_guard').map((b) => b.detail))
    expect(details).toEqual(new Set(['self_harm', 'hate_slur', 'scam', 'flood', 'duplicate', 'mention_bomb', 'llm_delete', 'llm_pause', 'llm_shadowban', 'raid_shield', 'raid_blocked', '']))
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps keeps the language code on ux_lang_changed and strips anything else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-lang-'))
  const steps = openSteps(dir)
  try {
    for (const code of ['fr', 'en', 'es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar', 'xx-secret']) {
      expect(steps.telemetry('ux_lang_changed', 'web', code)).toBe(true)
    }
    const byDetail: Record<string, number> = {}
    for (const b of steps.report().telemetry?.recent ?? []) {
      if (b.event === 'ux_lang_changed') byDetail[b.detail] = (byDetail[b.detail] ?? 0) + b.count
    }
    expect(byDetail).toEqual({ fr: 1, en: 1, es: 1, 'es-419': 1, pt: 1, 'pt-pt': 1, de: 1, ja: 1, 'zh-cn': 1, 'zh-tw': 1, ar: 1, '': 1 })
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps records app_session_start and app_crash counters while stripping PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('app_session_start')
  expect(TELEMETRY_EVENTS).toContain('app_crash')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-crash-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('app_session_start', 'native-win32', 'clean')).toBe(true)
    expect(steps.telemetry('app_session_start', 'native-win32', 'after_crash')).toBe(true)
    expect(steps.telemetry('app_crash', 'native-win32', 'native_crash')).toBe(true)
    expect(steps.telemetry('app_crash', 'android', 'android_anr')).toBe(true)
    expect(steps.telemetry('app_crash', 'ios', 'ios_foom')).toBe(true)
    expect(steps.telemetry('app_crash', 'native-linux', 'secret-stack-path')).toBe(true)
    const rep = steps.report()
    expect(rep.telemetry?.totals.app_session_start).toBe(2)
    expect(rep.telemetry?.totals.app_crash).toBe(4)
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret-stack-path')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps records zero_friend_voice feed CTA and feat_friend_voice_notify counters while stripping PII', () => {
  expect(TELEMETRY_EVENTS).toContain('feat_friend_voice_notify')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-fv-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('ux_feed_action', 'web', 'zero_friend_voice')).toBe(true)
    expect(steps.telemetry('ux_feed_action', 'native-win32', 'zero_friend_voice')).toBe(true)
    expect(steps.telemetry('ux_feed_action', 'web', 'zero_friend_server')).toBe(true)
    expect(steps.telemetry('feat_friend_voice_notify', 'native-win32', 'shown')).toBe(true)
    expect(steps.telemetry('feat_friend_voice_notify', 'native-win32', 'joined')).toBe(true)
    expect(steps.telemetry('feat_friend_voice_notify', 'web', 'friend-secret-name')).toBe(true)
    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_feed_action).toBe(3)
    expect(rep.telemetry?.totals.feat_friend_voice_notify).toBe(3)
    const byDetail: Record<string, number> = {}
    for (const b of rep.telemetry?.recent ?? []) {
      if (b.event === 'feat_friend_voice_notify') byDetail[b.detail] = (byDetail[b.detail] ?? 0) + b.count
    }
    expect(byDetail).toEqual({ shown: 1, joined: 1, '': 1 })
    expect(JSON.stringify(rep.telemetry)).not.toContain('friend-secret-name')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps records ux_invite_funnel 4-step details and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('ux_invite_funnel')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-invite-funnel-'))
  const steps = openSteps(dir)
  try {
    for (const detail of ['copied_server', 'copied_room', 'copied_friend', 'opened', 'signup', 'joined_server', 'joined_voice']) {
      expect(steps.telemetry('ux_invite_funnel', 'web', detail)).toBe(true)
    }
    expect(steps.telemetry('ux_invite_funnel', 'native-win32', 'secret-slug#private-key')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.ux_invite_funnel).toBe(8)
    const byDetail = Object.fromEntries(
      (rep.telemetry?.recent ?? []).filter((b) => b.event === 'ux_invite_funnel').map((b) => [b.detail, b.count]),
    )
    expect(byDetail).toEqual({
      copied_server: 1,
      copied_room: 1,
      copied_friend: 1,
      opened: 1,
      signup: 1,
      joined_server: 1,
      joined_voice: 1,
      '': 1,
    })
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret-slug')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts feat_watch_start providers and strips arbitrary/PII details', () => {
  expect(TELEMETRY_EVENTS).toContain('feat_watch_start')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-watch-'))
  const steps = openSteps(dir)
  try {
    expect(steps.telemetry('feat_watch_start', 'server', 'youtube')).toBe(true)
    expect(steps.telemetry('feat_watch_start', 'server', 'youtube')).toBe(true)
    expect(steps.telemetry('feat_watch_start', 'server', 'twitch')).toBe(true)
    expect(steps.telemetry('feat_watch_start', 'server', 'https://youtu.be/secretVideoId')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.feat_watch_start).toBe(4)
    const byDetail = Object.fromEntries(
      (rep.telemetry?.recent ?? []).filter((b) => b.event === 'feat_watch_start').map((b) => [b.detail, b.count]),
    )
    expect(byDetail).toEqual({
      youtube: 2,
      twitch: 1,
      '': 1,
    })
    expect(JSON.stringify(rep.telemetry)).not.toContain('secretVideoId')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts feat_theme palettes and per-accent feat_ambiance details while stripping arbitrary values', () => {
  expect(TELEMETRY_EVENTS).toContain('feat_theme')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-theme-'))
  const steps = openSteps(dir)
  try {
    for (const p of ['obsidian', 'onyx', 'sumi', 'ruri', 'hinoki', 'paper', 'system']) {
      expect(steps.telemetry('feat_theme', 'web', p)).toBe(true)
    }
    expect(steps.telemetry('feat_theme', 'ios', 'secret-custom-theme')).toBe(true)
    for (const acc of ['accent_auto', 'accent_violet', 'accent_amethyst', 'accent_cobalt', 'accent_sky', 'accent_amber', 'accent_rose', 'accent_slate', 'accent']) {
      expect(steps.telemetry('feat_ambiance', 'native-linux', acc)).toBe(true)
    }
    expect(steps.telemetry('feat_ambiance', 'web', 'accent_secret')).toBe(true)

    const rep = steps.report()
    expect(rep.telemetry?.totals.feat_theme).toBe(8)
    expect(rep.telemetry?.totals.feat_ambiance).toBe(10)
    const themeDetails = new Set((rep.telemetry?.recent ?? []).filter((b) => b.event === 'feat_theme').map((b) => b.detail))
    expect(themeDetails).toEqual(new Set(['obsidian', 'onyx', 'sumi', 'ruri', 'hinoki', 'paper', 'system', '']))
    const ambDetails = new Set((rep.telemetry?.recent ?? []).filter((b) => b.event === 'feat_ambiance').map((b) => b.detail))
    expect(ambDetails).toEqual(new Set(['accent_auto', 'accent_violet', 'accent_amethyst', 'accent_cobalt', 'accent_sky', 'accent_amber', 'accent_rose', 'accent_slate', 'accent', '']))
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openSteps accepts 4K and 120 fps perf_stream_enc_init telemetry tokens and strips invalid details', () => {
  expect(TELEMETRY_EVENTS).toContain('perf_stream_enc_init')
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-4k120-'))
  const steps = openSteps(dir)
  try {
    for (const token of [
      'h264_hw_3l_2160p120',
      'av1_hw_3l_2160p120',
      'h264_hw_3l_1440p120',
      'h264_hw_3l_1080p120',
      'h264_sw_1l_2160p30',
      'h264_hw_3l_2160p999_secret',
    ]) {
      expect(steps.telemetry('perf_stream_enc_init', 'native-linux', token)).toBe(true)
    }
    const rep = steps.report()
    expect(rep.telemetry?.totals.perf_stream_enc_init).toBe(6)
    const byDetail = Object.fromEntries(
      (rep.telemetry?.recent ?? []).filter((b) => b.event === 'perf_stream_enc_init').map((b) => [b.detail, b.count]),
    )
    expect(byDetail).toEqual({
      h264_hw_3l_2160p120: 1,
      av1_hw_3l_2160p120: 1,
      h264_hw_3l_1440p120: 1,
      h264_hw_3l_1080p120: 1,
      h264_sw_1l_2160p30: 1,
      '': 1,
    })
    expect(JSON.stringify(rep.telemetry)).not.toContain('secret')
  } finally {
    steps.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
