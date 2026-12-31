import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { count, DEBT } from '../tools/design-debt'
// @ts-expect-error a plain script, without types
import { render, TARGETS } from '../tools/design-tokens.mjs'
import tokens from './design/tokens.json'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')

test('web, desktop, iPhone and Android wear the colours of shared/design/tokens.json (else: npm run design)', () => {
  const out = render(tokens, read) as Record<string, string>
  expect(Object.entries(TARGETS as Record<string, string>).filter(([k, path]) => out[k] !== read(path)).map(([, path]) => path)).toEqual([])
})

test('one changed colour reaches the four apps', () => {
  const next = structuredClone(tokens)
  next.color.ruri.t1 = '#123456'
  const out = render(next, read) as Record<string, string>
  for (const k of Object.keys(TARGETS)) expect(out[k]).toContain('123456')
})

test('no file gains a colour, a text size or a corner written by hand (take a token, or say « design-ok: why » on the line)', () => {
  const allowed = JSON.parse(read(DEBT)) as Record<string, number>
  expect(Object.entries(count()).filter(([path, n]) => n > (allowed[path] ?? 0)).map(([path, n]) => `${path}: ${n}, at most ${allowed[path] ?? 0}`)).toEqual([])
})

test('every text of the iPhone app is in the typeface of Rooftop: .ui(…) for a text, .icon(…) for a symbol, the system only for code', () => {
  const ios = 'clients/ios/App/{RooftopApp/Sources/RooftopApp,Widgets,Share}'
  const system = /\.font\(\.(?:system\((?!.*design: \.monospaced)|(?:largeTitle|title[23]?|headline|subheadline|body|callout|footnote|caption2?)\b(?!\.monospaced\(\)))/
  const found: string[] = []
  for (const path of new Bun.Glob(`${ios}/**/*.swift`).scanSync(resolve(import.meta.dir, '..'))) {
    read(path).split('\n').forEach((line, i, all) => { if (system.test(line) || (/Image\(systemName/.test(all[i - 1] ?? '') && /^\s*\.font\(\.ui\(/.test(line))) found.push(`${path}:${i + 1}`) })
  }
  expect(found).toEqual([])
})

test('the iPhone widgets wear the dark colours of shared/design/tokens.json', () => {
  const dark = Object.values(JSON.parse(read('shared/design/tokens.json')).color.obsidian as Record<string, string>).map((one) => one.toUpperCase())
  const worn = [...read('clients/ios/App/Widgets/RooftopWidgets.swift').matchAll(/= token\(0x(\w{6})\)/g)].map((m) => `#${m[1]!.toUpperCase()}`)
  expect(worn.length).toBeGreaterThan(6)
  expect(worn.filter((one) => !dark.includes(one))).toEqual([])
})

test('glyph scale bounds keep channel icons and custom emojis inside line height across all 4 apps', () => {
  const g = tokens.glyph
  expect(g.channelIcon).toBeLessThanOrEqual(g.channelType)
  expect(g.channelIconMobile).toBeLessThanOrEqual(g.channelType)
  expect(g.channelHeaderIcon).toBeLessThanOrEqual(20)
  expect(g.emojiInline).toBeLessThanOrEqual(20)
  expect(g.emojiInlineEm).toBeLessThanOrEqual(1.35)
  expect(g.emojiReact).toBeLessThanOrEqual(18)
  expect(g.emojiReactWeb).toBeLessThanOrEqual(18)
  expect(g.emojiQuick).toBeLessThanOrEqual(18)
  expect(g.emojiSuggest).toBeLessThanOrEqual(20)
  expect(g.emojiSuggestWeb).toBeLessThanOrEqual(20)
  expect(g.emojiPicker).toBeLessThanOrEqual(24)
  expect(g.emojiPickerWeb).toBeLessThanOrEqual(24)
  expect(g.emojiPickerMobile).toBeLessThanOrEqual(30)

  // Changing one glyph token propagates through design-tokens.mjs to all 4 apps
  const next = structuredClone(tokens)
  next.glyph.channelHeaderIcon = 19
  const out = render(next, read) as Record<string, string>
  expect(out.web).toContain('--glyph-channel-header-icon: 19px;')
  expect(out.desktop).toContain('CHANNEL_HEADER_ICON: f32 = 19.0;')
  expect(out.ios).toContain('channelHeaderIcon: CGFloat = 19')
  expect(out.android).toContain('channelHeaderIcon = 19.dp')
})

test('custom emojis and channel icons bind to shared glyph tokens so they can never drift larger than standard emojis', () => {
  const webCss = read('clients/web/app/chat/composer.css')
  const webRoomsCss = read('clients/web/app/spaces/rooms.css')
  // Web custom emojis and Unicode sprite emojis share the exact same CSS variables
  expect(webCss).toMatch(/\.custom-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-inline\);[^}]*height:\s*var\(--glyph-emoji-inline\);/s)
  expect(webCss).toMatch(/\.rt-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-inline\);[^}]*height:\s*var\(--glyph-emoji-inline\);/s)
  expect(webCss).toMatch(/\.custom-emoji\.react-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-react\);/s)
  expect(webCss).toMatch(/\.rt-emoji:is\(\.react-emoji[^}]*width:\s*var\(--glyph-emoji-react\);/s)
  expect(webCss).toMatch(/\.custom-emoji\.picker-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-picker\);/s)
  expect(webCss).toMatch(/\.rt-emoji\.picker-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-picker\);/s)
  expect(webCss).toMatch(/\.tagbox-emoji-img\s*\{[^}]*width:\s*var\(--glyph-emoji-suggest\);/s)
  expect(webRoomsCss).toContain('.cb-room-go .roomimg { width: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-icon) * var(--font-scale, 1));')
  expect(webRoomsCss).toContain('.cb-room-name .rt-emoji { width: calc(var(--glyph-channel-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-icon) * var(--font-scale, 1));')
  expect(webRoomsCss).toContain('#talklabel .roomimg { width: calc(var(--glyph-channel-header-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-header-icon) * var(--font-scale, 1));')
  expect(webRoomsCss).toContain('#talklabel .rt-emoji { width: calc(var(--glyph-channel-header-icon) * var(--font-scale, 1)); height: calc(var(--glyph-channel-header-icon) * var(--font-scale, 1));')

  // Desktop binds every custom icon and custom emoji surface to crate::theme::glyph::*
  expect(read('clients/desktop/src/ui/sidebar/rows.rs')).toContain('crate::theme::glyph::CHANNEL_ICON')
  expect(read('clients/desktop/src/ui/room/chat_column/mod.rs')).toContain('crate::theme::glyph::CHANNEL_HEADER_ICON')
  expect(read('clients/desktop/src/ui/room/room_head.rs')).toContain('crate::theme::glyph::CHANNEL_HEADER_ICON')
  expect(read('clients/desktop/src/ui/room/rich_text.rs')).toContain('crate::theme::glyph::EMOJI_INLINE')
  expect(read('clients/desktop/src/ui/room/composer/suggestions.rs')).toContain('crate::theme::glyph::EMOJI_SUGGEST')
  expect(read('clients/desktop/src/ui/room/chat_line/actions.rs')).toContain('crate::theme::glyph::EMOJI_REACT')
  expect(read('clients/desktop/src/ui/room/chat_line/actions.rs')).toContain('crate::theme::glyph::EMOJI_QUICK')
  expect(read('clients/desktop/src/ui/menu/message.rs')).toContain('crate::theme::glyph::EMOJI_QUICK')
  expect(read('clients/desktop/src/ui/modals/picker/emoji.rs')).toContain('crate::theme::glyph::EMOJI_PICKER')

  // iOS & Android bind channel icons and custom emojis to RooftopGlyph
  expect(read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServersView.swift')).toContain('RooftopGlyph.channelIcon')
  expect(read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift')).toContain('RooftopGlyph.channelHeaderIcon')
  expect(read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/MessageReactions.swift')).toContain('RooftopGlyph.emojiReact')
  expect(read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/EmojiPickerSheet.swift')).toContain('RooftopGlyph.emojiPicker')
  expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt')).toContain('RooftopGlyph.channelIcon')
  expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt')).toContain('RooftopGlyph.channelHeaderIcon')
})
