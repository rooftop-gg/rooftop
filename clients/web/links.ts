/**
 * Rich external link cards, brand marks, smart inline links, and preview fetching for Rooftop chat.
 *
 * Renders zero-latency cards from URL classification, enriches them asynchronously from `/api/preview`,
 * supports click-to-play YouTube & Spotify inline embeds, direct image previews, and 1-click Copy / Open.
 */
import { el } from './element'
import { icon } from './icons'
import { glyphButton } from './buttons'
import {
  isAllowedEmbedUrl,
  isSafeHttpUrl,
  type LinkBrand,
  type LinkHint,
  isXMediaUrl,
  type LinkPreview,
  type ParsedMessageLinks,
  parseMessageLinks,
} from '../../shared/links'
import { extractInvites, type InviteHostScope, type InviteRef } from '../../shared/protocol'

export interface LinkCardLabels {
  copyLink: string
  openLink: string
  playEmbed: string
  closeEmbed: string
  copied: string
}

export interface LinkCardDeps {
  copy: (href: string) => void
  open: (href: string) => void
  zoomImage: (src: string) => void
  onEmbedPlay: (card: HTMLElement) => void
  onLayoutChange: () => void
  labels: () => LinkCardLabels
}

const BRAND_SVGS: Partial<Record<LinkBrand, string>> = {
  youtube: '<path fill="currentColor" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8a3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1c.5-1.9.5-5.8.5-5.8s0-3.9-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/>',
  twitch: '<path fill="currentColor" d="M4.3 2 2 5.4v14.3h5.1V22l2.9-2.3h4.2l5.8-5.7V2H4.3zm13.8 11.1-3.1 3.1h-4.6l-2.7 2.2v-2.2H4.3V3.9h13.8v9.2zM14.3 6.8h1.9v5.2h-1.9V6.8zm-4.7 0h1.9v5.2H9.6V6.8z"/>',
  x: '<path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>',
  spotify: '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.6 14.4a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.55-1.16a.75.75 0 1 1-.33-1.46c4.57-1.04 8.49-.59 11.66 1.34a.75.75 0 0 1 .25 1.03zm1.22-2.72a.94.94 0 0 1-1.29.31c-3.23-1.99-8.15-2.56-11.97-1.4a.94.94 0 1 1-.55-1.8c4.36-1.32 9.79-.68 13.5 1.6a.94.94 0 0 1 .31 1.29zm.11-2.84C14.06 8.54 7.67 8.33 3.98 9.45a1.12 1.12 0 1 1-.65-2.15c4.24-1.28 11.29-1.04 15.74 1.6a1.12 1.12 0 0 1-1.14 1.94z"/>',
  github: '<path fill="currentColor" d="M12 2A10 10 0 0 0 8.84 21.5c.5.08.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02A9.6 9.6 0 0 1 12 6.84c.85 0 1.7.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2z"/>',
  steam: '<path fill="currentColor" d="M12 2a10 10 0 0 0-9.95 9.05l5.36 2.22a2.84 2.84 0 0 1 1.6-.49l2.4-3.48v-.05a3.8 3.8 0 1 1 3.8 3.8h-.09l-3.42 2.44a2.85 2.85 0 0 1-5.65.54l-3.78-1.56A10 10 0 1 0 12 2zm-3.1 14.55 1.24.51a2.12 2.12 0 1 0 .82-3.95l-1.29-.53a1.62 1.62 0 0 1 2.12 1.54 1.62 1.62 0 0 1-2.89 1.01zm6.31-6.93a2.54 2.54 0 1 0 0-5.08 2.54 2.54 0 0 0 0 5.08zm0-1.27a1.27 1.27 0 1 1 0-2.54 1.27 1.27 0 0 1 0 2.54z"/>',
  reddit: '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5.8 11.4c.03.2.05.4.05.6 0 2.9-3.3 5.2-7.35 5.2S3.15 16.9 3.15 14c0-.2.02-.4.05-.6a1.45 1.45 0 0 1-.6-1.18 1.47 1.47 0 0 1 2.5-1.05 7.2 7.2 0 0 1 3.9-1.22l.74-3.48a.35.35 0 0 1 .42-.27l2.45.52a1.05 1.05 0 1 1-.14.68l-2.18-.46-.65 3.07a7.1 7.1 0 0 1 3.83 1.22 1.47 1.47 0 0 1 2.5 1.05c0 .47-.23.9-.6 1.16zM9.2 13a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1zm5.6 0a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1zm-5.2 3.45a.35.35 0 0 0 0 .5c.7.7 1.75.88 2.4.88s1.7-.18 2.4-.88a.35.35 0 0 0-.5-.5c-.48.48-1.25.67-1.9.67s-1.42-.19-1.9-.67a.35.35 0 0 0-.5 0z"/>',
  kick: '<path fill="currentColor" d="M4 3h5v6h2V7h2V5h2V3h5v6h-2v2h-2v2h2v2h2v6h-5v-2h-2v-2h-2v-2H9v6H4V3z"/>',
  tiktok: '<path fill="currentColor" d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6a2.6 2.6 0 0 1 3.42-2.46V9.68a5.7 5.7 0 0 0-.82-.06 5.7 5.7 0 0 0-5.7 5.7A5.7 5.7 0 0 0 9.86 21a5.7 5.7 0 0 0 5.68-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3a4.3 4.3 0 0 1-3.24-1.48z"/>',
}

function brandMark(brand: LinkBrand, favicon?: string): HTMLElement {
  const wrap = el('span', 'linkcard-mark')
  wrap.dataset.brand = brand
  const svg = BRAND_SVGS[brand]
  if (svg) {
    wrap.innerHTML = `<svg class="linkcard-svg" viewBox="0 0 24 24" aria-hidden="true">${svg}</svg>`
    return wrap
  }
  if (isSafeHttpUrl(favicon)) {
    const img = el('img', 'linkcard-fav')
    img.src = favicon
    img.alt = ''
    img.loading = 'lazy'
    img.decoding = 'async'
    img.draggable = false
    img.addEventListener('error', () => {
      wrap.innerHTML = icon('globe')
    }, { once: true })
    wrap.append(img)
    return wrap
  }
  wrap.innerHTML = icon('globe')
  return wrap
}

/**
 * Create a clean, readable inline link element with natural `<wbr>` break points after `/` and `.`
 * so URLs never split awkwardly mid-word in narrow chat columns.
 */
export function makeSmartLink(href: string, display: string): HTMLAnchorElement {
  const link = el('a', 'msglink')
  link.dataset.href = href
  link.title = href
  link.tabIndex = 0
  // Insert <wbr> after slashes and dots (not trailing) so narrow panes break at segment boundaries.
  const parts = display.split(/([/.])/)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (!part) continue
    link.append(document.createTextNode(part))
    if ((part === '/' || part === '.') && i < parts.length - 1) {
      link.append(document.createElement('wbr'))
    }
  }
  return link
}

/**
 * Whether the links of a line may be shown as cards. Never for an encrypted line, nor for one of ours waiting to be sent
 * encrypted (`willEncrypt`): the card would tell its link to our server (`/api/preview`), to the site or to the place invited to.
 * The link itself stays in the words.
 */
export function mayShowCards(line: { e2ee?: unknown }, willEncrypt = false): boolean {
  return !line.e2ee && !willEncrypt
}

/** What a line shows of its words: the text, and the invites and links that get a card. */
export function wordsAndCards(line: { text: string; e2ee?: unknown }, scope: InviteHostScope, willEncrypt = false): {
  text: string
  invites: InviteRef[]
  parsed: ParsedMessageLinks
} {
  if (!mayShowCards(line, willEncrypt)) {
    const text = line.text.replace(/\r\n?/g, '\n')
    return { text, invites: [], parsed: { ...parseMessageLinks(text, scope), links: [], linksOnly: false } }
  }
  const { text, invites } = extractInvites(line.text, scope)
  return { text, invites, parsed: parseMessageLinks(text, scope) }
}

/** Bounded client-side preview cache and `/api/preview` fetcher with in-flight deduplication and retry on transient failures. */
export function createLinkPreviewer(options: {
  endpoint: () => string
  onUpdate: (href: string) => void
}) {
  const cache = new Map<string, { preview: LinkPreview | null; at: number }>()
  const inflight = new Set<string>()
  const MAX_CACHE = 500
  const MISS_RETRY_MS = 30_000

  function get(href: string): LinkPreview | null | undefined {
    const entry = cache.get(href)
    if (!entry) return undefined
    if (entry.preview === null && Date.now() - entry.at >= MISS_RETRY_MS) return undefined
    return entry.preview
  }

  function prime(href: string, preview: LinkPreview | null): void {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!)
    cache.set(href, { preview, at: Date.now() })
  }

  function ensure(href: string): void {
    if (inflight.has(href)) return
    const existing = cache.get(href)
    if (existing && (existing.preview !== null || Date.now() - existing.at < MISS_RETRY_MS)) return
    const base = options.endpoint().replace(/\/+$/, '')
    if (!base) return
    inflight.add(href)
    void fetch(`${base}/api/preview?url=${encodeURIComponent(href)}`, {
      signal: AbortSignal.timeout(6500),
    })
      .then((res) => (res.ok ? res.json() as Promise<{ preview?: LinkPreview | null }> : { preview: null }))
      .then((data) => {
        prime(href, data?.preview ?? null)
        options.onUpdate(href)
      })
      .catch(() => {
        prime(href, null)
        options.onUpdate(href)
      })
      .finally(() => {
        inflight.delete(href)
      })
  }

  return { get, ensure, prime }
}

function makeActionButton(iconName: string, label: string, className: string, onClick: (btn: HTMLButtonElement) => void): HTMLButtonElement {
  const btn = glyphButton(`b b-quiet b-icon b-sm linkcard-act ${className}`, iconName, label, (ev) => {
    ev.stopPropagation()
    ev.preventDefault()
    onClick(btn)
  })
  return btn
}

function makeCopyAction(href: string, deps: LinkCardDeps): HTMLButtonElement {
  const labels = deps.labels()
  return makeActionButton('copy', labels.copyLink, 'linkcard-copy', (btn) => {
    deps.copy(href)
    btn.classList.add('copied')
    btn.innerHTML = icon('check')
    setTimeout(() => {
      if (!btn.isConnected) return
      btn.classList.remove('copied')
      btn.innerHTML = icon('copy')
    }, 1500)
  })
}

function makeOpenAction(href: string, deps: LinkCardDeps): HTMLButtonElement {
  const labels = deps.labels()
  return makeActionButton('external-link', labels.openLink, 'linkcard-open', () => {
    deps.open(href)
  })
}

function mountEmbed(card: HTMLElement, embedUrl: string, kind: 'video' | 'audio', aspect: '16:9' | '9:16' | undefined, deps: LinkCardDeps, restore: () => void): void {
  if (!isAllowedEmbedUrl(embedUrl)) return
  deps.onEmbedPlay(card)
  card.dataset.playing = '1'
  const acts = card.querySelector('.linkcard-acts')
  const closeBtn = makeActionButton('x', deps.labels().closeEmbed, 'linkcard-close-embed', () => {
    delete card.dataset.playing
    restore()
    deps.onLayoutChange()
  })
  acts?.prepend(closeBtn)

  const frame = el('iframe', `linkcard-frame ${kind === 'audio' ? 'audio' : ''}`)
  frame.src = embedUrl
  frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen'
  frame.allowFullscreen = true
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.loading = 'eager'

  if (kind === 'video') {
    const media = card.querySelector<HTMLElement>('.linkcard-media')
    if (media) {
      media.classList.add('playing')
      if (aspect === '9:16') media.classList.add('short')
      media.replaceChildren(frame)
    }
  } else {
    const existing = card.querySelector('.linkcard-embed-slot')
    const slot = existing ?? el('div', 'linkcard-embed-slot')
    slot.replaceChildren(frame)
    if (!existing) card.append(slot)
  }
  deps.onLayoutChange()
}

/** Render or live-hydrate a rich external link card inside chat. */
export function renderLinkCard(
  card: HTMLElement,
  hint: LinkHint,
  preview: LinkPreview | null | undefined,
  deps: LinkCardDeps,
): void {
  // Never disturb an active playing YouTube or Spotify embed during chat re-renders.
  if (card.dataset.playing === '1') return

  const loading = preview === undefined && hint.layout !== 'image'
  const brand: LinkBrand = preview?.brand ?? hint.brand
  const layout = preview?.layout ?? hint.layout
  const siteName = brand === 'x' ? 'x.com' : (preview?.siteName || hint.siteName)
  const title = preview?.title || (layout === 'post' ? preview?.author : undefined) || hint.label
  const description = preview?.description || ''
  const author = preview?.author || ''
  const handle = preview?.handle || hint.handle || ''
  const avatar = isSafeHttpUrl(preview?.avatar) ? preview!.avatar : ''
  const banner = isSafeHttpUrl(preview?.banner) ? preview!.banner : ''
  const image = isSafeHttpUrl(preview?.image) ? preview!.image : (isSafeHttpUrl(hint.thumb) ? hint.thumb : '')
  const favicon = isSafeHttpUrl(preview?.favicon) ? preview!.favicon : ''
  const live = !!preview?.live
  const badge = preview?.badge ?? hint.badge ?? ''
  const embedUrl = isAllowedEmbedUrl(preview?.embedUrl) ? preview!.embedUrl : (isAllowedEmbedUrl(hint.embedUrl) ? hint.embedUrl : '')
  const aspect = preview?.aspect ?? hint.aspect
  const stats = preview?.stats ?? []
  const tweet = brand === 'x' && layout === 'post' ? preview : undefined
  const photos = Array.isArray(tweet?.photos) ? tweet.photos.filter(url => isXMediaUrl(url, 'photo')).slice(0, 4) : []
  const video = isXMediaUrl(tweet?.video, 'video') ? tweet.video : ''
  const quote = tweet?.quote

  const sig = [
    loading ? '1' : '0', brand, layout, siteName, title, description, author, handle,
    avatar, banner, image, favicon, live ? '1' : '0', badge, embedUrl, aspect ?? '', stats.join(','),
    ...photos, video, quote?.author, quote?.text,
  ].join('|')
  if (card.dataset.sig === sig) return
  card.dataset.sig = sig
  card.dataset.brand = brand
  card.dataset.layout = layout
  card.dataset.live = live ? '1' : '0'
  card.classList.toggle('loading', loading)
  if (hint.accent && brand !== 'x' && brand !== 'github' && brand !== 'wikipedia' && brand !== 'notion') {
    card.style.setProperty('--link-accent', hint.accent)
  } else {
    card.style.removeProperty('--link-accent')
  }

  // ---- Direct image URL card
  if (layout === 'image' && image) {
    const wrap = el('div', 'linkcard-direct')
    const img = el('img', 'linkcard-direct-img')
    img.src = image
    img.alt = title
    img.loading = 'lazy'
    img.decoding = 'async'
    img.draggable = false
    img.addEventListener('load', () => deps.onLayoutChange())
    img.addEventListener('click', (ev) => {
      ev.stopPropagation()
      deps.zoomImage(image)
    })
    img.addEventListener('error', () => {
      // Fallback gracefully to compact card if the image fails to load
      card.dataset.sig = ''
      renderLinkCard(card, { ...hint, layout: 'compact', thumb: undefined }, { url: hint.href, domain: hint.domain, siteName: hint.siteName, brand: 'web', layout: 'compact', title: hint.label }, deps)
    }, { once: true })
    const bar = el('div', 'linkcard-direct-bar')
    bar.append(el('span', 'linkcard-direct-host', hint.domain), makeCopyAction(hint.href, deps), makeOpenAction(hint.href, deps))
    wrap.append(img, bar)
    card.replaceChildren(wrap)
    return
  }

  // ---- Shared top bar (brand/favicon + site name + badge + immediate Copy / Open actions)
  const head = el('div', 'linkcard-head')
  const site = el('span', 'linkcard-site')
  site.append(brandMark(brand, favicon), el('span', 'linkcard-sitename', siteName))
  if (live) {
    const livePill = el('em', 'linkcard-live')
    livePill.append(el('i', 'linkcard-live-dot'), document.createTextNode('LIVE'))
    site.append(livePill)
  } else if (badge) {
    site.append(el('span', 'linkcard-tag', badge))
  }
  const acts = el('span', 'linkcard-acts')
  acts.append(makeCopyAction(hint.href, deps), makeOpenAction(hint.href, deps))
  head.append(site, acts)

  // ---- Video / Live Stream layout (YouTube videos & shorts, Twitch LIVE streams, Twitch clips/VODs)
  if (layout === 'video') {
    const nodes: HTMLElement[] = [head]
    if (image) {
      const media = el('div', `linkcard-media${aspect === '9:16' ? ' short' : ''}`)
      const thumb = el('img', 'linkcard-thumb')
      thumb.src = image
      thumb.alt = title
      thumb.loading = 'lazy'
      thumb.decoding = 'async'
      thumb.draggable = false
      thumb.addEventListener('load', () => deps.onLayoutChange())
      thumb.addEventListener('error', () => { media.remove(); deps.onLayoutChange() }, { once: true })
      media.append(thumb)
      if (embedUrl) {
        const playBtn = glyphButton('linkcard-play', 'play', deps.labels().playEmbed)
        const startEmbed = (ev: Event): void => {
          ev.stopPropagation()
          ev.preventDefault()
          mountEmbed(card, embedUrl, 'video', aspect, deps, () => {
            card.dataset.sig = ''
            renderLinkCard(card, hint, preview, deps)
          })
        }
        playBtn.addEventListener('click', startEmbed)
        media.addEventListener('click', startEmbed)
        media.append(playBtn)
      } else {
        const openCue = el('span', 'linkcard-media-cue')
        openCue.innerHTML = icon(live ? 'play' : 'external-link')
        media.append(openCue)
      }
      nodes.push(media)
    }
    const body = el('div', 'linkcard-body')
    if (avatar) {
      const row = el('div', 'linkcard-prof compact-prof')
      const ava = makeAvatar(avatar, brand, live)
      const info = el('div', 'linkcard-info')
      const titleEl = el('b', 'linkcard-title', title)
      titleEl.title = title
      info.append(titleEl)
      if (description) info.append(el('span', 'linkcard-desc', description))
      else if (handle) info.append(el('small', 'linkcard-url', handle))
      row.append(ava, info)
      body.append(row)
    } else {
      const titleEl = el('b', 'linkcard-title', title)
      titleEl.title = title
      body.append(titleEl)
      const subText = author || description || hint.displayUrl
      if (subText) body.append(el('small', 'linkcard-url', subText))
    }
    nodes.push(body)
    card.replaceChildren(...nodes)
    return
  }

  // ---- Profile / Channel layout (YouTube @channel, X @profile, Twitch offline channel)
  if (layout === 'profile') {
    const nodes: HTMLElement[] = [head]
    let hasBanner = false
    if (banner) {
      hasBanner = true
      const banWrap = el('div', 'linkcard-banner')
      const banImg = el('img')
      banImg.src = banner
      banImg.alt = ''
      banImg.loading = 'lazy'
      banImg.decoding = 'async'
      banImg.draggable = false
      banImg.addEventListener('load', () => deps.onLayoutChange())
      banImg.addEventListener('error', () => {
        banWrap.remove()
        card.querySelector('.linkcard-prof')?.classList.remove('has-banner')
        deps.onLayoutChange()
      }, { once: true })
      banWrap.append(banImg)
      nodes.push(banWrap)
    }
    const prof = el('div', `linkcard-prof${hasBanner ? ' has-banner' : ''}`)
    prof.append(makeAvatar(avatar, brand, false))
    const info = el('div', 'linkcard-info')
    const titleRow = el('div', 'linkcard-title-row')
    const titleEl = el('b', 'linkcard-title', title)
    titleEl.title = title
    titleRow.append(titleEl)
    if (handle && handle.toLowerCase() !== title.toLowerCase()) {
      titleRow.append(el('span', 'linkcard-handle', handle))
    }
    info.append(titleRow)
    if (description) {
      info.append(el('span', 'linkcard-desc', description))
    } else if (loading) {
      info.append(el('span', 'linkcard-shimmer'))
    } else {
      info.append(el('small', 'linkcard-url', hint.displayUrl))
    }
    prof.append(info)
    nodes.push(prof)
    card.replaceChildren(...nodes)
    return
  }

  // ---- Social Post layout (X / Twitter tweet)
  if (layout === 'post') {
    const nodes: HTMLElement[] = [head]
    const post = el('div', 'linkcard-post')
    const who = el('div', 'linkcard-author')
    who.append(makeAvatar(avatar, brand, false, true))
    const whoMeta = el('div', 'linkcard-author-meta')
    whoMeta.append(el('b', 'linkcard-title', author || title))
    if (handle && handle.toLowerCase() !== (author || title).toLowerCase()) {
      whoMeta.append(el('span', 'linkcard-handle', handle))
    }
    who.append(whoMeta)
    post.append(who)
    if (description) {
      post.append(el('span', 'linkcard-quote', description))
    } else if (loading) {
      post.append(el('span', 'linkcard-shimmer'))
    }
    if (quote?.text && quote.author) {
      const citation = el('div', 'linkcard-citation')
      citation.append(el('b', 'linkcard-title', quote.author), el('span', 'linkcard-quote', quote.text))
      post.append(citation)
    }
    const gallery = el('div', 'linkcard-gallery')
    for (const src of photos.length ? photos : image && !video ? [image] : []) {
      const pic = el('img', 'linkcard-post-img')
      pic.src = src
      pic.alt = ''
      pic.loading = 'lazy'
      pic.decoding = 'async'
      pic.draggable = false
      pic.addEventListener('load', () => deps.onLayoutChange())
      pic.addEventListener('error', () => { pic.remove(); deps.onLayoutChange() }, { once: true })
      pic.addEventListener('click', (ev) => {
        ev.stopPropagation()
        deps.zoomImage(src)
      })
      gallery.append(pic)
    }
    if (gallery.childElementCount) post.append(gallery)
    if (video) {
      const player = el('video', 'linkcard-x-video')
      player.controls = true
      player.playsInline = true
      player.preload = 'none'
      if (!photos.length && image) player.poster = image
      player.src = video
      player.addEventListener('click', ev => ev.stopPropagation())
      player.addEventListener('loadedmetadata', () => deps.onLayoutChange())
      player.addEventListener('error', () => { player.remove(); deps.onLayoutChange() }, { once: true })
      post.append(player)
    }
    if (stats.length) {
      post.append(el('small', 'linkcard-stats', stats.join('  ·  ')))
    }
    nodes.push(post)
    card.replaceChildren(...nodes)
    return
  }

  // ---- Audio layout (Spotify track/album/playlist, SoundCloud)
  if (layout === 'audio') {
    const row = el('div', 'linkcard-audio-row')
    const art = el('div', 'linkcard-art')
    if (image) {
      const img = el('img')
      img.src = image
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      img.draggable = false
      img.addEventListener('load', () => deps.onLayoutChange())
      img.addEventListener('error', () => { img.remove() }, { once: true })
      art.append(img)
    } else {
      art.append(brandMark(brand))
    }
    if (embedUrl) {
      const playBtn = glyphButton('linkcard-art-play', 'play', deps.labels().playEmbed, (ev) => {
        ev.stopPropagation()
        ev.preventDefault()
        mountEmbed(card, embedUrl, 'audio', undefined, deps, () => {
          card.dataset.sig = ''
          renderLinkCard(card, hint, preview, deps)
        })
      })
      art.append(playBtn)
    }
    const info = el('div', 'linkcard-info')
    const titleEl = el('b', 'linkcard-title', title)
    titleEl.title = title
    info.append(titleEl)
    if (description) info.append(el('span', 'linkcard-desc', description))
    else if (loading) info.append(el('span', 'linkcard-shimmer'))
    else info.append(el('small', 'linkcard-url', hint.displayUrl))
    row.append(art, info)
    card.replaceChildren(head, row)
    return
  }

  // ---- Hero layout (GitHub repos, Steam games, rich wide OG articles)
  if (layout === 'hero' && image) {
    const heroWrap = el('div', 'linkcard-hero')
    const img = el('img', 'linkcard-hero-img')
    img.src = image
    img.alt = ''
    img.loading = 'lazy'
    img.decoding = 'async'
    img.draggable = false
    img.addEventListener('load', () => deps.onLayoutChange())
    img.addEventListener('error', () => { heroWrap.remove(); deps.onLayoutChange() }, { once: true })
    heroWrap.append(img)
    const body = el('div', 'linkcard-body')
    const titleEl = el('b', 'linkcard-title', title)
    titleEl.title = title
    body.append(titleEl)
    if (description) body.append(el('span', 'linkcard-desc', description))
    body.append(el('small', 'linkcard-url', hint.displayUrl))
    card.replaceChildren(head, heroWrap, body)
    return
  }

  // ---- Compact layout (generic web pages, square thumbs, or clean fallback)
  const row = el('div', 'linkcard-compact-row')
  const info = el('div', 'linkcard-info')
  const titleEl = el('b', 'linkcard-title', title)
  titleEl.title = title
  info.append(titleEl)
  if (description) {
    info.append(el('span', 'linkcard-desc', description))
  } else if (loading) {
    info.append(el('span', 'linkcard-shimmer'))
  }
  info.append(el('small', 'linkcard-url', hint.displayUrl))
  row.append(info)
  if (image) {
    const sq = el('img', 'linkcard-sq')
    sq.src = image
    sq.alt = ''
    sq.loading = 'lazy'
    sq.decoding = 'async'
    sq.draggable = false
    sq.addEventListener('load', () => deps.onLayoutChange())
    sq.addEventListener('error', () => { sq.remove() }, { once: true })
    row.append(sq)
  }
  card.replaceChildren(head, row)
}

function makeAvatar(src: string, brand: LinkBrand, live: boolean, small = false): HTMLElement {
  const wrap = el('span', `linkcard-ava${live ? ' live' : ''}${small ? ' sm' : ''}`)
  wrap.dataset.brand = brand
  if (src) {
    const img = el('img')
    img.src = src
    img.alt = ''
    img.loading = 'lazy'
    img.decoding = 'async'
    img.draggable = false
    img.addEventListener('error', () => {
      wrap.replaceChildren(brandMark(brand))
    }, { once: true })
    wrap.append(img)
  } else {
    wrap.append(brandMark(brand))
  }
  return wrap
}
