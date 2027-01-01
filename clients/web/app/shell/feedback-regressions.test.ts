import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { hasJapaneseKana } from '../../../../shared/translate'

const root = resolve(import.meta.dir, '../../../..')
const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8')
// The app's styles as the page loads them: each stylesheet of clients/web/index.html, in its order.
const styleFiles = [...read('clients/web/index.html').matchAll(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/g)].map(([, file]) => `clients/web/${file}`)
const styles = (): string => styleFiles.map(read).join('\n')

test('Fix 2: a single « Message perso » field with no duplicate bio input', () => {
  const words = read('clients/web/words.ts')
  expect(words).toContain("moodLabel: 'Message perso'")
  expect(words).toContain("moodLabel: 'Personal message'")
  const profile = read('clients/web/app/settings/profile.ts')
  expect(profile).not.toContain('const bioIn =')
  const settings = 'clients/desktop/src/ui/settings'
  const rustSettings = readdirSync(resolve(root, settings), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.rs'))
    .map((file) => read(`${settings}/${file}`))
    .join('\n')
  expect(rustSettings).toContain('prof-alt-mood')
  expect(rustSettings).not.toContain('prof-alt-bio')
})

test('Fix 3: custom-categorized servers hide synthetic TEXT/VOICE CHANNELS headers', () => {
  const sidebar = read('clients/desktop/src/ui/sidebar/rooms.rs')
  expect(sidebar).toContain('let show_section_headers = categories.is_empty();')
  const cb = read('clients/web/app/spaces/contact-book.ts')
  expect(cb).toContain('const showDefaultHeaders = sortedCats.length === 0')
  const rp = read('clients/web/app/spaces/room-people.ts')
  expect(rp).toContain('const showDefaultHeaders = grouped.categories.length === 0')
})

test('Fix 4: Web desktop matches Native Desktop chrome and styles #homedock avatar', () => {
  const css = styles()
  expect(css).toContain(':is(#contactbook, #homedock) .cb-ava')
  // One interface (20 Dec. 2026): the rail leads everywhere, no tabs, guide nor profile at the top of any screen.
  for (const file of ['clients/web/app/shell/top-bar.ts', ...styleFiles]) {
    for (const old of ['topnav', 'tophome', 'topmsgs', 'topguide', 'topprofile', 'topadmin']) {
      expect(read(file).replaceAll('topnav-inbox', ''), `${old} in ${file}`).not.toContain(old)
    }
  }
  const settingsPage = read('clients/web/app/settings/page.ts')
  expect(settingsPage).toContain("adminBtn.id = 'settings-admin-btn'")
})

test('Fix 6: lightbox floats full-screen above mobile tabs with safe-area padding', () => {
  const style = read('clients/web/style.css')
  expect(style).toMatch(/\.viewer\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*120/)
  expect(style).toContain('var(--safe-area-inset-top')
})

test('Fix 7: cold-start notifications queue pendingNotifyKey instead of being wiped by Home', () => {
  const routes = read('clients/web/app/routes.ts')
  expect(routes).toContain('accountState.pendingNotifyKey')
  const friendEvents = read('clients/web/app/friends/friend-events.ts')
  expect(friendEvents).toContain('export function openNotificationKey')
  expect(friendEvents).toContain("key === 'test'")
  expect(friendEvents).toContain("key.startsWith('ask:')")
})

test('Fix 8: server 2-camera grid expands generously and watching ribbon keeps 2nd cam enlargeable', () => {
  const css = styles()
  expect(css).toContain('max-width: min(100%, 1440px); grid-template-columns: repeat(2, minmax(0, 1fr));')
  expect(css).toContain('html.sober #win.extended.inroom.watching .stage-seat.has-cam .stage-cam-acts button:not(.cam-pin-btn) { display: none }')
  expect(css).not.toMatch(/html\.sober #win\.extended\.inroom\.watching \.stage-seat\.has-cam \.stage-cam-acts\s*\{\s*display:\s*none/)
  const stage = read('clients/web/app/voice/room-stage.ts')
  expect(stage).toContain('const pinnedInScreen =')
  expect(stage).toContain('if (pinnedInScreen(m.id)) continue')
  expect(stage).toContain('cam-pin-btn')
  expect(stage).toContain("if (win.classList.contains('watching')) return")
  const presses = read('clients/web/app/presses.ts')
  expect(presses).toContain("win.classList.contains('watching') && seat.classList.contains('has-cam')")
  expect(presses).toContain('if (event.detail >= 2) return')
  expect(presses).toContain('togglePinCam(seatId)')
})

test('Fix 9: 1-click hover Copy, Back/Forward history, and Copy image everywhere', () => {
  const editLines = read('clients/web/app/chat/edit-lines.ts')
  expect(editLines).toContain("actsCopy.dataset.copyLine = ''")
  expect(editLines).toContain("target.closest<HTMLElement>('[data-copy-line]')")
  const conversations = read('clients/web/app/chat/conversations.ts')
  expect(conversations).toMatch(/export function openRoomChat[\s\S]{0,160}wantRoutePush\(\)/)
  const keys = read('clients/web/app/keys.ts')
  expect(keys).toContain("event.key === 'ArrowLeft' || event.key === 'ArrowRight'")
  expect(keys.indexOf('actionFor(toggleBinds, chordOf(event.code')).toBeLessThan(keys.indexOf("event.key === 'ArrowLeft' || event.key === 'ArrowRight'"))
  expect(keys).toContain('if (wasSuppressed || isPtt || isToggle) event.preventDefault()')
  const html = read('clients/web/index.html')
  expect(html).toContain('id="viewercopy"')
  const style = read('clients/web/style.css')
  expect(style).toContain('.menu.over-viewer { position: fixed; z-index: 140 }')
  const roomMenus = read('clients/web/app/spaces/room-menus.ts')
  expect(roomMenus).toContain("target.closest<HTMLImageElement>('#viewerimg')")
  expect(roomMenus).toContain("target.closest<HTMLElement>('.pic[data-file-id]')?.dataset.fileId")
})

test('Fix 10 (X v2309): Settings sidebar nav and action buttons expand cleanly at 18px/20px font size', () => {
  const components = styles()
  expect(components).toMatch(/html\.sober #settings \.secnav button\s*\{[^}]*height:\s*auto;\s*min-height:\s*(?:3[6-9]|4[0-9])px/)
  expect(components).not.toMatch(/html\.sober #settings \.secnav button\s*\{[^}]*height:\s*34px/)
  expect(components).toContain('html.sober #win[data-view=settings] #homedock { display: none !important }')
  const dock = read('clients/web/app/voice/user-dock.ts')
  expect(dock).toContain("win.dataset.view !== 'settings'")
  const style = read('clients/web/style.css')
  expect(style).toMatch(/#win\.extended #settings \.secnav button\s*\{[^}]*height:\s*auto;\s*min-height:\s*38px/)
  expect(style).toMatch(/#settings \.srow > \.act[\s\S]{0,80}height:\s*auto;\s*min-height:\s*30px/)
})

test('Mobile screen switches keep Home, Friends, and Settings DOM mounted without hard refresh flash', () => {
  const home = read('clients/web/app/shell/home.ts')
  expect(home).toContain('if (withLaunch) shownSig = \'\'')
  expect(home).toContain('if (hadLaunch) shownSig = \'\'')
  expect(home).toContain('savedScrollTop = view.scrollTop')

  const friends = read('clients/web/app/friends/friends.ts')
  expect(friends).toContain('if (friendsWasOpen) {')
  expect(friends).toContain('if (reopened && friendsScrollTop > 0) {')
  expect(friends).toContain('box.hidden = true')

  const settingsPage = read('clients/web/app/settings/page.ts')
  expect(settingsPage).toContain('opts?.preserveDom && box.childElementCount > 0 && domSig === settingsDomSig')

  const settingsControls = read('clients/web/app/settings/controls.ts')
  expect(settingsControls).toContain("!win.classList.contains('compact')")
  expect(settingsControls).toContain('preserveDom: compactMode && !hadExplicitTarget')

  const settingsCss = read('clients/web/app/settings/layout.css')
  expect(settingsCss).toContain('html.sober #win.compact #settings:not([hidden])')
})

test('Dater UI polish: no idle "1 live" in status bar, balanced wide top bar, and softened Obsidian palette', () => {
  const relNotes = read('clients/web/app/release-notes.ts')
  expect(relNotes).not.toContain('t.liveNow(')
  const nativeSb = read('clients/desktop/src/ui/chrome/status_bar.rs')
  expect(nativeSb).not.toContain('w.t("en direct", "live")')

  const shellCss = read('clients/web/app/shell/shell.css')
  expect(shellCss).toContain('clamp(210px, 30vw, 480px)')
  expect(shellCss).toContain('html.sober .bar-brand')
  const nativeTop = read('clients/desktop/src/ui/chrome/top_bar.rs')
  expect(nativeTop).toContain('.clamp(210.0, 480.0)')

  const palettesCss = read('clients/web/app/shell/palettes.css')
  expect(palettesCss).toContain('--s0: #111216;')
  expect(palettesCss).toContain('--t1: #E8E9EF;')
  const nativeTheme = read('clients/desktop/crates/rooftop-core/src/theme.rs')
  expect(nativeTheme).toContain('s0: 0x111216')
  expect(nativeTheme).toContain('t1: 0xE8E9EF')
})

test('Feedback Wave 1: opt-in Settings mic test, compact Team badge, JP kanji fallback, and mobile video+EXIF uploads', () => {
  // 1. Settings must never auto-start microphone capture on open (privacy)
  const webControls = read('clients/web/app/settings/controls.ts')
  expect(webControls).toContain('micTesting: boolean')
  expect(webControls).toContain('if (settingsControlsState.micTesting) void voice.checkMic(true)')
  expect(webControls).toContain('const wantMeter = settingsControlsState.micTesting || inLiveCall')
  const webVoice = read('clients/web/app/settings/voice.ts')
  expect(webVoice).toContain("mictestbtn")
  const rustNav = read('clients/desktop/src/ui/settings/nav.rs')
  expect(rustNav).not.toContain('self.start_mic_test()')
  const rustPage = read('clients/desktop/src/ui/app/preferences/page.rs')
  expect(rustPage).not.toContain('self.start_mic_test()')
  const rustMic = read('clients/desktop/src/ui/settings/audio/microphone.rs')
  expect(rustMic).toContain('if this.mic_test_active')

  // 2. Compact verified Team badge inline; full label stays on profile cards
  const rolesUi = read('clients/web/roles-ui.ts')
  expect(rolesUi).toContain("const pill = el('span', 'team-badge')")
  expect(rolesUi).toContain("const pill = el('span', 'team-pill')")
  const nativeAvatars = read('clients/desktop/src/ui/chrome/avatars.rs')
  expect(nativeAvatars).toContain('pub fn render_team_badge')
  expect(nativeAvatars).toContain('pub fn render_team_pill')
  const iosCommon = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/CommonComponents.swift')
  expect(iosCommon).toContain('checkmark.shield.fill')

  // 3. Japanese locale prefers JP Kanji fonts before Chinese Hanzi (and web tags per-message JP kana with lang="ja")
  const styleCss = read('clients/web/style.css')
  expect(styleCss).toContain(':root[lang="ja"], [lang="ja"]')
  expect(styleCss).toContain('Yu Gothic UI')
  const msgTextTs = read('clients/web/app/chat/message-text.ts')
  expect(msgTextTs).toContain('applyJapaneseLangIfKana')
  const pinsPanelTs = read('clients/web/app/chat/pins-panel.ts')
  expect(pinsPanelTs).toContain('applyJapaneseLangIfKana')
  expect(hasJapaneseKana('直す')).toBe(true)
  expect(hasJapaneseKana('カタカナ')).toBe(true)
  expect(hasJapaneseKana('ﾃｽﾄ中')).toBe(true)
  expect(hasJapaneseKana('修复')).toBe(false)
  expect(hasJapaneseKana('(・ω・)')).toBe(false)
  expect(hasJapaneseKana('阿尔伯特・爱因斯坦')).toBe(false)
  expect(hasJapaneseKana('Hello 123')).toBe(false)
  const rustTheme = read('clients/desktop/crates/rooftop-core/src/theme.rs')
  expect(rustTheme).toContain('rooftop_ui_fallbacks_for_code')
  expect(rustTheme).toContain('text_has_japanese_kana')

  // 4. Web & native mobile accept videos and strip EXIF metadata before upload
  expect(read('clients/web/app/chat/bar.ts')).toContain('triggerAttachmentPick(')
  const iosChat = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift')
  expect(iosChat).toContain('PickedVideoFile')
  expect(iosChat).toContain('stripImageMetadata')
  const androidModels = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/model/Models.kt')
  expect(androidModels).toContain('1100L * 1024L * 1024L')
  expect(androidModels).toContain('100L * 1024L * 1024L')
  const androidVm = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt')
  expect(androidVm).toContain('stripImageMetadata')
})

test('Feedback Wave 2: JLAT video/menu occlusion, voice-above-text reorder, Win hotkey beep guard, iOS voice unmute, localized What’s new', () => {
  // 1. Desktop menu backdrop occludes so second click on server header closes cleanly; Web toggles cleanly too
  const menuMod = read('clients/desktop/src/ui/menu/mod.rs')
  expect(menuMod).toContain('.id("menu-backdrop")\n            .occlude()')
  const roomPeople = read('clients/web/app/spaces/room-people.ts')
  expect(roomPeople).toContain("if (menu.open && menu.tag === 'space:head') closeMenu()")
  const presses = read('clients/web/app/presses.ts')
  expect(presses).toContain("if (prevTag !== 'space:head') openSpaceMenu(btn")

  // 2. Inline video clips without shrinking on scroll, hides under context menus, and defers restore after minimize
  const mediaRs = read('clients/desktop/src/ui/app/chat/media.rs')
  expect(mediaRs).toContain('compute_inline_video_clip_cutouts')
  expect(mediaRs).not.toContain('let popover_hides_video = false;')
  const winOverlay = read('clients/desktop/crates/rooftop-embed/src/watch/webview/win_overlay.rs')
  expect(winOverlay).toContain('compute_win_overlay_restore_shown')

  // 3. Admins can reorder voice channels above text channels across server, desktop, web, and Android
  const serverLayout = read('server/place/store/layout.ts')
  expect(serverLayout).toContain("if (kind === 'all')")
  const desktopChannels = read('clients/desktop/src/ui/app/spaces/channels.rs')
  expect(desktopChannels).toContain('pub fn sorted_all_channels')
  const desktopRooms = read('clients/desktop/src/ui/sidebar/rooms.rs')
  expect(desktopRooms).toContain('let voice_first =')
  const webCb = read('clients/web/app/spaces/contact-book.ts')
  expect(webCb).toContain("net.send({ t: 'channel', op: 'reorder', kind: 'all', ids: nextIds })")
  const androidServers = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt')
  expect(androidServers).toContain('val voiceFirst =')

  // 4. Windows Alt hotkey system beep guard installed at launch
  const osWin = read('clients/desktop/crates/rooftop-platform/src/os_shell/window.rs')
  expect(osWin).toContain('WM_MENUCHAR')
  expect(osWin).toContain('WM_SYSCHAR')
  const startMod = read('clients/desktop/src/ui/app/start/mod.rs')
  expect(startMod).toContain('install_windows_hotkey_beep_guard')

  // 5. iOS voice unmute checks mic permission, readies playAndRecord audio session, and respects muteOnJoin
  const iosVoice = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/VoiceEngine.swift')
  expect(iosVoice).toContain('ensureMicrophonePermission()')
  expect(iosVoice).toContain('ensureAudioSessionReadyForMicrophone()')
  const iosAppModel = read('clients/ios/App/RooftopApp/Sources/RooftopApp/State/AppModel.swift')
  expect(iosAppModel).toContain('startMuted: channel.muteOnJoin == true')

  // 6. What's new translates release bullets across all extra languages via live notes.json `i18n` (no compile-time desktop coupling)
  const notesLang = JSON.parse(read('shared/notes-lang.json')) as Record<string, Record<string, string>>
  for (const code of ['es', 'de', 'pt', 'pt-PT', 'ja', 'zh-CN', 'zh-TW', 'ar']) {
    expect(notesLang[code]?.['100% native SwiftUI iPhone app']).toBeTruthy()
    expect(notesLang[code]?.['Simplified Chinese (简体中文): Rooftop is now available in Simplified Chinese on Web, mobile, and desktop.']).toBeTruthy()
  }
  const webNotes = read('clients/web/app/release-notes.ts')
  expect(webNotes).toContain('release.i18n')
  const desktopNotes = read('clients/desktop/src/ui/modals/whats_new.rs')
  expect(desktopNotes).toContain('rn.i18n')
  expect(desktopNotes).not.toContain('include_str!("../../../../../shared/notes-lang.json")')
})

test('Web watching stage clears #talkhead and lays out speaker pills cleanly above floating voice controls', () => {
  const shellCss = read('clients/web/app/shell/shell.css')
  const companionCss = read('clients/web/app/shell/companion.css')
  expect(shellCss).toContain('top: calc(var(--shell-top) + var(--safe-top) + var(--vb-h) + 78px)')
  expect(shellCss).toContain('bottom: calc(130px + var(--sb-bottom))')
  expect(companionCss).toContain('margin-bottom: 68px')
  expect(companionCss).toContain('.roomstage > .stage-body')
})

test('Feedback Wave 3: grouped text frames, clean member role badges, Web Friends card, E2EE data gate, mobile roles & quiet badges', () => {
  // 1. Continuation messages keep chosen text decorations on Desktop and Web (matching iOS & Android)
  const desktopWords = read('clients/desktop/src/ui/room/chat_line/words.rs')
  expect(desktopWords).not.toContain('style_view,\n        !follows,')
  const webMsgText = read('clients/web/app/chat/message-text.ts')
  expect(webMsgText).toContain('showFrames: true')
  expect(webMsgText).not.toContain('showFrames: Boolean(head)')

  // 2. Member list removes duplicate Admin shield and redundant hoisted role pills while keeping Owner star & Guest pill
  const desktopMembers = read('clients/desktop/src/ui/sidebar/members.rs')
  expect(desktopMembers).toContain('mp-owner-badge-')
  expect(desktopMembers).not.toContain('disp.icon == "shield"')
  expect(desktopMembers).toContain('!dimmed && disp.id == "guest"')
  const webRolesUi = read('clients/web/roles-ui.ts')
  expect(webRolesUi).toContain('export function memberListRoleBadgeEl')
  const webRail = read('clients/web/app/spaces/space-rail.ts')
  expect(webRail).toContain('memberListRoleBadgeEl(disp)')

  // 3. Web Friends directory (.dmnone .dn-list) has a card surface matching /list both with and without Ambiance
  const friendsCss = read('clients/web/app/friends/friends.css')
  expect(friendsCss).toContain('border: 1px solid var(--hairline-strong); background: var(--s1)')
  const ambiancesCss = read('clients/web/app/shell/ambiances.css')
  expect(ambiancesCss).toContain('.dmnone .dn-list')

  // 4. Desktop RTC defers watch/signal data packets until voice E2EE is ready and status bar prefers voice RTT
  const rtcData = read('clients/desktop/crates/rooftop-rtc/src/livekit_client/data.rs')
  expect(rtcData).toContain('self.e2ee_blocks_plaintext_publish()')
  expect(rtcData).toContain('call.pending_watching = Some(watching)')
  const statusBar = read('clients/desktop/src/ui/chrome/status_bar.rs')
  expect(statusBar).toContain('.voice_conn_stats')
  const liveDock = read('clients/desktop/src/ui/chrome/live_dock.rs')
  expect(liveDock).toContain('format!("{ms} ms · {l:.0}%")')

  // 5. Mobile dark-theme custom room icons get deterministic neutral contrast backing plate
  const iosCommon = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/CommonComponents.swift')
  expect(iosCommon).toContain('Color(hex: 0x666A73)')
  const androidCommon = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/components/CommonComponents.kt')
  expect(androidCommon).toContain('Color(0xFF666A73)')

  // 6. Mobile servers support native role creation & moderation permissions
  const iosRoles = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServerRolesView.swift')
  expect(iosRoles).toContain('struct ServerRolesView')
  const androidRoles = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServerRolesScreen.kt')
  expect(androidRoles).toContain('fun ServerRolesScreen')

  // 7. Mobile unread badges count mentions + DMs for red numbers (no noisy Server/Profile red spam) and iOS new_device uses security banner
  const iosRoot = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/RootView.swift')
  expect(iosRoot).toContain('.badge(app.totalServerMentions)')
  expect(iosRoot).toContain('securityAlertBanner')
  const androidApp = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt')
  expect(androidApp).toContain('totalVisibleServerMentions')
})
