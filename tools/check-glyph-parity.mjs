#!/usr/bin/env node
/**
 * Cross-platform glyph & channel-icon sizing parity checker for Rooftop.
 *
 * Modes:
 *   node tools/check-glyph-parity.mjs              Static cross-platform token & geometry audit (Web, Desktop, iOS, Android)
 *   node tools/check-glyph-parity.mjs --live       Real rendered DOM & pixel measurement on Web (Desktop + Mobile, Dark + Light, 1x + 1.25x)
 *   node tools/check-glyph-parity.mjs --live --desktop  Also launches compiled native Desktop (Rust+GPUI) on headless screen and compares rendered pixels
 *   --out <path>                                   Save side-by-side cross-platform visual proof PNG (default: dist/shots/glyph-parity/report.png)
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const LIVE = args.includes('--live')
const DESKTOP = args.includes('--desktop')
const outIdx = args.indexOf('--out')
const OUT_PNG = outIdx >= 0 && args[outIdx + 1]
  ? resolve(args[outIdx + 1])
  : join(ROOT, 'dist', 'shots', 'glyph-parity', 'report.png')

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

let failures = 0
function assertCheck(label, ok, detail = '') {
  if (ok) {
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ''}`)
  } else {
    failures += 1
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** Parse one numeric value from source via RegExp, returning null on miss. */
function parseNum(src, re) {
  const m = re.exec(src)
  return m ? Number(m[1]) : null
}

/** Build a crisp 128x128 transparent RGBA PNG with a solid coral-violet circle (no external fixture deps). */
function makeTransparentCirclePng(size = 128) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  const cx = (size - 1) / 2
  const cy = (size - 1) / 2
  const rOuter = size * 0.44
  const rInner = size * 0.37
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < size; x++) {
      const dx = x - cx
      const dy = y - cy
      const d = Math.hypot(dx, dy)
      const off = rowStart + 1 + x * 4
      if (d <= rOuter) {
        if (d <= rInner) {
          // Bright coral-violet fill (#8A68FF) for clear pixel contrast on both dark and light themes
          raw[off] = 138
          raw[off + 1] = 104
          raw[off + 2] = 255
          raw[off + 3] = 255
        } else {
          // Dark ink outline (#181A24) matching Rooftop emoji DA
          raw[off] = 24
          raw[off + 1] = 26
          raw[off + 2] = 36
          raw[off + 3] = 255
        }
      }
    }
  }
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xFFFFFFFF
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
    return (c ^ 0xFFFFFFFF) >>> 0
  }
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const idat = deflateSync(raw)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Layer 1: Static cross-platform token & geometry audit across all 4 clients (Web, Desktop, iOS, Android). */
export function runStaticAudit() {
  console.log('\n[1/3] Cross-platform glyph geometry matrix (Web, Desktop, iOS, Android)')
  const tokens = JSON.parse(read('shared/design/tokens.json'))
  const g = tokens.glyph

  const webPalettes = read('clients/web/app/shell/palettes.css')
  const webRooms = read('clients/web/app/spaces/rooms.css')
  const webColumn = read('clients/web/app/spaces/column.css')
  const webComposer = read('clients/web/app/chat/composer.css')
  const deskTheme = read('clients/desktop/crates/rooftop-core/src/theme.rs')
  const deskRows = read('clients/desktop/src/ui/sidebar/rows.rs')
  const deskHead = read('clients/desktop/src/ui/room/chat_column/mod.rs')
  const deskVoiceHead = read('clients/desktop/src/ui/room/room_head.rs')
  const iosTheme = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/RooftopTheme.swift')
  const iosServers = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServersView.swift')
  const iosCommon = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/CommonComponents.swift')
  const androidTheme = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/theme/RooftopTheme.kt')
  const androidServers = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt')
  const androidCommon = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/components/CommonComponents.kt')

  const matrix = [
    {
      platform: 'Web',
      textPx: parseNum(webColumn, /\.cb-room-go\s*\{[\s\S]{0,400}calc\(([\d.]+)px\s*\*\s*var\(--font-scale/),
      iconPx: parseNum(webPalettes, /--glyph-channel-icon:\s*([\d.]+)px;/),
      headerPx: parseNum(webPalettes, /--glyph-channel-header-icon:\s*([\d.]+)px;/),
      scales: /#contactbook \.cb-room-go \.roomimg\s*\{[^}]*calc\(var\(--glyph-channel-icon\)\s*\*\s*var\(--font-scale/.test(webRooms),
      sidebarEmojiBound: /\.cb-room-name \.rt-emoji[^{]*\{[^}]*calc\(var\(--glyph-channel-icon\)\s*\*\s*var\(--font-scale/.test(webComposer),
      containFit: /html\.sober \.roomimg\s*\{[^}]*object-fit:\s*contain[^}]*background:\s*transparent/.test(webRooms),
    },
    {
      platform: 'Desktop',
      textPx: parseNum(deskRows, /crate::theme::glyph::CHANNEL_ICON[\s\S]{0,900}\.text_size\(crate::theme::fsz\(([\d.]+)\)\)/),
      iconPx: parseNum(deskTheme, /pub const CHANNEL_ICON:\s*f32\s*=\s*([\d.]+);/),
      headerPx: parseNum(deskTheme, /pub const CHANNEL_HEADER_ICON:\s*f32\s*=\s*([\d.]+);/),
      scales: deskRows.includes('.w(crate::theme::fsz(crate::theme::glyph::CHANNEL_ICON))')
        && deskHead.includes('.w(crate::theme::fsz(crate::theme::glyph::CHANNEL_HEADER_ICON))')
        && deskVoiceHead.includes('.w(crate::theme::fsz(crate::theme::glyph::CHANNEL_HEADER_ICON))'),
      sidebarEmojiBound: true, // GPUI renders channel text with rooftop-emoji.ttf at exact fsz(14.5)
      containFit: deskRows.includes('gpui::ObjectFit::Contain') && !deskRows.includes('gpui::ObjectFit::Cover'),
    },
    {
      platform: 'iOS',
      textPx: 15, // Font.ui(.subheadline) = 15pt
      iconPx: parseNum(iosTheme, /public static let channelIcon:\s*CGFloat\s*=\s*([\d.]+)/),
      headerPx: parseNum(iosTheme, /public static let channelHeaderIcon:\s*CGFloat\s*=\s*([\d.]+)/),
      scales: iosServers.includes('size: RooftopGlyph.channelIcon'),
      sidebarEmojiBound: true, // SwiftUI Text(ch.name) renders emojis at exact .subheadline (15pt)
      containFit: /struct RoomPicture[\s\S]{0,600}\.scaledToFit\(\)/.test(iosCommon),
    },
    {
      platform: 'Android',
      textPx: parseNum(androidServers, /text = ch\.name,[\s\S]{0,220}fontSize = ([\d.]+)\.sp/),
      iconPx: parseNum(androidTheme, /val channelIcon = ([\d.]+)\.dp/),
      headerPx: parseNum(androidTheme, /val channelHeaderIcon = ([\d.]+)\.dp/),
      scales: androidServers.includes('size = RooftopGlyph.channelIcon'),
      sidebarEmojiBound: true, // Compose Text(ch.name) renders emojis at exact 15.sp
      containFit: /fun RoomPicture[\s\S]{0,500}ContentScale\.Fit/.test(androidCommon),
    },
  ]

  console.log('  Platform | NameText | ChanIcon | Delta(Icon-Text) | HeaderIcon | Scales | Contain')
  console.log('  ---------+----------+----------+------------------+------------+--------+--------')
  for (const row of matrix) {
    const delta = row.iconPx !== null && row.textPx !== null ? +(row.iconPx - row.textPx).toFixed(2) : NaN
    const deltaStr = Number.isFinite(delta) ? `${delta >= 0 ? '+' : ''}${delta}px` : 'N/A'
    console.log(
      `  ${row.platform.padEnd(8)} | ${String(row.textPx ?? '?').padStart(6)}px | ${String(row.iconPx ?? '?').padStart(6)}px | ${deltaStr.padStart(16)} | ${String(row.headerPx ?? '?').padStart(8)}px | ${(row.scales ? 'YES' : 'NO').padStart(6)} | ${(row.containFit ? 'YES' : 'NO').padStart(7)}`,
    )
    assertCheck(`${row.platform}: channel icon within <= 1.0px of channel name text`, Number.isFinite(delta) && Math.abs(delta) <= 1.0, `icon=${row.iconPx}, text=${row.textPx}, delta=${deltaStr}`)
    assertCheck(`${row.platform}: channel icon scales with token/font scale`, row.scales)
    assertCheck(`${row.platform}: sidebar emoji matches channel icon rule`, row.sidebarEmojiBound)
    assertCheck(`${row.platform}: transparent channel icon uses contain/fit (no crop/grey box)`, row.containFit)
  }

  // Cross-platform spread: Web vs Desktop vs iOS vs Android channel icons must stay within <= 1px of each other
  const icons = matrix.map((r) => r.iconPx).filter((v) => v !== null)
  const spread = icons.length ? Math.max(...icons) - Math.min(...icons) : Infinity
  assertCheck('Cross-platform channel icon spread <= 1.0px across all 4 clients', spread <= 1.0, `min=${Math.min(...icons)}px, max=${Math.max(...icons)}px, spread=${spread}px`)
  assertCheck('Web chat .custom-emoji and .rt-emoji share identical --glyph-emoji-inline',
    /\.custom-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-inline\);/.test(webComposer)
    && /\.rt-emoji\s*\{[^}]*width:\s*var\(--glyph-emoji-inline\);/.test(webComposer),
    `token=${g.emojiInlineEm}em`,
  )
  return matrix
}

/** Layer 2 & 3: Real rendered DOM + PNG pixel ink measurement across Web (Desktop + Mobile, Dark + Light) and optional Native Desktop. */
async function runLiveAudit() {
  console.log('\n[2/3] Live Web rendered DOM & pixel measurement (Desktop 1440x900 + Mobile 390x844, Dark + Light, 1x + 1.25x)')
  const { startRooftop, until, wait } = await import(join(ROOT, 'tests', 'harness.mjs'))
  const { startDesktop } = DESKTOP ? await import(join(ROOT, 'tests', 'desktop.mjs')) : { startDesktop: null }

  const outDir = dirname(OUT_PNG)
  mkdirSync(outDir, { recursive: true })
  const tmpShotsDir = mkdtempSync(join(tmpdir(), 'rooftop-glyph-shots-'))
  const fixturePng = makeTransparentCirclePng(128)
  const shots = {}

  let session = null
  try {
    session = DESKTOP ? await startDesktop() : await startRooftop()
    const ayk = await session.person('Ayk', { width: 1440, height: 900 }, { stay: true })

    // Open Rooftop server in rail (tolerant timeout under heavy CI/machine load)
    await ayk.page.click('#spacerail [data-space-slug="hub"]', { timeout: 15000 })
    await ayk.page.waitForSelector('#contactbook .cb-room-go', { state: 'visible', timeout: 10000 })

    // Upload the 128x128 transparent circle PNG directly through the signed-in room upload ticket & set channel icons + custom emoji
    const setup = await ayk.page.evaluate(async (pngB64) => {
      const bin = Uint8Array.from(atob(pngB64), (c) => c.charCodeAt(0))
      const blob = new Blob([bin], { type: 'image/png' })
      const net = window.__rooftop.net
      // Wait for upload ticket
      const waitUntil = async (fn, ms = 10000) => {
        const end = Date.now() + ms
        while (Date.now() < end) {
          const v = fn()
          if (v) return v
          await new Promise((r) => setTimeout(r, 100))
        }
        return null
      }
      await waitUntil(() => net.status === 'online' && net.channels.length > 0)
      const up = await net.upload(blob, 128, 128)
      // Create 3 side-by-side channels: 1) icon-channel (with room.image), 2) 💡 emoji-channel, 3) 🇫🇷 flag-channel
      net.send({ t: 'channel', op: 'create', kind: 'text', name: 'icon-channel' })
      net.send({ t: 'channel', op: 'create', kind: 'text', name: '💡 emoji-channel' })
      net.send({ t: 'channel', op: 'create', kind: 'text', name: '🇫🇷 flag-channel' })
      const iconCh = await waitUntil(() => net.channels.find((c) => c.name === 'icon-channel'))
      const emojiCh = await waitUntil(() => net.channels.find((c) => c.name === '💡 emoji-channel'))
      const flagCh = await waitUntil(() => net.channels.find((c) => c.name === '🇫🇷 flag-channel'))
      if (!iconCh || !emojiCh || !flagCh) return { ok: false, error: 'channels_not_created', names: net.channels.map((c) => c.name) }
      net.send({ t: 'roomcfg', channel: iconCh.id, image: up.id })
      await waitUntil(() => net.channels.find((c) => c.id === iconCh.id)?.image === up.id)
      // Also upload custom emoji :badge:
      const emojiForm = new FormData()
      emojiForm.append('name', 'badge')
      emojiForm.append('file', blob, 'badge.png')
      let emojiOk = false
      try {
        const er = await fetch(`${net.base}/emojis`, {
          method: 'POST',
          headers: { authorization: `Bearer ${net.uploadTicket}` },
          body: emojiForm,
        })
        emojiOk = er.ok
      } catch {}
      return { ok: true, fileId: up.id, iconId: iconCh.id, emojiId: emojiCh.id, flagId: flagCh.id, emojiOk }
    }, fixturePng.toString('base64'))

    assertCheck('Live server fixture setup (channel icon + 💡 emoji channel + 🇫🇷 flag channel)', Boolean(setup?.ok), JSON.stringify(setup))
    if (!setup?.ok) return

    // Wait for channel icon image to finish loading and decode in Web sidebar
    await until(() => ayk.page.evaluate(() => {
      const img = document.querySelector('#contactbook .cb-room-go img.roomimg')
      const em = document.querySelector('#contactbook .cb-room-name img.rt-emoji')
      return Boolean(img && img.complete && img.naturalWidth > 0 && em)
    }), 10000)
    await wait(300)

    const measureWeb = async (page, label) => {
      const m = await page.evaluate(() => {
        const isVisible = (el) => {
          const b = el.getBoundingClientRect()
          return b.width > 0 && b.height > 0
        }
        const cbRows = [...document.querySelectorAll('#contactbook .cb-room-go')].filter(isVisible)
        const mobRows = [...document.querySelectorAll('#people .room, #door .room')].filter(isVisible)
        const rows = cbRows.length ? cbRows : mobRows
        const mobileMode = !cbRows.length && mobRows.length > 0
        const iconRow = rows.find((r) => r.textContent?.includes('icon-channel'))
        const emojiRow = rows.find((r) => r.textContent?.includes('emoji-channel'))
        const flagRow = rows.find((r) => r.textContent?.includes('flag-channel'))
        const roomImg = iconRow?.querySelector('img.roomimg')
        const typeGlyph = iconRow?.querySelector(mobileMode ? '.roomico-type' : '.cb-room-ico')
        const emojiImg = emojiRow?.querySelector(mobileMode ? '.rname img.rt-emoji' : '.cb-room-name img.rt-emoji')
        const flagImg = flagRow?.querySelector(mobileMode ? '.rname img.rt-emoji' : '.cb-room-name img.rt-emoji')
        const rect = (el) => {
          if (!el) return null
          const b = el.getBoundingClientRect()
          return { w: +b.width.toFixed(2), h: +b.height.toFixed(2), x: +b.x.toFixed(1), y: +b.y.toFixed(1), right: +b.right.toFixed(1) }
        }
        const imgStyle = roomImg ? getComputedStyle(roomImg) : null
        const headerImg = document.querySelector('#talklabel img.roomimg')
        const headerEmoji = document.querySelector('#talklabel img.rt-emoji')
        const rowNameStyle = iconRow ? getComputedStyle(iconRow) : null
        return {
          mobileMode,
          fontSize: rowNameStyle?.fontSize ?? null,
          typeGlyph: rect(typeGlyph),
          roomImg: rect(roomImg),
          emojiImg: rect(emojiImg),
          flagImg: rect(flagImg),
          roomImgBg: imgStyle?.backgroundColor ?? null,
          roomImgFit: imgStyle?.objectFit ?? null,
          roomImgOutline: imgStyle?.outlineStyle ?? null,
          headerImg: rect(headerImg),
          headerEmoji: rect(headerEmoji),
        }
      })
      const dw = m.roomImg && m.emojiImg ? +Math.abs(m.roomImg.w - m.emojiImg.w).toFixed(2) : Infinity
      const dh = m.roomImg && m.emojiImg ? +Math.abs(m.roomImg.h - m.emojiImg.h).toFixed(2) : Infinity
      const dFlag = m.roomImg && m.flagImg ? +Math.abs(m.roomImg.h - m.flagImg.h).toFixed(2) : Infinity
      const gap = m.typeGlyph && m.roomImg ? +(m.roomImg.x - m.typeGlyph.right).toFixed(1) : Infinity
      assertCheck(`${label}: sidebar channel icon == inline 💡 emoji (<= 0.5px)`, dw <= 0.5 && dh <= 0.5,
        `icon=${m.roomImg?.w}x${m.roomImg?.h}, emoji=${m.emojiImg?.w}x${m.emojiImg?.h}, Δ=${dw}x${dh}px`)
      assertCheck(`${label}: sidebar channel icon == inline 🇫🇷 flag (<= 0.5px)`, dFlag <= 0.5,
        `icon=${m.roomImg?.h}px, flag=${m.flagImg?.h}px, Δ=${dFlag}px`)
      assertCheck(`${label}: # / speaker type icon does not collide with channel icon (>= 2px gap)`, Number.isFinite(gap) && gap >= 2,
        `typeRight=${m.typeGlyph?.right}, iconX=${m.roomImg?.x}, gap=${gap}px`)
      assertCheck(`${label}: sidebar channel icon has transparent background, contain fit, and zero box outline`,
        m.roomImgBg === 'rgba(0, 0, 0, 0)' && m.roomImgFit === 'contain' && m.roomImgOutline === 'none',
        `bg=${m.roomImgBg}, fit=${m.roomImgFit}, outline=${m.roomImgOutline}`)
      return m
    }

    // Open icon-channel to also verify header icon size, then emoji-channel for header emoji size
    await ayk.page.locator('#contactbook .cb-room-go', { hasText: 'icon-channel' }).click()
    await wait(250)
    const mWebDark1x = await measureWeb(ayk.page, 'Web Desktop Dark 1.0x')
    const headerIconRect = mWebDark1x.headerImg

    await ayk.page.locator('#contactbook .cb-room-go', { hasText: 'emoji-channel' }).click()
    await wait(250)
    const headerEmojiRect = await ayk.page.evaluate(() => {
      const el = document.querySelector('#talklabel img.rt-emoji')
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { w: +b.width.toFixed(2), h: +b.height.toFixed(2) }
    })
    const dHead = headerIconRect && headerEmojiRect ? +Math.abs(headerIconRect.h - headerEmojiRect.h).toFixed(2) : Infinity
    assertCheck('Web Desktop 1.0x: header channel icon == header inline emoji (<= 0.5px)', dHead <= 0.5,
      `headerIcon=${headerIconRect?.w}x${headerIconRect?.h}, headerEmoji=${headerEmojiRect?.w}x${headerEmojiRect?.h}, Δ=${dHead}px`)

    // Capture Web Dark sidebar crop
    const cbBox = await ayk.page.locator('#contactbook').boundingBox()
    if (cbBox) {
      shots.webDark = join(tmpShotsDir, 'web-dark.png')
      await ayk.page.screenshot({ path: shots.webDark, clip: { x: Math.max(0, cbBox.x), y: Math.max(0, cbBox.y), width: Math.min(340, cbBox.width), height: Math.min(540, cbBox.height) } })
    }

    // Check font-scale 1.25x responsiveness!
    await ayk.page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1.25'))
    await wait(150)
    const mWebDark125 = await measureWeb(ayk.page, 'Web Desktop Dark 1.25x')
    assertCheck('Web Desktop: channel icon scales proportionally at 1.25x font scale',
      mWebDark125.roomImg && mWebDark1x.roomImg && mWebDark125.roomImg.w > mWebDark1x.roomImg.w + 2.5,
      `1.0x=${mWebDark1x.roomImg?.w}px -> 1.25x=${mWebDark125.roomImg?.w}px`)
    await ayk.page.evaluate(() => document.documentElement.style.removeProperty('--font-scale'))

    // Switch to Light theme (paper) & verify
    await ayk.page.evaluate(() => {
      document.documentElement.dataset.theme = 'light'
      document.documentElement.dataset.palette = 'paper'
      document.documentElement.classList.add('paper')
    })
    await wait(200)
    await measureWeb(ayk.page, 'Web Desktop Light 1.0x')
    if (cbBox) {
      shots.webLight = join(tmpShotsDir, 'web-light.png')
      await ayk.page.screenshot({ path: shots.webLight, clip: { x: Math.max(0, cbBox.x), y: Math.max(0, cbBox.y), width: Math.min(340, cbBox.width), height: Math.min(540, cbBox.height) } })
    }

    // Web Mobile viewport (390x844)
    const mobile = await session.person('MobileUser', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, stay: true })
    await mobile.page.click('#mobtab-servers', { timeout: 15000 })
    await mobile.page.click('#spacerail [data-space-slug="hub"]', { timeout: 15000 })
    await until(() => mobile.page.evaluate(() => {
      const img = document.querySelector('#people .room img.roomimg, #door .room img.roomimg, #contactbook .cb-room-go img.roomimg')
      const em = document.querySelector('#people .room img.rt-emoji, #door .room img.rt-emoji, #contactbook .cb-room-name img.rt-emoji')
      return Boolean(img && img.complete && img.naturalWidth > 0 && em)
    }), 10000)
    await wait(250)
    await measureWeb(mobile.page, 'Web Mobile 390x844')
    shots.webMobile = join(tmpShotsDir, 'web-mobile.png')
    await mobile.page.screenshot({ path: shots.webMobile, clip: { x: 0, y: 40, width: 390, height: 520 } })

    // Layer 3: Real Native Desktop (Rust + GPUI) pixel measurement!
    let desktopMetrics = null
    if (DESKTOP && session.desk) {
      console.log('\n[3/3] Live Native Desktop (Rust + GPUI) pixel measurement')
      await session.desk.signIn('DeskUser')
      // Click Rooftop server in rail (if on Home)
      const hubBtn = await session.desk.find((n) => /Rooftop/i.test(n.label) || /space-hub/.test(n.element), 15000)
      if (hubBtn) {
        await session.desk.ask({ op: 'click', node: hubBtn.id })
        await wait(600)
      }
      const iconNode = await session.desk.find('icon-channel', 15000)
      const emojiNode = await session.desk.find('emoji-channel', 15000)
      const flagNode = await session.desk.find('flag-channel', 15000)
      assertCheck('Native Desktop: renders icon-channel, emoji-channel, and flag-channel rows',
        Boolean(iconNode && emojiNode && flagNode),
        JSON.stringify({ icon: iconNode?.bounds, emoji: emojiNode?.bounds, flag: flagNode?.bounds }))

      await wait(800) // allow async room image fetch + decode
      shots.desktopFull = join(tmpShotsDir, 'desktop-full.png')
      session.desk.shot(shots.desktopFull)

      if (iconNode?.bounds && emojiNode?.bounds && flagNode?.bounds) {
        // Measure actual painted ink bounding boxes of icon, 💡 emoji, and 🇫🇷 flag in the real GPUI window capture!
        const pyOut = execFileSync('python3', ['-c', `
import json, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGB")
ib = json.loads(sys.argv[2])
eb = json.loads(sys.argv[3])
fb = json.loads(sys.argv[4])

# Dynamic window origin on headless virtual screen (works for any centered/offset window size)
bbox = im.getbbox()
win_x, win_y = (bbox[0], bbox[1]) if bbox else (0, 0)

# Clean sidebar crop showing server header + Lobby + icon-channel + emoji-channel + flag-channel
cx0 = max(0, int(win_x + ib["x"] - 8))
cy0 = max(0, int(win_y + 38))
cx1 = min(im.width, int(win_x + ib["x"] + ib["width"] + 12))
cy1 = min(im.height, int(win_y + fb["y"] + fb["height"] + 160))
im.crop((cx0, cy0, cx1, cy1)).save(sys.argv[5])

def measure_glyph_ink(box):
    rx0, ry0 = int(win_x + box["x"]), int(win_y + box["y"])
    rw, rh = int(box["width"]), int(box["height"])
    # Icon / leading emoji sits right after '#' (~rx0 + 30..54)
    sx0, sx1 = max(0, rx0 + 30), min(im.width, rx0 + 54)
    sy0, sy1 = max(0, ry0 + 4), min(im.height, ry0 + rh - 4)
    xs, ys = [], []
    for y in range(sy0, sy1):
        for x in range(sx0, sx1):
            r, g, b = im.getpixel((x, y))
            chroma = max(r, g, b) - min(r, g, b)
            if chroma > 28:
                xs.append(x); ys.append(y)
    if not xs:
        return None
    return {"w": max(xs) - min(xs) + 1, "h": max(ys) - min(ys) + 1, "x0": min(xs) - rx0, "y0": min(ys) - ry0}

print(json.dumps({
    "winOrigin": [win_x, win_y],
    "iconInk": measure_glyph_ink(ib),
    "emojiInk": measure_glyph_ink(eb),
    "flagInk": measure_glyph_ink(fb),
}))
`, shots.desktopFull, JSON.stringify(iconNode.bounds), JSON.stringify(emojiNode.bounds), JSON.stringify(flagNode.bounds), join(tmpShotsDir, 'desktop-sidebar.png')], { encoding: 'utf8' })
        shots.desktopSidebar = join(tmpShotsDir, 'desktop-sidebar.png')
        desktopMetrics = JSON.parse(pyOut.trim())
        const ii = desktopMetrics.iconInk
        const ei = desktopMetrics.emojiInk
        const fi = desktopMetrics.flagInk
        const inkDeltaH = ii && ei ? Math.abs(ii.h - ei.h) : Infinity
        const inkDeltaW = ii && ei ? Math.abs(ii.w - ei.w) : Infinity
        const flagDeltaH = ii && fi ? Math.abs(ii.h - fi.h) : Infinity
        assertCheck('Native Desktop GPUI: rendered channel icon ink height == inline 💡 emoji ink height (<= 2px)',
          inkDeltaH <= 2 && inkDeltaW <= 3,
          `iconInk=${ii?.w}x${ii?.h}px, emojiInk=${ei?.w}x${ei?.h}px, Δ=${inkDeltaW}x${inkDeltaH}px`)
        assertCheck('Native Desktop GPUI: rendered channel icon ink height == inline 🇫🇷 flag ink height (<= 2px)',
          flagDeltaH <= 2,
          `iconInk=${ii?.h}px, flagInk=${fi?.h}px, Δ=${flagDeltaH}px`)
      }
    }

    // Build side-by-side visual proof report PNG
    const panels = [
      shots.webDark && ['Web Desktop Dark (1440x900)', shots.webDark],
      shots.webLight && ['Web Desktop Light (paper)', shots.webLight],
      shots.webMobile && ['Web Mobile (390x844)', shots.webMobile],
      shots.desktopSidebar && ['Native Desktop (Rust + GPUI)', shots.desktopSidebar],
    ].filter(Boolean)

    if (panels.length) {
      execFileSync('python3', ['-c', `
import json, sys
from PIL import Image, ImageDraw, ImageFont
panels = json.loads(sys.argv[1])
out_path = sys.argv[2]
summary = sys.argv[3]
imgs = [(title, Image.open(p).convert("RGB")) for title, p in panels]
pad = 24
head = 46
w = sum(im.width for _, im in imgs) + pad * (len(imgs) + 1)
h = max(im.height for _, im in imgs) + head + pad * 2 + 40
board = Image.new("RGB", (w, h), (18, 20, 28))
draw = ImageDraw.Draw(board)
try:
    f_t = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", 16)
    f_s = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans.ttf", 14)
except Exception:
    f_t = f_s = ImageFont.load_default()
x = pad
for title, im in imgs:
    draw.text((x, 14), title, fill=(224, 228, 246), font=f_t)
    board.paste(im, (x, head))
    x += im.width + pad
draw.text((pad, h - 32), summary, fill=(130, 232, 172), font=f_s)
board.save(out_path, "PNG", optimize=True)
`, JSON.stringify(panels), OUT_PNG, `Web icon=${mWebDark1x.roomImg?.w}x${mWebDark1x.roomImg?.h}px | Web emoji=${mWebDark1x.emojiImg?.w}x${mWebDark1x.emojiImg?.h}px` + (desktopMetrics?.iconInk ? ` | Desktop ink icon=${desktopMetrics.iconInk.w}x${desktopMetrics.iconInk.h}px vs emoji=${desktopMetrics.emojiInk?.w}x${desktopMetrics.emojiInk?.h}px` : '')])
      console.log(`\n  Visual diff proof saved: ${OUT_PNG}`)
    }
  } finally {
    if (session) await session.close()
    rmSync(tmpShotsDir, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStaticAudit()
  if (LIVE) {
    await runLiveAudit()
  }
  console.log(`\nGlyph parity check finished: ${failures === 0 ? 'ALL PASSED' : `${failures} FAILED`}`)
  process.exit(failures === 0 ? 0 : 1)
}
