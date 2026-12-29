/** Shared hero-room helpers on the home: cover, star, badges, speakers, and join button. */
import { namesList } from '../../../../shared/faces'
import { icon } from '../../icons'
import { tr } from '../../words'
import { make } from '../core'
import { badgeText, button } from './dom'
import type { Home, HomeRoom } from './types'

/** Its picture, or its first letters on a colour drawn from its name. */
export function roomCover(room: HomeRoom, large: boolean, live: boolean): HTMLElement {
  const cls = `hv-room-cover${large ? ' lg' : ''}${live || room.inThisRoom ? ' live' : ''}`
  if (room.image) {
    const box = make('span', cls)
    const im = make('img')
    im.src = room.image
    im.alt = ''
    im.loading = 'lazy'
    box.append(im)
    return box
  }
  // On 64 bits, as the desktop app and the iPhone: the same room has the same colour everywhere.
  let h = 5381n
  for (const b of new TextEncoder().encode(room.name)) h = BigInt.asUintN(64, h * 33n + BigInt(b))
  const clean = room.name.replace(/[^\p{L}\p{N}]/gu, '')
  const mono = (Array.from(clean).slice(0, 2).join('') || 'R').toUpperCase()
  return make('span', `${cls} hv-room-mono tone-${h % 6n}`, mono)
}

/** The star that keeps a room in one's favourites. */
export function favButton({ deps }: Home, room: HomeRoom): HTMLButtonElement {
  const fav = button('', `b b-quiet b-icon hv-room-fav${room.pinned ? ' on' : ''}`)
  fav.innerHTML = icon('star')
  fav.title = room.pinned ? tr('Retirer des favoris', 'Remove from favorites') : tr('Ajouter aux favoris', 'Add to favorites')
  fav.setAttribute('aria-label', fav.title)
  fav.setAttribute('aria-pressed', String(!!room.pinned))
  fav.addEventListener('click', (e) => { e.stopPropagation(); deps.toggleRoomPin(room.id) })
  return fav
}

/** The room's settings, for who may change them. */
export function moreButton({ deps }: Home, room: HomeRoom): HTMLButtonElement[] {
  if (!room.canManage) return []
  const more = button('', 'b b-quiet b-icon hv-room-more')
  more.innerHTML = icon('more')
  more.title = tr('Réglages du salon', 'Room settings')
  more.setAttribute('aria-label', more.title)
  more.addEventListener('click', (e) => { e.stopPropagation(); deps.openRoomSettings(room.id) })
  return [more]
}

export const mentionBadge = (room: HomeRoom): HTMLElement[] =>
  (room.mentions ? [make('span', 'hv-mention-badge', `@${badgeText(room.mentions)}`)] : [])

export function privateBadge(room: HomeRoom): HTMLElement[] {
  if (!room.closed) return []
  const priv = make('span', 'hv-private-badge')
  priv.innerHTML = `${icon('lock')}<span>${tr('Privé', 'Private')}</span>`
  return [priv]
}

export const topicOf = (room: HomeRoom): string =>
  room.topic || (room.closed ? tr('Salon privé', 'Private room') : tr('Salon vocal ouvert', 'Open voice room'))

/** Joins the room's voice, or takes back to it when one is in it already. */
export function joinButton({ deps, close }: Home, room: HomeRoom, cls: string, ico: string, label = tr('Rejoindre', 'Join')): HTMLButtonElement {
  const join = button('', cls)
  join.innerHTML = `${icon(ico)}<span>${room.inThisRoom ? tr('Revenir', 'Return') : label}</span>`
  join.addEventListener('click', (e) => {
    e.stopPropagation()
    close()
    if (room.inThisRoom) deps.backToVoice()
    else deps.joinRoomById(room.id)
  })
  return join
}

/** The first faces in voice, then how many more: `${cls}` on each, `${more}` on the count. */
export function facesIn({ deps }: Home, room: HomeRoom, max: number, box: string, cls: string, more: string): HTMLElement {
  const faces = make('span', box)
  for (const m of room.members.slice(0, max)) {
    const one = make('span', cls)
    one.append(deps.memberFaceOf(m.name, m.avatar))
    faces.append(one)
  }
  if (room.members.length > max) faces.append(make('span', `${cls} ${more}`, `+${room.members.length - max}`))
  return faces
}

/** « Nora, Liam, Nox, Kael et 3 autres ». */
export function namesIn(room: HomeRoom): string {
  const names = room.members.slice(0, 4).map((m) => m.name)
  const rest = room.members.length - names.length
  return rest > 0
    ? tr(`${names.join(', ')} et ${rest} autres`, `${names.join(', ')} and ${rest} more`)
    : namesList(names, tr('et', 'and'))
}
