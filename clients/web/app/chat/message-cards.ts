/** Cards in the chat: webhooks, invites, links, media, files and reactions. */
import { baseKey } from '../../spaces'
import { spaceBase } from '../../../../shared/spaces'
import {
  type WebhookEmbed,
  type WebhookWorkflow, type WebhookWorkflowStep,
  type InviteHostScope, type ServerInfo, type InviteRef, type FileRef, isVideoType, fileBadge, type Reaction,
  customEmojiTokenName,
} from '../../../../shared/protocol'
import { cleanWebhookFileId, cleanWebhookIcon, embedColorHex, formatWorkflowDuration, WEBHOOK_COLORS, WEBHOOK_WORKFLOW_STALE_MS, safeWebhookUrl, webhookDisplayHost } from '../../../../shared/webhooks'
import { type Person, personStatus } from '../../../../shared/home'
import { icon } from '../../icons'
import { glyphButton, textButton } from '../../buttons'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { formatPlaybackRate, nextAudioPlaybackRate } from '../../../../shared/bookmarks'
import type { LinkHint } from '../../../../shared/links'
import { createLinkPreviewer, type LinkCardDeps, renderLinkCard } from '../../links'
import { t, lang } from '../../words'
import { fitGifDisplayWidth } from './gif-sizing'
import { addresses, fileKind, kept, make, net, norm, rooftop, saveAttachment, viewer } from '../core'
import '../shell'
import {
  canPreviewFile, customEmojiByName, customEmojiImg, downloadUrl, face, followLink, friendNamed, friendState, holdTheEnd,
  home, inVoiceHere, iconButton, talkViews, online, openLarge, pauseOtherMedia, presenceOf, type Reacting, readDoor,
  readLink, resolveAvatarUrl, servers, shared, showNoticeToast, tr,
} from '../index'

function workflowAccentHex(state: WebhookWorkflow['state']): string {
  switch (state) {
    case 'passed': return '#22C55E'
    case 'failed': return '#EF4444'
    case 'cancelled': return '#F59E0B'
    default: return '#71717A'
  }
}

function workflowPillText(wf: WebhookWorkflow): string {
  if (wf.state === 'failed') {
    const failed = wf.steps.find((s) => s.state === 'failed')
    return failed ? tr(`Échec · ${failed.name}`, `Failed · ${failed.name}`) : tr('Échec', 'Failed')
  }
  const total = wf.steps.reduce((n, s) => n + (s.seconds ?? 0), 0)
  if (wf.state === 'passed') {
    return total > 0 ? tr(`En ligne · ${formatWorkflowDuration(total)}`, `Live · ${formatWorkflowDuration(total)}`) : tr('En ligne', 'Live')
  }
  if (wf.state === 'cancelled') {
    return total > 0 ? tr(`Annulé · ${formatWorkflowDuration(total)}`, `Cancelled · ${formatWorkflowDuration(total)}`) : tr('Annulé', 'Cancelled')
  }
  const doneCount = wf.steps.filter((s) => s.state === 'done').length
  const running = wf.steps.find((s) => s.state === 'running')
  return running ? `${doneCount}/${wf.steps.length} · ${running.name}` : `${doneCount}/${wf.steps.length}`
}

function stepMetaText(s: WebhookWorkflowStep): string {
  if (s.state === 'skipped') return tr('ignoré', 'skipped')
  if (s.state === 'running') return s.info || tr('en cours', 'running')
  const parts: string[] = []
  if (s.info) parts.push(s.info)
  if (typeof s.seconds === 'number' && s.seconds > 0) parts.push(formatWorkflowDuration(s.seconds))
  return parts.join(' · ')
}

function workflowPillIcon(state: WebhookWorkflow['state']): string {
  switch (state) {
    case 'passed': return 'check'
    case 'failed': return 'x'
    case 'cancelled': return 'clock'
    default: return 'refresh-cw'
  }
}

function stepIconName(state: WebhookWorkflowStep['state']): string {
  switch (state) {
    case 'done': return 'check'
    case 'failed': return 'x'
    case 'running': return 'refresh-cw'
    default: return 'circle'
  }
}

function resolveEffectiveWorkflow(wf: WebhookWorkflow | undefined, updatedAtMs?: number): { wf?: WebhookWorkflow; expiresInMs?: number } {
  if (!wf) return {}
  const now = Date.now()
  const refMs = updatedAtMs && updatedAtMs > 0 ? updatedAtMs : 0
  const ageMs = refMs > 0 ? now - refMs : 0
  const isStale = wf.state === 'running' && refMs > 0 && ageMs > WEBHOOK_WORKFLOW_STALE_MS
  const state = isStale ? 'cancelled' : wf.state
  const hasExplicitFailed = state === 'failed' && wf.steps.some((s) => s.state === 'failed')
  const steps = wf.steps.map((s) =>
    state !== 'running' && s.state === 'running'
      ? { ...s, state: state === 'passed' ? 'done' as const : state === 'failed' && !hasExplicitFailed ? 'failed' as const : 'skipped' as const }
      : s,
  )
  const effective = isStale || steps.some((s, i) => s !== wf.steps[i]) ? { ...wf, state, steps } : wf
  const expiresInMs = state === 'running' && refMs > 0
    ? Math.max(1_000, Math.min(WEBHOOK_WORKFLOW_STALE_MS + 60_000, WEBHOOK_WORKFLOW_STALE_MS - ageMs + 250))
    : undefined
  return { wf: effective, expiresInMs }
}

function webhookEmbedFileUrl(fileId: string | undefined): string {
  const clean = cleanWebhookFileId(fileId)
  if (!clean || !net.base) return ''
  return `${net.base.replace(/\/$/, '')}/files/${clean}`
}

/** Render a structured incoming webhook embed card with XSS-safe text nodes, Rooftop Blade icons, and visible link hostnames. */
export function webhookEmbedCard(emb: WebhookEmbed, hookColor?: string, updatedAtMs?: number, hideIcon = false): HTMLElement {
  const { wf, expiresInMs } = resolveEffectiveWorkflow(emb.workflow, updatedAtMs)
  const card = make('div', wf ? `whe-card whe-wf whe-wf-${wf.state}` : 'whe-card')
  const col = wf
    ? workflowAccentHex(wf.state)
    : embedColorHex(emb.color, /^#[0-9a-fA-F]{6}$/.test(hookColor ?? '') ? hookColor! : WEBHOOK_COLORS[0])
  card.style.setProperty('--wh-col', col)
  const safeHref = safeWebhookUrl(emb.url)
  const thumbUrl = webhookEmbedFileUrl(emb.thumbnail)
  const authorUrl = webhookEmbedFileUrl(emb.authorAvatar)
  const cardIcon = thumbUrl || hideIcon ? undefined : cleanWebhookIcon(emb.icon)
  if (emb.title || wf || thumbUrl || cardIcon || safeHref) {
    const head = make('div', 'whe-head')
    const left = make('div', 'whe-head-main')
    if (thumbUrl) {
      const thumb = make('img', 'whe-thumb rt-av')
      thumb.src = thumbUrl
      thumb.alt = ''
      thumb.loading = 'lazy'
      thumb.draggable = false
      thumb.addEventListener('error', () => thumb.remove(), { once: true })
      left.append(thumb)
    } else if (cardIcon) {
      const badge = make('span', 'whe-ico')
      badge.innerHTML = icon(cardIcon)
      left.append(badge)
    }
    if (emb.title) left.append(make('b', 'whe-title', emb.title))
    if (wf) {
      const pill = make('span', `whe-pill whe-pill-${wf.state}`)
      const pillIco = make('span', wf.state === 'running' ? 'whe-pill-ico whe-spin' : 'whe-pill-ico')
      pillIco.innerHTML = icon(workflowPillIcon(wf.state))
      pill.append(pillIco, make('span', '', workflowPillText(wf)))
      left.append(pill)
    }
    head.append(left)
    if (safeHref) {
      const a = make('a', 'whe-link')
      a.href = safeHref
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      const extIco = make('span', 'whe-link-ico')
      extIco.innerHTML = icon('external-link')
      a.append(make('span', '', webhookDisplayHost(safeHref)), extIco)
      head.append(a)
    }
    card.append(head)
  }
  if (emb.description) card.append(make('div', 'whe-desc', emb.description))
  if (wf) {
    const segs = make('div', 'whe-segs')
    for (const s of wf.steps) {
      const segCls =
        s.state === 'done'
          ? (wf.state === 'passed' ? 'whe-seg done-pass' : 'whe-seg done')
          : `whe-seg ${s.state}`
      segs.append(make('span', segCls))
    }
    card.append(segs)

    const allCleanlyFinished = wf.state === 'passed' && wf.steps.every((s) => s.state === 'done' || s.state === 'skipped')
    if (allCleanlyFinished) {
      const strip = make('div', 'whe-step-strip')
      for (const s of wf.steps) {
        if (s.state === 'skipped') continue
        const chip = make('span', `whe-step-chip whe-step-${s.state}`)
        const ico = make('span', `whe-step-ico ${s.state}`)
        ico.innerHTML = icon(stepIconName(s.state))
        chip.append(ico, make('span', 'whe-step-name', s.name))
        const meta = stepMetaText(s)
        if (meta) chip.append(make('em', 'whe-step-meta', meta))
        strip.append(chip)
      }
      if (strip.childElementCount) card.append(strip)
    } else {
      const list = make('div', 'whe-steps')
      for (const s of wf.steps) {
        const row = make('div', `whe-step whe-step-${s.state}`)
        const ico = make('span', s.state === 'running' ? `whe-step-ico ${s.state} whe-spin` : `whe-step-ico ${s.state}`)
        ico.innerHTML = icon(stepIconName(s.state))
        row.append(ico, make('span', 'whe-step-name', s.name))
        const meta = stepMetaText(s)
        if (meta) row.append(make('em', 'whe-step-meta', meta))
        list.append(row)
      }
      card.append(list)
    }

    if (wf.state === 'failed' && wf.error) {
      card.append(make('pre', 'whe-err', wf.error))
    }
  }
  if (emb.fields?.length) {
    const grid = make('div', 'whe-fields')
    for (const f of emb.fields) {
      const item = make('div', f.inline ? 'whe-field inline' : 'whe-field')
      item.append(make('small', '', f.name), make('span', '', f.value))
      grid.append(item)
    }
    card.append(grid)
  }
  if (emb.footer) {
    const foot = make('div', 'whe-foot')
    if (authorUrl) {
      const av = make('img', 'whe-foot-av rt-av')
      av.src = authorUrl
      av.alt = ''
      av.loading = 'lazy'
      av.draggable = false
      av.addEventListener('error', () => av.remove(), { once: true })
      foot.append(av)
    } else if (wf) {
      const footIco = make('span', 'whe-foot-ico')
      footIco.innerHTML = icon('git-commit')
      foot.append(footIco)
    }
    foot.append(make('span', '', emb.footer))
    card.append(foot)
  }
  if (expiresInMs !== undefined) {
    window.setTimeout(() => {
      if (!card.isConnected) return
      card.replaceWith(webhookEmbedCard(emb, hookColor, updatedAtMs, hideIcon))
    }, expiresInMs)
  }
  return card
}

export const inviteScope = (): InviteHostScope => ({
  site: addresses.site,
  front: addresses.front,
  servers: [...new Set([...servers().map((s) => s.base), ...(online() ? [net.base] : [])])],
})
export const inviteServerFacts = new Map<string, { at: number; info: Partial<ServerInfo> | null }>()
const inviteFetching = new Set<string>()
const INVITE_INFO_TTL = 30_000
function fetchInviteInfo(base: string): void {
  if (!base || inviteFetching.has(base)) return
  const cached = inviteServerFacts.get(base)
  if (cached && Date.now() - cached.at < INVITE_INFO_TTL) return
  inviteFetching.add(base)
  void readDoor(base).then((answer) => {
    inviteServerFacts.set(base, { at: Date.now(), info: answer?.app === 'rooftop' && !('places' in answer) ? (answer as Partial<ServerInfo>) : null })
    refreshInviteCards()
  }).finally(() => { inviteFetching.delete(base) })
}

interface InviteSeat { name: string; avatar?: string; screen?: boolean }

/** Render or live-update a native Rooftop invite card (voice room, server, or friend profile) inside chat. */
function renderInviteCard(card: HTMLElement, invite: InviteRef): void {
  let state: 'live' | 'here' | 'open' | 'ended' = 'open'
  let kicker = ''
  let title = ''
  let sub = ''
  let topic = ''
  let hasStream = false
  let seats: InviteSeat[] = []
  let serverIcon = ''
  let friendMatch: Person | undefined
  let ctaLabel = t.inviteCardJoin
  let ctaTone: 'main' | 'here' | 'soft' | 'none' = 'main'
  let statusText = ''

  if (invite.kind === 'friend') {
    const pseudo = invite.pseudo ?? ''
    const isSelf = norm(pseudo) === norm(kept.get('rooftop.name'))
    friendMatch = friendNamed(pseudo)
    const incomingAsk = friendNamed(pseudo, home.asks)
    const alreadyAsked = [...home.asked.values()].some((p) => norm(p.name) === norm(pseudo))
    kicker = t.inviteCardFriend
    title = friendMatch ? friendMatch.name : `@${pseudo}`
    if (friendMatch) {
      state = friendMatch.online ? 'live' : 'open'
      sub = friendState(friendMatch)
      ctaLabel = t.writeTo
      ctaTone = 'soft'
    } else if (isSelf) {
      state = 'ended'
      sub = t.inviteCardYou
      ctaTone = 'none'
    } else if (incomingAsk) {
      state = 'open'
      sub = tr("Veut t'ajouter en ami", 'Sent you a friend request')
      ctaLabel = tr('Accepter', 'Accept')
      ctaTone = 'main'
    } else if (alreadyAsked) {
      state = 'open'
      sub = t.friendAsked
      ctaTone = 'none'
      statusText = t.friendAsked
    } else {
      state = 'open'
      sub = t.inviteCardFriend
      ctaLabel = t.friendAdd
      ctaTone = 'main'
    }
  } else {
    const parsed = readLink(invite.href)
    const base = parsed?.base ?? ''
    const isHereServer = !!base && online() && net.base === base
    const knownFacts = (isHereServer ? net.info : undefined) ?? (base ? inviteServerFacts.get(base)?.info : undefined) ?? undefined
    if (!knownFacts && base && !isHereServer) fetchInviteInfo(base)
    const serverName = knownFacts?.name || invite.serverName || (invite.place && invite.place !== 'hub' ? invite.place : 'Rooftop')
    if (knownFacts?.icon && base) serverIcon = `${base}/files/${knownFacts.icon}`

    if (invite.kind === 'event' && invite.eventId) {
      const ev = isHereServer ? net.events.find((e) => e.id === invite.eventId) : undefined
      kicker = `${tr('Événement', 'Event')} · ${serverName}`
      title = ev?.title || tr('Événement du serveur', 'Server event')
      topic = ev?.description || ''
      if (ev) {
        const at = ev.nextStartAt ?? ev.startAt
        const when = (() => {
          try { return new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(at)) }
          catch { return new Date(at).toLocaleString() }
        })()
        const going = ev.rsvps.filter((r) => r.status === 'going').length
        const interested = ev.rsvps.filter((r) => r.status === 'interested').length
        sub = `${when} · ${going + interested} ${tr('intéressés', 'interested')}`
        state = ev.status === 'live' ? 'live' : (ev.status === 'cancelled' || ev.status === 'ended' ? 'ended' : 'open')
        ctaLabel = ev.status === 'cancelled' ? tr('Annulé', 'Cancelled') : tr('Voir l’événement', 'View event')
        ctaTone = ev.status === 'cancelled' ? 'none' : 'main'
      } else {
        sub = serverName
        state = 'open'
        ctaLabel = tr('Voir l’événement', 'View event')
        ctaTone = 'main'
      }
    } else if (invite.kind === 'room' && invite.roomId) {
      let textRoom = false
      let foundRoom = false
      let inThisRoom = false
      let roomName = invite.roomName || ''
      if (isHereServer) {
        const ch = net.channels.find((c) => c.id === invite.roomId && (c.kind === 'voice' || c.kind === 'text'))
        if (ch?.kind === 'text') {
          textRoom = true
          roomName = '# ' + ch.name
          topic = ch.topic ?? ''
        } else if (ch) {
          foundRoom = true
          roomName = ch.name
          topic = ch.topic ?? ''
          inThisRoom = inVoiceHere(ch.id)
          seats = [...net.members.values()]
            .filter((m) => m.online && m.voice?.channel === ch.id)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((m) => ({ name: m.name, avatar: resolveAvatarUrl(m.avatar, 'server'), screen: !!m.voice?.screen }))
        } else if (invite.roomKey) {
          state = 'open'
        } else {
          state = 'ended'
        }
      }
      hasStream = seats.some((s) => s.screen)
      kicker = textRoom ? serverName : `${t.inviteCardVoice} · ${serverName}`
      title = roomName || t.inviteCardVoice
      if (textRoom) {
        ctaLabel = t.openSystem
      } else if (state === 'ended') {
        sub = t.inviteCardEndedSub
        ctaTone = 'none'
        statusText = t.inviteCardEnded
      } else if (inThisRoom) {
        state = 'here'
        const namesList = seats.slice(0, 3).map((s) => s.name).join(', ')
        sub = seats.length ? `${t.inVoiceCount(seats.length)}${namesList ? ` · ${namesList}` : ''}` : t.inviteCardHere
        ctaLabel = t.inviteCardHere
        ctaTone = 'here'
      } else if (seats.length > 0) {
        state = 'live'
        const namesList = seats.slice(0, 3).map((s) => s.name).join(', ')
        sub = `${t.inVoiceCount(seats.length)}${namesList ? ` · ${namesList}` : ''}`
        ctaLabel = t.inviteCardJoin
        ctaTone = 'main'
      } else {
        state = 'open'
        sub = foundRoom ? t.inviteCardEmpty : (invite.roomKey ? tr('Salon privé sur invitation', 'Private room by invite') : serverName)
        ctaLabel = t.inviteCardJoin
        ctaTone = 'main'
      }
    } else {
      // Server invite card: match joined spaces strictly by origin so foreign hosts cannot spoof a slug.
      const knownSpace = base
        ? home.spaces.find((s) => baseKey(spaceBase(addresses.front, s.slug)) === baseKey(base))
        : undefined
      const isMember = isHereServer || Boolean(knownSpace)
      const onlineCount = isHereServer
        ? [...net.members.values()].filter((m) => m.online).length
        : knownFacts?.online
      const membersCount = isHereServer ? net.members.size : knownFacts?.members
      const knownBase = knownSpace ? spaceBase(addresses.front, knownSpace.slug) : ''
      const resolvedIcon = serverIcon || (knownSpace?.icon && knownBase ? `${knownBase}/files/${knownSpace.icon}` : '')
      if (resolvedIcon) serverIcon = resolvedIcon
      kicker = tr('Invitation serveur', 'Server invite')
      title = knownFacts?.name || knownSpace?.name || invite.serverName || (invite.place && invite.place !== 'hub' ? invite.place : 'Rooftop')
      topic = knownFacts?.about ?? ''
      const metaParts: string[] = []
      if (typeof onlineCount === 'number') metaParts.push(`on:${t.hereNow(onlineCount)}`)
      if (typeof membersCount === 'number' && membersCount > 0) metaParts.push(`mem:${t.members(membersCount)}`)
      if (!metaParts.length) {
        const host = base ? (() => { try { return new URL(base).host } catch { return '' } })() : ''
        metaParts.push(host || tr('Serveur Rooftop', 'Rooftop server'))
      }
      sub = metaParts.join('|')
      state = isMember ? 'here' : (onlineCount && onlineCount > 0 ? 'live' : 'open')
      ctaLabel = isMember ? tr('Ouvrir', 'Open') : t.inviteCardJoin
      ctaTone = isMember ? 'soft' : 'main'
    }
  }

  const faceSig = seats.slice(0, 3).map((s) => `${s.name}:${s.avatar ?? ''}`).join(',')
  const friendSig = friendMatch ? `${friendMatch.id}:${personStatus(friendMatch)}:${friendMatch.mood ?? ''}:${friendMatch.avatar ?? ''}` : ''
  const sig = [lang, invite.kind, state, kicker, title, sub, topic, hasStream, serverIcon, faceSig, friendSig, ctaLabel, ctaTone, statusText].join('|')
  if (card.dataset.sig === sig) return
  card.dataset.sig = sig
  card.dataset.kind = invite.kind
  card.dataset.state = state
  card.classList.toggle('clickable', ctaTone !== 'none')

  const top = make('div', 'invitecard-top')
  const kickerEl = make('span', 'invitecard-kicker')
  kickerEl.append(make('span', '', kicker))
  top.append(kickerEl)
  if (hasStream) top.append(make('em', 'invitecard-live', t.inviteCardLive))

  const row = make('div', 'invitecard-row')
  const ico = make('span', 'invitecard-ico')
  if (invite.kind === 'friend') {
    if (friendMatch) ico.append(presenceOf(friendMatch))
    else ico.append(face(invite.pseudo || '?', undefined, 'round'))
  } else if (serverIcon) {
    const img = make('img', 'invitecard-img')
    img.src = serverIcon
    img.alt = ''
    img.draggable = false
    ico.append(img)
  } else if (invite.kind === 'server') {
    const inviteBase = readLink(invite.href)?.base ?? ''
    const isHubHost = Boolean(inviteBase && shared && baseKey(inviteBase) === baseKey(shared))
    if (isHubHost) {
      const mark = make('img', 'invitecard-img')
      mark.src = 'assets/rooftop-mark.svg'
      mark.alt = ''
      mark.draggable = false
      ico.append(mark)
    } else {
      ico.append(face(title, undefined, ''))
    }
  } else {
    ico.innerHTML = icon('audio-lines')
  }

  const body = make('span', 'invitecard-body')
  const titleEl = make('b', 'invitecard-title', title)
  titleEl.title = title
  body.append(titleEl)
  if (sub || seats.length) {
    const subRow = make('span', 'invitecard-sub')
    if (seats.length) {
      const stack = make('span', 'invitecard-faces')
      for (const s of seats.slice(0, 3)) {
        const ava = face(s.name, s.avatar, 'round')
        ava.title = s.name
        stack.append(ava)
      }
      subRow.append(stack)
    }
    if (invite.kind === 'server' && sub) {
      for (const part of sub.split('|')) {
        if (part.startsWith('on:')) {
          const st = make('span', 'invitecard-stat')
          st.append(make('i', 'invitecard-dot'), make('span', '', part.slice(3)))
          subRow.append(st)
        } else if (part.startsWith('mem:')) {
          const st = make('span', 'invitecard-stat')
          st.append(make('i', 'invitecard-dot muted'), make('span', '', part.slice(4)))
          subRow.append(st)
        } else {
          subRow.append(make('small', '', part))
        }
      }
    } else if (sub) {
      const subTxt = make('small', '', sub)
      subTxt.title = sub
      subRow.append(subTxt)
    }
    body.append(subRow)
  }
  if (topic) {
    const topicEl = make('small', 'invitecard-topic', topic)
    topicEl.title = topic
    body.append(topicEl)
  }

  row.append(ico, body)
  if (ctaTone !== 'none') {
    const btn = make('a', `b b-sm invitecard-go ${ctaTone === 'main' ? 'b-main' : ctaTone === 'here' ? 'b-soft here' : 'b-soft'}`)
    btn.setAttribute('role', 'button')
    btn.tabIndex = 0
    btn.dataset.href = invite.href
    if (ctaTone === 'here') {
      const checkIco = make('i', 'invitecard-check')
      checkIco.innerHTML = icon('check')
      btn.append(checkIco)
    }
    btn.append(make('span', '', ctaLabel))
    row.append(btn)
  } else if (statusText) {
    const pill = make('span', 'invitecard-status', statusText)
    pill.setAttribute('aria-disabled', 'true')
    row.append(pill)
  }

  card.replaceChildren(top, row)
}

export function inviteCard(invite: InviteRef): HTMLElement {
  const card = make('div', 'invitecard')
  card.dataset.invite = JSON.stringify(invite)
  renderInviteCard(card, invite)
  return card
}

/** Cards of this kind on screen: in Messages or a room's text, and in the open bubbles. */
const cardsShown = (kind: string): HTMLElement[] => [...talkViews].flatMap(({ lines }) => [...lines.querySelectorAll<HTMLElement>(kind)])
export function refreshInviteCards(): void {
  for (const card of cardsShown('.invitecard[data-invite]')) {
    try { renderInviteCard(card, JSON.parse(card.dataset.invite!) as InviteRef) } catch { /* ignore */ }
  }
}

const previewEndpoint = (): string => {
  if (online() && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/i.test(net.base)) return net.base.replace(/\/$/, '')
  return (addresses.front || net.base || '').replace(/\/$/, '')
}
const linkPreviewer = createLinkPreviewer({
  endpoint: previewEndpoint,
  onUpdate: (href) => refreshLinkCards(href),
})
const linkCardDeps: LinkCardDeps = {
  copy: (href) => { void rooftop.copy(href); showNoticeToast(t.copied) },
  open: (href) => { void followLink(href) },
  zoomImage: (src) => viewer.open(src),
  onEmbedPlay: () => pauseOtherMedia(),
  onLayoutChange: () => holdTheEnd(),
  labels: () => ({
    copyLink: t.copyLink,
    openLink: t.openLink,
    playEmbed: t.playEmbed,
    closeEmbed: t.closeEmbed,
    copied: t.copied,
  }),
}
export function linkCard(hint: LinkHint, linkKey: string): HTMLElement {
  const card = make('div', 'linkcard')
  card.setAttribute('role', 'link')
  card.tabIndex = 0
  card.dataset.linkKey = linkKey
  card.dataset.linkHref = hint.href
  card.dataset.linkHint = JSON.stringify(hint)
  renderLinkCard(card, hint, linkPreviewer.get(hint.href), linkCardDeps)
  // Image cards are drawn from the link alone: nothing to fetch.
  if (hint.layout !== 'image') linkPreviewer.ensure(hint.href)
  return card
}
export function refreshLinkCards(onlyHref?: string): void {
  let changed = false
  for (const card of cardsShown('.linkcard[data-link-href]')) {
    const href = card.dataset.linkHref
    if (!href || (onlyHref && href !== onlyHref)) continue
    try {
      const hint = JSON.parse(card.dataset.linkHint!) as LinkHint
      const prevSig = card.dataset.sig
      renderLinkCard(card, hint, linkPreviewer.get(href), linkCardDeps)
      if (card.dataset.sig !== prevSig) changed = true
    } catch { /* ignore */ }
  }
  if (changed) holdTheEnd()
}
/** Inline playable video or audio clip card in chat, with immediate expand and download actions. */
export function mediaCard(file: FileRef, url: string, mediaKey?: string, posterUrl?: string): HTMLElement {
  const video = isVideoType(file.type)
  const name = file.name || (video ? 'rooftop-clip.mp4' : 'rooftop-audio.weba')
  const isClip = /^clip[-_\s]/i.test(name)
  const sizeLabel = file.size ? t.bytes(file.size) : fileBadge(file)
  const card = make('div', `mediacard ${video ? 'video' : 'audio'}`)
  if (mediaKey) card.dataset.mediaKey = mediaKey
  card.dataset.fileUrl = url
  card.dataset.fileName = name
  card.dataset.fileType = file.type
  card.dataset.fileSize = sizeLabel

  const head = make('div', 'mediacard-head')
  const badge = make('span', `mediacard-badge ${isClip ? 'clip' : video ? 'vid' : 'aud'}`, isClip ? t.clipBadge : video ? t.videoBadge : t.audioBadge)
  const meta = make('span', 'mediacard-meta')
  const title = make('b', 'mediacard-name', name)
  title.title = name
  meta.append(title, make('small', '', sizeLabel))
  const acts = make('span', 'mediacard-acts')
  const save = (ev: Event): void => {
    ev.stopPropagation()
    void saveAttachment(downloadUrl(url), name, file.type, down)
  }
  const down = glyphButton('b b-soft b-icon b-sm filedown', 'download', t.downloadFile, save)
  const playFailed = (player: HTMLMediaElement, says: string): void => {
    if (card.querySelector('.mediacard-error')) return
    player.hidden = true
    const fallback = make('div', 'mediacard-error')
    fallback.append(make('span', '', says), textButton('b b-soft b-sm', t.downloadFile, save))
    card.append(fallback)
  }

  if (video) {
    const player = make('video', 'mediacard-video') as HTMLVideoElement
    const applyVideoBox = (w: number, h: number): void => {
      const ratio = Math.min(3.5, Math.max(0.35, w / h))
      player.style.aspectRatio = `${w} / ${h}`
      const targetW = Math.round(Math.max(240, Math.min(550, 360 * ratio)))
      card.style.width = `${targetW}px`
    }
    player.src = url
    if (posterUrl) player.poster = posterUrl
    player.controls = true
    player.playsInline = true
    player.setAttribute('playsinline', '')
    player.setAttribute('webkit-playsinline', '')
    player.preload = 'metadata'
    if (file.width && file.height) applyVideoBox(file.width, file.height)
    else player.style.aspectRatio = '16 / 9'
    player.addEventListener('loadedmetadata', () => {
      if (!file.width && !file.height && player.videoWidth && player.videoHeight) {
        applyVideoBox(player.videoWidth, player.videoHeight)
      }
      holdTheEnd()
    })
    player.addEventListener('play', () => pauseOtherMedia(player))
    player.addEventListener('error', () => playFailed(player, t.videoPlayFailed))
    const expand = glyphButton('b b-soft b-icon b-sm mediaexpand', 'maximize-2', t.videoExpand, (ev) => {
      ev.stopPropagation()
      openLarge(card)
    })
    acts.append(expand, down)
    head.append(badge, meta, acts)
    card.append(head, player)
  } else {
    const player = make('audio', 'mediacard-audio') as HTMLAudioElement
    player.src = url
    player.controls = true
    player.preload = 'metadata'
    let rate = 1
    const speedBtn = textButton('b b-soft b-sm mediacard-speed', formatPlaybackRate(rate), (ev) => {
      ev.stopPropagation()
      rate = nextAudioPlaybackRate(rate)
      player.playbackRate = rate
      speedBtn.textContent = formatPlaybackRate(rate)
      speedBtn.classList.toggle('is-fast', rate > 1)
    })
    speedBtn.title = tr('Vitesse de lecture', 'Playback speed')
    speedBtn.setAttribute('aria-label', speedBtn.title)
    acts.append(speedBtn, down)
    head.append(badge, meta, acts)
    player.addEventListener('play', () => {
      player.playbackRate = rate
      pauseOtherMedia(player)
    })
    head.addEventListener('click', (ev) => {
      if ((ev.target as Element | null)?.closest('button')) return
      ev.stopPropagation()
      if (player.hidden) return
      if (player.paused) {
        pauseOtherMedia(player)
        void player.play().catch(() => {})
      } else {
        player.pause()
      }
    })
    player.addEventListener('error', () => playFailed(player, t.audioPlayFailed))
    card.append(head, player)
  }
  return card
}

/** A non-image file in the conversation: type badge, original filename, byte size, and immediate download button. */
export function fileCard(file: FileRef, url: string): HTMLElement {
  const card = make('div', 'filecard')
  const badgeText = fileBadge(file)
  const name = file.name || `rooftop.${badgeText.toLowerCase()}`
  const sizeLabel = file.size ? t.bytes(file.size) : badgeText
  const kind = fileKind(file)
  const preview = canPreviewFile(name, file.type)
  card.dataset.fileUrl = url
  card.dataset.fileName = name
  card.dataset.fileType = file.type
  card.dataset.fileSize = sizeLabel
  card.dataset.fileBadge = badgeText
  card.dataset.fileKind = kind
  card.title = preview ? `${t.previewFile} · ${name}` : name
  const badge = make('span', 'filebadge', badgeText)
  badge.dataset.kind = kind
  const info = make('span', 'fileinfo')
  const title = make('b', 'filename', name)
  title.title = name
  const meta = make('small', 'filemeta', sizeLabel)
  info.append(title, meta)
  const down = glyphButton('b b-soft b-icon b-sm filedown', 'download', t.downloadFile)
  card.append(badge, info, down)
  return card
}
/** A GIF in the conversation, in the box its size gives before it arrives: never taller than a few lines. */
export function gifImage(gif: { url: string; width: number; height: number }): HTMLImageElement {
  const image = make('img', 'gif')
  image.src = gif.url
  image.alt = 'GIF'
  image.loading = 'lazy'
  image.draggable = false
  const applyDims = (w: number, h: number): void => {
    const dispW = fitGifDisplayWidth(w, h)
    if (!dispW) return
    image.style.aspectRatio = `${w} / ${h}`
    image.style.width = `${dispW}px`
  }
  applyDims(gif.width, gif.height)
  image.addEventListener('load', () => {
    if (image.naturalWidth > 0 && image.naturalHeight > 0) {
      applyDims(image.naturalWidth, image.naturalHeight)
    }
    holdTheEnd()
  })
  return image
}
/** What people put under a message: each emoji and how many, lit when one of them is mine, who
 * under the mouse; a press adds mine or takes it back, the last one adds another. */
export function reactionRow(reactions: Reaction[], reacting: Reacting): HTMLElement {
  const row = make('span', 'reacts')
  for (const reaction of reactions) {
    const mine = reaction.by.includes(reacting.me)
    const chip = make('button', mine ? 'b b-quiet react mine' : 'b b-quiet react')
    chip.type = 'button'
    chip.dataset.react = reaction.emoji
    chip.title = reaction.by.map(reacting.nameOf).join(', ')
    chip.setAttribute('aria-pressed', String(mine))
    const customName = customEmojiTokenName(reaction.emoji)
    const custom = customName ? customEmojiByName(customName) : undefined
    const glyphNode = custom ? customEmojiImg(custom, 'react-emoji') : rooftopEmojiNode(reaction.emoji, 'react-emoji')
    chip.append(glyphNode, make('b', '', String(reaction.by.length)))
    row.append(chip)
  }
  const more = make('button', 'b b-quiet react add')
  more.type = 'button'
  more.dataset.reactAdd = ''
  iconButton(more, 'smile-plus', t.addReaction)
  row.append(more)
  return row
}
