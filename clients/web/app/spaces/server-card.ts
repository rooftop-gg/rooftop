/** The server's card at the top of its column (banner, logo, sentence, numbers, site, rules) and its rules on arrival. */
import { rulesAction, rulesReadKey, rulesStamp, siteParts } from '../../../../shared/server-card'
import { spaceSlug, type SpaceEntry } from '../../../../shared/spaces'
import { baseKey, spaceTile } from '../../spaces'
import { directoryDescription } from '../../directory-description'
import { icon } from '../../icons'
import { addresses, kept, make, net, rooftop } from '../core'
import { home, isPlaceAdminMe, online, paint, tr } from '../index'
import { createBannerElement } from './banner-el'
import { rulesCard, siteLink } from './rules-card'

const SAFE_FILE_ID = /^[a-zA-Z0-9_-]+$/
/** Rules read on a server, by whoever is signed in there: someone else on this device reads them too. */
const readKey = (): string => `rooftop.rules.${rulesReadKey(baseKey(net.base), net.me)}`

/** Cached entry from the home space list for the active server (available before `welcome`). */
export function activeSpaceEntry(): SpaceEntry | undefined {
  const slug = spaceSlug(addresses.front, net.base)
  return slug ? home.spaces.find((s) => s.slug === slug) : undefined
}

/** What the card shows, to paint it again only when it changed. */
export const serverCardSig = (): string => {
  const info = net.info
  const entry = info ? undefined : activeSpaceEntry()
  return JSON.stringify([
    info?.name ?? entry?.name ?? '',
    info ? (info.banner ?? '') : (entry?.banner ?? ''),
    info ? (info.icon ?? '') : (entry?.icon ?? ''),
    info?.about ?? '',
    info?.site ?? '',
    info?.rules ?? [],
    info?.online ?? 0,
    info?.members ?? 0,
    info?.voice ?? 0,
  ])
}

const BANNER_DOM = {
  div: (cls: string) => make('div', cls),
  img: () => make('img') as HTMLImageElement,
}

/** The banner across the top, reserving exact height with a smooth shimmer until loaded. */
export function serverCardBanner(): HTMLElement | null {
  const id = (net.info ? net.info.banner : activeSpaceEntry()?.banner)?.trim()
  if (!id || !SAFE_FILE_ID.test(id)) return null
  return createBannerElement(net.file(id), BANNER_DOM, { onRecovered: paint })
}

/** The logo before the name: the server's picture, Rooftop's mark on the hub, else its letter. */
export function serverCardLogo(): HTMLElement {
  const box = make('span', 'srv-card-logo')
  const entry = net.info ? undefined : activeSpaceEntry()
  const name = net.info?.name ?? entry?.name ?? ''
  const id = (net.info ? net.info.icon : entry?.icon)?.trim()
  const src = id && SAFE_FILE_ID.test(id) ? net.file(id) : net.info?.open ? new URL('assets/rooftop-mark.svg', document.baseURI).href : ''
  if (!src) {
    box.append(spaceTile(name))
    return box
  }
  const image = make('img') as HTMLImageElement
  image.alt = ''
  image.draggable = false
  image.addEventListener('error', () => image.replaceWith(spaceTile(name)))
  image.src = src
  box.append(image)
  return box
}

/** Under the name: the sentence, the numbers, then the site and the rules when the server has them. */
export function serverCardBody(): HTMLElement {
  const info = net.info
  // Drawn for another server than last time (back on it, even on a connection kept meanwhile): its rules are read against what it says now.
  if (baseKey(net.base) !== cardShownFor) {
    cardShownFor = baseKey(net.base)
    queueMicrotask(showServerRulesIfDue)
  }
  const body = make('div', 'srv-card-body')
  body.dataset.feature = 'space.server_card'
  if (info?.about) {
    const about = make('p', 'srv-card-about')
    about.append(directoryDescription(info.about))
    body.append(about)
  }
  // The server counts them (online, members, in voice) and says them again when they move.
  const count = { online: info?.online ?? 0, members: info?.members ?? 0, voice: info?.voice ?? 0 }
  const nums = make('div', 'srv-card-nums')
  const onlineNum = make('span', 'srv-card-online')
  onlineNum.append(make('i', 'srv-card-dot'), document.createTextNode(tr(`${count.online} en ligne`, `${count.online} online`)))
  nums.append(
    onlineNum,
    make('span', '', `${count.members} ${count.members === 1 ? tr('membre', 'member') : tr('membres', 'members')}`),
    make('span', '', tr(`${count.voice} en vocal`, `${count.voice} in voice`)),
  )
  body.append(nums)
  const shown = siteParts(info?.site)
  const rules = info?.rules ?? []
  if (shown || rules.length) {
    const links = make('div', 'srv-card-links')
    if (shown) {
      const link = siteLink(shown, icon('globe'))
      link.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); void rooftop.open(shown.href) })
      links.append(link)
    }
    if (rules.length) {
      const rulesBtn = make('button', 'srv-card-link') as HTMLButtonElement
      rulesBtn.type = 'button'
      rulesBtn.innerHTML = icon('shield')
      rulesBtn.append(make('span', '', tr('Règles', 'Rules')))
      rulesBtn.addEventListener('click', (ev) => { ev.stopPropagation(); openServerRules() })
      links.append(rulesBtn)
    }
    body.append(links)
  }
  return body
}

let rulesEl: HTMLElement | null = null
let cardShownFor = ''
let rulesFor = ''
/** The stamp of the rules on screen: the button keeps these as read, never older ones. */
let rulesShown = ''

function closeServerRules(): void {
  rulesEl?.remove()
  rulesEl = null
  rulesFor = ''
  rulesShown = ''
}

/** The rules, with one button: read, they are not shown again until they change. */
export function openServerRules(): void {
  const info = net.info
  const rules = info?.rules ?? []
  if (!info || !rules.length) return
  closeServerRules()
  const stamp = rulesStamp(rules)
  const key = readKey()
  const { back, enter } = rulesCard({
    title: tr(`Bienvenue sur ${info.name}`, `Welcome to ${info.name}`),
    rules,
    enter: tr("J'ai lu, j'entre", "I've read them, let me in"),
    banner: serverCardBanner(),
    logo: serverCardLogo(),
  })
  enter.addEventListener('click', () => {
    kept.set(key, stamp)
    closeServerRules()
  })
  document.body.append(back)
  rulesEl = back
  rulesFor = baseKey(net.base)
  rulesShown = stamp
  enter.focus()
}

/** On arrival, and when the server's rules change: shown once to whoever has not read these ones. */
export function showServerRulesIfDue(): void {
  if (rulesEl && rulesFor !== baseKey(net.base)) closeServerRules()
  if (!online() || !net.info) return
  const action = rulesAction(rulesEl ? rulesShown : null, net.info.rules, kept.get(readKey()), isPlaceAdminMe())
  if (action === 'open' || action === 'update') openServerRules()
  else if (action === 'close') closeServerRules()
}

net.on((message) => {
  if (message.t === 'welcome' || message.t === 'info') queueMicrotask(showServerRulesIfDue)
})
// Back on a server (another one in between, or its connection again): its rules are read against what it says now.
net.onStatus((status) => {
  if (status === 'online') queueMicrotask(showServerRulesIfDue)
})
