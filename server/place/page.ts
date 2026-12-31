import { join } from 'node:path'
import { cleanAbout, cleanRules, cleanSite, cleanTags, PROTOCOL, UPLOAD_MAX, type ServerInfo } from '../../shared/protocol'
import { cleanPlaceAccess } from '../host/places'
import { CARD, card, words, type Shown } from './card'
import { langOf, originOf } from './request'
import type { Place } from './types'

const parsePlaceTags = (raw: string | null): string[] => {
  if (!raw) return []
  try { return cleanTags(JSON.parse(raw)) } catch { return [] }
}
const parsePlaceRules = (raw: string | null): string[] => {
  if (!raw) return []
  try { return cleanRules(JSON.parse(raw)) } catch { return [] }
}
/** Words on their way into a page: never markup. */
const quoted = (text: string): string => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`)

/** What a place shows before one is in: its card, the app's page and the picture of an invitation. */
export const openPage = (place: Place) => {
  const { given, store, file, password, filesDir, sockets, voices } = place

  const accessOf = (): 'public' | 'private' => given.open
    ? 'public'
    : given.byInvitation
      ? (store.setting('access_mode') === 'public' ? 'public' : 'private')
      : cleanPlaceAccess(store.setting('access_mode'))
  /** Whether anyone may see the card (banner, site, rules): a public server without a password. */
  const cardIsPublic = (): boolean => accessOf() === 'public' && password === ''
  /**
   * What the door says. A private server, or one behind a password, keeps its card (banner, site,
   * rules) for whoever is in (`inside`: the welcome and what follows); a public one shows it to anyone.
   */
  const info = (inside = false): ServerInfo => {
    const icon = store.setting('icon')
    // Read again through what keeps them, so a value kept before these rules (half an emoji, an http:// site) never goes out.
    const about = cleanAbout(store.setting('about'))
    const banner = store.setting('banner')
    const site = cleanSite(store.setting('site') ?? '')
    const rules = parsePlaceRules(store.setting('rules'))
    const counted = numbers()
    const placeAccess = accessOf()
    const card = inside || cardIsPublic()
    const afkCh = place.voice.afkChannelId()
    const afkTimeout = place.voice.afkTimeoutSecs()
    const gifsOn = Boolean(process.env.ROOFTOP_KLIPY_KEY?.trim())
    const feedbackOn = Boolean(process.env.ROOFTOP_ADMIN_EXTENSION?.trim() || process.env.FEEDBACK_MAIL_TO?.trim() || process.env.ZENHOOK_FEEDBACK_URL?.trim() || process.env.ZENHOOK_FEEDBACK_SERVER_KEY?.trim())
    const regions = place.media.regions && place.media.regions.length > 1 ? [...place.media.regions] : null
    const auth = given.getAuthMethods?.()
    const hasHome = given.hasHome?.() === true
    const standalone = given.isStandalone?.() === true
    const uploadMaxBytes = given.getUploadMaxBytes?.() ?? UPLOAD_MAX
    return { app: 'rooftop', protocol: PROTOCOL, name: given.open ? 'Rooftop' : store.setting('name') ?? 'My server', password: password !== '', online: counted.online, voice: counted.voice, members: counted.members, rooms: store.voiceRoomCount(), access: placeAccess, tags: parsePlaceTags(store.setting('tags')), ...(about ? { about } : {}), ...(card && banner ? { banner } : {}), ...(card && site ? { site } : {}), ...(card && rules.length ? { rules } : {}), ...(!given.open && (given.byInvitation || placeAccess === 'private') ? { invitation: true } : {}), ...(given.open ? { open: true as const } : {}), ...(given.remove ? { removable: true as const } : {}), ...(place.door.hasMail() ? { mail: true } : {}), ...(icon ? { icon } : {}), ...(given.translateEnabled?.() ? { translate: true } : {}), ...(afkCh ? { afkChannelId: afkCh } : {}), ...(afkTimeout > 0 ? { afkTimeoutSecs: afkTimeout } : {}), gifs: gifsOn, feedback: feedbackOn, ...(regions ? { regions } : {}), ...(hasHome ? { home: true as const } : {}), ...(standalone ? { standalone: true as const } : {}), ...(auth ? { auth } : {}), uploadMaxBytes }
  }
  /**
   * The place as an invitation shows it. Only what the door already tells anyone who knocks:
   * its name, its picture, how many are in. Never who.
   */
  const shown = (): Shown & { face: string; stamp: string } => {
    const { name, members = 0, password: locked, icon = '' } = info()
    // What the picture shows, in a few letters: its address changes with it, so nobody keeps an old one for the new.
    return { name, members, password: locked, face: icon, stamp: Bun.hash(`${CARD.look}\n${name}\n${members}\n${icon}`).toString(36) }
  }
  /**
   * The language of an invitation as a messaging app shows it: the one the link was copied in
   * (the app and the client say it in the address), else the reader's. A messaging app has none.
   */
  /** The address people open, as far as a request tells it: what a link in the page's head must start with. */
  const origin = (request: Request): string => given.url?.replace(/\/$/, '') ?? originOf(request)
  /**
   * The app's page, with the invitation in its head: a messaging app that is given the link
   * reads it there and shows the place, its picture and how to get in, where it would show a
   * bare address.
   */
  async function page(request: Request): Promise<Response | null> {
    const plain = await file('/index.html')
    if (!plain) return null
    const now = shown()
    const lang = langOf(request)
    const said = words(now, lang)
    const asked = lang === 'fr' ? 'lang=fr' : ''
    // The picture always says its language: a robot fetching it with another Accept-Language still gets the title's words.
    const pictureLang = `lang=${lang === 'fr' ? 'fr' : 'en'}`
    const at = origin(request)
    const head = [
          `<title>${quoted(now.name)}</title>`,
          `<meta name="description" content="${quoted(said.description)}" />`,
          `<meta property="og:type" content="website" />`,
          `<meta property="og:site_name" content="Rooftop" />`,
          `<meta property="og:title" content="${quoted(said.title)}" />`,
          `<meta property="og:description" content="${quoted(said.description)}" />`,
          `<meta property="og:url" content="${quoted(`${at}/join${asked ? `?${asked}` : ''}`)}" />`,
          `<meta property="og:image" content="${quoted(`${at}/invite.jpg?${now.stamp}&${pictureLang}`)}" />`,
          `<meta property="og:image:type" content="${CARD.type}" />`,
          `<meta property="og:image:width" content="${CARD.width}" />`,
          `<meta property="og:image:height" content="${CARD.height}" />`,
          `<meta property="og:image:alt" content="${quoted(said.picture)}" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
          // A place is its group's: a messaging app may show its door, a search engine does not list it.
          '<meta name="robots" content="noindex" />',
        ].join('\n    ')
    const headers = new Headers(plain.headers)
    headers.set('X-Robots-Tag', 'noindex')
    // The app's own head speaks for rooftop.gg/app/: here the place speaks, and only it.
    const own = (await plain.text()).replace(/<meta (?:property="og:[^"]*"|name="twitter:[^"]*"|name="description")[^>]*>\s*/g, '')
    return new Response(own.replace(/<title>[^<]+<\/title>/, () => head), { headers })
  }
  /** The invitation's picture. Drawn when what it shows changed, kept until then. */
  let drawn: { stamp: string; picture: Promise<Uint8Array> } | null = null
  async function invitation(request: Request): Promise<Response> {
    const now = shown()
    const lang = langOf(request)
    const stamp = `${now.stamp}.${lang}`
    if (drawn?.stamp !== stamp) {
      const kept = now.face ? store.file(now.face) : null
      drawn = { stamp, picture: (async () => card({ ...now, icon: kept ? await given.blob.readBytes(given.blobNamespace, kept, join(filesDir, kept.id)) : null }, lang))() }
    }
    try {
      return new Response(await drawn.picture, { headers: { 'Content-Type': CARD.type, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin', Vary: 'Accept-Language' } })
    } catch (error) {
      drawn = null
      console.error(`[rooftop] the invitation's picture could not be drawn: ${error instanceof Error ? error.message : error}`)
      return new Response('Not found', { status: 404 })
    }
  }

  /** The card's numbers: who is connected, who belongs here, who is in a call. Counted, never read one by one. */
  const numbers = (): { online: number; members: number; voice: number } => ({
    online: place.members.visibleOnlineCount(),
    members: store.memberCount(),
    voice: voices.size,
  })
  /**
   * The numbers are told again on a timer, in a message of their own: when they differ from the last
   * told, or when someone came in since (they moved for the others even if they look the same).
   */
  let saidNumbers = ''
  let cameIn = false
  const welcomed = (): void => { cameIn = true }
  const tellNumbers = (): void => {
    if (place.shutDown || sockets.size === 0) return
    const now = numbers()
    const said = `${now.online}|${now.members}|${now.voice}`
    if (said === saidNumbers && !cameIn) return
    saidNumbers = said
    cameIn = false
    place.everyone({ t: 'numbers', ...now })
  }
  const numbersEvery = given.numbersEveryMs ?? 10_000
  const numbersTimer = numbersEvery > 0 ? setInterval(tellNumbers, numbersEvery) : null
  numbersTimer?.unref?.()
  /** A shut server says its numbers no more. */
  const stop = (): void => { if (numbersTimer) clearInterval(numbersTimer) }
  return { info, page, invitation, numbers, welcomed, tellNumbers, cardIsPublic, stop }
}
