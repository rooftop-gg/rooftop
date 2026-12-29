/** One's friends across the top of the home: in voice, online, offline, then « Inviter ». */
import { onlineAndOffline } from '../../../../shared/faces'
import type { Person } from '../../../../shared/home'
import { icon } from '../../icons'
import { lang, tr } from '../../words'
import { make } from '../core'
import { badgeText, button } from './dom'
import type { Home } from './types'

/** Copies one's friend link; what shows it reads « Copié » for two seconds. */
export function copyFriendLink({ deps, state, redraw }: Home): void {
  deps.copy(deps.friendLink())
  state.copiedUntil = Date.now() + 2000
  redraw()
  setTimeout(() => { if (state.open) redraw() }, 2050)
}

function inviteTile(home: Home): HTMLButtonElement {
  const copied = Date.now() < home.state.copiedUntil
  const tile = button('', `hv-story hv-story-invite${copied ? ' copied' : ''}`)
  const ring = make('span', 'hv-story-ring')
  ring.innerHTML = icon(copied ? 'check' : 'user-plus')
  const ava = make('span', 'hv-story-ava')
  ava.append(ring)
  tile.append(ava, make('span', 'hv-story-name', copied ? tr('Copié ✓', 'Copied ✓') : tr('Inviter', 'Invite')))
  tile.title = tr("Copier mon lien d'ami", 'Copy my friend link')
  tile.addEventListener('click', () => copyFriendLink(home))
  return tile
}

const unreadBadge = (f: Person): HTMLElement[] => (f.unread ? [make('i', 'hv-badge', badgeText(f.unread))] : [])

/** A friend in voice: a press joins their room. */
function voicePill({ deps, close }: Home, f: Person): HTMLButtonElement {
  const roomName = f.where!.room!
  const shown = f.displayName || f.name
  const tile = button('', 'hv-voice-pill hv-story live')
  tile.title = tr(`Rejoindre ${shown} dans ${roomName}`, `Join ${shown} in ${roomName}`)
  const ava = make('span', 'hv-voice-ava')
  const on = make('i', 'hv-voice-on')
  on.innerHTML = icon('volume-2')
  ava.append(deps.faceOf(f), on, ...unreadBadge(f))
  const meta = make('span', 'hv-voice-meta')
  const roomRow = make('span', 'hv-voice-room')
  const roomIco = make('span', 'hv-voice-room-ico')
  roomIco.innerHTML = icon('volume-2')
  roomRow.append(roomIco, make('span', 'hv-voice-room-txt', roomName))
  meta.append(make('span', 'hv-voice-name', shown), roomRow)
  tile.append(ava, meta)
  tile.addEventListener('click', () => { close(); deps.joinFriend(f.where!) })
  return tile
}

/** A friend who is not in voice: a press opens the conversation. */
function friendTile({ deps, close }: Home, f: Person): HTMLButtonElement {
  const st = deps.statusOf(f)
  const shown = f.displayName || f.name
  const tile = button('', f.online ? 'hv-story' : 'hv-story offline')
  tile.title = `${shown} · ${f.mood || (f.online ? st.word : tr('Hors ligne', 'Offline'))}`
  const ring = make('span', 'hv-story-ring')
  ring.append(deps.faceOf(f))
  const ava = make('span', 'hv-story-ava')
  ava.append(ring, ...(f.online ? [make('i', `hv-presence-dot tone-${st.tone}`)] : []), ...unreadBadge(f))
  tile.append(ava, make('span', 'hv-story-name', shown))
  tile.addEventListener('click', () => { close(); deps.openDm(f.id) })
  return tile
}

export function presenceRail(home: Home, friends: Person[]): HTMLElement {
  const rail = make('div', 'hv-rail')
  rail.dataset.feature = 'home.presence_rail'
  const inVoice = friends
    .filter((f) => f.online && f.where?.room)
    .sort((a, b) => a.name.localeCompare(b.name, lang))
  const { online, offline } = onlineAndOffline(friends)

  const group = (cls: string, head: HTMLElement | null, tiles: HTMLElement[], apart = true): void => {
    if (apart && rail.childElementCount) rail.append(make('div', 'hv-rail-sep'))
    const box = make('div', `hv-rail-group ${cls}`)
    const items = make('div', 'hv-rail-items')
    items.append(...tiles)
    box.append(...(head ? [head] : []), items)
    rail.append(box)
  }
  const headOf = (label: string, cls = 'hv-rail-head'): HTMLElement => {
    const head = make('div', cls)
    head.append(make('span', 'hv-rail-label', label))
    return head
  }
  if (inVoice.length) {
    const head = headOf(tr(`EN VOCAL · ${inVoice.length}`, `IN VOICE · ${inVoice.length}`), 'hv-rail-head live')
    const ico = make('span', 'hv-rail-ico')
    ico.innerHTML = icon('audio-lines')
    head.prepend(ico)
    group('hv-rail-voice', head, inVoice.map((f) => voicePill(home, f)))
  }
  // « Inviter » closes the row of who is online, as on the desktop; under an empty head beside the voices, to line up with the faces.
  let head: HTMLElement | null = null
  if (online.length) head = headOf(tr(`EN LIGNE · ${online.length}`, `ONLINE · ${online.length}`))
  else if (inVoice.length) {
    head = make('div', 'hv-rail-head hv-rail-head-spacer')
    head.setAttribute('aria-hidden', 'true')
  }
  group('hv-rail-online', head, [...online.map((f) => friendTile(home, f)), inviteTile(home)], online.length > 0)
  if (offline.length) group('hv-rail-offline', headOf(tr(`Hors ligne (${offline.length})`, `Offline (${offline.length})`)), offline.map((f) => friendTile(home, f)))
  return rail
}
