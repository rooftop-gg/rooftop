/** The status bar, updates and what each version changed. */
import type { Change, Release } from '../../../shared/notes'
import { isNewerWebVersion, parseWebVersion, webVersionUrl } from '../../../shared/web-update'
import { later } from '../runtime/later'

/** Positive when `one` is the newer version. As in shared/notes.ts, whose long list must not weigh on the first screen. */
function newer(one: string, other: string): number {
  const parts = (version: string): number[] => version.split('.').map((part) => Number(part) || 0)
  const [a, b] = [parts(one), parts(other)]
  for (let at = 0; at < 3; at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) - (b[at] ?? 0)
  return 0
}
import { icon } from '../icons'
import { textButton } from '../buttons'
import { t, lang, locale, type Lang } from '../words'
import { win } from '../scene'
import { $, act, addresses, kept, make, net, rooftop, voice } from './core'
import { shell } from './shell'
import {
  accountState, atHome, closeMenu, frontFeedbackAvailable, home, myRoom, online, pageState, paint, paintContactBook, paintHomeDock,
  paintMobilePingPill, setPrefs, settingsControlsState, tr,
} from './index'

// ---- the status bar, and what each version changed

export let notesOpen = false
export const SEEN_VERSION = 'rooftop.seenVersion'

/** Every version's notes, long: they come after the first screen (start.ts), or when asked before that. */
let notes: typeof import('../../../shared/notes') | null = null
let notesLang: Record<string, Record<string, string>> | null = null
let liveReleases: Release[] | null = null
let notesComing: Promise<void> | null = null
let notesMissed = false

function liveNotesUrl(): string | null {
  const override = (window as unknown as { __ROOFTOP_NOTES_URL__?: string }).__ROOFTOP_NOTES_URL__
  if (override) return override
  const host = window.location.hostname
  if (host === 'rooftop.gg' || host.endsWith('.rooftop.gg')) return 'https://dl.rooftop.gg/notes.json'
  return null
}

async function fetchLiveNotes(): Promise<Release[] | null> {
  const base = liveNotesUrl()
  if (!base) return null
  try {
    const sep = base.includes('?') ? '&' : '?'
    const res = await fetch(`${base}${sep}at=${Math.floor(Date.now() / 1000)}`, { cache: 'no-store' })
    if (!res.ok) return null
    const data = await res.json()
    return Array.isArray(data) && data.length > 0 ? data as Release[] : null
  } catch {
    return null
  }
}

export const loadNotes = (): Promise<void> => notesComing ??= Promise.all([
  // Each asked again on its own: `later` knows one file at a time.
  later(() => import('../../../shared/notes')),
  later(() => import('../../../shared/notes-lang.json')),
  fetchLiveNotes(),
])
  .then(([all, langMod, remote]) => {
    notes = all
    notesLang = (langMod as { default?: Record<string, Record<string, string>> }).default ?? (langMod as unknown as Record<string, Record<string, string>>)
    if (remote) liveReleases = remote
    paintNotes()
  })
  .catch((error) => { notesComing = null; notesMissed = true; paintNotes(); console.warn('[notes]', error) })

function activeReleases(): Release[] {
  return liveReleases ?? notes?.RELEASES ?? []
}

function localizedLinesFor(release: Release, change: Change): { title?: string; lines: string[] } {
  if (!notes) return { lines: [] }
  if (locale === 'fr') {
    return { title: release.fr.title, lines: notes.linesFor(release, 'fr', change, 'web') }
  }
  const enLines = notes.linesFor(release, 'en', change, 'web')
  if (locale !== 'en') {
    const i18nBlock = release.i18n?.[locale] ?? (locale === 'es-419' ? release.i18n?.es : undefined)
    if (i18nBlock) {
      const rawI18n = (i18nBlock[change] ?? []).filter((_, at) => notes!.isFor(release.on?.[change]?.[at], 'web'))
      if (rawI18n.length === enLines.length) {
        return { title: i18nBlock.title ?? release.en.title, lines: rawI18n }
      }
    }
    return {
      title: release.en.title ? localizeNoteLine(release.en.title) : undefined,
      lines: enLines.map(localizeNoteLine),
    }
  }
  return { title: release.en.title, lines: enLines }
}

function localizeNoteLine(enLine: string): string {
  if (locale === 'fr' || locale === 'en') return enLine
  // Latin American Spanish reads Spain's while it has none of its own.
  return notesLang?.[locale]?.[enLine] ?? (locale === 'es-419' ? notesLang?.es?.[enLine] : undefined) ?? enLine
}

function localizedChangeWord(change: Change): string {
  if (change === 'new') return tr('Nouveautés', 'New')
  if (change === 'better') return tr('Améliorations', 'Improved')
  return tr('Correctifs', 'Fixed')
}

export let linkMs: number | null = null
let notesUnread = false
let webUpdateAvailable: string | null = null
let webUpdateLastCheckAt = 0
let webUpdateWatchStarted = false
const WEB_UPDATE_POLL_MS = 60 * 60_000
const WEB_UPDATE_VISIBLE_MIN_MS = 30 * 60_000

async function checkWebUpdateNow(): Promise<void> {
  if (rooftop.platform !== 'web' || voice.channel || voice.call) return
  const override = (window as unknown as { __ROOFTOP_WEB_VERSION_URL__?: string }).__ROOFTOP_WEB_VERSION_URL__
  const base = webVersionUrl(window.location.hostname, override)
  if (!base) return
  webUpdateLastCheckAt = Date.now()
  try {
    const sep = base.includes('?') ? '&' : '?'
    const res = await fetch(`${base}${sep}at=${Math.floor(Date.now() / 1000)}`, { cache: 'no-store' })
    if (!res.ok) return
    const remote = parseWebVersion(await res.json())
    if (remote && isNewerWebVersion(remote, addresses.version)) {
      const next = remote.split('.')[0] ?? remote
      if (webUpdateAvailable !== next) {
        webUpdateAvailable = next
        paintUpdate()
      }
    }
  } catch {
    // Fail open on offline or transient fetch errors.
  }
}

export function startWebUpdateWatch(): void {
  if (webUpdateWatchStarted || rooftop.platform !== 'web') return
  webUpdateWatchStarted = true
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void checkWebUpdateNow()
  }, WEB_UPDATE_POLL_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (Date.now() - webUpdateLastCheckAt >= WEB_UPDATE_VISIBLE_MIN_MS) {
      void checkWebUpdateNow()
    }
  })
}

export function applyWebUpdate(): void {
  if (!webUpdateAvailable || voice.channel || voice.call) return
  location.reload()
}

/** The status bar: the connection on the left, the call in the middle, feedback, what's new and the version on the right. */
export function paintUpdate(): void {
  const check = $<HTMLButtonElement>('#sbcheck')
  const news = $<HTMLButtonElement>('#sbnews')
  const ver = $<HTMLButtonElement>('#corner')
  const mid = $<HTMLButtonElement>('#sbmid')
  const midSep = $('#sbmidsep')
  const inLogin = win.classList.contains('login')

  // Right side: Feedback + What's new + tactile version plaque (status bar stays minimal).
  const fbBtn = $<HTMLButtonElement>('#sbfeedback')
  if (fbBtn) {
    fbBtn.hidden = !frontFeedbackAvailable
    fbBtn.style.display = frontFeedbackAvailable ? '' : 'none'
    if (fbBtn.dataset.shown !== t.feedbackOpen) {
      fbBtn.dataset.shown = t.feedbackOpen
      fbBtn.innerHTML = `${icon('message-square')}<span>${t.feedbackOpen}</span>`
      fbBtn.title = t.feedbackTitle
    }
  }
  const newsSig = `${t.whatsNew}|${notesOpen}|${notesUnread}`
  if (news.dataset.shown !== newsSig) {
    news.dataset.shown = newsSig
    news.innerHTML = `${icon('sparkles')}<span>${t.whatsNew}</span>${notesUnread ? '<i class="sb-udot"></i>' : ''}`
    news.title = t.openWhatsNew
  }
  news.classList.toggle('on', notesOpen)
  news.classList.toggle('unread', notesUnread && !notesOpen)
  const showVerDot = notesUnread && win.classList.contains('compact')
  const verSig = `${addresses.version}|${showVerDot}|${notesOpen}|${lang}`
  if (ver.dataset.shown !== verSig) {
    ver.dataset.shown = verSig
    ver.innerHTML = `${showVerDot ? '<i class="sb-vdot"></i>' : ''}<span>Rooftop ${addresses.version}</span>`
    ver.title = t.openWhatsNew
  }
  ver.classList.toggle('on', notesOpen)

  // Left side: the live connection dot, or a 1-click reload pill when a newer web version is live outside a call.
  const offline = net.status === 'offline'
  const showWebUpdate = !inLogin && !offline && Boolean(webUpdateAvailable) && !voice.channel && !voice.call
  const isOfflineAlert = !inLogin && offline
  win.classList.toggle('status-alert', isOfflineAlert || showWebUpdate)
  check.hidden = inLogin
  if (!inLogin) {
    const dotClass = offline ? 'sb-dot amber' : showWebUpdate ? 'sb-dot accent' : 'sb-dot'
    const labelText = offline
      ? t.reconnecting
      : showWebUpdate
        ? tr(`Mettre à jour · ${webUpdateAvailable}`, `Update · ${webUpdateAvailable}`)
        : t.statusConnected
    const checkSig = `${dotClass}|${labelText}|${showWebUpdate}|${lang}`
    if (check.dataset.shown !== checkSig) {
      check.dataset.shown = checkSig
      check.innerHTML = `<i class="${dotClass}"></i><span></span>`
      check.lastElementChild!.textContent = labelText
    }
    check.disabled = !showWebUpdate
    check.classList.toggle('on', showWebUpdate)
    check.title = showWebUpdate ? tr('Recharger pour appliquer la mise à jour', 'Reload to apply the update') : ''
  }

  // Middle telemetry: only active voice room/latency or friend call (never idle "1 live" clutter).
  let midText = ''
  let midWarn = false
  if (!inLogin) {
    const room = myRoom()
    if (voice.channel && room) {
      midText = `${room.name}${pageState.weakLink ? ` · ${t.weak}` : linkMs !== null ? ` · ${linkMs} ms` : ''}`
      midWarn = pageState.weakLink
    } else if (voice.call) {
      midText = t.inCall(home.calls.get(voice.call)?.length ?? 2)
    }
  }
  mid.hidden = !midText
  midSep.hidden = !midText
  if (midText) {
    if (mid.textContent !== midText) mid.textContent = midText
    mid.classList.toggle('warn', midWarn)
    mid.title = voice.channel ? pageState.linkNow : ''
  }
}
let notesFilter: 'all' | Change = 'all'
export function setNotes(on: boolean): void {
  notesOpen = on
  if (on) {
    notesFilter = 'all'
    if (notesUnread || kept.get(SEEN_VERSION) !== addresses.version) {
      notesUnread = false
      kept.set(SEEN_VERSION, addresses.version)
    }
    closeMenu()
  }
  $('#notes').hidden = !on
  if (on && !notes) { notesMissed = false; void loadNotes() }
  paintNotes()
  paintUpdate()
  // Open, a repaint (a resize) hides the room's stage and empties it: closed, it is drawn again.
  if (!on) paint()
}
function paintNoteLine(text: string): HTMLLIElement {
  const li = make('li')
  const colon = text.indexOf(':')
  if (colon > 0 && colon <= 44) {
    const head = text.slice(0, colon).trim()
    const rest = text.slice(colon + 1).trim()
    if (head && rest && !/[.!?]/.test(head)) {
      li.append(make('strong', '', head), document.createTextNode(`${lang === 'fr' ? ' : ' : ': '}${rest}`))
      return li
    }
  }
  li.textContent = text
  return li
}
const RELEASE_MONTHS_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'] as const
const RELEASE_MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
function formatReleaseDate(iso: string, l: Lang): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) return iso
  const year = Number(m[1]!)
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day) || day < 1 || day > 31) return iso
  if (locale !== 'fr' && locale !== 'en') {
    try {
      return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(year, monthIdx, day)))
    } catch { /* fallback below */ }
  }
  return l === 'fr'
    ? `${day} ${RELEASE_MONTHS_FR[monthIdx]} ${year}`
    : `${RELEASE_MONTHS_EN[monthIdx]} ${day}, ${year}`
}
function paintNotes(resetScroll = false): void {
  const box = $('#notes')
  if (box.hidden) return
  const prevBody = box.querySelector<HTMLElement>('.notes-body')
  const scrolled = resetScroll ? 0 : (prevBody?.scrollTop ?? 0)
  const card = make('div', 'notes-card')
  const top = make('div', 'top')
  const heading = make('h3')
  heading.innerHTML = `${icon('sparkles')}<span></span>`
  heading.lastElementChild!.textContent = t.whatsNew
  const siteBtn = textButton('b b-quiet b-sm notes-site', t.notesAll, () => void rooftop.open(`${addresses.site}/changelog?lang=${lang}`))
  const close = make('button', 'b b-quiet b-icon b-sm')
  close.id = 'notesclose'
  close.type = 'button'
  close.title = t.close
  close.setAttribute('aria-label', t.close)
  close.innerHTML = icon('x')
  top.append(heading, siteBtn, close)
  if (!notes) {
    card.append(top, make('p', 'notes-empty', notesMissed ? tr('La liste n’a pas chargé. Elle est aussi sur le site.', 'The list did not load. It is on the website too.') : tr('Chargement…', 'Loading…')))
    box.replaceChildren(card)
    return
  }
  const { CHANGES, currentBlock, linesFor, newer: cmpVer } = notes

  const filters = make('div', 'notes-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', t.whatsNew)
  const makeFilter = (id: 'all' | Change, label: string): HTMLButtonElement => {
    const btn = make('button', `notes-filter is-${id}`)
    btn.type = 'button'
    btn.dataset.filter = id
    btn.setAttribute('aria-pressed', String(notesFilter === id))
    if (id !== 'all') {
      const dot = make('span', 'notes-dot')
      dot.setAttribute('aria-hidden', 'true')
      btn.append(dot)
    }
    btn.append(document.createTextNode(label))
    btn.addEventListener('click', () => {
      if (notesFilter === id) return
      notesFilter = id
      paintNotes(true)
    })
    return btn
  }
  filters.append(makeFilter('all', t.tagAll), ...CHANGES.map((c) => makeFilter(c, localizedChangeWord(c))))

  const subtitle = make(
    'p',
    'notes-sub',
    tr(
      'Les nouveautés, améliorations et correctifs de Rooftop, regroupés par journée.',
      "What's new, improved, and fixed in Rooftop, grouped by day.",
    ),
  )

  const body = make('div', 'notes-body')
  const catsToShow: readonly Change[] = notesFilter === 'all' ? CHANGES : [notesFilter]
  type DayGroup = {
    date: string
    newestVersion: string
    oldestVersion: string
    title?: string
    items: Record<Change, string[]>
  }
  const grouped: DayGroup[] = []
  // This app's lines only (up to running version): the other apps' are on the site.
  const mine = activeReleases().filter((release) =>
    cmpVer(release.version, addresses.version) <= 0
    && CHANGES.some((c) => linesFor(release, lang, c, 'web').length))
  mine.forEach((release) => {
    const firstMeta = localizedLinesFor(release, 'new')
    const locTitle = firstMeta.title
    const prev = grouped[grouped.length - 1]
    const target: DayGroup = prev && release.date && prev.date === release.date
      ? prev
      : (() => {
        const next: DayGroup = {
          date: release.date,
          newestVersion: release.version,
          oldestVersion: release.version,
          ...(locTitle ? { title: locTitle } : {}),
          items: { new: [], better: [], fixed: [] },
        }
        grouped.push(next)
        return next
      })()
    target.oldestVersion = release.version
    if (!target.title && locTitle) target.title = locTitle
    for (const c of CHANGES) {
      for (const line of localizedLinesFor(release, c).lines) {
        if (!target.items[c].includes(line)) target.items[c].push(line)
      }
    }
  })

  let shown = 0
  // Mark the newest real changelog entry already included in the running version (no blank placeholder card).
  const current = currentBlock(addresses.version, grouped.map((day) => ({ newest: day.newestVersion, oldest: day.oldestVersion })))
  for (const [at, day] of grouped.entries()) {
    const groups = catsToShow.filter((c) => day.items[c].length > 0)
    if (!groups.length) continue
    shown++
    const block = make('section', 'release')
    const head = make('div', 'rel-head')
    const tags = make('div', 'rel-tags')
    tags.append(make('h4', '', formatReleaseDate(day.date, lang)))
    if (current === at) tags.append(make('span', 'rel-latest', t.notesLatest))
    const verLabel = day.newestVersion === day.oldestVersion
      ? `Rooftop ${day.newestVersion}`
      : `Rooftop ${day.oldestVersion} → ${day.newestVersion}`
    head.append(tags, make('span', 'rel-date rel-ver', verLabel))
    block.append(head)
    if (day.title) block.append(make('p', 'rel-title', day.title))
    for (const change of groups) {
      const lines = day.items[change]
      const group = make('div', `notes-group is-${change}`)
      const badge = make('span', `notes-tag tag-${change}`)
      const dot = make('span', 'notes-dot')
      dot.setAttribute('aria-hidden', 'true')
      badge.append(dot, document.createTextNode(localizedChangeWord(change)))
      const list = make('ul')
      list.append(...lines.map(paintNoteLine))
      group.append(badge, list)
      block.append(group)
    }
    body.append(block)
  }
  if (!shown) body.append(make('p', 'notes-empty', t.notesEmptyFilter))
  card.append(top, subtitle, filters, body)
  box.replaceChildren(card)
  body.scrollTop = scrolled
}
/** Quietly flag unread release notes in the status bar after an update (only auto-popping a hero visual release). */
let whatsNewChecked = false
export function whatsNewOnce(): void {
  if (whatsNewChecked || !accountState.account.signedIn) return
  whatsNewChecked = true
  const seen = kept.get(SEEN_VERSION)
  if (!seen) { kept.set(SEEN_VERSION, addresses.version); return }
  if (seen === addresses.version || newer(addresses.version, seen) <= 0) return
  void loadNotes().then(() => {
    // Opened meanwhile: seen.
    if (kept.get(SEEN_VERSION) !== seen) return
    const hero = notes?.heroFor(addresses.version, seen)
    if (hero && atHome() && !online()) {
      kept.set(SEEN_VERSION, addresses.version)
      setHero(hero)
      return
    }
    // A version that changed nothing here says nothing here.
    const news = activeReleases().some((one) => newer(one.version, seen) > 0 && newer(one.version, addresses.version) <= 0
      && notes!.CHANGES.some((c) => notes!.linesFor(one, lang, c, 'web').length))
    if (notes && !news) { kept.set(SEEN_VERSION, addresses.version); return }
    notesUnread = true
    paintUpdate()
  })
}
/** Asked from the settings: this version's headline, or the list when it has none. */
export async function openWhatsNew(): Promise<void> {
  await loadNotes()
  const hero = notes?.heroFor(addresses.version)
  if (hero) setHero(hero)
  else setNotes(true)
}

/** A version's headline, painted, with a button that goes and tries it; every line of it is one press below. */
export let heroOf: Release | null = null
export function setHero(release: Release | null): void {
  const hadHero = !!heroOf
  heroOf = release
  const box = $('#whatsnew')
  box.hidden = !release?.hero
  box.replaceChildren()
  if (!release?.hero) { if (hadHero) paint(); return }
  closeMenu()
  if (settingsControlsState.prefs) setPrefs(false)
  if (notesOpen) setNotes(false)
  const said = release.hero[lang]
  const top = make('div', 'top')
  const title = make('h3', '', t.notesTitle)
  title.append(make('small', '', release.version))
  const close = make('button', 'b b-quiet b-icon b-sm')
  close.id = 'heroclose'
  close.type = 'button'
  close.title = t.close
  close.setAttribute('aria-label', t.close)
  close.innerHTML = icon('x')
  top.append(title, close)
  const picture = make('img')
  picture.src = release.hero.picture
  picture.alt = ''
  picture.draggable = false
  const words = make('div', 'words')
  words.append(make('b', '', said.title), make('p', '', said.body), act(t.gotIt, true, () => setHero(null)))
  const figure = make('figure')
  figure.append(picture, words)
  const all = textButton('all b b-soft', t.heroAll, () => { setHero(null); setNotes(true) })
  const panel = make('div', 'panel')
  panel.append(top, figure, all)
  box.append(panel)
  paint()
}
export let linkStats: { ms: number | null; lost: number | null; jitterMs: number | null; audioCodec: string | null; videoCodec: string | null; uploadKbps: number | null } | null = null
export function measureLink(): void {
  if (!voice.channel && !voice.call) { pageState.weakLink = false; linkMs = null; linkStats = null; return }
  void voice.link().then((st) => {
    const prevMs = linkMs
    linkMs = st.ms
    linkStats = st
    pageState.linkNow = t.linkLine(st.ms, st.lost)
    const weak = (st.ms ?? 0) > 300 || (st.lost ?? 0) >= 5
    if (weak !== pageState.weakLink) { pageState.weakLink = weak; paint() }
    else {
      if (prevMs !== st.ms) {
        paintContactBook(win.classList.contains('has-sidebar'))
        paintHomeDock()
        paintMobilePingPill()
        shell.paint()
      }
      paintUpdate()
    }
  }).catch(() => undefined)
}
setInterval(measureLink, 3000)
