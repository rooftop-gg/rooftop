/**
 * Canonical reusable chat thread component shared across the main Messages/Room view (`#lines`)
 * and floating DM bubbles (`dm-dock.ts`). Each mounted `ThreadView` owns its own DOM cache and
 * diff signatures so opening the same DM in multiple surfaces never steals DOM nodes.
 */
import { type Channel, type Message, formatSystemEvent, replyImageId } from '../../../../shared/protocol'
import { isGroupId, type Note, formatCallDuration } from '../../../../shared/home'
import { effectiveStyleView } from '../../../../shared/profiles'
import { themeChatSurfaces } from '../../chatstyle-ui'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { lang, t } from '../../words'
import { kept, make, net, voice } from '../core'
import { lineAuthor } from './line-author'
import {
  autoTranslateVisible, BLOCK, callIn, dayName, e2eeUiRev, e2eeUnreadableReasonFor,
  getMsgTranslationState, hiddenLine, home, inviteScope, isEncryptedChannel, isLightTheme,
  isRoomTranslateOn, isTrustedRooftopServer, jumpToDm, lineOf, localFileUrl, marksOn,
  myName, myPhoto, openMessage, pendingLine, type PendingLine, personOf, placeChildren,
  placeNames, rankIn, type Reacting, readerStyleView, refreshInviteCards, refreshLinkCards,
  resolveAttachmentUrl, resolveAvatarUrl, roomLinePicture, searchState, soundEmoji, soundName,
  stamp, togglePins, tr, translateEnabledByUser, translateScopeKey, translateState,
  translateTargetLang, wordsWaiting,
} from '../index'

export type ThreadTarget =
  | { kind: 'dm'; id: string }
  | { kind: 'room'; channelId: string; roomId?: string }

export interface ThreadRenderInput {
  target: ThreadTarget
  messages: readonly Message[]
  waiting: readonly PendingLine[]
  notes?: readonly Note[]
  room?: Channel
  customRoomBg?: string
  newSince?: number | null
  manualUnread?: boolean
  growing?: boolean
  lastLine?: number
  limit?: number
  onSeeAllPins?: () => void
  onJumpMessage?: (msgId: number) => void
}

export interface ThreadRenderResult {
  painted: boolean
  skipped: boolean
}

export interface ThreadView {
  readonly el: HTMLElement
  render(input: ThreadRenderInput): ThreadRenderResult
  clear(): void
}

export const threadTargetKey = (target: ThreadTarget): string =>
  target.kind === 'dm' ? `dm:${target.id}` : `room:${target.channelId}`

/** « X pinned a message to this channel. See all pinned messages. » */
function pinSysLine(
  id: number,
  at: number,
  who: string,
  inConversation: boolean,
  jump: (() => void) | undefined,
  all: () => void,
): HTMLElement {
  const line = make('p', 'sysline sysline-pin')
  const body = make('span', 'sysline-body')
  const ico = make('span', 'sysline-ico')
  ico.innerHTML = icon('pin')
  const label = make('span', 'sysline-text')
  const said = `${who} ${inConversation
    ? tr('a épinglé un message dans cette conversation.', 'pinned a message to this conversation.')
    : tr('a épinglé un message dans ce salon.', 'pinned a message to this channel.')}`
  if (jump) {
    const go = textButton('sysline-link sysline-go', said, (event) => { event.stopPropagation(); jump() })
    go.title = t.replyJump
    label.append(go)
  } else label.append(said)
  const seeAll = textButton('sysline-link', tr('Voir tous les messages épinglés.', 'See all pinned messages.'), (event) => { event.stopPropagation(); all() })
  label.append(' ', seeAll)
  body.append(ico, label)
  line.append(body, make('time', 'sysline-at', stamp(at)))
  line.dataset.sys = String(id)
  line.title = stamp(at)
  return line
}

export function createThreadView(el: HTMLElement): ThreadView {
  const cache = new Map<string, { sig: string; el: HTMLElement }>()
  let allSig = ''
  let lastCount = -1
  let lastNewest = -1

  const clear = (): void => {
    cache.clear()
    allSig = ''
    lastCount = -1
    lastNewest = -1
    delete el.dataset.marks
  }

  const render = (input: ThreadRenderInput): ThreadRenderResult => {
    const { target, waiting, room, customRoomBg = '', newSince, manualUnread = false, growing = false, lastLine = 0, limit } = input
    const isDm = target.kind === 'dm'
    const friend = isDm ? target.id : null
    const id = isDm ? null : target.channelId
    const targetKey = threadTargetKey(target)
    const is1to1Dm = Boolean(friend && !isGroupId(friend))
    const activeGroup = friend && isGroupId(friend) ? home.groups.get(friend) : undefined

    if (friend) el.dataset.dmTarget = friend
    else delete el.dataset.dmTarget
    el.classList.toggle('dm-bubbles', is1to1Dm)

    const messages = limit && input.messages.length > limit ? input.messages.slice(-limit) : input.messages
    const notes = friend ? (input.notes ?? home.talk(friend).notes) : undefined
    const mine = friend ? home.me : net.me
    const rawFileAt = friend ? home.file : net.file
    const fileScopeOrigin = friend ? (home.front || undefined) : net.base
    const fileAt = (fid: string): string => localFileUrl(fid) ?? resolveAttachmentUrl(fid, rawFileAt, fileScopeOrigin)
    const names = friend && !isGroupId(friend) ? [] : placeNames()
    const roomPolicy = !friend && room?.stylePolicy ? room.stylePolicy : 'full'
    const viewMode = effectiveStyleView(readerStyleView(), roomPolicy)
    const surfaces = themeChatSurfaces(isLightTheme(), customRoomBg)
    const activeTrScope = translateScopeKey(friend, id)

    const newest = messages[messages.length - 1]?.id ?? 0
    const editingHere = searchState.editing?.target === targetKey ? searchState.editing : null
    const marks = `${targetKey}|${newSince ?? ''}:${messages.map((one) => `${one.id}:${one.edited ?? ''}:${one.persona?.id ?? ''}${one.persona?.name ?? ''}${one.webhook?.avatar ?? ''}${one.reactions?.map((r) => `${r.emoji}${r.by.length}${r.by.includes(mine ?? '') ? '+' : ''}`).join('') ?? ''}`).join('|')}#${editingHere?.id ?? ''}~${waiting.map((one) => `${one.nonce}${one.state}${one.look ?? wordsWaiting(one)}`).join(',')}|${viewMode}|${document.documentElement.dataset.theme ?? 'dark'}|${document.documentElement.dataset.palette ?? ''}|bg:${customRoomBg}|tr:${translateState.translateUiRev}:${translateEnabledByUser() ? 1 : 0}:${translateTargetLang()}:${isRoomTranslateOn(activeTrScope) ? 1 : 0}|em:${isDm ? '' : net.emojis.map((e) => e.id).join(',')}|e2ee:${e2eeUiRev()}|lang:${lang}`

    if (lastCount === messages.length && lastNewest === newest && marks === (el.dataset.marks ?? '')) {
      refreshInviteCards(el)
      refreshLinkCards(undefined, el)
      return { painted: false, skipped: true }
    }
    el.dataset.marks = marks
    lastCount = messages.length
    lastNewest = newest

    const reacting: Reacting = {
      me: mine ?? '',
      nameOf: (who) => (who === mine ? (friend ? (home.displayName || kept.get('rooftop.name')) : myName()) || t.you : (friend ? personOf(who).name : net.members.get(who)?.name) ?? '?'),
    }
    const pictureOf = (author: string): string | undefined => {
      if (!friend) return roomLinePicture(author)
      if (author === mine) return myPhoto()
      return personOf(author).picture
    }

    const liveMedia = new Map<string, HTMLElement>()
    const wasPlaying: HTMLMediaElement[] = []
    for (const card of el.querySelectorAll<HTMLElement>('.mediacard[data-media-key]')) {
      liveMedia.set(card.dataset.mediaKey!, card)
      const m = card.querySelector<HTMLMediaElement>('video, audio')
      if (m && !m.paused) wasPlaying.push(m)
    }
    const liveLinks = new Map<string, HTMLElement>()
    for (const card of el.querySelectorAll<HTMLElement>('.linkcard[data-link-key]')) {
      liveLinks.set(card.dataset.linkKey!, card)
    }

    const nextAllSig = `${lang}|${mine}|${targetKey}|${myName()}|${names.join('\u0001')}|${editingHere?.id ?? ''}|${JSON.stringify(inviteScope())}|${marksOn()}`
    if (nextAllSig !== allSig) {
      cache.clear()
      allSig = nextAllSig
    }
    const seen = new Set<string>()
    const reuse = (key: string, sig: string, build: () => HTMLElement): HTMLElement => {
      seen.add(key)
      const had = cache.get(key)
      if (had && had.sig === sig) return had.el
      const built = build()
      cache.set(key, { sig, el: built })
      return built
    }

    const typingIn = editingHere && document.activeElement === editingHere.field
      ? { from: editingHere.field.selectionStart, to: editingHere.field.selectionEnd }
      : null

    const across = friend && notes
      ? new Map(notes.filter((note) => note.wizz || note.sound || note.call).map((note) => [note.id, note]))
      : undefined
    const acrossSys = friend && notes
      ? new Map(notes.filter((note) => note.system).map((note) => [note.id, note]))
      : undefined

    const replyImageById = new Map<number, string>()
    const replyTextById = new Map<number, string>()
    for (const orig of messages) {
      const imgId = replyImageId(orig.files)
      if (imgId) replyImageById.set(orig.id, imgId)
      if (!e2eeUnreadableReasonFor(orig) && orig.text.trim()) {
        replyTextById.set(orig.id, orig.text.replace(/\s+/g, ' ').trim().slice(0, 120))
      }
    }

    const painted: HTMLElement[] = []
    let before: Message | undefined
    const jumpMessage = input.onJumpMessage ?? ((msgId: number) => {
      if (friend) jumpToDm(friend, msgId)
      else if (room?.id) openMessage(room.id, msgId)
    })
    const seeAllPins = input.onSeeAllPins ?? (() => {
      if (friend) togglePins(document.getElementById('dmpinsbtn'), { kind: 'dm', with: friend }, true)
      else if (room?.id) togglePins(document.getElementById('roompins'), { kind: 'room', room: room.id }, true)
    })

    for (const message of messages) {
      const day = new Date(message.at).toDateString()
      const newDay = before ? new Date(before.at).toDateString() !== day : day !== new Date().toDateString()
      if (newDay) painted.push(reuse(`day:${day}`, dayName(message.at), () => make('div', 'day', dayName(message.at))))

      const grpSys = acrossSys?.get(message.id)
      const pinOf = grpSys?.pin ? message.reply?.id ?? 0 : !friend && message.event?.kind === 'pin' ? message.reply?.id ?? 0 : undefined
      if (pinOf !== undefined) {
        const who = message.name || message.event?.target || '?'
        const sig = `pin:${lang}:${who}:${pinOf}`
        if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
          painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
          before = { ...message, author: '' }
          continue
        }
        const line = pinSysLine(message.id, message.at, who, !!friend, pinOf ? () => jumpMessage(pinOf) : undefined, seeAllPins)
        if (growing && message.id > lastLine) line.classList.add('new')
        seen.add(`m:${message.id}`)
        cache.set(`m:${message.id}`, { sig, el: line })
        painted.push(line)
        before = { ...message, author: '' }
        continue
      }

      if (grpSys) {
        const sig = `gsys:${grpSys.text}`
        if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
          painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
          before = { ...message, author: '' }
          continue
        }
        const line = make('p', 'sysline sysline-group')
        const body = make('span', 'sysline-body')
        const ico = make('span', 'sysline-ico')
        ico.innerHTML = icon('info')
        const label = make('span', 'sysline-text', grpSys.text)
        body.append(ico, label)
        line.append(body, make('time', 'sysline-at', stamp(message.at)))
        line.dataset.sys = String(message.id)
        line.title = stamp(message.at)
        if (growing && message.id > lastLine) line.classList.add('new')
        seen.add(`m:${message.id}`)
        cache.set(`m:${message.id}`, { sig, el: line })
        painted.push(line)
        before = { ...message, author: '' }
        continue
      }

      if (!friend && message.event) {
        const ev = message.event
        const sig = `sys:${lang}:${ev.kind}`
        if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
          painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
          before = { ...message, author: '' }
          continue
        }
        const icoName = ev.kind === 'join' ? 'arrow-right'
          : ev.kind === 'leave' ? 'arrow-left'
            : ev.kind === 'kick' ? 'user-x'
              : ev.kind === 'ban' ? 'ban'
                : 'arrow-right'
        const line = make('p', `sysline sysline-${ev.kind}`)
        const body = make('span', 'sysline-body')
        const ico = make('span', 'sysline-ico')
        ico.innerHTML = icon(icoName)
        const label = make('span', 'sysline-text', formatSystemEvent(ev, lang))
        body.append(ico, label)
        line.append(body, make('time', 'sysline-at', stamp(message.at)))
        line.dataset.sys = String(message.id)
        line.title = stamp(message.at)
        if (growing && message.id > lastLine) line.classList.add('new')
        seen.add(`m:${message.id}`)
        cache.set(`m:${message.id}`, { sig, el: line })
        painted.push(line)
        before = { ...message, author: '' }
        continue
      }

      const said: Pick<Note, 'wizz' | 'sound' | 'call' | 'callDurationSec' | 'callMissed'> | undefined = across?.get(message.id) ?? (friend ? undefined : message.wizz ? { wizz: true } : message.sound ? { sound: message.sound } : undefined)
      const canReRing = Boolean(said?.call && friend && !said.callMissed && said.callDurationSec === undefined && voice.call === friend && (home.calls.get(friend)?.length ?? 0) <= 1)
      const acrossSig = said?.call ? `call:${lang}:${said.callMissed ? 'm' : ''}:${said.callDurationSec ?? ''}:${canReRing ? 'r' : ''}` : 'across'
      if (said && cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === acrossSig) {
        painted.push(reuse(`m:${message.id}`, acrossSig, () => make('p')))
        before = { ...message, author: '' }
        continue
      }
      if (said) {
        const who = friend ? personOf(message.author).name : message.name
        const own = message.author === mine
        const named = said.sound ? `${soundEmoji(said.sound)} ${soundName(said.sound)}` : ''
        const text = said.sound ? (own ? t.soundPlayedYou(named) : t.soundPlayed(who, named))
          : said.call
            ? (said.callMissed
              ? tr('Appel manqué', 'Missed call')
              : typeof said.callDurationSec === 'number'
                ? tr(`Appel terminé · ${formatCallDuration(said.callDurationSec, 'fr')}`, `Call ended · ${formatCallDuration(said.callDurationSec, 'en')}`)
                : (own ? t.callStartedYou : t.callStarted(who)))
            : own ? t.wizzYou : `${who} ${!friend ? t.wizzedGroup : t.wizzed}`
        const line = make('p', said.sound ? 'wizzline soundline' : said.call && said.callMissed ? 'wizzline call-missed' : 'wizzline')
        if (said.call) {
          const body = make('span', 'wizz-body')
          const ico = make('span', 'wizz-ico')
          ico.innerHTML = icon('phone')
          body.append(ico, document.createTextNode(text))
          if (said.callMissed && friend) {
            body.append(textButton('b b-soft b-sm call-back-btn', tr('Rappeler', 'Call back'), () => callIn(friend)))
          } else if (canReRing && friend) {
            body.append(textButton('b b-soft b-sm call-back-btn', tr('Sonner', 'Ring again'), () => { home.ring(friend) }))
          }
          line.append(body)
        } else {
          setEmojiText(line, text)
        }
        line.dataset.wizz = String(message.id)
        line.title = stamp(message.at)
        if (growing && message.id > lastLine) line.classList.add('new')
        seen.add(`m:${message.id}`)
        cache.set(`m:${message.id}`, { sig: acrossSig, el: line })
        painted.push(line)
        before = { ...message, author: '' }
        continue
      }

      const hiddenAs = friend ? null : hiddenLine(message)
      if (hiddenAs === 'blocked') {
        if (before?.author !== message.author || !painted.at(-1)?.classList.contains('blockedline')) painted.push(make('p', 'blockedline', t.blockedLine))
        before = message
        continue
      }
      if (hiddenAs === 'ignored') {
        if (before?.author !== message.author || !painted.at(-1)?.classList.contains('ignoredline')) painted.push(make('p', 'blockedline ignoredline', tr("Message d'une personne ignorée", 'Message from someone you ignore')))
        before = message
        continue
      }

      const firstNew = typeof newSince === 'number' && message.id > newSince && (friend ? manualUnread : message.author !== mine) && (!before || before.id <= newSince)
      if (firstNew) painted.push(reuse('newsince', t.newSince, () => make('div', 'newsince', t.newSince)))

      const samePersona = (before?.persona?.id ?? '') === (message.persona?.id ?? '')
        && (before?.persona?.name ?? '') === (message.persona?.name ?? '')
        && (before?.persona?.avatar ?? '') === (message.persona?.avatar ?? '')
      const head = firstNew || !!message.reply || !before || newDay || before.author !== message.author || !samePersona || message.at - before.at > BLOCK
      const picture = head ? lineAuthor(message, pictureOf, (avatar) => resolveAvatarUrl(avatar, friend ? 'home' : 'server')).picture : undefined
      const trSt = getMsgTranslationState(activeTrScope, message.id, message.text)
      const trSig = trSt ? `${trSt.loading ? 'L' : 'D'}:${trSt.entry?.showOriginal ? 'O' : 'T'}:${trSt.entry?.sameLanguage ? 'S' : ''}:${trSt.entry?.targetLang ?? ''}:${trSt.entry?.text ?? ''}` : ''
      const dmSide: 'mine' | 'theirs' | undefined = is1to1Dm ? (message.author === mine ? 'mine' : 'theirs') : undefined
      const verifiedSig = friend
        ? (home.friends.get(message.author)?.official ? 'o' : ((home.friends.get(message.author)?.rooftopTeam || activeGroup?.people.find((p) => p.id === message.author)?.rooftopTeam || (message.author === home.me && home.staff)) ? 't' : ''))
        : (net.members.get(message.author)?.rooftopTeam && isTrustedRooftopServer(net.base) ? 't' : '')
      const replyFallback = message.reply && !message.reply.gone && !message.reply.image
        ? replyImageById.get(message.reply.id)
        : undefined
      const replyTextFallback = message.reply && !message.reply.gone && (!message.reply.text.trim() || message.reply.text.trim() === '🔒')
        ? replyTextById.get(message.reply.id)
        : undefined
      const encFileSig = message.files?.some((f) => f.encrypted)
        ? message.files.map((f) => `${f.id}=${fileAt(f.id)}`).join(',')
        : ''
      const e2eeSig = e2eeUnreadableReasonFor(message) ?? ''
      const sig = `${head}|${dmSide ?? ''}|${verifiedSig}|${replyFallback ?? ''}|${replyTextFallback ?? ''}|${customRoomBg}|${document.documentElement.dataset.palette ?? ''}|${picture ?? ''}|${viewMode}|${document.documentElement.dataset.theme ?? 'dark'}|${friend ? '' : rankIn(net.members.get(message.author), message.channel)}|${trSig}|${encFileSig}|${e2eeSig}|${JSON.stringify(message)}`
      const line = reuse(`m:${message.id}`, sig, () => {
        const made = lineOf(
          message, fileAt, names, head, picture, reacting, liveMedia, liveLinks, viewMode,
          dmSide, activeTrScope, surfaces, replyFallback, false, replyTextFallback,
          { dmId: friend ?? undefined, targetKey },
        )
        if (growing && message.id > lastLine) made.classList.add('new')
        return made
      })
      painted.push(line)
      before = message
    }

    if (activeTrScope && isRoomTranslateOn(activeTrScope)) {
      autoTranslateVisible(activeTrScope, messages.filter((m) => !m.e2ee), mine ?? '')
    }

    const willEncrypt = friend ? !home.connected || home.isDmE2eeEnabled(friend) : isEncryptedChannel(id)
    for (const one of waiting) {
      const said: Message = {
        id: 0,
        channel: id ?? '',
        author: mine ?? '',
        name: reacting.nameOf(mine ?? ''),
        text: one.text,
        at: one.at,
        ...(one.e2ee ? { e2ee: one.e2ee } : {}),
        ...(one.out ? { files: one.out, ...(one.persona ? { persona: one.persona } : {}) } : {}),
      }
      const head = !before || before.author !== said.author || said.at - before.at > BLOCK
      const pSide: 'mine' | undefined = is1to1Dm ? 'mine' : undefined
      painted.push(reuse(
        `p:${one.nonce}`,
        `${one.state}|${one.look ?? wordsWaiting(one)}|${head}|${pSide ?? ''}|${customRoomBg}|${willEncrypt ? 'e' : ''}`,
        () => pendingLine(
          lineOf(
            said, fileAt, names, head, head ? pictureOf(said.author) : undefined,
            undefined, undefined, undefined, viewMode, pSide, '', surfaces, undefined, willEncrypt, undefined,
            { dmId: friend ?? undefined, targetKey },
          ),
          one,
        ),
      ))
      before = said
    }

    for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key)
    placeChildren(el, painted)
    for (const m of wasPlaying) if (m.isConnected && m.paused) void m.play().catch(() => undefined)
    if (editingHere && !editingHere.field.isConnected) {
      searchState.editing = null
    } else if (editingHere && typingIn) {
      editingHere.field.focus({ preventScroll: true })
      editingHere.field.setSelectionRange(typingIn.from, typingIn.to)
    }
    el.dispatchEvent(new Event('painted'))
    return { painted: true, skipped: false }
  }

  return { el, render, clear }
}
