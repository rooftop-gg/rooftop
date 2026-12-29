import { accountsOf } from './accounts'
import { openAgentServers } from './agent-servers'
import { openAnswer } from './answers/answer'
import { openCatchup } from './catchup'
import { openDoor } from './door'
import { openPlaceE2ee } from './e2ee'
import { openEvents } from './events'
import { openFiles } from './files'
import { openHooks } from './hooks'
import { openMembers } from './members'
import { openModeration } from './moderation'
import { openNotify } from './notify'
import { openPage } from './page'
import { openReads } from './reads'
import { openRights } from './rights'
import { openRooms } from './rooms'
import { openPlaceSafety } from './safety'
import { socketsOf } from './sockets'
import { openState } from './state'
import type { Given, Live, Parts, Place } from './types'
import { openVoice } from './voice'
import { openWatch } from './watch'

/**
 * One place: its people, its channels and what is said there. It listens to nothing itself: a
 * listener hands it the requests and the sockets that are for it, so one server holds one place
 * or many.
 */
export function openPlace(given: Given): Live {
  const place = openState(given) as Place
  const parts: Parts = {
    members: openMembers(place),
    rights: openRights(place),
    rooms: openRooms(place),
    voice: openVoice(place),
    moderation: openModeration(place),
    safety: openPlaceSafety(place),
    reads: openReads(place),
    notify: openNotify(place),
    catchup: openCatchup(place),
    watch: openWatch(place),
    hooks: openHooks(place),
    door: openDoor(place),
    page: openPage(place),
    files: openFiles(place),
    e2ee: openPlaceE2ee(place),
    events: openEvents(place),
  }
  Object.assign(place, parts)
  const { store } = place
  // Once (atomic inside separateVoiceText): strictly separate voice rooms and text channels.
  if (store.setting('voice_text_separated_v1') !== '1') {
    store.separateVoiceText(!!given.open)
  }
  for (const one of store.pauses()) place.moderation.timePause(one.room, one.member, one.until)
  place.voice.restore()
  for (const ch of store.channels()) if (ch.kind === 'voice' && ch.ephemeral) place.rooms.expireIfEmpty(ch.id)

  const answer = openAnswer(place)
  const live: Live = {
    slug: given.slug,
    address: given.address,
    store,
    info: place.page.info,
    checkAfk: place.voice.checkAfk,
    checkEvents: place.events.checkEvents,
    answer: (request, bun) => answer(live, request, bun),
    ...socketsOf(place),
    ...accountsOf(place),
    ...openAgentServers(place),
  }
  return live
}
