import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readRustModule } from './rust-source'

const ROOT = resolve(import.meta.dir, '..')

interface ParityEntry {
  id: string
  group: string
  web: boolean
  native: boolean
  ios: boolean
  android: boolean
  reason?: string
  owner?: string
  expires?: string
  /** For each phone that has it, where it is in the code: "file#words found there", as on the map of the screens. */
  proof?: Partial<Record<Phone, { seen: string; sent?: string }>>
}

type Phone = keyof typeof PHONES
/** Where the files of a proof start from. `seen`: where one sees or touches it, so a file of the screens. */
const PHONES = {
  ios: { root: 'clients/ios/App/RooftopApp/Sources/RooftopApp', screens: /^Views\// },
  android: { root: 'clients/android/app/src/main/java/gg/rooftop/Rooftop', screens: /^ui\/(screens\/|components\/|watch\/|RooftopApp\.kt)/ },
}
/** Only shown: every other feature also proves where it leaves for the server or the call (`sent`). */
const SHOWN = new Set([
  'dock.voice_timer', 'room.camera_fullscreen', 'room.lobby_guide', 'statusbar.whats_new', 'statusbar.version', 'chrome.voice_return_banner',
  'dm.bubbles', 'media.animated_gif_webp', 'space.server_card',
])

interface ParityManifest {
  features: ParityEntry[]
}

function loadManifest(): ParityManifest {
  return JSON.parse(readFileSync(join(ROOT, 'shared/parity.json'), 'utf8')) as ParityManifest
}

function todayIso(): string {
  const d = new Date()
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

test('shared/parity.json schema is valid and has zero undocumented or expired asymmetries', () => {
  const manifest = loadManifest()
  expect(manifest.features.length).toBeGreaterThan(15)
  const seen = new Set<string>()
  const today = todayIso()
  for (const f of manifest.features) {
    expect(f.id).toMatch(/^[a-z0-9_]+\.[a-z0-9_]+$/)
    expect(seen.has(f.id)).toBe(false)
    seen.add(f.id)

    const asymmetric = f.web !== f.native || f.web !== f.ios || f.web !== f.android || f.native !== f.ios
    if (asymmetric) {
      expect(f.reason?.trim().length ?? 0).toBeGreaterThan(10)
      expect(f.owner?.trim().length ?? 0).toBeGreaterThan(1)
      expect(f.expires ?? '').toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(f.expires! >= today).toBe(true)
    }
  }
})

test('every web:true feature in shared/parity.json has a real data-feature DOM binding in clients/web/', () => {
  const manifest = loadManifest()
  const expectedWeb = new Set(manifest.features.filter((f) => f.web).map((f) => f.id))
  const foundWeb = new Set<string>()

  const srcDir = join(ROOT, 'clients/web')
  for (const entry of readdirSync(srcDir, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('.html') && !entry.endsWith('.ts')) continue
    if (entry.endsWith('.test.ts')) continue
    const text = readFileSync(join(srcDir, entry), 'utf8')
    for (const m of text.matchAll(/data-feature=["']([a-z0-9_]+\.[a-z0-9_]+)["']/g)) {
      foundWeb.add(m[1]!)
    }
    for (const m of text.matchAll(/dataset\.feature\s*=\s*['"]([a-z0-9_]+\.[a-z0-9_]+)['"]/g)) {
      foundWeb.add(m[1]!)
    }
  }

  const missingInWeb = [...expectedWeb].filter((id) => !foundWeb.has(id)).sort()
  const undeclaredInManifest = [...foundWeb].filter((id) => !expectedWeb.has(id)).sort()
  expect({ missingInWeb, undeclaredInManifest }).toEqual({
    missingInWeb: [],
    undeclaredInManifest: [],
  })
})

/** Why this place proves nothing, or null. */
function unproven(phone: Phone, at: string, where: RegExp): string | null {
  const [file = '', words = ''] = at.split(/#(.*)/s)
  if (!where.test(file) || /(^|\/)(models?|i18n|Theme)\//i.test(file)) return `${file} is not a place that counts`
  if (!words.trim() || /\b(struct|class|func?|import) /.test(words)) return `"${words}" is not a use`
  const path = join(ROOT, PHONES[phone].root, file)
  if (!existsSync(path)) return `${file} is gone`
  const code = readFileSync(path, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).map((line) => line.replace(/\s\/\/ .*/, '')).join('\n')
  return code.includes(words) ? null : `"${words}" is no longer in ${file}`
}

test('every ios:true and android:true feature in shared/parity.json is proven in the code of that phone, and no false one is', () => {
  const wrong = loadManifest().features.flatMap((f) => (Object.keys(PHONES) as Phone[]).flatMap((phone) => {
    const proof = f.proof?.[phone]
    const say = (why: string | null): string[] => why ? [`${f.id} (${phone}): ${why}`] : []
    if (!f[phone]) return say(proof ? 'false, yet it has a proof' : null)
    if (!proof?.seen) return say('true without a proof of where it is seen')
    if (!proof.sent && !SHOWN.has(f.id)) return say('true without a proof of where it is sent')
    return [...say(unproven(phone, proof.seen, PHONES[phone].screens)), ...(proof.sent ? say(unproven(phone, proof.sent, /./)) : [])]
  }))
  expect(wrong).toEqual([])
})

test('ambiances: chosen in Appearance on every app, and nowhere in a panel of their own', () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
  const files = (dir: string, ext: string): string => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith(ext)).map((name) => read(join(dir, name))).join('\n')
  const { web, native, ios, android } = loadManifest().features.find((f) => f.id === 'appearance.ambiances')!
  expect({ web, native, ios, android }).toEqual({ web: true, native: true, ios: true, android: true })
  expect(files('clients/android/app/src/main', 'LookScreen.kt')).toContain('Ambiances(')
  expect(files('clients/ios/App/RooftopApp/Sources/RooftopApp/Views', 'AppearanceSettingsView.swift')).toContain('AmbiancePicker()')
  expect(read('clients/web/app/settings/look.ts')).toContain('buildAmbiancesPanel()')
  expect(read('clients/web/index.html')).not.toContain('ambiancedrawer')
  expect(read('clients/desktop/src/ui/settings/appearance/theme.rs')).toContain('render_ambiance_controls(')
  expect(files('clients/desktop/src/ui', '.rs')).not.toContain('ambiance_open')
})

test('every native:true feature in shared/parity.json matches clients/desktop/src/parity.rs registry', () => {
  const manifest = loadManifest()
  const expectedNative = new Set(manifest.features.filter((f) => f.native).map((f) => f.id))
  const rs = readFileSync(join(ROOT, 'clients/desktop/src/parity.rs'), 'utf8')
  const blockMatch = rs.match(/pub const NATIVE_PARITY_FEATURES:\s*&\[&str\]\s*=\s*&\[(.*?)\];/s)
  expect(blockMatch).not.toBeNull()
  const foundNative = new Set<string>()
  for (const m of blockMatch![1]!.matchAll(/"([a-z0-9_]+\.[a-z0-9_]+)"/g)) {
    foundNative.add(m[1]!)
  }
  const missingInNative = [...expectedNative].filter((id) => !foundNative.has(id)).sort()
  const extraInNative = [...foundNative].filter((id) => !expectedNative.has(id)).sort()
  expect({ missingInNative, extraInNative }).toEqual({
    missingInNative: [],
    extraInNative: [],
  })
})

test('TS shared/protocol.ts and Rust clients/desktop/crates/rooftop-core/src/protocol.rs have zero undocumented wire tag drift', () => {
  const ts = readFileSync(join(ROOT, 'shared/protocol.ts'), 'utf8')
  const rs = readRustModule(join(ROOT, 'clients/desktop/crates/rooftop-core/src/protocol.rs'))

  const cmBlock = ts.slice(ts.indexOf('export type ClientMessage'), ts.indexOf('export type ServerMessage'))
  const smBlock = ts.slice(ts.indexOf('export type ServerMessage'))
  const tsClient = new Set([...cmBlock.matchAll(/t:\s*'([a-z0-9_-]+)'/g)].map((m) => m[1]!))
  const tsServer = new Set([...smBlock.matchAll(/t:\s*'([a-z0-9_-]+)'/g)].map((m) => m[1]!))

  const parseRustEnum = (name: string): Set<string> => {
    const m = rs.match(new RegExp(`pub enum ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))
    expect(m).not.toBeNull()
    const tags = new Set<string>()
    let pendingRename: string | null = null
    for (const raw of m![1]!.split('\n')) {
      const s = raw.trim()
      const rm = s.match(/#\[serde\(rename\s*=\s*"([^"]+)"\)\]/)
      if (rm) {
        pendingRename = rm[1]!
        continue
      }
      if (s.startsWith('#[serde(other)]')) {
        pendingRename = null
        continue
      }
      const vm = s.match(/^([A-Z][A-Za-z0-9_]*)\s*[\{,(]/)
      if (vm) {
        const tag = pendingRename ?? vm[1]!.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase()
        pendingRename = null
        tags.add(tag)
      }
    }
    return tags
  }

  const rsClient = parseRustEnum('ClientMessage')
  const rsServer = parseRustEnum('ServerMessage')

  // Explicit reasoned allowlist for intentional transport differences (WebAuthn/QR/email flows handled over HTTPS on Native, rate_* typed in shared/protocol.ts RateClientMessage/RateServerMessage union)
  // `inspect` / `inspected`: someone's file is on /admin since 23 Dec. 2026; the server still answers the apps already out.
  const ALLOWED_TS_ONLY_CLIENT = new Set([
    'approve', 'claim', 'delete', 'device', 'email', 'inspect', 'passkey', 'qr', 'readall',
  ])
  const ALLOWED_RS_ONLY_CLIENT = new Set([
    'rate', 'rate_check', 'rate_skip', 'upTo',
  ])
  const ALLOWED_TS_ONLY_SERVER = new Set([
    'account', 'approved', 'code', 'email', 'inspected', 'qr',
  ])
  const ALLOWED_RS_ONLY_SERVER = new Set([
    'other', 'rate_ask', 'rate_none',
  ])

  const unexpectedTsClient = [...tsClient].filter((t) => !rsClient.has(t) && !ALLOWED_TS_ONLY_CLIENT.has(t)).sort()
  const unexpectedRsClient = [...rsClient].filter((t) => !tsClient.has(t) && !ALLOWED_RS_ONLY_CLIENT.has(t)).sort()
  const unexpectedTsServer = [...tsServer].filter((t) => !rsServer.has(t) && !ALLOWED_TS_ONLY_SERVER.has(t)).sort()
  const unexpectedRsServer = [...rsServer].filter((t) => !tsServer.has(t) && !ALLOWED_RS_ONLY_SERVER.has(t)).sort()

  expect({
    unexpectedTsClient,
    unexpectedRsClient,
    unexpectedTsServer,
    unexpectedRsServer,
  }).toEqual({
    unexpectedTsClient: [],
    unexpectedRsClient: [],
    unexpectedTsServer: [],
    unexpectedRsServer: [],
  })
})

test('all root web modals sit outside <aside class="col"> so Home (.home-open) can never hide them', () => {
  const html = readFileSync(join(ROOT, 'clients/web/index.html'), 'utf8')
  const colStart = html.indexOf('<aside class="col">')
  const colEnd = html.indexOf('</aside>', colStart)
  expect(colStart).toBeGreaterThan(-1)
  expect(colEnd).toBeGreaterThan(colStart)

  for (const modalId of ['notes', 'fbmodal', 'roommodal', 'recmodal', 'sotamodal', 'viewer']) {
    const pos = html.indexOf(`id="${modalId}"`)
    expect(pos).toBeGreaterThan(colEnd)
  }
})

test('patched WebRTC AdmProxy::Init keeps real sub-ADM re-initialization (regression guard for v1265)', () => {
  const cpp = readFileSync(join(ROOT, 'clients/desktop/patches/webrtc-sys/src/adm_proxy.cpp'), 'utf8')
  const initIdx = cpp.indexOf('int32_t AdmProxy::Init()')
  expect(initIdx).toBeGreaterThan(-1)
  const initBody = cpp.slice(initIdx, initIdx + 1200)
  expect(initBody).toContain('synthetic_adm_->Init()')
  expect(initBody).toContain('RegisterAudioCallback')
  expect(initBody).toContain('ReplayPlatformAdmState()')
})

test('deleted legacy Spaces UI files do not reappear', () => {
  for (const dead of ['clients/web/spaces-page.ts', 'clients/web/spaces-page.css', 'clients/web/spaces.css', 'clients/desktop/src/ui/spaces.rs']) {
    expect(existsSync(join(ROOT, dead))).toBe(false)
  }
})

test('patched Windows MediaFoundation H.264 decoder retries immediately after async stream change and recovers SW stalls', () => {
  const cpp = readFileSync(join(ROOT, 'clients/desktop/patches/webrtc-sys/src/mf/mf_h264_decoder_impl.cpp'), 'utf8')
  expect(cpp).toContain('skip_async_wait_once = true')
  expect(cpp).toContain('kMaxConsecutiveSwResets')
  expect(cpp).toContain('consecutive_sw_resets_ = 0')
  // Stall guard must apply to both HW and SW MediaFoundation (never gated behind `!using_sw_fallback_`).
  expect(cpp).not.toMatch(/if\s*\(\s*!using_sw_fallback_\s*&&\s*\(failed_emits_/)
})

test('custom channel icons keep text/voice type icons visible and stay emoji-sized across all 4 clients', () => {
  const desktopRows = readFileSync(join(ROOT, 'clients/desktop/src/ui/sidebar/rows.rs'), 'utf8')
  const desktopTextHead = readFileSync(join(ROOT, 'clients/desktop/src/ui/room/chat_column/mod.rs'), 'utf8')
  const desktopVoiceHead = readFileSync(join(ROOT, 'clients/desktop/src/ui/room/room_head.rs'), 'utf8')
  const webRoomsCss = readFileSync(join(ROOT, 'clients/web/app/spaces/rooms.css'), 'utf8')
  const webContactBook = readFileSync(join(ROOT, 'clients/web/app/spaces/contact-book.ts'), 'utf8')
  const iosServers = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServersView.swift'), 'utf8')
  const androidServers = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt'), 'utf8')

  // Desktop sidebar keeps `#` and voice speaker icons and renders room images via font-scaled canonical glyph token
  expect(desktopRows).toContain('.child(icon("hash", crate::theme::glyph::CHANNEL_TYPE, hash_color))')
  expect(desktopRows).toContain('voice_room_icon(app.is_afk_channel(ch))')
  expect(desktopRows).toContain('.w(crate::theme::fsz(crate::theme::glyph::CHANNEL_ICON))')
  expect(desktopRows).not.toMatch(/when_some\(room_img[\s\S]{0,300}\.w\(px\(24\.\)\)/)

  // Desktop text & voice headers keep `#`/`lock` and `volume-2`/`audio-lines` even when a room image is set
  expect(desktopTextHead).not.toContain('match head_room_img')
  expect(desktopTextHead).toContain('.when_some(head_room_img')
  expect(desktopVoiceHead).toContain('"room-head-type-icon"')
  expect(desktopVoiceHead).toContain('.when_some(room_img')

  // Web sidebar keeps typeIco first and groups font-scaled glyph-sized roomimg with the room name
  expect(webRoomsCss).toContain('.cb-room-go .roomimg { width: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); border-radius: 4px }')
  expect(webRoomsCss).toContain('.cb-room-name .rt-emoji { width: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); vertical-align: -0.18em }')
  expect(webContactBook).toContain('if (pic) nameWrap.append(pic, rName)')
  expect(webContactBook).toContain('go.append(typeIco, nameWrap)')

  // iOS & Android sidebars keep type icons and bind channel pictures to RooftopGlyph.channelIcon
  expect(iosServers).toContain('RoomPicture(fileID: ch.image, serverBase: app.activeServerURL, size: RooftopGlyph.channelIcon)')
  expect(androidServers).toContain('RoomPicture(MediaUrls.fileUrl(baseUrl, false, it), size = RooftopGlyph.channelIcon)')
})

test('custom emojis match Unicode emoji sizing without inflating line height or shifting rows', () => {
  const richText = readFileSync(join(ROOT, 'clients/desktop/src/ui/room/rich_text.rs'), 'utf8')
  const suggestions = readFileSync(join(ROOT, 'clients/desktop/src/ui/room/composer/suggestions.rs'), 'utf8')
  const actions = readFileSync(join(ROOT, 'clients/desktop/src/ui/room/chat_line/actions.rs'), 'utf8')
  const picker = readFileSync(join(ROOT, 'clients/desktop/src/ui/modals/picker/emoji.rs'), 'utf8')
  const webCss = readFileSync(join(ROOT, 'clients/web/app/chat/composer.css'), 'utf8')

  // Desktop inline custom emojis scale with font_scale inside body_lh and wrap word-by-word
  expect(richText).toContain('let emoji_sz = px(crate::theme::glyph::EMOJI_INLINE * font_scale);')
  expect(richText).toContain('.h(body_lh)')
  expect(richText).toContain("line_part.split_inclusive(' ')")

  // Desktop autocomplete, reactions, and picker bind to canonical glyph tokens
  expect(suggestions).toContain('.w(px(crate::theme::glyph::EMOJI_SUGGEST))')
  expect(actions).toContain('.w(crate::theme::fsz(crate::theme::glyph::EMOJI_REACT))')
  expect(picker).toContain('.w(crate::theme::fsz(crate::theme::glyph::EMOJI_PICKER))')

  // Web inline custom emojis share the exact same CSS variable & baseline as .rt-emoji
  expect(webCss).toMatch(/\.custom-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-inline\);[^}]*height:\s*var\(--glyph-emoji-inline\);[^}]*vertical-align:\s*-0\.24em;/s)
  expect(webCss).toMatch(/\.tagbox-emoji-img\s*\{[^}]*width:\s*var\(--glyph-emoji-suggest\);[^}]*height:\s*var\(--glyph-emoji-suggest\);/s)
})
