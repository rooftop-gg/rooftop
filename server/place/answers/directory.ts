import { readPass } from '../../../shared/account'
import { leads, owns, stepIn } from '../../../shared/roles'
import { readBoundedText } from '../../host/front/body'
import type { Place } from '../types'

/** What a place says of its rooms over HTTP to someone who belongs. */
export const directoryAnswers = (place: Place) => {
  const { given, store, sockets, voices } = place

  async function who(request: Request, url: URL, pathname: string): Promise<Response> {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    const bodyText = await readBoundedText(request, 4096)
    if (bodyText === null) return new Response(null, { status: 413, headers })
    const rawClaim = await readPass(bodyText.slice(0, 2001), given.accountKey, place.door.rpOf(url.hostname))
    const claim = rawClaim && !rawClaim.agent && !given.isSidRevoked?.(rawClaim.account, rawClaim.sid) ? rawClaim : null
    const member = claim ? place.members.withRole(store.memberOfAccount(claim.account)) : null
    // Whoever owns the place, Rooftop's own owner on the shared hub included, deletes it: leaving would leave it to nobody.
    const runsIt = !!claim && (owns(null, member) || !!(given.open && given.isPlatformOwner?.(claim.account)))
    // The place everyone shares is anyone's on an account, before they ever came in.
    // Globally barred accounts are refused everywhere (both open hub and private spaces).
    const welcome = !!claim && !given.barred(claim.account) && (given.open ? !member?.banned : !!member && !member.banned && !member.left)
    if (!welcome) {
      // Banned, removed, already gone or never in: off their own list, and nothing else. The same answer for all of them,
      // the ban and the membership stay as they are. Whoever runs the place is still refused.
      if (pathname === '/api/leave' && claim && !runsIt) {
        given.onLeft?.(claim.account)
        return new Response(null, { status: 204, headers })
      }
      return new Response(null, { status: 403, headers })
    }
    if (pathname === '/api/leave') {
      // Regular signed-in accounts may also leave the shared open hub (even before their first WS visit) and rejoin anytime.
      if (runsIt) return new Response(null, { status: 403, headers })
      if (member && !member.left) {
        store.setLeft(member.id, true)
        place.voice.putOut(member.id, 'left')
        place.members.announce(member.id)
      }
      if (claim) given.onLeft?.(claim.account)
      return new Response(null, { status: 204, headers })
    }
    // Departed members (including on the shared open hub) cannot inspect rooms until they explicitly rejoin,
    // which also ensures leaving can never bypass per-room bans tied to `member.id`.
    if (member?.left) return new Response(null, { status: 403, headers })
    const who = member?.id ?? ''
    const key = member && place.rights.mayInvite(member.id) ? place.door.invite() : ''
    const here = [...new Set([...sockets.keys(), ...voices.keys()])].flatMap((id) => {
      if (place.members.isHiddenMember(id, who)) return []
      const row = store.member(id)
      return row ? [row] : []
    })
    // Private rooms and rooms one is banned from are never exposed in /api/who.
    const rooms = store.channels().filter((channel) => channel.kind === 'voice' && (member ? place.rights.enters(channel, member) : place.rights.openToAllRoom(channel))).map((channel) => {
      const inRoom = here.filter((row) => voices.get(row.id)?.channel === channel.id).sort((a, b) => a.name.localeCompare(b.name))
      const present = inRoom.map((row) => {
        const voice = voices.get(row.id)
        const step = stepIn(channel, place.members.withRole(row))
        const rank = step === 'owner' ? 'owner' : step === 'mod' ? 'mod' : ''
        const avatar = place.members.avatarOf(row)
        return {
          name: row.name,
          ...(avatar ? { avatar } : {}),
          ...(voice?.screen ? { screen: true as const } : {}),
          ...(voice?.cam ? { cam: true as const } : {}),
          ...(voice?.muted ? { muted: true as const } : {}),
          ...(voice?.deafened ? { deafened: true as const } : {}),
          ...(rank ? { rank } : {}),
        }
      })
      return {
        id: channel.id,
        name: channel.name,
        people: inRoom.map((row) => row.name),
        present,
        ...(given.open && !channel.ephemeral ? { permanent: true as const } : {}),
        ...(channel.ephemeral ? { ephemeral: true as const } : {}),
        ...(channel.topic ? { topic: channel.topic } : {}),
        ...(channel.image ? { image: channel.image } : {}),
        ...(channel.tag ? { tag: channel.tag } : {}),
        ...(channel.readonly ? { readonly: true as const } : {}),
        ...(channel.noInvite ? { noInvite: true as const } : {}),
        ...(member && leads(channel, member) ? { mine: true as const } : {}),
      }
    })
    return Response.json({ people: here.map((row) => row.name), rooms, written: store.writtenByOthers(who, place.rooms.hiddenTexts(who)), ...(key ? { invite: key } : {}), ...(member?.admin ? { admin: true } : {}), ...(member?.mod ? { mod: true } : {}) }, { headers })
  }

  return { who }
}
