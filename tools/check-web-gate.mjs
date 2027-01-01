#!/usr/bin/env node
/**
 * Zero-dependency Node.js (>=20) contract gate for offline Web release sandboxes (`release-web.sh`).
 * Enforces parity manifest validity, zero expired asymmetries, real Web `data-feature` DOM bindings,
 * Native `parity.rs` sync, TS <-> Rust wire protocol contract, root modal placement outside `<aside class="col">`,
 * patched WebRTC `AdmProxy::Init()` guard, and absence of deleted legacy Spaces UI files.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkVersionSync } from './version.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function todayIso() {
  const d = new Date()
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

const manifest = JSON.parse(readFileSync(join(ROOT, 'shared/parity.json'), 'utf8'))
assert.ok(Array.isArray(manifest.features) && manifest.features.length > 15, 'shared/parity.json must list features')

const seen = new Set()
const today = todayIso()
for (const f of manifest.features) {
  assert.match(f.id, /^[a-z0-9_]+\.[a-z0-9_]+$/, `invalid feature id: ${f.id}`)
  assert.ok(!seen.has(f.id), `duplicate feature id: ${f.id}`)
  seen.add(f.id)
  const asym = f.web !== f.native || f.web !== f.ios || f.web !== f.android || f.native !== f.ios
  if (asym) {
    assert.ok((f.reason || '').trim().length > 10, `asymmetry ${f.id} missing reason`)
    assert.ok((f.owner || '').trim().length > 1, `asymmetry ${f.id} missing owner`)
    assert.match(f.expires || '', /^\d{4}-\d{2}-\d{2}$/, `asymmetry ${f.id} missing YYYY-MM-DD expires`)
    assert.ok(f.expires >= today, `asymmetry ${f.id} expired on ${f.expires} (today=${today})`)
  }
}

// 1. Web data-feature DOM bindings
const expectedWeb = new Set(manifest.features.filter((f) => f.web).map((f) => f.id))
const foundWeb = new Set()
for (const entry of readdirSync(join(ROOT, 'clients/web'), { recursive: true, encoding: 'utf8' })) {
  if ((!entry.endsWith('.html') && !entry.endsWith('.ts')) || entry.endsWith('.test.ts')) continue
  const text = readFileSync(join(ROOT, 'clients/web', entry), 'utf8')
  for (const m of text.matchAll(/data-feature=["']([a-z0-9_]+\.[a-z0-9_]+)["']/g)) foundWeb.add(m[1])
  for (const m of text.matchAll(/dataset\.feature\s*=\s*['"]([a-z0-9_]+\.[a-z0-9_]+)['"]/g)) foundWeb.add(m[1])
}
assert.deepEqual([...expectedWeb].filter((id) => !foundWeb.has(id)).sort(), [], 'missing Web data-feature bindings')
assert.deepEqual([...foundWeb].filter((id) => !expectedWeb.has(id)).sort(), [], 'undeclared Web data-feature bindings')

// 2. Native parity.rs registry sync
const expectedNative = new Set(manifest.features.filter((f) => f.native).map((f) => f.id))
const rsParity = readFileSync(join(ROOT, 'clients/desktop/src/parity.rs'), 'utf8')
const blockMatch = rsParity.match(/pub const NATIVE_PARITY_FEATURES:\s*&\[&str\]\s*=\s*&\[(.*?)\];/s)
assert.ok(blockMatch, 'clients/desktop/src/parity.rs missing NATIVE_PARITY_FEATURES')
const foundNative = new Set([...blockMatch[1].matchAll(/"([a-z0-9_]+\.[a-z0-9_]+)"/g)].map((m) => m[1]))
assert.deepEqual([...expectedNative].filter((id) => !foundNative.has(id)).sort(), [], 'missing Native parity entries')
assert.deepEqual([...foundNative].filter((id) => !expectedNative.has(id)).sort(), [], 'extra Native parity entries')

// 3. TS <-> Rust wire protocol contract
const tsProto = readFileSync(join(ROOT, 'shared/protocol.ts'), 'utf8')
// one file, or a folder of them (protocol/mod.rs and the files beside it)
const rustModule = (path) => existsSync(path) ? readFileSync(path, 'utf8')
  : readdirSync(path.replace(/\.rs$/, '')).filter((f) => f.endsWith('.rs') && !/(^|_)tests\.rs$/.test(f)).sort()
    .map((f) => readFileSync(join(path.replace(/\.rs$/, ''), f), 'utf8')).join('\n')
const rsProto = rustModule(join(ROOT, 'clients/desktop/crates/rooftop-core/src/protocol.rs'))
const cmBlock = tsProto.slice(tsProto.indexOf('export type ClientMessage'), tsProto.indexOf('export type ServerMessage'))
const smBlock = tsProto.slice(tsProto.indexOf('export type ServerMessage'))
const tsClient = new Set([...cmBlock.matchAll(/t:\s*'([a-z0-9_-]+)'/g)].map((m) => m[1]))
const tsServer = new Set([...smBlock.matchAll(/t:\s*'([a-z0-9_-]+)'/g)].map((m) => m[1]))
const parseRustEnum = (name) => {
  const m = rsProto.match(new RegExp(`pub enum ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))
  assert.ok(m, `clients/desktop/crates/rooftop-core/src/protocol.rs missing enum ${name}`)
  const tags = new Set()
  let pendingRename = null
  for (const raw of m[1].split('\n')) {
    const s = raw.trim()
    const rm = s.match(/#\[serde\(rename\s*=\s*"([^"]+)"\)\]/)
    if (rm) { pendingRename = rm[1]; continue }
    if (s.startsWith('#[serde(other)]')) { pendingRename = null; continue }
    const vm = s.match(/^([A-Z][A-Za-z0-9_]*)\s*[\{,(]/)
    if (vm) {
      tags.add(pendingRename ?? vm[1].replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase())
      pendingRename = null
    }
  }
  return tags
}
const rsClient = parseRustEnum('ClientMessage')
const rsServer = parseRustEnum('ServerMessage')
const ALLOWED_TS_ONLY_CLIENT = new Set(['approve', 'claim', 'delete', 'device', 'email', 'inspect', 'passkey', 'qr', 'readall'])
const ALLOWED_RS_ONLY_CLIENT = new Set(['rate', 'rate_check', 'rate_skip', 'upTo'])
const ALLOWED_TS_ONLY_SERVER = new Set(['account', 'approved', 'code', 'email', 'inspected', 'qr'])
const ALLOWED_RS_ONLY_SERVER = new Set(['other', 'rate_ask', 'rate_none'])
assert.deepEqual([...tsClient].filter((t) => !rsClient.has(t) && !ALLOWED_TS_ONLY_CLIENT.has(t)).sort(), [], 'undocumented TS-only ClientMessage tags')
assert.deepEqual([...rsClient].filter((t) => !tsClient.has(t) && !ALLOWED_RS_ONLY_CLIENT.has(t)).sort(), [], 'undocumented Rust-only ClientMessage tags')
assert.deepEqual([...tsServer].filter((t) => !rsServer.has(t) && !ALLOWED_TS_ONLY_SERVER.has(t)).sort(), [], 'undocumented TS-only ServerMessage tags')
assert.deepEqual([...rsServer].filter((t) => !tsServer.has(t) && !ALLOWED_RS_ONLY_SERVER.has(t)).sort(), [], 'undocumented Rust-only ServerMessage tags')

// 4. Root modal placement outside <aside class="col">
const html = readFileSync(join(ROOT, 'clients/web/index.html'), 'utf8')
const colStart = html.indexOf('<aside class="col">')
const colEnd = html.indexOf('</aside>', colStart)
assert.ok(colStart > -1 && colEnd > colStart, 'missing <aside class="col"> in clients/web/index.html')
for (const id of ['notes', 'fbmodal', 'roommodal', 'recmodal', 'sotamodal', 'viewer']) {
  assert.ok(html.indexOf(`id="${id}"`) > colEnd, `modal #${id} must sit outside <aside class="col">`)
}

// 5. Patched WebRTC AdmProxy::Init() guard + no dead Spaces files
const cpp = readFileSync(join(ROOT, 'clients/desktop/patches/webrtc-sys/src/adm_proxy.cpp'), 'utf8')
const initIdx = cpp.indexOf('int32_t AdmProxy::Init()')
assert.ok(initIdx > -1 && cpp.slice(initIdx, initIdx + 1200).includes('synthetic_adm_->Init()'), 'AdmProxy::Init() must re-init synthetic_adm_')
for (const dead of ['clients/web/spaces-page.ts', 'clients/web/spaces-page.css', 'clients/web/spaces.css', 'clients/desktop/src/ui/spaces.rs']) {
  assert.ok(!existsSync(join(ROOT, dead)), `legacy deleted file reappeared: ${dead}`)
}

// 6. Mobile Settings strict zero-horizontal-scroll CSS contract
// The app's styles as the page loads them: each stylesheet of clients/web/index.html, in its order.
const compCss = [...readFileSync(join(ROOT, 'clients/web/index.html'), 'utf8').matchAll(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/g)].map(([, file]) => readFileSync(join(ROOT, 'clients/web', file), 'utf8')).join('\n')
const phoneCss = readFileSync(join(ROOT, 'clients/web/app/shell/phone.css'), 'utf8')
assert.match(compCss, /#win\.compact #settings \.secs\s*\{[^}]*overflow-x:\s*clip[^}]*touch-action:\s*pan-y pinch-zoom/, 'compact #settings .secs must lock overflow-x: clip and touch-action: pan-y pinch-zoom')
assert.match(compCss, /#win\.compact #settings \.sbox\s*\{[^}]*overflow-x:\s*clip/, 'compact #settings .sbox must lock overflow-x: clip')
assert.match(compCss, /#win\.compact #settings \.srow \.seg\s*\{[^}]*flex-wrap:\s*wrap/, 'compact #settings .srow .seg must wrap instead of overflowing')
assert.match(compCss, /#settings \.snd-row-actions \.switch\s*\{[^}]*width:\s*auto/, '#settings .snd-row-actions .switch must override .b-row width: 100%')
assert.match(phoneCss, /#settings \.secs[^{]*\{[^}]*overflow-x:\s*clip\s*!important/, 'mobile media query must lock #settings .secs with overflow-x: clip !important')
assert.doesNotMatch(phoneCss, /#win\.compact #settings \.secnav\s*\{[^}]*repeat\(4,/, 'mobile #settings .secnav must not hardcode 4 columns for 5 signed-in tabs')
assert.match(compCss, /\.streamer-banner\s*\{[^}]*safe-area-inset-top/, '.streamer-banner must respect OS safe-area-inset-top')

// 7. 100% Native Android (Compose), 100% Native iOS (SwiftUI) & clean Web zero-Capacitor invariants
const pkgJson = readFileSync(join(ROOT, 'package.json'), 'utf8')
assert.doesNotMatch(pkgJson, /"@capacitor\/|"@capgo\//, 'package.json must not depend on legacy Capacitor packages')
for (const deadWebCap of [
  'capacitor.config.ts',
  'clients/web/runtime/mobile-update.ts',
  'clients/web/runtime/share-in.ts',
  'clients/web/runtime/plugin-box.ts',
  'clients/web/app/screenshot-feedback.ts',
]) {
  assert.ok(!existsSync(join(ROOT, deadWebCap)), `legacy Capacitor web artifact reappeared: ${deadWebCap}`)
}
const androidGradle = readFileSync(join(ROOT, 'clients/android/app/build.gradle'), 'utf8')
assert.doesNotMatch(androidGradle, /capacitor/i, 'Native Android app/build.gradle must not depend on Capacitor/WebView')
assert.ok(!existsSync(join(ROOT, 'clients/android/capacitor.settings.gradle')), 'Native Android must not carry Capacitor settings')
const iosPbx = readFileSync(join(ROOT, 'clients/ios/App/App.xcodeproj/project.pbxproj'), 'utf8')
assert.ok(iosPbx.includes('RooftopApp') && !iosPbx.includes('CapApp-SPM'), 'iOS Xcode project must link native RooftopApp, not Capacitor')
for (const deadIos of ['clients/ios/App/App/OtaUpdater.swift', 'clients/ios/App/App/RooftopViewController.swift', 'clients/ios/App/CapApp-SPM']) {
  assert.ok(!existsSync(join(ROOT, deadIos)), `legacy Capacitor iOS artifact reappeared: ${deadIos}`)
}
for (const iosHost of ['clients/ios/App/App/AppDelegate.swift', 'clients/ios/App/App/SceneDelegate.swift']) {
  const src = readFileSync(join(ROOT, iosHost), 'utf8')
  assert.doesNotMatch(src, /\bimport\s+Capacitor\b/, `${iosHost} must stay 100% native without Capacitor`)
}

// 8. Rooftop standalone docs independence + docs/ naming & AI-discoverability gate
const DOCS_DIR = join(ROOT, 'docs')
const docMarkdownFiles = readdirSync(DOCS_DIR).filter((f) => f.endsWith('.md')).sort()
assert.ok(docMarkdownFiles.includes('README.md'), 'docs/README.md must exist as the canonical documentation index')
const docsReadme = readFileSync(join(DOCS_DIR, 'README.md'), 'utf8')
const agentsDoc = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8')
for (const file of docMarkdownFiles) {
  if (file !== 'README.md') {
    assert.match(file, /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/, `docs/${file} must use lowercase kebab-case.md naming`)
    assert.ok(docsReadme.includes(file), `docs/${file} must be indexed in docs/README.md`)
  }
  assert.ok(agentsDoc.includes(`docs/${file}`), `docs/${file} must be indexed in AGENTS.md so AI agents discover it`)
}
for (const docPath of ['AGENTS.md', 'README.md', '.github/CONTRIBUTING.md', '.github/SECURITY.md', 'docs/trademark.md', 'clients/cli/SKILL.md', ...docMarkdownFiles.map((f) => `docs/${f}`)]) {
  if (!existsSync(join(ROOT, docPath))) continue
  const text = readFileSync(join(ROOT, docPath), 'utf8')
  for (const [, target] of text.matchAll(/\[[^\]]+\]\(([^)#?\s]+\.md)(?:#[^)\s]*)?\)/g)) {
    if (/^https?:\/\//i.test(target)) continue
    const resolved = resolve(dirname(join(ROOT, docPath)), target)
    assert.ok(existsSync(resolved), `broken markdown link in ${docPath}: (${target})`)
  }
}
for (const govFile of ['docs/trademark.md', '.gitleaks.toml', 'tools/check-dep-licenses.mjs']) {
  assert.ok(existsSync(join(ROOT, govFile)), `missing open-source governance file: ${govFile}`)
}

// 9. Logout localStorage privacy guard (prevent cross-account leaks on shared browsers)
const routesSrc = readFileSync(join(ROOT, 'clients/web/app/routes.ts'), 'utf8')
const leaveMatch = routesSrc.match(/export function leaveNothing\([\s\S]*?\n\}/)
assert.ok(leaveMatch, 'clients/web/app/routes.ts must export leaveNothing()')
const leaveBlock = leaveMatch[0]
const CLEARED_STORAGE_KEYS = new Map([
  ['rooftop.translatedMsgs', "'rooftop.translatedMsgs'"],
  ['rooftop.recentTranslateLangs', "'rooftop.recentTranslateLangs'"],
  ['rooftop.identity', "'rooftop.identity'"],
  ['rooftop.servers', "'rooftop.servers'"],
  ['rooftop.current', "'rooftop.current'"],
  ['rooftop.hubLeft', "'rooftop.hubLeft'"],
  ['rooftop.name', "'rooftop.name'"],
  ['rooftop.friendNicknames', 'FRIEND_NICKNAMES_KEY'],
  ['rooftop.friendNotes', 'FRIEND_NOTES_KEY'],
  ['rooftop.ignored', 'IGNORED_KEY'],
  ['rooftop.blocked', "'rooftop.blocked'"],
  ['rooftop.photo', 'PHOTO'],
  ['rooftop.photoId', 'PHOTO_ID'],
  ['rooftop.photoHome', 'PHOTO_HOME'],
  ['rooftop.photoDirty', 'PHOTO_DIRTY'],
  ['rooftop.drafts', 'DRAFTS'],
  ['rooftop.bookmarks', "'rooftop.bookmarks'"],
  ['rooftop.savedStyles.v2', "'rooftop.savedStyles.v2'"],
])
for (const [storageKey, symbol] of CLEARED_STORAGE_KEYS) {
  const matched = symbol.startsWith("'")
    ? leaveBlock.includes(symbol)
    : new RegExp(`\\b${symbol}\\b`).test(leaveBlock)
  assert.ok(matched, `leaveNothing() must clear ${storageKey} (${symbol}) on sign-out/account switch`)
}
const CLEARED_STORAGE_PREFIXES = ['rooftop.room.', 'rooftop.lastNotes.']
for (const prefix of CLEARED_STORAGE_PREFIXES) {
  assert.ok(leaveBlock.includes(`startsWith('${prefix}')`), `leaveNothing() must clear prefix ${prefix}* on sign-out/account switch`)
}
assert.match(leaveBlock, /forgetSending\(\)/, 'leaveNothing() must erase the messages with files not sent yet')
const DEVICE_ONLY_STORAGE_KEYS = new Set([
  'rooftop.msgSort', 'rooftop.banner', 'rooftop.avatarPreset', 'rooftop.chatstyle.view',
  'rooftop.bannerMigrated', 'rooftop.revoked', 'rooftop.mic',
  'rooftop.emoji', 'rooftop.emoji.used', 'rooftop.gifs', 'rooftop.gifs.used',
  'rooftop.sendTo.sent',
  'rooftop.translateEnabled', 'rooftop.translateTarget', 'rooftop.translateRooms', 'rooftop.draftTranslateLangs',
])
for (const dir of ['clients/web/app/friends', 'clients/web/app/chat']) {
  for (const entry of readdirSync(join(ROOT, dir), { encoding: 'utf8' })) {
    if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue
    const text = readFileSync(join(ROOT, dir, entry), 'utf8')
    for (const m of text.matchAll(/(['"`])(rooftop\.[a-zA-Z0-9._-]+)\1/g)) {
      const key = m[2]
      if (key === 'rooftop.gg') continue
      assert.ok(
        CLEARED_STORAGE_KEYS.has(key) || DEVICE_ONLY_STORAGE_KEYS.has(key),
        `unclassified storage key ${key} in ${dir}/${entry}: clear it in leaveNothing() or explicitly allowlist as device-only in tools/check-web-gate.mjs`,
      )
    }
    for (const m of text.matchAll(/`(rooftop\.[a-zA-Z0-9._-]+)\$\{/g)) {
      const prefix = m[1]
      assert.ok(
        CLEARED_STORAGE_PREFIXES.some((p) => prefix.startsWith(p)),
        `unclassified dynamic storage key template \`${prefix}\${...}\` in ${dir}/${entry}: clear its prefix in leaveNothing() and list it in CLEARED_STORAGE_PREFIXES`,
      )
    }
  }
}

// 10. Server WS handler unbounded fan-out, prototype-safe lookups & executable hooks guard
for (const hookName of ['commit-msg', 'pre-push']) {
  const hookPath = join(ROOT, '.githooks', hookName)
  assert.ok(existsSync(hookPath), `.githooks/${hookName} must exist`)
  if (process.platform !== 'win32') {
    assert.ok((statSync(hookPath).mode & 0o111) !== 0, `.githooks/${hookName} must be executable (chmod +x)`)
  }
}
for (const entry of readdirSync(join(ROOT, 'server/place/messages'), { encoding: 'utf8' })) {
  if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue
  const text = readFileSync(join(ROOT, 'server/place/messages', entry), 'utf8')
  assert.doesNotMatch(
    text,
    /(?:\.(?:forEach|map)\([^;]*|for\s*\([^)]*\)[^{;]*\{[^}]*)hydrateWatchTitle\(/,
    `server/place/messages/${entry} must not call hydrateWatchTitle() in an unbounded loop`,
  )
  assert.doesNotMatch(
    text,
    /\bfetch\s*\(/,
    `server/place/messages/${entry} must not call raw outbound fetch() directly in WS handlers; use a bounded helper`,
  )
}
for (const safeFile of ['clients/web/say.ts', 'clients/web/app/friends/nicknames.ts', 'clients/web/app/friends/friend-notes.ts']) {
  const text = readFileSync(join(ROOT, safeFile), 'utf8')
  assert.ok(text.includes('Object.hasOwn('), `${safeFile} must use Object.hasOwn() to prevent Object.prototype key leaks`)
}

// 11. The desktop app's test door (a Unix socket, or a port of this machine alone) must stay debug-only: never in a published app
const nativeUiMod = readFileSync(join(ROOT, 'clients/desktop/src/ui/mod.rs'), 'utf8')
assert.match(
  nativeUiMod,
  /#\[cfg\(debug_assertions\)\]\s*\npub mod test_drive;/,
  'clients/desktop/src/ui/mod.rs must gate pub mod test_drive behind #[cfg(debug_assertions)]',
)
const nativeLaunch = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/start/launch.rs'), 'utf8')
assert.match(
  nativeLaunch,
  /#\[cfg\(debug_assertions\)\]\s*\n\s*if crate::ui::test_drive::active\(\)/,
  'clients/desktop/src/ui/app/start/launch.rs must gate test_drive::active() behind #[cfg(debug_assertions)]',
)
assert.doesNotMatch(readFileSync(join(ROOT, 'clients/desktop/Cargo.toml'), 'utf8'), /^\s*debug-assertions\s*=\s*true/m, 'clients/desktop/Cargo.toml must never turn debug assertions on for a published app: they open its test door')

// 12. Cross-platform graphic assets guardrail (canonical Web -> Desktop & Android SHA-256 parity + zero placeholder/stock assets)
const sha256File = (rel) => createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex')
const androidAssetManifestPath = join(ROOT, 'clients/android/app/src/main/assets/rooftop/manifest.json')
assert.ok(existsSync(androidAssetManifestPath), 'missing clients/android/app/src/main/assets/rooftop/manifest.json (run node tools/sync-android-assets.mjs)')
const androidAssetManifest = JSON.parse(readFileSync(androidAssetManifestPath, 'utf8'))
for (const [dst, meta] of Object.entries(androidAssetManifest.directAssets || {})) {
  assert.ok(existsSync(join(ROOT, meta.source)), `missing canonical graphic asset ${meta.source}`)
  assert.ok(existsSync(join(ROOT, dst)), `missing synced Android graphic asset ${dst}`)
  assert.equal(sha256File(dst), sha256File(meta.source), `graphic asset drift: ${dst} != ${meta.source}`)
}
for (const [dst, meta] of Object.entries(androidAssetManifest.brandRenders || {})) {
  assert.ok(existsSync(join(ROOT, meta.source)), `missing canonical brand SVG ${meta.source}`)
  assert.ok(existsSync(join(ROOT, dst)), `missing rendered Android brand PNG ${dst}`)
  assert.equal(sha256File(meta.source), meta.sourceSha256, `brand SVG changed without re-syncing Android: ${meta.source}`)
  assert.equal(sha256File(dst), meta.outputSha256, `rendered Android brand PNG drifted: ${dst}`)
}
for (const forbiddenStock of [
  'clients/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
  'clients/android/app/src/main/res/drawable/ic_launcher_background.xml',
]) {
  assert.ok(!existsSync(join(ROOT, forbiddenStock)), `forbidden stock Android template exists: ${forbiddenStock}`)
}
for (const entry of readdirSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui'), { recursive: true, encoding: 'utf8' })) {
  if (!entry.endsWith('.kt')) continue
  const text = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui', entry), 'utf8')
  assert.doesNotMatch(text, /\bR\.drawable\.ic_call\b/, `Android UI (${entry}) must render RooftopAssets.BRAND_MARK, never notification R.drawable.ic_call`)
}

// iOS graphic assets guardrail (SHA-256 parity + zero hand-drawn brand polygons + preset:0..31 avatars)
const iosAssetManifestPath = join(ROOT, 'shared/ios-assets-manifest.json')
assert.ok(existsSync(iosAssetManifestPath), 'missing shared/ios-assets-manifest.json (run node tools/sync-ios-assets.mjs)')
const iosAssetManifest = JSON.parse(readFileSync(iosAssetManifestPath, 'utf8'))
for (const [dst, meta] of Object.entries(iosAssetManifest.directAssets || {})) {
  assert.ok(existsSync(join(ROOT, meta.source)), `missing canonical graphic asset ${meta.source}`)
  assert.ok(existsSync(join(ROOT, dst)), `missing synced iOS graphic asset ${dst}`)
  assert.equal(sha256File(dst), sha256File(meta.source), `iOS graphic asset drift: ${dst} != ${meta.source}`)
  assert.equal(sha256File(dst), meta.sha256, `iOS manifest sha256 drift: ${dst}`)
}
for (const [dst, meta] of Object.entries(iosAssetManifest.brandRenders || {})) {
  assert.ok(existsSync(join(ROOT, meta.source)), `missing canonical brand SVG ${meta.source}`)
  assert.ok(existsSync(join(ROOT, dst)), `missing rendered iOS brand PNG ${dst}`)
  assert.equal(sha256File(meta.source), meta.sourceSha256, `brand SVG changed without re-syncing iOS: ${meta.source}`)
  assert.equal(sha256File(dst), meta.outputSha256, `rendered iOS brand PNG drifted: ${dst}`)
}
const actualIosRes = readdirSync(join(ROOT, iosAssetManifest.managedDir), { recursive: true, encoding: 'utf8' })
  .map((f) => `${iosAssetManifest.managedDir}/${f.replace(/\\/g, '/')}`)
  .filter((rel) => statSync(join(ROOT, rel)).isFile())
  .sort()
assert.deepEqual(actualIosRes, [...iosAssetManifest.managedFiles].sort(), 'unmanifested or missing file in iOS RooftopApp/Resources (run node tools/sync-ios-assets.mjs)')
for (const entry of readdirSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources'), { recursive: true, encoding: 'utf8' })) {
  if (!entry.endsWith('.swift')) continue
  const text = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources', entry), 'utf8')
  assert.doesNotMatch(text, /\bRooftopPolygonShape\b|\(104,\s*196\)|\(378,\s*86\)/, `iOS Swift UI (${entry}) must never hand-draw Rooftop logo polygons; render canonical rooftop-logomark via RooftopAssets`)
}
const iosCommon = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/CommonComponents.swift'), 'utf8')
assert.ok(iosCommon.includes('"rooftop-logomark"') && iosCommon.includes('avatarPresetSlot(') && iosCommon.includes('presetAvatarIndex('), 'iOS CommonComponents must bind canonical rooftop-logomark and preset:0..31 avatars')
const iosModels = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Models/ProtocolModels.swift'), 'utf8')
assert.ok(iosModels.includes('hasPrefix("preset:")'), 'iOS RooftopConfig.fileURL must never request /files/preset:N remotely')

// 13. Android IME & keyboard layout guardrail (prevents soft keyboard from covering chat context or sheet inputs)
const androidManifest = readFileSync(join(ROOT, 'clients/android/app/src/main/AndroidManifest.xml'), 'utf8')
assert.match(androidManifest, /android:windowSoftInputMode="adjustResize"/, 'AndroidManifest.xml MainActivity must use adjustResize')
assert.doesNotMatch(androidManifest, /android:windowSoftInputMode="adjust(?:Pan|Nothing)"/, 'AndroidManifest.xml must never use adjustPan or adjustNothing')

const androidMainActivity = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/MainActivity.kt'), 'utf8')
assert.ok(androidMainActivity.includes('enableEdgeToEdge('), 'MainActivity.kt must enable edge-to-edge')
assert.doesNotMatch(androidMainActivity, /SideEffect\s*\{[\s\S]*?enableEdgeToEdge\s*\(/, 'MainActivity.kt must not call enableEdgeToEdge() inside SideEffect (use LaunchedEffect(darkBars))')

const androidChatScreens = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt'), 'utf8')
assert.match(androidChatScreens, /LazyColumn\s*\([\s\S]*?reverseLayout\s*=\s*true/, 'ChatScreens.kt message LazyColumn must use reverseLayout = true so IME rises without covering latest messages')
assert.ok(androidChatScreens.includes('messages.asReversed()'), 'ChatScreens.kt must feed messages.asReversed() into reverseLayout LazyColumn')
assert.ok(androidChatScreens.includes('imeNestedScroll()'), 'ChatScreens.kt message list must attach imeNestedScroll() for smooth keyboard dismiss')
assert.ok(androidChatScreens.includes('WindowInsets.navigationBars.union(WindowInsets.ime)'), 'ChatScreens.kt composer dock must unify navigationBars and ime insets cleanly')
assert.ok(androidChatScreens.includes('scrollToItem(0)') && androidChatScreens.includes('animateScrollToItem(0)'), 'ChatScreens.kt must anchor conversation open and sends to index 0 (newest message)')

const androidAuthScreen = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/AuthScreen.kt'), 'utf8')
assert.ok(androidAuthScreen.includes('innerTextField()'), 'AuthScreen.kt OtpSixBoxField must compose innerTextField() so Android Autofill/Gboard can anchor OTP suggestions')
assert.ok(androidAuthScreen.includes('InputTransformation'), 'AuthScreen.kt OtpSixBoxField must sanitize digits synchronously via InputTransformation (no LaunchedEffect race)')
assert.ok(androidAuthScreen.includes('ContentType.SmsOtpCode'), 'AuthScreen.kt OtpSixBoxField must expose OTP autofill semantics')

const extractBraceBlock = (src, openIdx) => {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
  }
  return ''
}

for (const entry of readdirSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui'), { recursive: true, encoding: 'utf8' })) {
  if (!entry.endsWith('.kt')) continue
  const text = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui', entry), 'utf8')
  const re = /ModalBottomSheet\s*\(/g
  let m
  while ((m = re.exec(text)) !== null) {
    // Find closing ')' of ModalBottomSheet(...) call, then body '{ ... }'
    let pDepth = 0
    let bodyStart = -1
    for (let i = m.index + m[0].length - 1; i < text.length; i++) {
      if (text[i] === '(') pDepth++
      else if (text[i] === ')') {
        pDepth--
        if (pDepth === 0) {
          bodyStart = text.indexOf('{', i)
          break
        }
      }
    }
    if (bodyStart < 0) continue
    const callHeader = text.slice(Math.max(0, m.index - 220), bodyStart)
    const body = extractBraceBlock(text, bodyStart)
    if (!/\b(?:BasicTextField|OutlinedTextField|TextField)\s*\(/.test(body)) continue
    assert.ok(
      callHeader.includes('skipPartiallyExpanded = true'),
      `Android UI (${entry}): ModalBottomSheet containing a text field must use rememberModalBottomSheetState(skipPartiallyExpanded = true)`,
    )
    assert.ok(
      body.includes('WindowInsets.ime') || body.includes('imePadding()'),
      `Android UI (${entry}): ModalBottomSheet containing a text field must apply WindowInsets.ime or imePadding()`,
    )
    const lazyRe = /Lazy(?:Column|VerticalGrid)\s*\(/g
    let lm
    while ((lm = lazyRe.exec(body)) !== null) {
      let ld = 0
      let lEnd = -1
      for (let i = lm.index + lm[0].length - 1; i < body.length; i++) {
        if (body[i] === '(') ld++
        else if (body[i] === ')') {
          ld--
          if (ld === 0) { lEnd = i + 1; break }
        }
      }
      if (lEnd < 0) continue
      const lazyArgs = body.slice(lm.index, lEnd)
      assert.doesNotMatch(
        lazyArgs,
        /\.height\s*\(\s*\d+\.dp\s*\)/,
        `Android UI (${entry}): ModalBottomSheet containing a text field must not hardcode fixed .height(N.dp) on LazyColumn/LazyVerticalGrid (use weight/heightIn so keyboard does not cover results)`,
      )
    }
  }
}

// 14. Android Zenhook Error Reporter guardrail: crashes, voice, E2EE & push errors must route through
//     server-side `/api/report` (never embedding any direct zenhook.dev webhook URL in the APK).
const androidMainDir = join(ROOT, 'clients/android/app/src/main')
const androidErrorReporter = readFileSync(join(androidMainDir, 'java/gg/rooftop/Rooftop/core/net/AndroidErrorReporter.kt'), 'utf8')
const androidAppClass = readFileSync(join(androidMainDir, 'java/gg/rooftop/Rooftop/RooftopApplication.kt'), 'utf8')
const androidErrManifest = readFileSync(join(androidMainDir, 'AndroidManifest.xml'), 'utf8')
assert.ok(androidErrorReporter.includes('/api/report'), 'AndroidErrorReporter.kt must route errors through server-side /api/report')
assert.ok(androidErrorReporter.includes('android-native'), 'AndroidErrorReporter.kt must tag reports with system=android-native')
assert.ok(androidAppClass.includes('AndroidErrorReporter.init'), 'RooftopApplication.kt must initialize AndroidErrorReporter on startup')
assert.ok(androidErrManifest.includes('android:name=".RooftopApplication"'), 'AndroidManifest.xml must register .RooftopApplication')
for (const rel of readdirSync(androidMainDir, { recursive: true, encoding: 'utf8' })) {
  if (!/\.(?:kt|java|xml|json)$/i.test(rel)) continue
  const content = readFileSync(join(androidMainDir, rel), 'utf8')
  assert.doesNotMatch(
    content,
    /zenhook\.dev/i,
    `Android APK source (${rel}) must never embed a direct zenhook.dev webhook URL (route through /api/report)`,
  )
}

// 15. Open-core versioning, 4-platform PROTOCOL sync & contributor governance guardrails
const syncedVersion = checkVersionSync(ROOT)
assert.match(
  androidGradle,
  /versionCode\s+rooftopNumber\s*\+\s*1000/,
  'clients/android/app/build.gradle must derive monotonic versionCode = rooftopNumber + 1000 from package.json',
)
assert.match(
  androidGradle,
  /versionName\s+"\$rooftopNumber"/,
  'clients/android/app/build.gradle must derive versionName = "$rooftopNumber" from package.json',
)

// 4-platform wire PROTOCOL constant lock (never bump PROTOCOL on a single platform; use additive optional fields instead)
const tsProtocol = Number(tsProto.match(/^export const PROTOCOL = (\d+)/m)?.[1])
const rsProtocolMod = readFileSync(join(ROOT, 'clients/desktop/crates/rooftop-core/src/protocol/mod.rs'), 'utf8')
const rsProtocol = Number(rsProtocolMod.match(/^pub const PROTOCOL:\s*u32\s*=\s*(\d+);/m)?.[1])
const iosProtocol = Number(iosModels.match(/public static let protocolVersion:\s*Int\s*=\s*(\d+)/)?.[1])
const androidModels = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/core/model/Models.kt'), 'utf8')
const androidProtocol = Number(androidModels.match(/^const val ROOFTOP_PROTOCOL\s*=\s*(\d+)/m)?.[1])
assert.ok(Number.isInteger(tsProtocol) && tsProtocol >= 1, 'shared/protocol.ts must export integer PROTOCOL')
assert.equal(rsProtocol, tsProtocol, `Rust PROTOCOL (${rsProtocol}) != shared/protocol.ts PROTOCOL (${tsProtocol})`)
assert.equal(iosProtocol, tsProtocol, `iOS protocolVersion (${iosProtocol}) != shared/protocol.ts PROTOCOL (${tsProtocol})`)
assert.equal(androidProtocol, tsProtocol, `Android ROOFTOP_PROTOCOL (${androidProtocol}) != shared/protocol.ts PROTOCOL (${tsProtocol})`)

// Zero GitHub Actions + required PR checklist & CODEOWNERS + zero stale Capacitor/OTA doc claims
assert.ok(!existsSync(join(ROOT, '.github/workflows')), '.github/workflows must not exist (this repository does not use GitHub Actions)')
assert.ok(existsSync(join(ROOT, '.github/PULL_REQUEST_TEMPLATE.md')), '.github/PULL_REQUEST_TEMPLATE.md must exist to enforce contributor rules on PRs')
assert.ok(existsSync(join(ROOT, '.github/CODEOWNERS')), '.github/CODEOWNERS must exist to lock release, protocol, and crypto ownership')
for (const docPath of ['README.md', '.github/CONTRIBUTING.md', 'AGENTS.md']) {
  const text = readFileSync(join(ROOT, docPath), 'utf8')
  assert.doesNotMatch(
    text,
    /Capacitor mobile shells|\bMobile OTA\b|\bcap sync\b/i,
    `${docPath} must reflect native iOS (SwiftUI) and Android (Kotlin/Compose) apps, not legacy Capacitor or Mobile OTA`,
  )
}

// 16. Cross-platform text formatting & persona.style anti-divergence guardrail (Web, Desktop, Android, iOS)
const textStyleContract = JSON.parse(readFileSync(join(ROOT, 'shared/text-style-contract.json'), 'utf8'))
const formatCasesJson = JSON.parse(readFileSync(join(ROOT, 'shared/format.cases.json'), 'utf8'))
assert.ok(Array.isArray(formatCasesJson) && formatCasesJson.length >= 30, 'shared/format.cases.json must keep canonical markdown test cases')
assert.equal(textStyleContract.markdown.forbidMaskedLinks, true, 'masked [text](url) links must stay forbidden across all 4 platforms')
const textStylePlatformFiles = {
  ts: readFileSync(join(ROOT, 'shared/profiles.ts'), 'utf8'),
  rust: readFileSync(join(ROOT, 'clients/desktop/crates/rooftop-core/src/profiles.rs'), 'utf8'),
  android: readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/core/text/RooftopChatStyle.kt'), 'utf8'),
  ios: readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Core/RooftopChatStyle.swift'), 'utf8'),
}
for (const [plat, src] of Object.entries(textStylePlatformFiles)) {
  for (const f of textStyleContract.fonts) assert.ok(src.includes(`"${f.id}"`) || src.includes(`'${f.id}'`), `${plat} missing ChatFont ${f.id}`)
  for (const m of textStyleContract.colorModes) assert.ok(src.includes(`"${m.id}"`) || src.includes(`'${m.id}'`), `${plat} missing ChatColorMode ${m.id}`)
  for (const fr of textStyleContract.frames) {
    assert.ok(src.includes(`"${fr.id}"`) || src.includes(`'${fr.id}'`), `${plat} missing ChatFrame ${fr.id}`)
    if (fr.open) assert.ok(src.includes(`"${fr.open}"`) || src.includes(`'${fr.open}'`), `${plat} missing frame open glyph for ${fr.id}`)
    if (fr.close) assert.ok(src.includes(`"${fr.close}"`) || src.includes(`'${fr.close}'`), `${plat} missing frame close glyph for ${fr.id}`)
  }
  for (const pr of textStyleContract.presets) {
    assert.ok(src.includes(`"${pr.id}"`) || src.includes(`'${pr.id}'`), `${plat} missing StylePreset ${pr.id}`)
  }
}
const webMsgTextGate = readFileSync(join(ROOT, 'clients/web/app/chat/message-text.ts'), 'utf8')
assert.ok(webMsgTextGate.includes('renderMessageBody('), 'Web clients/web/app/chat/message-text.ts must render via canonical renderMessageBody()')
assert.ok(!webMsgTextGate.includes("!(styleView === 'full' && hasExpressiveStyle(persona?.style))"), 'Web must never bypass Markdown when persona.style is active')
assert.doesNotMatch(
  readFileSync(join(ROOT, 'clients/web/app/settings/profile.css'), 'utf8'),
  /\.cs-font-impact[^}]*text-transform:\s*uppercase/,
  'Web .cs-font-impact must not force text-transform: uppercase (diverges from Desktop/Android/iOS)',
)
assert.ok(androidChatScreens.includes('RooftopMessageText(') && androidChatScreens.includes('ChatStyleSheet('), 'Android ChatScreens.kt must use canonical RooftopMessageText & ChatStyleSheet')
assert.doesNotMatch(androidChatScreens, /\bText\(\s*text\s*=\s*msg\.text\b/, 'Android ChatScreens.kt must never render raw unformatted msg.text')
const iosChatViewGate = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift'), 'utf8')
assert.ok(iosChatViewGate.includes('RooftopMessageTextView(') && iosChatViewGate.includes('ChatStyleSheetView('), 'iOS ChatView.swift must use canonical RooftopMessageTextView & ChatStyleSheetView')
assert.ok(!iosChatViewGate.includes('AttributedString(markdown:'), 'iOS ChatView.swift must not use Apple CommonMark AttributedString(markdown:) (breaks __underline__ and masks links)')
assert.ok(readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/components/RooftopMessageText.kt'), 'utf8').includes('messageLinks('), 'Android messages must find their links with messageLinks() (shows the real site)')
assert.ok(readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/RooftopMessageTextView.swift'), 'utf8').includes('MessageLinks.find('), 'iOS messages must find their links with MessageLinks.find()')
for (const contractTestFile of [
  'shared/text-style-contract.test.ts',
  'clients/desktop/crates/rooftop-core/src/format/tests.rs',
  'clients/android/app/src/test/java/gg/rooftop/Rooftop/TextStyleContractTest.kt',
  'clients/ios/App/RooftopApp/Tests/RooftopAppTests/TextStyleContractTests.swift',
]) {
  assert.ok(existsSync(join(ROOT, contractTestFile)), `missing cross-platform text/style contract test: ${contractTestFile}`)
}
// Cross-platform inline composer style guard: never reintroduce a separate Preview bar above the writing box.
assert.ok(
  !readFileSync(join(ROOT, 'clients/desktop/src/ui/room/composer/mod.rs'), 'utf8').includes('composer-style-preview'),
  'Desktop composer must render active Aa styles inline inside ChatInputView, never in a separate preview bar',
)
assert.ok(
  !readFileSync(join(ROOT, 'clients/web/app/friends/profile.ts'), 'utf8').includes('draft-style-preview')
    && !readFileSync(join(ROOT, 'clients/web/app/chat/composer.css'), 'utf8').includes('draft-style-preview'),
  'Web composer must render active Aa styles inline inside .say-field, never in a separate preview bar',
)
assert.ok(
  readFileSync(join(ROOT, 'clients/desktop/src/ui/composer.rs'), 'utf8').includes('build_composer_highlights'),
  'Desktop ChatInputView must apply build_composer_highlights inline',
)
assert.ok(
  androidChatScreens.includes('composerStyleVisualTransformation('),
  'Android ChatScreens.kt must apply composerStyleVisualTransformation inline inside BasicTextField',
)
assert.ok(
  iosChatViewGate.includes('ComposerInlineStyle('),
  'iOS ChatView.swift must pass ComposerInlineStyle inline into PasteAwareTextView',
)

// 17. Open-source REUSE 3.3 licensing, explicit server/worker commercial grant & self-hosting deploy layout guardrail
const reuseToml = readFileSync(join(ROOT, 'REUSE.toml'), 'utf8')
const declaredSpdx = new Set()
for (const m of reuseToml.matchAll(/SPDX-License-Identifier\s*=\s*"([^"]+)"/g)) {
  for (const token of m[1].split(/\s+(?:AND|OR|WITH)\s+/i)) {
    const id = token.replace(/[()]/g, '').trim()
    if (id) declaredSpdx.add(id)
  }
}
assert.ok(declaredSpdx.size >= 2, 'REUSE.toml must declare SPDX license identifiers')
for (const id of declaredSpdx) {
  const licPath = join(ROOT, 'LICENSES', `${id}.txt`)
  assert.ok(existsSync(licPath) && readFileSync(licPath, 'utf8').trim().length > 100, `REUSE 3.3 missing license text: LICENSES/${id}.txt`)
}
for (const staleRoot of ['LICENSE-APACHE', 'LICENSE-AGPL', 'docker-compose.selfhost.yml', 'Caddyfile.selfhost', 'Dockerfile', 'wrangler.media.jsonc']) {
  assert.ok(!existsSync(join(ROOT, staleRoot)), `stale root file reappeared (belongs in LICENSES/, deploy/, or worker/): ${staleRoot}`)
}
const deployCompose = readFileSync(join(ROOT, 'deploy/docker-compose.yml'), 'utf8')
const deployBuildCompose = readFileSync(join(ROOT, 'deploy/docker-compose.build.yml'), 'utf8')
assert.ok(existsSync(join(ROOT, 'deploy/Dockerfile')), 'deploy/Dockerfile must exist for deploy/docker-compose.build.yml')
assert.ok(existsSync(join(ROOT, 'deploy/Caddyfile')), 'deploy/Caddyfile must exist')
assert.ok(existsSync(join(ROOT, 'deploy/.env.example')), 'deploy/.env.example must exist')
assert.match(deployCompose, /image:\s*ghcr\.io\/rooftop-gg\/rooftop:/, 'deploy/docker-compose.yml must pull the prebuilt ghcr.io/rooftop-gg/rooftop image')
assert.match(deployBuildCompose, /context:\s*\.\./, 'deploy/docker-compose.build.yml must build with context: .. (repo root)')
assert.match(deployBuildCompose, /dockerfile:\s*deploy\/Dockerfile/, 'deploy/docker-compose.build.yml must reference deploy/Dockerfile')
assert.ok(deployCompose.includes('./Caddyfile:/etc/caddy/Caddyfile:ro'), 'deploy/docker-compose.yml must mount ./Caddyfile')
const mediaWrangler = readFileSync(join(ROOT, 'worker/wrangler.media.jsonc'), 'utf8')
assert.match(mediaWrangler, /"main":\s*"media\.ts"/, 'worker/wrangler.media.jsonc must point to relative "main": "media.ts"')
const prTemplate = readFileSync(join(ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8')
const contributingDoc = readFileSync(join(ROOT, '.github/CONTRIBUTING.md'), 'utf8')
assert.match(prTemplate, /Server\/worker dual commercial grant[\s\S]*AGPL-3\.0-only[\s\S]*transferable commercial license/, '.github/PULL_REQUEST_TEMPLATE.md must require explicit server/worker dual commercial grant confirmation')
assert.doesNotMatch(contributingDoc, /may ask you to confirm this grant/i, 'CONTRIBUTING.md must require explicit on-PR confirmation for server/worker contributions, never optional "may ask"')
assert.match(contributingDoc, /Mandatory on-PR confirmation/i, 'CONTRIBUTING.md must document mandatory on-PR confirmation for server/worker commercial grant')
const rootGitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8')
const androidGitignore = readFileSync(join(ROOT, 'clients/android/.gitignore'), 'utf8')
assert.match(rootGitignore, /^clients\/android\/app\/google-services\.json$/m, '.gitignore must ignore clients/android/app/google-services.json')
assert.match(androidGitignore, /^google-services\.json$/m, 'clients/android/.gitignore must ignore google-services.json')
if (existsSync(join(ROOT, '.git'))) {
  let trackedFirebase = ''
  try {
    trackedFirebase = execFileSync('git', ['-C', ROOT, 'ls-files', '--', 'clients/android/app/google-services.json'], { encoding: 'utf8' }).trim()
  } catch { /* ignore when git unavailable */ }
  assert.equal(trackedFirebase, '', 'clients/android/app/google-services.json must never be tracked in git (inject at release time)')
}
assert.match(reuseToml, /path\s*=\s*"clients\/desktop\/crates\/zenhook-feedback\/\*\*"[\s\S]*?SPDX-License-Identifier\s*=\s*"MIT"/, 'REUSE.toml must align clients/desktop/crates/zenhook-feedback/** with its MIT Cargo.toml license')
assert.doesNotMatch(readFileSync(join(ROOT, 'clients/desktop/crates/rooftop-crypto/Cargo.toml'), 'utf8'), /\bSOTA\s+20\d\d\b/i, 'clients/desktop/crates/rooftop-crypto/Cargo.toml description must stay technical without marketing buzzwords')

// Verify every third-party font and vendored patch crate has an explicit matching annotation in REUSE.toml
const reuseAnnotations = [...reuseToml.matchAll(/\[\[annotations\]\]([\s\S]*?)(?=\n\[\[annotations\]\]|\s*$)/g)].map((m) => {
  const block = m[1]
  const spdx = block.match(/SPDX-License-Identifier\s*=\s*"([^"]+)"/)?.[1] || ''
  const arrMatch = block.match(/path\s*=\s*\[([\s\S]*?)\]/)
  const paths = arrMatch
    ? [...arrMatch[1].matchAll(/"([^"]+)"/g)].map((p) => p[1])
    : [block.match(/path\s*=\s*"([^"]+)"/)?.[1]].filter(Boolean)
  return { paths, spdx }
})
const globToRe = (glob) => new RegExp(
  `^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '::DOUBLE::').replace(/\*/g, '[^/]*').replace(/::DOUBLE::/g, '.*')}$`,
)
const oflGlobs = reuseAnnotations.filter((a) => a.spdx === 'OFL-1.1').flatMap((a) => a.paths.map(globToRe))
if (existsSync(join(ROOT, '.git'))) {
  const trackedFonts = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .filter((f) => /\.(?:ttf|otf|woff|woff2)$/i.test(f) && f !== 'clients/desktop/assets/fonts/rooftop-emoji.ttf')
  assert.ok(trackedFonts.length >= 15, 'expected tracked third-party font files to audit against REUSE.toml')
  for (const fontRel of trackedFonts) {
    assert.ok(oflGlobs.some((re) => re.test(fontRel)), `third-party font missing explicit OFL-1.1 annotation in REUSE.toml: ${fontRel}`)
  }
}
for (const ent of readdirSync(join(ROOT, 'clients/desktop/patches'), { withFileTypes: true })) {
  if (!ent.isDirectory()) continue
  const cargoPath = join(ROOT, 'clients/desktop/patches', ent.name, 'Cargo.toml')
  if (!existsSync(cargoPath)) continue
  const expectedLic = readFileSync(cargoPath, 'utf8').match(/^license\s*=\s*"([^"]+)"/m)?.[1]
  assert.ok(expectedLic, `vendored patch crate missing license in Cargo.toml: clients/desktop/patches/${ent.name}`)
  const patchGlob = `clients/desktop/patches/${ent.name}/**`
  const ann = reuseAnnotations.find((a) => a.paths.includes(patchGlob))
  assert.ok(ann, `vendored patch crate missing explicit REUSE.toml annotation: ${patchGlob}`)
  assert.equal(ann.spdx, expectedLic, `REUSE.toml license (${ann.spdx}) != Cargo.toml license (${expectedLic}) for ${patchGlob}`)
}

// 18. Repository client layout guardrail (all 5 clients live under clients/, never at root)
for (const legacyClient of ['src', 'native', 'ios', 'android', 'cli']) {
  assert.ok(!existsSync(join(ROOT, legacyClient)), `legacy top-level client directory reappeared at root: ${legacyClient}/ (belongs in clients/)`)
}
for (const clientDir of ['clients/web', 'clients/desktop', 'clients/ios', 'clients/android', 'clients/cli']) {
  assert.ok(existsSync(join(ROOT, clientDir)), `missing canonical client directory: ${clientDir}/`)
}

// 19. Prebuilt crypto binary provenance, zero unlisted binaries & Android static serif font guardrail
const ALLOWLISTED_TRACKED_BINARIES = new Set([
  'clients/web/runtime/crypto/wasm/rooftop_crypto_bg.wasm',
  'clients/android/app/src/main/jniLibs/arm64-v8a/librooftop_crypto.so',
  'clients/android/app/src/main/jniLibs/x86_64/librooftop_crypto.so',
])
for (const [label, dirRel, requiredFiles] of [
  ['WASM crypto', 'clients/web/runtime/crypto/wasm', ['rooftop_crypto_bg.wasm', 'rooftop_crypto.js', 'rooftop_crypto.d.ts', 'rooftop_crypto_bg.wasm.d.ts']],
  ['Android JNI crypto', 'clients/android/app/src/main/jniLibs', ['arm64-v8a/librooftop_crypto.so', 'x86_64/librooftop_crypto.so']],
]) {
  const infoPath = join(ROOT, dirRel, 'BUILD_INFO.json')
  assert.ok(existsSync(infoPath), `missing ${label} provenance manifest: ${dirRel}/BUILD_INFO.json`)
  if (dirRel === 'clients/web/runtime/crypto/wasm') {
    const wasmNotices = join(ROOT, dirRel, 'THIRD-PARTY-LICENSES.txt')
    assert.ok(existsSync(wasmNotices) && statSync(wasmNotices).size > 200, `missing committed WASM crypto notices: ${dirRel}/THIRD-PARTY-LICENSES.txt`)
  }
  const info = JSON.parse(readFileSync(infoPath, 'utf8'))
  assert.equal(info.source_crate, 'clients/desktop/crates/rooftop-crypto', `${dirRel}/BUILD_INFO.json must point to clients/desktop/crates/rooftop-crypto`)
  assert.equal(info.locked, true, `${dirRel}/BUILD_INFO.json must require --locked builds`)
  for (const rel of requiredFiles) {
    const expected = info.sha256?.[rel]
    assert.match(expected || '', /^[0-9a-f]{64}$/, `${dirRel}/BUILD_INFO.json missing sha256 for ${rel}`)
    assert.equal(sha256File(`${dirRel}/${rel}`), expected, `${label} binary drift vs BUILD_INFO.json: ${dirRel}/${rel}`)
  }
}
if (existsSync(join(ROOT, '.git'))) {
  let trackedFiles = []
  try {
    trackedFiles = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8', maxBuffer: 1 << 26 })
      .split('\n')
      .filter(Boolean)
  } catch { /* ignore when git unavailable */ }
  const trackedBins = trackedFiles.filter((f) => /\.(?:wasm|so|dylib|dll|exe|a)$/i.test(f))
  const unexpectedBins = trackedBins.filter((f) => !ALLOWLISTED_TRACKED_BINARIES.has(f))
  assert.deepEqual(unexpectedBins, [], 'unexpected compiled binaries tracked in git (must be built from source or allowlisted with reproducible BUILD_INFO.json)')
  const junkFiles = trackedFiles.filter((f) => /(?:^|\/)__pycache__\/|\.(?:pyc|pyo|orig)$/i.test(f))
  assert.deepEqual(junkFiles, [], 'unexpected Python bytecode or .orig leftover files tracked in git')
}
for (const clientSrcDir of ['clients/web/app', 'clients/web/runtime', 'clients/desktop/src', 'clients/desktop/crates']) {
  const absDir = join(ROOT, clientSrcDir)
  for (const rel of readdirSync(absDir, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(?:ts|js|rs)$/i.test(rel) || /\.test\.ts$/i.test(rel)) continue
    const content = readFileSync(join(absDir, rel), 'utf8')
    assert.doesNotMatch(
      content,
      /\btrackZenhook\b|https?:\/\/(?:[^/\s"']+\.)?zenhook\.dev\b/i,
      `client source (${clientSrcDir}/${rel}) must not reference trackZenhook or hardcode zenhook.dev URLs`,
    )
  }
}
const androidSerifBytes = statSync(join(ROOT, 'clients/android/app/src/main/res/font/noto_serif_display.ttf')).size
assert.ok(androidSerifBytes < 550_000, `clients/android/app/src/main/res/font/noto_serif_display.ttf is ${androidSerifBytes} B (expected static Regular < 550 KB, never full variable font)`)

// 20. Cross-platform SOTA 2026 scroll stability guardrails (Web, Desktop GPUI, iOS SwiftUI, Android Compose)
const scrollContract = JSON.parse(readFileSync(join(ROOT, 'shared/scroll-contract.json'), 'utf8'))
assert.ok(Array.isArray(scrollContract.cases) && scrollContract.cases.length >= 13, 'shared/scroll-contract.json must define >= 13 canonical cross-platform scroll cases')
for (const contractTestFile of [
  'shared/scroll-session.test.ts',
  'clients/desktop/src/ui/chat_bench/scroll_stability.rs',
  'clients/ios/App/RooftopApp/Tests/RooftopAppTests/ChatScrollLogicTests.swift',
  'clients/android/app/src/test/java/gg/rooftop/Rooftop/ScrollStabilityContractTest.kt',
  'tests/scroll-stability.mjs',
]) {
  assert.ok(existsSync(join(ROOT, contractTestFile)), `missing cross-platform scroll stability test: ${contractTestFile}`)
}
const webViewportScroll = readFileSync(join(ROOT, 'clients/web/app/shell/viewport-scroll.ts'), 'utf8')
assert.ok(webViewportScroll.includes('withProgrammaticScroll') && webViewportScroll.includes('trackSurfaceScroll'), 'Web must centralize programmatic/surface scroll guards in viewport-scroll.ts')
const webJumpGuard = readFileSync(join(ROOT, 'clients/web/app/chat/jump-guard.ts'), 'utf8')
assert.ok(webJumpGuard.includes('getCurrentScope'), 'Web createJumpSettle must validate live conversation scope before recentering')
const webLinesCss = readFileSync(join(ROOT, 'clients/web/app/chat/lines.css'), 'utf8')
assert.ok(webLinesCss.includes('overflow-anchor: none'), 'Web #lines must set overflow-anchor: none to prevent browser scroll anchoring fights')
assert.ok(webLinesCss.includes('scrollbar-gutter: stable'), 'Web desktop #lines must reserve scrollbar-gutter: stable')
const desktopScrollRs = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/chat/scroll.rs'), 'utf8')
assert.ok(desktopScrollRs.includes('.measure_all()') && desktopScrollRs.includes('with_uniform_item_height'), 'Desktop GPUI sync_chat_list must pre-measure or seed uniform height so Frame 1 thumb never jumps')
const desktopScrollbarRs = readFileSync(join(ROOT, 'clients/desktop/src/ui/scrollbar.rs'), 'utf8')
assert.ok(desktopScrollbarRs.includes('is_user_scroll_delta') && desktopScrollbarRs.includes('reset_all_scrollbar_interactions'), 'Desktop overlay scrollbar must suppress reveal on programmatic resets/clamps and clear hover/drag on switch')
const desktopComposerRs = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/chat/composer.rs'), 'utf8')
assert.ok(!desktopComposerRs.includes('this.chat_list.scroll_to_end()') && !desktopComposerRs.includes('self.chat_list.scroll_to_end()'), 'Desktop must never call chat_list.scroll_to_end() on render frames (causes viewport overshoot)')
for (const iosNavHost of [
  'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Home/HomeView.swift',
  'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Messages/MessagesView.swift',
  'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServersView.swift',
]) {
  const iosSrc = readFileSync(join(ROOT, iosNavHost), 'utf8')
  assert.ok(iosSrc.includes('ChatView(destination: dest)') && iosSrc.includes('.id(dest.id)'), `${iosNavHost} must scope ChatView identity with .id(dest.id)`)
}
const iosServersSrc = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Servers/ServersView.swift'), 'utf8')
assert.ok(iosServersSrc.includes('.id(app.selectedSpaceSlug)'), 'iOS ServersView must scope channel ScrollView identity with .id(app.selectedSpaceSlug)')
const iosChatSrc = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift'), 'utf8')
assert.ok(!/DispatchQueue\.main\.asyncAfter[\s\S]{0,180}proxy\.scrollTo/.test(iosChatSrc), 'iOS ChatView must never use uncancellable DispatchQueue.main.asyncAfter for proxy.scrollTo')
const androidAppSrc = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt'), 'utf8')
assert.ok(androidAppSrc.includes('rememberSaveableStateHolder()') && androidAppSrc.includes('SaveableStateProvider('), 'Android RooftopApp must preserve 4-tab scroll positions via rememberSaveableStateHolder')
const androidChatSrc = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt'), 'utf8')
assert.ok(androidChatSrc.includes('key(conversationKey) { rememberLazyListState() }'), 'Android ChatScreens must scope rememberLazyListState() to conversationKey')
assert.ok(!/LaunchedEffect\s*\([^)]*listState\.firstVisibleItemIndex/.test(androidChatSrc), 'Android ChatScreens must never put listState.firstVisibleItemIndex in LaunchedEffect keys')
const androidServersSrc = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt'), 'utf8')
assert.ok(androidServersSrc.includes('key(sp.slug) { rememberLazyListState() }'), 'Android ServersScreen must scope channel LazyListState to sp.slug')

// 21. Cross-platform SOTA 2026 zero-reload & non-blocking UI-thread screen-switch guardrails
const webWindowCss = readFileSync(join(ROOT, 'clients/web/app/shell/window.css'), 'utf8')
assert.ok(webWindowCss.includes('html.sober .ui > *, html.sober .col > *, html.sober .bar, html.sober .col { transition: none }'), 'Web html.sober must disable legacy 500ms root container transitions')
const webSettingsCss = readFileSync(join(ROOT, 'clients/web/app/settings/layout.css'), 'utf8')
assert.ok(!/html\.sober #settings:not\(\[hidden\]\)\s*\{\s*animation:\s*sober-fade/.test(webSettingsCss), 'Web #settings must swap at 0ms without sober-fade flash')
const webChatLines = readFileSync(join(ROOT, 'clients/web/app/chat/chat-lines.ts'), 'utf8')
assert.ok(webChatLines.includes('resetThreadDomCache') && webChatLines.includes('threadDomLru'), 'Web chat-lines must keep a bounded LRU thread DOM cache cleared on sign-out')
const webContactBook = readFileSync(join(ROOT, 'clients/web/app/spaces/contact-book.ts'), 'utf8')
assert.ok(webContactBook.includes('canToggleRoomInPlace') && webContactBook.includes('cbTopEls'), 'Web contact-book must preserve server card, user dock, and room rows in place across channel switches')
const webSpaceRail = readFileSync(join(ROOT, 'clients/web/app/spaces/space-rail.ts'), 'utf8')
assert.ok(webSpaceRail.includes('lastSpaceRailStructureSig') && webSpaceRail.includes('data-rail-key'), 'Web space-rail must toggle active highlights in place without tearing down server icons')
const desktopRenderRs = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/render/mod.rs'), 'utf8')
assert.ok(!desktopRenderRs.includes('("view-fade",'), 'Desktop workspace wrapper must keep a stable element ID with zero view-fade teardown')
assert.ok(desktopScrollRs.includes('CHAT_LIST_LRU_CAP') && /CHAT_MEASURE_ALL_CAP:\s*usize\s*=\s*(?:[0-9]|1[0-9]|2[0-4])\b/.test(desktopScrollRs), 'Desktop sync_chat_list must cache ListState in bounded LRU and cap eager measure_all to <= 24 rows')
const desktopConnectRs = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/connect.rs'), 'utf8')
assert.ok(desktopConnectRs.includes('SpaceDiskCacheLoaded') && desktopConnectRs.includes('prewarm_space_disk_caches'), 'Desktop space switches must read disk caches off the UI thread and prewarm recent spaces')
const iosAppModelSrc = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/State/AppModel.swift'), 'utf8')
assert.ok(iosAppModelSrc.includes('scheduleAsyncSpaceHydrate(') && iosAppModelSrc.includes('loadChannelMessagesAsync(') && iosAppModelSrc.includes('loadDMMessagesAsync('), 'iOS AppModel must load uncached spaces and messages asynchronously off MainActor')
assert.ok(!iosAppModelSrc.includes('localCache?.loadSpace(serverURL: serverURL)'), 'iOS AppModel.show must never block MainActor on synchronous localCache?.loadSpace')
const iosRootSrc = readFileSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/RootView.swift'), 'utf8')
assert.ok(iosRootSrc.includes('struct RootTopOverlays'), 'iOS RootView must isolate top overlays from TabView')
assert.ok(androidAppSrc.includes('keepMountedWhenHidden(inTabbedScaffold)') && androidAppSrc.includes('keepMountedWhenHidden(tab == ui.selectedTab)'), 'Android RooftopApp must keep the 4-tab Scaffold and visited tabs mounted across chat and tab switches')
const androidVmSrc = readFileSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt'), 'utf8')
assert.ok(androidVmSrc.includes('scheduleAsyncSpaceHydrate(') && androidVmSrc.includes('prewarmRecentSpacesAsync(') && androidVmSrc.includes('HOME_REFRESH_MIN_AGE_MS'), 'Android RooftopViewModel must hydrate/prewarm spaces on Dispatchers.IO and throttle Home tab refreshes')
assert.ok(!androidVmSrc.includes('?: hydrateSpaceFromDisk('), 'Android selectSpace must never run hydrateSpaceFromDisk synchronously on the Main thread')

console.log(`ok: web/parity/protocol(v${tsProtocol})/version(${syncedVersion.number})/modal/mobile-settings/doc-independence/privacy/fanout/graphic-assets/android-ime/android-errors/text-style/reuse-opensource/scroll-stability/snappy-switches gate passed (${manifest.features.length} parity features verified)`)
