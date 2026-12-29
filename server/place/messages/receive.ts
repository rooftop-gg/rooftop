import type { ServerWebSocket } from 'bun'
import type { Channel, ClientMessage } from '../../../shared/protocol'
import { isPlaceAdmin, owns, ownsOrAdmin as ownsOrAdminIn } from '../../../shared/roles'
import type { From, Handlers, Place, Session } from '../types'
import { accountMessages } from './account'
import { channelsMessages } from './channels'
import { chatMessages } from './chat'
import { eventsMessages } from './events'
import { moderationMessages } from './moderation'
import { rolesMessages } from './roles'
import { roomsMessages } from './rooms'
import { settingsMessages } from './settings'
import { voiceMessages } from './voice'
import { watchMessages } from './watch'
import { webhooksMessages } from './webhooks'

/** A message from someone who is in: handed to what answers its kind, with who sent it. A kind nobody knows says nothing. */
export const openReceive = (place: Place) => {
  const { fail } = place
  const all: Handlers = {
    ...accountMessages(place), ...chatMessages(place), ...moderationMessages(place), ...roomsMessages(place),
    ...channelsMessages(place), ...rolesMessages(place), ...voiceMessages(place), ...watchMessages(place), ...webhooksMessages(place),
    ...settingsMessages(place), ...eventsMessages(place),
    e2ee({ ws, id }, message) {
      const { t: _t, ...op } = message
      place.e2ee.handle(ws, id, op)
    },
  }
  const handlers = new Map<string, (from: From, message: never) => void>(Object.entries(all))

  return (ws: ServerWebSocket<Session>, message: ClientMessage): void => {
    const id = ws.data.id
    if (!id) return
    const me = place.members.roleOf(id)
    if (!me) return
    // Whoever owns the place itself: its owner on a server of one's own, the hub's on the hub (its own rooms alone).
    const placeOwner = owns(null, me)
    // System `admin` role carries PERM_ALL below `owner`: manages server settings, channels, and webhooks,
    // while strictly preserving owner-only delete-server, transfer-ownership, and higher-rank protection.
    const placeAdmin = isPlaceAdmin(me)
    const ownsOrAdmin = (room: Channel | null | undefined): boolean => ownsOrAdminIn(room, me)
    const admin = (): boolean => { if (!placeOwner) fail(ws, 'forbidden'); return placeOwner }
    handlers.get(message.t)?.({ ws, id, me, placeOwner, placeAdmin, ownsOrAdmin, admin }, message as never)
  }
}
