// Synthetic user E2E for Rooftop's in-app What's new changelog (desktop FR/EN, ahead-of-notes build 3393, mobile 390x844).
// Guarantees the changelog never renders blank placeholder cards, stale/duplicate Latest badges, empty filters, or broken copy.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(detail ? `${name}: ${detail}` : name)
}

const root = new URL('..', import.meta.url).pathname
const pkgVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version.split('.')[0]
const aheadVersion = String(Number(pkgVersion) + 87)
const shotsDir = process.env.ROOFTOP_SHOTS || ''
if (shotsDir) mkdirSync(shotsDir, { recursive: true })

async function auditModal(page, { lang, expectedLatestLabel, expectedTags, forbiddenTags }) {
  return page.evaluate(({ lang, expectedLatestLabel, expectedTags, forbiddenTags }) => {
    const modal = document.querySelector('#notes')
    const card = modal?.querySelector('.notes-card')
    const body = modal?.querySelector('.notes-body')
    if (!modal || modal.hidden || !card || !body) return { ok: false, reason: 'modal not visible' }
    const rect = card.getBoundingClientRect()
    const closeEl = card.querySelector('#notesclose')
    const closeRect = closeEl?.getBoundingClientRect()
    const hitCenter = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    const hitClose = closeRect ? document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2) : null
    const unoccluded = Boolean(hitCenter && modal.contains(hitCenter) && hitClose && modal.contains(hitClose))
    const opacity = Number.parseFloat(getComputedStyle(modal).opacity || '1')
    const releases = [...body.querySelectorAll('.release')]
    const ownPlaceholders = body.querySelectorAll('.rel-own').length
    const latestBadges = [...body.querySelectorAll('.rel-latest')].map((el) => el.textContent?.trim() ?? '')
    const badCards = []
    const badLines = []
    const badTextPattern = /came with rooftop|datent de rooftop|nothing changed here|aucun changement ici|\{\d+\}|\bundefined\b|\bNaN\b|\[object Object\]|[—–]/i
    const verPattern = /^Rooftop \d+( → \d+)?$/

    for (const [index, rel] of releases.entries()) {
      const heading = rel.querySelector('.rel-head h4')?.textContent?.trim() ?? ''
      const ver = rel.querySelector('.rel-ver')?.textContent?.trim() ?? ''
      const groups = [...rel.querySelectorAll('.notes-group')]
      const tags = [...rel.querySelectorAll('.notes-tag')].map((el) => el.textContent?.trim() ?? '')
      const bullets = [...rel.querySelectorAll('li')].map((el) => el.textContent?.trim() ?? '')
      if (!heading) badCards.push(`card #${index} missing date heading`)
      if (!verPattern.test(ver)) badCards.push(`card #${index} invalid version label "${ver}"`)
      if (!groups.length || !bullets.length) badCards.push(`card #${index} (${heading} ${ver}) has zero bullets`)
      for (const tag of tags) {
        if (!expectedTags.includes(tag)) badCards.push(`card #${index} unexpected tag "${tag}" for ${lang}`)
        if (forbiddenTags.includes(tag)) badCards.push(`card #${index} wrong-language tag "${tag}" for ${lang}`)
      }
      for (const line of bullets) {
        if (line.length < 10) badLines.push(`card #${index} too short: "${line}"`)
        if (badTextPattern.test(line)) badLines.push(`card #${index} bad text: "${line}"`)
      }
    }

    const first = releases[0]
    const firstHasLatest = !!first?.querySelector('.rel-latest')
    const firstBulletCount = first?.querySelectorAll('li').length ?? 0
    const firstVer = first?.querySelector('.rel-ver')?.textContent?.trim() ?? ''
    const overflowX = card.scrollWidth - card.clientWidth
    const bodyOverflowX = body.scrollWidth - body.clientWidth
    const headingText = card.querySelector('.top h3')?.textContent?.trim() ?? ''
    const filterTexts = [...card.querySelectorAll('.notes-filter')].map((b) => b.textContent?.trim() ?? '')

    return {
      ok: true,
      unoccluded,
      opacity,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      releaseCount: releases.length,
      ownPlaceholders,
      latestBadges,
      expectedLatestMatch: latestBadges.length === 1 && latestBadges[0] === expectedLatestLabel,
      firstHasLatest,
      firstBulletCount,
      firstVer,
      overflowX,
      bodyOverflowX,
      headingText,
      filterTexts,
      badCards: badCards.slice(0, 8),
      badLines: badLines.slice(0, 8),
    }
  }, { lang, expectedLatestLabel, expectedTags, forbiddenTags })
}

const r = await startRooftop()
try {
  // 1. Desktop French synthetic user: open from Home, inspect every card, test category filters.
  const fr = await r.person('Claire', { width: 1280, height: 800 }, { locale: 'fr-FR' })
  await fr.page.click('#sbnews')
  const frLoaded = await until(() => fr.page.evaluate(() => document.querySelectorAll('#notes .release').length > 0 && Number.parseFloat(getComputedStyle(document.querySelector('#notes')).opacity) >= 0.99), 10_000)
  check('FR desktop: What\'s new modal opens from Home and loads real cards', !!frLoaded)

  const frAudit = await auditModal(fr.page, {
    lang: 'fr',
    expectedLatestLabel: 'Actuelle',
    expectedTags: ['Nouveautés', 'Améliorations', 'Correctifs'],
    forbiddenTags: ['New', 'Improved', 'Fixed', 'Latest'],
  })
  check('FR desktop: modal geometry is readable, unoccluded and unclipped', frAudit.ok && frAudit.unoccluded && frAudit.opacity >= 0.99 && frAudit.width >= 420 && frAudit.height >= 320 && frAudit.overflowX <= 2 && frAudit.bodyOverflowX <= 2, JSON.stringify({ unoccluded: frAudit.unoccluded, opacity: frAudit.opacity, w: frAudit.width, h: frAudit.height, ox: frAudit.overflowX, box: frAudit.bodyOverflowX }))
  check('FR desktop: zero empty placeholder cards (.rel-own)', frAudit.ownPlaceholders === 0, `own=${frAudit.ownPlaceholders}`)
  check('FR desktop: first card shows real changes and the single Actuelle badge', frAudit.firstHasLatest && frAudit.expectedLatestMatch && frAudit.firstBulletCount >= 1, JSON.stringify({ badges: frAudit.latestBadges, firstVer: frAudit.firstVer, firstBullets: frAudit.firstBulletCount }))
  check('FR desktop: every card has valid date, version, category badge and clean bullets', frAudit.badCards.length === 0 && frAudit.badLines.length === 0, JSON.stringify({ cards: frAudit.badCards, lines: frAudit.badLines }))
  if (shotsDir) await fr.page.screenshot({ path: join(shotsDir, 'changelog-desktop-fr.png') })

  // Exercise all category filters interactively like a real user.
  for (const [filterId, expectedClass] of [['new', 'is-new'], ['better', 'is-better'], ['fixed', 'is-fixed']]) {
    await fr.page.click(`#notes .notes-filter[data-filter="${filterId}"]`)
    const filtered = await fr.page.evaluate(({ filterId, expectedClass }) => {
      const pressed = document.querySelector(`#notes .notes-filter[data-filter="${filterId}"]`)?.getAttribute('aria-pressed') === 'true'
      const cards = [...document.querySelectorAll('#notes .release')]
      const groups = [...document.querySelectorAll('#notes .notes-group')]
      const everyCardHasBullets = cards.every((c) => c.querySelectorAll('li').length > 0)
      const everyGroupMatches = groups.every((g) => g.classList.contains(expectedClass))
      return { pressed, cards: cards.length, groups: groups.length, everyCardHasBullets, everyGroupMatches }
    }, { filterId, expectedClass })
    check(`FR desktop: filter "${filterId}" keeps only matching non-empty cards`, filtered.pressed && filtered.cards > 0 && filtered.everyCardHasBullets && filtered.everyGroupMatches, JSON.stringify(filtered))
  }
  await fr.page.click('#notes .notes-filter[data-filter="all"]')
  const restoredCount = await fr.page.evaluate(() => document.querySelectorAll('#notes .release').length)
  check('FR desktop: clicking "Tout" restores the full changelog', restoredCount === frAudit.releaseCount, `${restoredCount}/${frAudit.releaseCount}`)
  await fr.page.click('#notesclose')
  check('FR desktop: close button dismisses What\'s new cleanly', await fr.page.evaluate(() => document.querySelector('#notes')?.hidden === true))

  // 2. Ahead-of-notes build (e.g. Rooftop 3393 while newest note is 3306): exact regression for the blank top card bug.
  const ahead = await r.person('Build3393', { width: 1280, height: 800 }, {
    locale: 'fr-FR',
    context: async (context) => {
      await context.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
        const response = await route.fetch()
        const body = await response.text()
        const patched = body.replace(new RegExp(`(['"\`])${pkgVersion}\\1`, 'g'), `$1${aheadVersion}$1`)
        await route.fulfill({ response, body: patched })
      })
    },
  })
  const cornerText = (await ahead.page.textContent('#corner'))?.trim() ?? ''
  check('Ahead-of-notes build: running version plaque reflects newer build', cornerText === `Rooftop ${aheadVersion}`, cornerText)
  await ahead.page.click('#sbnews')
  await until(() => ahead.page.evaluate(() => document.querySelectorAll('#notes .release').length > 0 && Number.parseFloat(getComputedStyle(document.querySelector('#notes')).opacity) >= 0.99), 10_000)
  const aheadAudit = await auditModal(ahead.page, {
    lang: 'fr',
    expectedLatestLabel: 'Actuelle',
    expectedTags: ['Nouveautés', 'Améliorations', 'Correctifs'],
    forbiddenTags: ['New', 'Improved', 'Fixed', 'Latest'],
  })
  check('Ahead-of-notes build: ZERO blank placeholder card at top, Actuelle sits on newest real card', aheadAudit.ownPlaceholders === 0 && aheadAudit.firstHasLatest && aheadAudit.expectedLatestMatch && aheadAudit.firstBulletCount >= 1 && aheadAudit.badCards.length === 0 && aheadAudit.badLines.length === 0, JSON.stringify({ own: aheadAudit.ownPlaceholders, firstVer: aheadAudit.firstVer, firstBullets: aheadAudit.firstBulletCount, badges: aheadAudit.latestBadges, badCards: aheadAudit.badCards, badLines: aheadAudit.badLines }))
  if (shotsDir) await ahead.page.screenshot({ path: join(shotsDir, 'changelog-ahead-3393.png') })

  // 3. Desktop English synthetic user: zero French leaks, English headings/badges/bullets.
  const en = await r.person('Sam', { width: 1280, height: 800 }, { locale: 'en-US' })
  await en.page.click('#sbnews')
  await until(() => en.page.evaluate(() => document.querySelectorAll('#notes .release').length > 0 && Number.parseFloat(getComputedStyle(document.querySelector('#notes')).opacity) >= 0.99), 10_000)
  const enAudit = await auditModal(en.page, {
    lang: 'en',
    expectedLatestLabel: 'Latest',
    expectedTags: ['New', 'Improved', 'Fixed'],
    forbiddenTags: ['Nouveautés', 'Améliorations', 'Correctifs', 'Actuelle'],
  })
  check('EN desktop: heading, filter pills and Latest badge are English with zero French leaks', enAudit.headingText === "What's new" && enAudit.expectedLatestMatch && enAudit.firstHasLatest && enAudit.firstBulletCount >= 1 && enAudit.badCards.length === 0 && enAudit.badLines.length === 0 && enAudit.filterTexts.join('|') === 'All|New|Improved|Fixed', JSON.stringify({ heading: enAudit.headingText, filters: enAudit.filterTexts, badges: enAudit.latestBadges, badCards: enAudit.badCards, badLines: enAudit.badLines }))
  if (shotsDir) await en.page.screenshot({ path: join(shotsDir, 'changelog-desktop-en.png') })

  // 4. Mobile French synthetic user (390x844): open via Profile/Settings -> Quoi de neuf, verify zero horizontal overflow.
  const mob = await r.person('Lina', { width: 390, height: 844 }, { locale: 'fr-FR', isMobile: true, hasTouch: true })
  await mob.page.click('#mobtab-prof')
  const wnBtn = mob.page.locator('.secnav-util', { hasText: /Quoi de neuf/ })
  await wnBtn.waitFor({ state: 'visible', timeout: 8000 })
  await wnBtn.click()
  await until(() => mob.page.evaluate(() => document.querySelectorAll('#notes .release').length > 0 && Number.parseFloat(getComputedStyle(document.querySelector('#notes')).opacity) >= 0.99), 10_000)
  await wait(160)
  const mobAudit = await auditModal(mob.page, {
    lang: 'fr',
    expectedLatestLabel: 'Actuelle',
    expectedTags: ['Nouveautés', 'Améliorations', 'Correctifs'],
    forbiddenTags: ['New', 'Improved', 'Fixed', 'Latest'],
  })
  check('Mobile 390x844: What\'s new floats on top, fits viewport with zero horizontal overflow and real cards', mobAudit.ok && mobAudit.unoccluded && mobAudit.opacity >= 0.99 && mobAudit.width <= 390 && mobAudit.overflowX <= 2 && mobAudit.bodyOverflowX <= 2 && mobAudit.ownPlaceholders === 0 && mobAudit.firstHasLatest && mobAudit.firstBulletCount >= 1 && mobAudit.badCards.length === 0, JSON.stringify({ unoccluded: mobAudit.unoccluded, opacity: mobAudit.opacity, w: mobAudit.width, ox: mobAudit.overflowX, box: mobAudit.bodyOverflowX, own: mobAudit.ownPlaceholders, firstBullets: mobAudit.firstBulletCount, badCards: mobAudit.badCards }))
  if (shotsDir) await mob.page.screenshot({ path: join(shotsDir, 'changelog-mobile-fr.png') })
  await mob.page.click('#notesclose')
  check('Mobile 390x844: close button dismisses modal', await mob.page.evaluate(() => document.querySelector('#notes')?.hidden === true))

  // 5. Live notes.json + i18n override: Web renders fresh live notes (and 11-locale i18n) without rebuilding the app.
  const liveNotesUrl = 'https://dl.rooftop.gg/notes.json'
  const livePayload = JSON.stringify([
    {
      version: pkgVersion,
      date: '2026-12-25',
      at: '2026-12-25T22:00:00Z',
      on: { new: ['all'], fixed: ['desktop'] },
      fr: { new: ['Notes en direct dans les 11 langues.'], fixed: ['Correctif bureau seul.'] },
      en: { new: ['Live release notes in all 11 languages.'], fixed: ['Desktop-only fix.'] },
      i18n: {
        ja: { new: ['全11言語の最新リリースノート。'], fixed: ['デスクトップ専用修正。'] },
      },
    },
  ])
  const liveUser = await r.person('Kenji', { width: 1280, height: 800 }, {
    locale: 'ja-JP',
    context: async (context) => {
      await context.addInitScript((u) => { window.__ROOFTOP_NOTES_URL__ = u }, liveNotesUrl)
      await context.route('https://dl.rooftop.gg/notes.json*', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: livePayload })
      })
    },
  })
  await liveUser.page.click('#sbnews')
  await until(() => liveUser.page.evaluate(() => document.querySelectorAll('#notes .release li').length > 0), 10_000)
  const liveCheck = await liveUser.page.evaluate(() => {
    const bullets = [...document.querySelectorAll('#notes .release li')].map((el) => el.textContent?.trim() ?? '')
    return { bullets }
  })
  check(
    'Live notes.json + i18n: Japanese web user sees live translated web bullet and never desktop-only bullet',
    liveCheck.bullets.includes('全11言語の最新リリースノート。') && !liveCheck.bullets.some((b) => b.includes('デスクトップ専用')),
    JSON.stringify(liveCheck),
  )

  const errors = [fr, ahead, en, mob, liveUser].flatMap((one) => one.errors)
  check('Zero page or console errors across all synthetic users', errors.length === 0, errors.join(' | '))
} catch (error) {
  check('ran to the end', false, error?.stack ?? String(error))
} finally {
  await r.close()
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
