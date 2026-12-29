import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import ts from 'typescript'
import { buildAdminBundle, renderAuthenticatedAdminHtml, STATIC_ADMIN_CSP } from './bundle'
import { ADMIN_EXTRA_LOCALES, ADMIN_LANG_CATALOGS, ADMIN_LOCALES } from './i18n'
import { DOOR_ICONS, PAGE_ICONS } from './icons'
import { ROOFTOP_FAVICON_SVG } from './look'

const bundle = buildAdminBundle()
const { doorHtml, doorCss, doorJs, doorHash, appHtml, css, js, hash } = bundle

test('the public admin sign-in door holds zero inline scripts, zero admin shell markup, and zero internal admin scripts', () => {
  expect(doorHtml).not.toMatch(/\son[a-z]+=\\?["']/)
  expect(doorHtml).not.toMatch(/<script(?![^>]*\bsrc="\/admin\/door\.js\?v=)/)
  expect(doorHtml).toContain(`<link rel="stylesheet" href="/admin/door.css?v=${doorHash}">`)
  expect(doorHtml).toContain(`<script defer src="/admin/door.js?v=${doorHash}"></script>`)
  expect(doorHtml).not.toContain('id="shell"')
  expect(doorHtml).not.toContain('class="nav-btn"')
  expect(doorHtml).not.toContain('admin-app-tpl')
  expect(doorHtml).not.toContain('/admin/admin.js')
  expect(doorHtml).not.toContain('/admin/ext.js')
  expect(() => new Function(doorJs)).not.toThrow()
  expect(doorJs).toContain('/api/admin/me')
  expect(doorJs).toContain('/api/admin/session')
  expect(doorJs).not.toContain('/api/admin/overview')
  expect(doorJs).toContain('/admin/door-lang/')
  // Public door translation catalogs stay strictly scoped to sign-in strings (never leaking admin shell keys).
  for (const code of ADMIN_EXTRA_LOCALES) {
    const subset = JSON.parse(bundle.doorLangs[code]) as Record<string, string>
    expect(Object.keys(subset).length).toBeGreaterThan(15)
    expect(Object.keys(subset).length).toBeLessThan(60)
    expect(subset['Sign in']).toBeTruthy()
    expect(subset['Shadowban']).toBeUndefined()
    expect(subset['Moderation']).toBeUndefined()
  }
})

test('the authenticated admin app HTML holds zero inline scripts, zero event attributes, and supports runtime extension injection', () => {
  expect(appHtml).not.toMatch(/\son[a-z]+=\\?["']/)
  expect(appHtml).not.toMatch(/<script(?![^>]*\bsrc="\/admin\/admin\.js\?v=)/)
  expect(appHtml).toContain(`<link rel="stylesheet" href="/admin/admin.css?v=${hash}">`)
  expect(appHtml).toContain(`<script defer src="/admin/admin.js?v=${hash}"></script>`)
  expect(appHtml).not.toContain('/admin/ext.js')
  expect(STATIC_ADMIN_CSP).toContain("script-src 'self'")
  expect(STATIC_ADMIN_CSP).not.toContain('unsafe-inline\'; script')

  const withExt = renderAuthenticatedAdminHtml(bundle, {
    hash: 'ext1234567',
    css: '.ext-test { color: red; }',
    js: 'window.__rooftopAdmin.registerTab("custom", { load: async () => {} });',
    navHtml: '<button class="nav-btn" data-tab="custom">Custom</button>',
    panelsHtml: '<section class="tab" id="tab-custom"></section>',
    modalsHtml: '<div class="modal-bg" id="custom-modal"></div>',
  })
  expect(withExt).toContain('<link rel="stylesheet" href="/admin/ext.css?v=ext1234567">')
  expect(withExt).toContain('<script defer src="/admin/ext.js?v=ext1234567"></script>')
  expect(withExt).toContain('id="tab-custom"')
  expect(withExt).toContain('id="custom-modal"')
})

test('every icon the door and app pages ask for is drawn on them', () => {
  const doorAsked = [...doorHtml.matchAll(/href="#i-([a-z0-9-]+)"/g), ...doorJs.matchAll(/#i-([a-z0-9-]+)/g)].map((m) => m[1]!)
  expect(doorAsked.length).toBeGreaterThanOrEqual(4)
  expect(doorAsked.filter((name) => !(DOOR_ICONS as readonly string[]).includes(name))).toEqual([])
  expect(doorHtml).not.toContain('undefined</symbol>')

  const combined = `${appHtml}\n${js}`
  const asked = [
    ...combined.matchAll(/href="#i-([a-z0-9-]+)"/g),
    ...combined.matchAll(/\b(?:ico|h3|empty|rowHead|group)\("([a-z0-9-]+)"/g),
    ...combined.matchAll(/icon: "([a-z0-9-]+)"/g),
  ].map((m) => m[1]!)
  expect(asked.length).toBeGreaterThan(40)
  expect(asked.filter((name) => !(PAGE_ICONS as readonly string[]).includes(name))).toEqual([])
  expect(appHtml).not.toContain('undefined</symbol>')
})

test('the authenticated admin script parses cleanly, uses no blocking browser dialogs, and exposes extension hooks', () => {
  expect(() => new Function(js)).not.toThrow()
  expect(js).not.toMatch(/[^.\w](?:prompt|confirm|alert)\(/)
  expect(js).toContain('/api/admin/me')
  expect(js).toContain('/api/admin/overview')
  expect(js).toContain('window.__rooftopAdmin')
  expect(js).toContain('registerTab(')
  expect(css).toContain('--accent: #6554FA')
  expect(css).toContain('.here-now {')
  expect(css).toContain('.down-now {')
  expect(css).toContain('.ava-xs {')
})

test('an address typed or followed while the page is open changes the screen, not only the first one', () => {
  expect(/addEventListener\("popstate", \(\) => \{ .*openAddress\(\); openAsked\(\)/.test(js)).toBe(true)
  expect(/addEventListener\("hashchange", \(\) => \{ .*openAddress\(\); openAsked\(\)/.test(js)).toBe(true)
  expect(js).toContain('adminPath')
  expect(js).toContain('history.pushState')
})

test('the sidebar scrolls only its navigation list while keeping brand and footer fixed', () => {
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
    expect(match).not.toBeNull()
    return match![1]!
  }
  expect(rule('.rail')).toContain('overflow: hidden')
  expect(rule('.rail')).not.toContain('overflow-y: auto')
  expect(rule('.brand')).toContain('flex-shrink: 0')
  expect(rule('.nav-links')).toContain('flex: 1')
  expect(rule('.nav-links')).toContain('min-height: 0')
  expect(rule('.nav-links')).toContain('overflow-y: auto')
  expect(rule('.nav-btn')).toContain('flex-shrink: 0')
  expect(rule('.rail-foot')).toContain('flex-shrink: 0')
})

test('the standalone instance admin sidebar keeps 4 flat entries with sub-tabs for all self-hosted screens', () => {
  const rail = appHtml.slice(appHtml.indexOf('<aside class="rail">'), appHtml.indexOf('</aside>'))
  expect(rail.match(/class="nav-btn"/g)?.length).toBe(4)
  expect(rail).not.toContain('nav-head')
  const coreTabs = ['home', 'users', 'reports', 'isolations', 'audio', 'live', 'nodes', 'roles', 'settings', 'audit']
  for (const tab of coreTabs) {
    expect(appHtml).toContain(`id="tab-${tab}"`)
    expect(appHtml).toContain(`data-tab="${tab}"`)
  }
  for (const studioTab of ['product', 'builds', 'usage', 'people', 'help']) {
    expect(appHtml).not.toContain(`id="tab-${studioTab}"`)
  }
  expect(js).toContain('tabTrigger(tab)')
  expect(js).toContain('syncNavGroups()')
  expect(js).toContain('asked.startsWith("user=") ? "users" : asked')
  expect(css).toContain('#tab-home { overflow: hidden; }')
  expect(appHtml).toContain('id="home-cockpit"')
})

test('user filters use custom icon dropdowns, enhanced search boxes, and skeleton loaders', () => {
  expect(appHtml).not.toMatch(/<select[^>]+id="place-filter"/)
  expect(appHtml).toContain('<div class="dd" id="place-filter"></div>')
  expect(css).toContain('@keyframes skel-shimmer')
  expect(js).toContain('function renderDropdown')
  expect(js).toContain('function initSearchBoxes')
})

test('the embedded /admin/favicon.svg matches the canonical Rooftop logomark', () => {
  const canonical = readFileSync(join(import.meta.dir, '../../../clients/web/public/assets/rooftop-logomark.svg'), 'utf8')
  expect(ROOFTOP_FAVICON_SVG.trim()).toBe(canonical.trim())
  expect(bundle.favicon.trim()).toBe(canonical.trim())
})

const unescapeHtml = (s: string): string => s
  .replaceAll('&quot;', '"')
  .replaceAll('&amp;', '&')
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .replaceAll('&#39;', "'")

const holesOf = (text: string): string => [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',')

function extractAdminI18n() {
  const keys = new Set<string>()
  const nonLiteralCalls: string[] = []
  const bareFrenchJs: string[] = []
  const bareFrenchHtml: string[] = []

  const FR_ACCENT = /[éèêëàâäîïôöùûüçÉÈÊËÀÂÄÎÏÔÖÙÛÜÇœŒ’]/
  for (const doc of [doorHtml, appHtml]) {
    for (const m of doc.matchAll(/\bdata-t[ptar]?="([^"]*)"/g)) {
      const val = unescapeHtml(m[1]!).trim()
      if (val) keys.add(val)
    }
    const bodyOnly = doc.slice(doc.indexOf('<body>')).replace(/<svg\b[\s\S]*?<\/svg>/g, '')
    for (const m of bodyOnly.matchAll(/<([a-z0-9-]+)([^>]*)>([^<]+)</gi)) {
      const [, tag, attrs, text] = m
      if (!text || !FR_ACCENT.test(text)) continue
      if (tag === 'script' || tag === 'style') continue
      if (!/\bdata-t="/.test(attrs!)) bareFrenchHtml.push(`<${tag}> ${text.trim().slice(0, 60)}`)
    }
    for (const m of bodyOnly.matchAll(/<([a-z0-9-]+)([^>]*)>/gi)) {
      const [, tag, attrs] = m
      for (const [attr, dataAttr] of [['placeholder', 'data-tp'], ['title', 'data-tt'], ['aria-label', 'data-ta']] as const) {
        const hit = new RegExp(`\\b${attr}="([^"]*)"`).exec(attrs!)
        if (hit && FR_ACCENT.test(hit[1]!) && !new RegExp(`\\b${dataAttr}="`).test(attrs!)) {
          bareFrenchHtml.push(`<${tag} ${attr}="${hit[1]!.slice(0, 60)}">`)
        }
      }
    }
  }

  for (const [name, src] of [['door.js', doorJs], ['admin.js', js]] as const) {
    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true)
    const trNodes = new Set<ts.Node>()
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const fn = node.expression.text
        if (fn === 'tr') {
          const [a0, a1] = node.arguments
          if (a0 && a1 && ts.isStringLiteralLike(a0) && ts.isStringLiteralLike(a1)) {
            trNodes.add(a0); trNodes.add(a1)
            keys.add(a1.text)
          } else if (node.getText(sf) !== 'tr(fr, en, numVal)') {
            nonLiteralCalls.push(node.getText(sf).slice(0, 80))
          }
        } else if (fn === 'pl') {
          const [, a1, a2, a3, a4] = node.arguments
          if (a1 && a2 && a3 && a4 && ts.isStringLiteralLike(a1) && ts.isStringLiteralLike(a2) && ts.isStringLiteralLike(a3) && ts.isStringLiteralLike(a4)) {
            trNodes.add(a1); trNodes.add(a2); trNodes.add(a3); trNodes.add(a4)
            keys.add(a3.text)
            keys.add(a4.text)
          } else {
            nonLiteralCalls.push(node.getText(sf).slice(0, 80))
          }
        }
      }
      if (ts.isStringLiteralLike(node) && !trNodes.has(node) && FR_ACCENT.test(node.text)) {
        const allowedNative = new Set(['Français', 'Español (España)', 'Español (Latinoamérica)', 'Português (Brasil)', 'Português (Portugal)'])
        if (!allowedNative.has(node.text)) bareFrenchJs.push(node.text.slice(0, 80))
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return { keys, nonLiteralCalls, bareFrenchJs, bareFrenchHtml }
}

test('admin offers the exact same 11 locales as the app, resolves regional codes identically, and ships RTL CSS', () => {
  const wordsSrc = readFileSync(join(import.meta.dir, '../../../clients/web/words.ts'), 'utf8')
  const appLocales = [...wordsSrc.matchAll(/\{ code: '([a-zA-Z0-9-]+)', name: '[^']+' \}/g)].map((m) => m[1]!)
  expect(ADMIN_LOCALES.map((l) => l.code as string)).toEqual(appLocales)
  expect(ADMIN_LOCALES.length).toBe(11)
  expect(ADMIN_EXTRA_LOCALES.length).toBe(9)
  expect(doorHtml).toContain('<html lang="en" translate="no">')
  expect(doorHtml).toContain('<title>Sign in · Rooftop Admin</title>')
  expect(css).toContain('[dir="rtl"]')
  expect(doorCss).toContain('inset-inline-start')
  expect(doorCss).toContain('padding-inline')
  expect(doorHtml).toContain('id="door-lang"')
  expect(appHtml).toContain('id="admin-lang"')
})

test('admin door shares the Rooftop app sign-in architecture, machined keycaps, 6-slot OTP, and live icon sprite', () => {
  expect(doorHtml.indexOf('<symbol id="i-globe"')).toBeGreaterThan(-1)
  expect(doorHtml.indexOf('<symbol id="i-globe"')).toBeLessThan(doorHtml.indexOf('id="door"'))
  expect(doorCss).toContain('--door-top: clamp(20px, calc((100dvh - 540px) * .7), 200px)')
  expect(doorCss).toContain('radial-gradient(520px 360px at 50% 42%')
  expect(doorCss).toContain('width: min(344px, calc(100vw - 20px))')
  expect(doorCss).toContain('width: 62px;\n  height: 62px;')
  expect(doorCss).toContain('width: 100%;\n  height: 40px;')
  const cardRule = doorCss.match(/\.door-card\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(cardRule).not.toContain('background:')
  expect(cardRule).not.toContain('border:')
  expect(doorHtml).toContain('id="otp-wrap" dir="ltr"')
  expect(doorHtml.match(/class="door-otp-slot"/g)?.length).toBe(6)
  expect(doorHtml).toContain('id="pw-eye"')
  expect(doorHtml).toContain('class="door-foot"')
  expect(doorJs).toContain('setAttribute("href", pwShown ? "#i-eye-off" : "#i-eye")')
})

test('admin locale resolution matches app regional codes', () => {
  const evalLocale = new Function(`
    const ADMIN_LOCALES = ${JSON.stringify(ADMIN_LOCALES)};
    const isAdminLocale = (code) => ADMIN_LOCALES.some((one) => one.code === code);
    ${/const localeOf = [\s\S]*?return isAdminLocale\(two\) \? two : "en";\n\};/.exec(js)![0]}
    return localeOf;
  `)() as (code: string) => string
  expect(evalLocale('fr-FR')).toBe('fr')
  expect(evalLocale('en-US')).toBe('en')
  expect(evalLocale('es-ES')).toBe('es')
  expect(evalLocale('es-MX')).toBe('es-419')
  expect(evalLocale('pt-BR')).toBe('pt')
  expect(evalLocale('pt-PT')).toBe('pt-PT')
  expect(evalLocale('de-AT')).toBe('de')
  expect(evalLocale('ja-JP')).toBe('ja')
  expect(evalLocale('zh-CN')).toBe('zh-CN')
  expect(evalLocale('zh-SG')).toBe('zh-CN')
  expect(evalLocale('zh-TW')).toBe('zh-TW')
  expect(evalLocale('zh-HK')).toBe('zh-TW')
  expect(evalLocale('ar-SA')).toBe('ar')
  expect(evalLocale('sv-SE')).toBe('en')
})

test('admin SMTP and login methods form hydration run in parallel and never clobber user-edited inputs', () => {
  expect(js).toContain('let smtpDirty = false;')
  expect(js).toContain('if (!force && smtpDirty) return;')
  expect(js).toContain('await Promise.all([loadAuthMethods(), loadSmtp()]);')
  expect(js).toContain('smtpDirty = false;\n    paintSmtp(res.smtp, true);')
  expect(js).toContain('let authMethodsDirty = false;')
  expect(js).toContain('if (!force && authMethodsDirty) return;')
  expect(appHtml).toContain('id="tab-settings"')
  expect(appHtml).toContain('id="auth-methods-card"')
  expect(appHtml).toContain('id="am-password"')
  expect(appHtml).not.toContain('id="am-guest"')
  expect(appHtml).toContain('https://github.com/rooftop-gg/rooftop')
  expect(appHtml).not.toMatch(/github\.com\/(?!rooftop-gg\/)/)
})

test('every profile surface shares one capture-phase trigger and layers the dossier above secondary modals', () => {
  expect(js).toContain('function profileLink(')
  expect(js).toContain('openInspectByName(')
  expect(js).toContain('document.querySelectorAll("dialog[open]").forEach((d) => d.close())')
  expect(js).toContain('const prof = ev.target.closest?.("[data-profile], [data-profile-name]")')
  expect(appHtml).toContain('id="im-back"')
  expect(appHtml).toContain('id="im-link"')
  expect(appHtml).toContain('id="im-x"')
  expect(css).toContain('#inspect-modal { z-index: 56; }')
  expect(css).toContain('#sanction-modal, #role-modal { z-index: 58; }')
  const escBlock = js.slice(js.indexOf('if (e.key === "Escape") {'), js.indexOf('else if (e.key === "/"'))
  expect(escBlock.indexOf('#inspect-modal')).toBeGreaterThan(-1)
  expect(escBlock.indexOf('EXT_HOOKS.escape')).toBeGreaterThan(escBlock.indexOf('#inspect-modal'))
  expect(js).not.toContain('[data-file]')
  expect(js).toContain('const userTrigger = (account, name, opts = {}) => profileLink({ account, name, byName: false, ...opts });')
  expect(js).toContain('const SYSTEM_ACTORS = new Set(["system", "auto-guard", "auto-shield", "zenhook", "[deleted]", "anonymous", "guest"]);')
})

test('every admin string is localized with zero bare French literals and 100% coverage across all 9 extra catalogs', () => {
  const { keys, nonLiteralCalls, bareFrenchJs, bareFrenchHtml } = extractAdminI18n()
  expect(nonLiteralCalls).toEqual([])
  expect(bareFrenchJs).toEqual([])
  expect(bareFrenchHtml).toEqual([])
  expect(keys.size).toBeGreaterThan(450)

  for (const code of ADMIN_EXTRA_LOCALES) {
    const catalog = ADMIN_LANG_CATALOGS[code]
    const catKeys = new Set(Object.keys(catalog))
    const missing = [...keys].filter((k) => !catKeys.has(k))
    const extra = [...catKeys].filter((k) => !keys.has(k))
    const empty = [...keys].filter((k) => !catalog[k] || !catalog[k]!.trim())
    const badHoles = [...keys].filter((k) => catalog[k] && holesOf(k) !== holesOf(catalog[k]!))
    expect({ code, missing: missing.slice(0, 10), missingCount: missing.length }).toEqual({ code, missing: [], missingCount: 0 })
    expect({ code, extra: extra.slice(0, 10), extraCount: extra.length }).toEqual({ code, extra: [], extraCount: 0 })
    expect({ code, empty: empty.slice(0, 10), emptyCount: empty.length }).toEqual({ code, empty: [], emptyCount: 0 })
    expect({ code, badHoles: badHoles.slice(0, 10), badHolesCount: badHoles.length }).toEqual({ code, badHoles: [], badHolesCount: 0 })
    expect(JSON.parse(bundle.langs[code])).toEqual(catalog)
  }
})
