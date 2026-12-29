/** The big card of the home: the live room that matters most, or what to start when nobody talks. */
import { namesList } from '../../../../shared/faces'
import type { Person } from '../../../../shared/home'
import { icon } from '../../icons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { tr } from '../../words'
import { make } from '../core'
import { button, opens } from './dom'
import { facesIn, favButton, joinButton, mentionBadge, moreButton, namesIn, privateBadge, roomCover, topicOf } from './room-cards'
import type { Home, HomeRoom } from './types'

/** The live room one is in, or where one's friends are. */
export function heroLive(home: Home, room: HomeRoom, friendNames: Set<string>): HTMLElement {
  const hero = make('div', `hv-hero${room.hasStream ? ' stream' : ''}${room.inThisRoom ? ' mine' : ''}`)
  hero.dataset.feature = 'home.hero'
  opens(hero, () => { home.close(); home.deps.peekRoomById(room.id) })
  const friendsHere = room.members.filter((m) => friendNames.has(m.name.toLowerCase())).length

  const meta = make('div', 'hv-hero-meta')
  const livePill = make('span', `hv-hero-badge${room.hasStream ? ' stream' : ''}`)
  livePill.append(make('i', 'hv-dot'), make('span', '', room.hasStream ? tr('STREAM EN DIRECT', 'LIVE STREAM') : tr('EN DIRECT', 'LIVE NOW')))
  meta.append(livePill, make('span', 'hv-hero-chip', tr(`${room.members.length} en vocal`, `${room.members.length} in voice`)))
  if (friendsHere > 0) {
    meta.append(make('span', 'hv-hero-chip hv-friends-chip', friendsHere === 1 ? tr('1 ami dedans', '1 friend inside') : tr(`${friendsHere} amis dedans`, `${friendsHere} friends inside`)))
  }
  meta.append(...mentionBadge(room))

  const identity = make('div', 'hv-hero-id')
  const titles = make('div', 'hv-hero-titles')
  const h2 = make('h2')
  setEmojiText(h2, room.name)
  const topicP = make('p', room.topic ? '' : 'hv-muted')
  setEmojiText(topicP, topicOf(room))
  titles.append(h2, ...privateBadge(room), topicP)
  identity.append(roomCover(room, true, true), titles, favButton(home, room), ...moreButton(home, room))

  const bot = make('div', 'hv-hero-bot')
  const who = make('div', 'hv-hero-who')
  who.append(facesIn(home, room, 6, 'hv-hero-faces', 'hv-hero-fc', 'hv-more'), make('span', 'hv-hero-names', namesIn(room)))
  bot.append(who, room.hasStream
    ? joinButton(home, room, 'b hv-hero-join', 'monitor', tr('Regarder & rejoindre', 'Watch & join'))
    : joinButton(home, room, 'b hv-hero-join', 'audio-lines'))
  hero.append(meta, identity, bot)
  return hero
}

/** Signed-in user with zero friends: one clear gesture to open a private voice room and copy the Web invite link. */
export function heroZeroFriendVoice({ deps, state, view, redraw }: Home): HTMLElement {
  const hero = make('div', 'hv-hero hv-hero-launch hv-hero-zero-friend')
  hero.dataset.feature = 'home.hero'
  const titles = make('div', 'hv-hero-titles')
  titles.append(
    make('h2', '', tr('Invite un ami en vocal', 'Invite a friend to voice')),
    make('p', '', tr("Un clic ouvre un salon privé en vocal et copie le lien d'invitation Web.", 'One click opens a private voice room and copies the Web invite link.')),
  )
  const chips = make('div', 'hv-starters')
  const go = button('', 'b b-main hv-starter hv-zero-voice')
  go.disabled = state.quickVoiceBusy
  go.innerHTML = `${icon('audio-lines')}<span></span>`
  go.lastElementChild!.textContent = state.quickVoiceBusy
    ? tr('Création…', 'Creating…')
    : tr('Invite un ami en vocal', 'Invite a friend to voice')
  go.addEventListener('click', () => {
    if (state.quickVoiceBusy) return
    deps.onFeedTelemetry('ux_feed_action', 'zero_friend_voice')
    state.quickVoiceBusy = true
    redraw()
    void deps.launchQuickVoice().finally(() => {
      state.quickVoiceBusy = false
      redraw()
    })
  })
  chips.append(go)
  const addServer = button('', 'b b-soft hv-starter hv-zero-server')
  addServer.innerHTML = `${icon('globe')}<span></span>`
  addServer.lastElementChild!.textContent = tr('Rejoindre ou créer un serveur', 'Join or create a server')
  addServer.addEventListener('click', () => {
    deps.onFeedTelemetry('ux_feed_action', 'zero_friend_server')
    deps.openAddServer()
  })
  chips.append(addServer)
  if (deps.canCreateRoom()) {
    const custom = button('', 'b b-soft hv-starter hv-custom-room')
    custom.innerHTML = `${icon('plus')}<span>${tr('Nom personnalisé…', 'Custom name…')}</span>`
    custom.addEventListener('click', () => {
      state.launchOpen = true
      redraw()
      view.querySelector<HTMLInputElement>('.hv-launch-input')?.focus()
    })
    chips.append(custom)
  }
  hero.append(titles, chips)
  return hero
}

/** Nobody one knows is in voice: call a friend who is there, or open a room in one press. */
export function heroLaunch({ deps, state, view, close, redraw }: Home, freeFriends: Person[]): HTMLElement {
  const hero = make('div', `hv-hero hv-hero-launch${freeFriends.length ? ' has-avail' : ''}`)
  hero.dataset.feature = 'home.hero'
  const titles = make('div', 'hv-hero-titles')
  const names = namesList(freeFriends.slice(0, 3).map((f) => f.displayName || f.name), tr('et', 'and'))
  const canCreate = deps.canCreateRoom()
  const heading = !canCreate
    ? freeFriends.length === 1 ? tr(`${names} est dispo`, `${names} is online`) : tr(`${names} sont dispo`, `${names} are online`)
    : freeFriends.length === 1
      ? tr(`${names} est dispo · Lance un salon`, `${names} is online · Start a room`)
      : freeFriends.length > 1
        ? tr(`${names} sont dispo · Lance un salon`, `${names} are online · Start a room`)
        : tr('Lance un salon en un clic', 'Start a room in one click')
  const sub = !canCreate
    ? tr('Personne en vocal pour le moment. Appelle un ami pour lancer la conversation.', 'Quiet right now. Call a friend to get talking.')
    : freeFriends.length
      ? tr("Tes amis sont en ligne mais personne n'est encore en vocal. Ouvre un salon en un clic pour les rassembler.", 'Your friends are online and free. Open a room in one click to hang out.')
      : tr('Personne en vocal pour le moment. Choisis une ambiance ou ouvre un salon pour tes amis.', 'Quiet right now. Pick a vibe or open a room for your friends.')
  titles.append(make('h2', '', heading), make('p', '', sub))

  const chips = make('div', 'hv-starters')
  for (const f of freeFriends.slice(0, 3)) {
    const chip = button('', 'b hv-starter hv-starter-friend')
    const face = make('span', 'hv-starter-ava')
    face.append(deps.faceOf(f))
    const phone = make('span', 'hv-starter-ico')
    phone.innerHTML = icon('phone')
    const shown = f.displayName || f.name
    chip.append(face, phone, make('span', '', tr(`Appeler ${shown}`, `Call ${shown}`)))
    chip.addEventListener('click', () => { close(); deps.callDm(f.id) })
    chips.append(chip)
  }
  if (canCreate) chips.append(...roomStarters())
  hero.append(titles, chips)
  return hero

  /** Only whoever may make a room sees the ways to make one, as in the desktop app. */
  function roomStarters(): HTMLElement[] {
    const starters: Array<[string, string]> = [
      ['Chill', tr('Discussion détendue', 'Casual hangout')],
      ['Gaming', tr('On lance une game', 'Queueing up')],
      ['Watch party', tr("Partage d'écran en direct", 'Live screen share')],
      ['Build', tr('Session focus & code', 'Focus & build session')],
    ]
    const ways = starters.map(([name, topic]) => {
      const chip = button('', 'b b-soft hv-starter')
      chip.innerHTML = `${icon('audio-lines')}<span>${name}</span>`
      chip.addEventListener('click', () => { close(); deps.createRoom(name, topic) })
      return chip
    })
    const custom = button('', 'b b-main hv-starter hv-custom-room')
    custom.innerHTML = `${icon('plus')}<span>${tr('Nom personnalisé…', 'Custom name…')}</span>`
    custom.addEventListener('click', () => {
      state.launchOpen = true
      redraw()
      view.querySelector<HTMLInputElement>('.hv-launch-input')?.focus()
    })
    return [...ways, custom]
  }
}

/** Under a live room one is not in: the friends who are free, and a room for them. */
export function freeFriendsBar({ deps, close }: Home, freeFriends: Person[]): HTMLElement {
  const bar = make('div', 'hv-avail-bar')
  const left = make('div', 'hv-avail-left')
  const stack = make('span', 'hv-mini-faces')
  for (const f of freeFriends.slice(0, 4)) {
    const one = make('span', 'hv-avail-fc')
    one.append(deps.faceOf(f))
    stack.append(one)
  }
  const names = namesList(freeFriends.slice(0, 3).map((f) => f.displayName || f.name), tr('et', 'and'))
  left.append(stack, make('span', 'hv-avail-txt', freeFriends.length === 1
    ? tr(`${names} est dispo : lancer un salon ensemble ?`, `${names} is free: start a room together?`)
    : tr(`${names} sont dispo : lancer un salon ensemble ?`, `${names} are free: start a room together?`)))
  const go = button('', 'b b-main b-sm hv-avail-btn')
  go.innerHTML = `${icon('plus')}<span>${tr('Lancer un salon', 'Start a room')}</span>`
  go.addEventListener('click', () => {
    close()
    deps.createRoom(freeFriends.length === 1 ? tr(`Salon avec ${names}`, `Room with ${names}`) : tr('Salon entre amis', 'Friends room'), '')
  })
  bar.append(left, go)
  return bar
}
