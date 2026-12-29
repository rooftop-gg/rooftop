/** The soundbox: entrance sounds, playing and adding sounds. */
import { isUnchecked } from '../../runtime/upload'
import { UPLOAD_MAX } from '../../../../shared/protocol'
import {
  toggleSoundboxFavorite, SOUNDBOX_FAVS_STORAGE_KEY, normalizeSoundKey, ENTRANCE_SOUND_STORAGE_KEY,
  canPlayEntranceSound, resolveSoundKey, type Played, type Starter, isStarter, STARTERS, ROOM_SOUND_EVERY,
  SOUNDS_MAX, SOUND_NAME_MAX,
} from '../../../../shared/soundbox'
import { playSound, soundboxVolume, makeSound } from '../../runtime/soundbox'
import { rooftopEmojiNode } from '../../runtime/emoji-sprites'
import { lang, t } from '../../words'
import { $, kept, make, net, voice } from '../core'
import '../shell'
import {
  accountState, boardAnchor, boardMode, callsState, conversation, home, iconButton, isAfk, navigationState,
  paintBoard, pausedIn, showNoticeToast, talksHere, tr, voiceRoom,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const soundboxState = {} as {
  pendingSoundAdd: string | null
  boardNote: string
}

export function toggleSoundboxFav(key: string): void {
  callsState.soundboxFavs = toggleSoundboxFavorite(callsState.soundboxFavs, key)
  kept.set(SOUNDBOX_FAVS_STORAGE_KEY, JSON.stringify(callsState.soundboxFavs))
  if (boardMode === 'sound') {
    $('#boardbody').dataset.shown = ''
    paintBoard()
  }
}

export function setEntranceSoundKey(key: string | null): void {
  callsState.entranceSoundKey = normalizeSoundKey(key)
  kept.set(ENTRANCE_SOUND_STORAGE_KEY, callsState.entranceSoundKey ?? '')
  if (boardMode === 'sound') {
    $('#boardbody').dataset.shown = ''
    paintBoard()
  }
}

export function maybePlayEntranceSound(channelId: string, mutedOnJoin: boolean): void {
  const now = Date.now()
  if (voice.channel !== channelId || voice.call) return
  if (!canPlayEntranceSound({
    entranceKey: callsState.entranceSoundKey,
    isAfk: isAfk(voiceRoom()),
    mutedOnJoin,
    serverMuted: navigationState.hushedRoom === channelId,
    paused: (pausedIn.get(channelId) ?? 0) > now,
    canTalk: talksHere(),
    lastPlayedAt: callsState.lastEntranceSoundAt,
    now,
  })) return
  const played = resolveSoundKey(callsState.entranceSoundKey, home.sounds)
  if (!played) return
  callsState.lastEntranceSoundAt = now
  callsState.lastSoundAt = now
  voice.sendSound(played)
  if (talksHere() && navigationState.hushedRoom !== channelId) net.send({ t: 'sound', channel: channelId, sound: played })
  const selfSender = net.me ?? undefined
  pulseSoundGlow(selfSender)
  hearSound(played, selfSender)
}
function soundSource(played: Played): { box: Starter } | { url: string } | null {
  return 'box' in played ? (isStarter(played.box) ? { box: played.box } : null) : /^[a-f0-9]{32}$/.test(played.file) ? { url: home.file(played.file) } : null
}
export function hearSound(played: Played, sender?: string): void {
  const source = soundSource(played)
  if (source && !voice.deafened) playSound(source, soundboxVolume(), (element) => voice.outputTo(element), sender)
}
export function soundName(played: Played): string { return 'box' in played ? STARTERS.find((one) => one.id === played.box)?.[lang] ?? '' : played.name }
export function soundEmoji(played: Played): string { return 'box' in played ? STARTERS.find((one) => one.id === played.box)?.emoji ?? '🔊' : home.sounds.find((one) => one.file === played.file)?.emoji ?? '🔊' }
export function playIn(played: Played): void {
  const now = Date.now()
  const talk = conversation()
  const inServerCall = !voice.call && !!voice.channel
  const inThisDmCall = !!talk && voice.call === talk
  const openedFromVoiceDock = boardAnchor?.id === 'docktools' || boardAnchor?.id === 'docksound' || !!boardAnchor?.classList.contains('udock-sfx')
  const inCallNow = inThisDmCall || (inServerCall && (!talk || openedFromVoiceDock)) || (!talk && !!voice.call)
  // Snappy trigger rate in live calls (`ROOM_SOUND_EVERY`), slightly calmer for DM chat messages.
  if (now - callsState.lastSoundAt < (inCallNow ? ROOM_SOUND_EVERY : 1000)) return
  let inRoom = false
  if (inThisDmCall) {
    voice.sendSound(played)
    home.sound(talk, played, true)
  } else if (inServerCall && (!talk || openedFromVoiceDock)) {
    inRoom = true
    voice.sendSound(played)
    if (talksHere() && navigationState.hushedRoom !== voice.channel) net.send({ t: 'sound', channel: voice.channel!, sound: played })
  } else if (talk) {
    if (!home.sound(talk, played)) return
  } else if (voice.call) {
    voice.sendSound(played)
    home.sound(voice.call, played, true)
  } else return
  callsState.lastSoundAt = now
  const selfSender = (inRoom ? net.me : home.me) ?? undefined
  pulseSoundGlow(selfSender)
  hearSound(played, selfSender)
}
const soundHeard = new Map<string, number>()
export const soundGlowTimers = new Map<string, ReturnType<typeof setTimeout>>()
export function clearSoundGlow(memberId: string | null | undefined): void {
  if (!memberId) return
  const prev = soundGlowTimers.get(memberId)
  if (prev) {
    clearTimeout(prev)
    soundGlowTimers.delete(memberId)
  }
  const sel = `.stage-seat[data-id="${CSS.escape(memberId)}"]`
  document.querySelectorAll<HTMLElement>(sel).forEach((el) => el.classList.remove('sound-playing'))
}
function pulseSoundGlow(memberId: string | null | undefined): void {
  if (!memberId) return
  const prev = soundGlowTimers.get(memberId)
  if (prev) clearTimeout(prev)
  const apply = (on: boolean): void => {
    const sel = `.stage-seat[data-id="${CSS.escape(memberId)}"]`
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => el.classList.toggle('sound-playing', on))
  }
  apply(true)
  soundGlowTimers.set(memberId, setTimeout(() => {
    soundGlowTimers.delete(memberId)
    apply(false)
  }, 2400))
}

export function receiveCallSound(from: string, payload: unknown, playAudio = true): void {
  if (!payload || typeof payload !== 'object') return
  const said = payload as { box?: unknown; file?: unknown; name?: unknown }
  const played: Played | null = isStarter(said.box) ? { box: said.box } : typeof said.file === 'string' && /^[a-f0-9]{32}$/.test(said.file) ? { file: said.file, name: String(said.name ?? '').slice(0, 40) } : null
  // Someone cut for me is not heard here either; deduplicate LiveKit + WS relay of the same trigger without swallowing fast consecutive sounds.
  if (!played || voice.listenTo(from).muted) return
  const now = Date.now()
  const soundKey = 'box' in played ? `box:${played.box}` : `file:${played.file}`
  const dedupKey = `${from}:${soundKey}`
  if (now - (soundHeard.get(dedupKey) ?? 0) < 450) return
  soundHeard.set(dedupKey, now)
  if (soundHeard.size > 200) for (const [k, at] of soundHeard) if (now - at > 5000) soundHeard.delete(k)
  pulseSoundGlow(from)
  if (playAudio) hearSound(played, from)
  // In a room the sound and the glow on its player say enough; only a conversation's call names it.
  if (!voice.call) return
  const who = net.members.get(from)?.name || home.friends.get(from)?.name || voice.livePeers.get(from)?.name || ''
  if (who) showNoticeToast(`${who} : ${soundEmoji(played)} ${soundName(played)}`, 'info')
}
voice.onSound((from, payload) => { receiveCallSound(from, payload, true) })
voice.onSignal('sound_ui', (from, payload) => { receiveCallSound(from, payload, false) })
soundboxState.pendingSoundAdd = null
export let pendingSoundAddAt = 0
function explainSoundError(error: unknown): string {
  if (isUnchecked(error)) return t.scanUnavailable
  const err = error as { message?: string; status?: number; code?: string } | null
  const msg = String(err?.message ?? '')
  const status = typeof err?.status === 'number' ? err.status : 0
  if (msg === 'sound_silent' || msg === 'nothing to hear') return t.soundSilent
  if (msg === 'sound_decode_failed') return t.soundBad
  if (status === 401 || msg.includes('not connected')) return t.soundSignIn
  if (status === 409 || err?.code === 'sound_limit') return t.soundMaxReached(SOUNDS_MAX)
  if (status === 413) return t.soundTooBig
  if (status === 415) return t.soundBad
  if (status === 422 || msg.includes('security scan')) return t.soundBlocked
  if (status === 429 || msg.includes('too many') || msg.includes('quota')) return t.soundTooFast
  if (status >= 500) return t.soundUploadFailed
  return t.soundUploadFailed
}
/** One's own sound from a file: cut to its first five seconds, levelled, kept on the front desk under its name. */
export function addSound(): void {
  if (!accountState.account.signedIn) {
    showNoticeToast(t.soundSignIn, 'warn')
    return
  }
  if (home.sounds.length >= SOUNDS_MAX) {
    const msg = t.soundMaxReached(SOUNDS_MAX)
    soundboxState.boardNote = msg
    if (boardMode === 'sound') { $('#boardbody').dataset.shown = ''; paintBoard() }
    showNoticeToast(msg, 'warn')
    return
  }
  const input = $<HTMLInputElement>('#soundfile')
  input.value = ''
  const add = async (file: File): Promise<void> => {
    if (file.size > UPLOAD_MAX) {
      soundboxState.boardNote = t.soundTooBig
      if (boardMode === 'sound') { $('#boardbody').dataset.shown = ''; paintBoard() }
      showNoticeToast(t.soundTooBig, 'warn')
      return
    }
    try {
      const made = await makeSound(file)
      const stored = await home.uploadSound(made)
      const soundTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, SOUND_NAME_MAX) || t.soundbox
      const alreadyHad = home.sounds.some((one) => one.file === stored.id)
      soundboxState.pendingSoundAdd = stored.id
      pendingSoundAddAt = Date.now()
      home.keepSound(stored.id, soundTitle)
      if (alreadyHad) {
        soundboxState.pendingSoundAdd = null
        soundboxState.boardNote = ''
        showNoticeToast(t.soundAdded, 'info')
      }
    } catch (error) {
      soundboxState.pendingSoundAdd = null
      console.warn('[soundbox]', error)
      const msg = explainSoundError(error)
      soundboxState.boardNote = msg
      if (boardMode === 'sound') { $('#boardbody').dataset.shown = ''; paintBoard() }
      showNoticeToast(msg, 'warn', isUnchecked(error) ? { label: t.retry, run: () => { void add(file) } } : undefined)
    }
  }
  input.onchange = () => { const file = input.files?.[0]; if (file) void add(file) }
  input.click()
}
soundboxState.boardNote = ''
export function soundBoard(body: HTMLElement): void {
  const shown = JSON.stringify(['sound', home.sounds, lang, soundboxState.boardNote, callsState.soundboxFavs, callsState.entranceSoundKey])
  if (body.dataset.shown === shown) return
  body.dataset.shown = shown
  const tile = (emoji: string, name: string, key: 'box' | 'own', id: string): HTMLButtonElement => {
    const button = make('button', 'soundtile b b-soft b-sm')
    button.type = 'button'
    button.dataset[key] = id
    button.title = name
    const ico = make('i')
    ico.append(rooftopEmojiNode(emoji, 'sound-emoji'))
    button.append(ico, make('span', '', name))
    return button
  }
  const makeTileWrap = (emoji: string, name: string, key: 'box' | 'own', id: string): HTMLElement => {
    const favKey = key === 'box' ? `box:${id}` : `file:${id.toLowerCase()}`
    const isFav = callsState.soundboxFavs.includes(favKey)
    const wrap = make('div', key === 'own' ? 'soundtile-wrap has-more' : 'soundtile-wrap')
    const btn = tile(emoji, name, key, id)
    const fav = make('button', isFav ? 'soundtile-fav on b b-quiet b-icon b-sm' : 'soundtile-fav b b-quiet b-icon b-sm')
    fav.type = 'button'
    fav.dataset.soundFav = favKey
    iconButton(fav, 'star', isFav ? tr('Retirer des favoris', 'Remove from favorites') : tr('Ajouter aux favoris', 'Add to favorites'))
    if (key === 'own') {
      const edit = make('button', 'soundtile-more b b-quiet b-icon b-sm')
      edit.type = 'button'
      edit.dataset.soundMore = id
      iconButton(edit, 'more', t.moreActions)
      wrap.append(btn, fav, edit)
    } else {
      wrap.append(btn, fav)
    }
    return wrap
  }

  const sections: HTMLElement[] = []

  // Dedicated Favorites section at the very top when at least 1 favorite resolves
  const favGrid = make('div', 'soundgrid')
  let favCount = 0
  for (const favKey of callsState.soundboxFavs) {
    if (favKey.startsWith('box:')) {
      const st = STARTERS.find((s) => s.id === favKey.slice(4))
      if (!st) continue
      favGrid.append(makeTileWrap(st.emoji, st[lang], 'box', st.id))
      favCount += 1
    } else if (favKey.startsWith('file:')) {
      const file = favKey.slice(5)
      const own = home.sounds.find((s) => s.file.toLowerCase() === file)
      if (!own) continue
      favGrid.append(makeTileWrap(own.emoji ?? '🔊', own.name, 'own', own.file))
      favCount += 1
    }
  }
  if (favCount > 0) {
    sections.push(make('h3', 'soundbox-fav-heading', `★ ${tr('Favoris', 'Favorites')}`), favGrid)
  }

  const rooftops = make('div', 'soundgrid')
  for (const one of STARTERS.filter((s) => s.group === 'rooftop')) rooftops.append(makeTileWrap(one.emoji, one[lang], 'box', one.id))
  const mine = make('div', 'soundgrid')
  for (const one of home.sounds) {
    mine.append(makeTileWrap(one.emoji ?? '🔊', one.name, 'own', one.file))
  }
  const add = make('button', 'soundtile add b b-quiet b-sm')
  add.type = 'button'
  add.dataset.addsound = ''
  add.title = home.sounds.length >= SOUNDS_MAX ? t.soundMaxReached(SOUNDS_MAX) : t.soundAbout
  add.append(make('i', '', '+'), make('span', '', t.soundAdd))
  mine.append(add)

  // Personal voice entrance sound selector + 1-click preview
  const entranceRow = make('div', 'soundbox-entrance')
  const entranceLabel = make('label', 'soundbox-entrance-label', tr("Son d'entrée vocal", 'Voice entrance sound'))
  const entranceSelect = make('select', 'soundbox-entrance-select')
  entranceSelect.setAttribute('aria-label', tr("Son d'entrée vocal", 'Voice entrance sound'))
  const noneOpt = make('option', '', tr('Aucun', 'None'))
  noneOpt.value = ''
  entranceSelect.append(noneOpt)

  const roofOptGroup = make('optgroup', '')
  roofOptGroup.label = 'Rooftop'
  for (const st of STARTERS.filter((s) => s.group === 'rooftop')) {
    const opt = make('option', '', `${st.emoji} ${st[lang]}`)
    opt.value = `box:${st.id}`
    roofOptGroup.append(opt)
  }
  entranceSelect.append(roofOptGroup)

  if (home.sounds.length > 0) {
    const mineOptGroup = make('optgroup', '')
    mineOptGroup.label = t.soundsMine
    for (const one of home.sounds) {
      const opt = make('option', '', `${one.emoji ?? '🔊'} ${one.name}`)
      opt.value = `file:${one.file.toLowerCase()}`
      mineOptGroup.append(opt)
    }
    entranceSelect.append(mineOptGroup)
  }

  const resolvedEntrance = resolveSoundKey(callsState.entranceSoundKey, home.sounds)
  entranceSelect.value = resolvedEntrance ? (callsState.entranceSoundKey ?? '') : ''
  entranceSelect.addEventListener('change', () => {
    setEntranceSoundKey(entranceSelect.value || null)
  })

  const previewBtn = make('button', 'soundbox-entrance-preview b b-soft b-icon b-sm')
  previewBtn.type = 'button'
  iconButton(previewBtn, 'play', tr('Écouter un aperçu', 'Preview'))
  previewBtn.disabled = !resolvedEntrance
  previewBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    const current = resolveSoundKey(callsState.entranceSoundKey, home.sounds)
    if (current) hearSound(current)
  })

  const entranceControls = make('div', 'soundbox-entrance-controls')
  entranceControls.append(entranceSelect, previewBtn)
  entranceRow.append(entranceLabel, entranceControls)

  sections.push(
    make('h3', '', 'Rooftop'),
    rooftops,
    make('h3', '', `${t.soundsMine} (${home.sounds.length}/${SOUNDS_MAX})`),
    mine,
    ...(soundboxState.boardNote ? [make('p', 'boardnote', soundboxState.boardNote)] : []),
    entranceRow,
  )
  body.replaceChildren(...sections)
  body.scrollTop = 0
}
