import { bannerColor } from '../../../shared/banners'
import { cleanMood } from '../../../shared/home'
import { isPresetAvatar } from '../../../shared/profiles'
import { cleanName, isImageType, type ClientMessage } from '../../../shared/protocol'
import { canEditOtherMemberMood, canRenameOtherMember } from '../../../shared/roles'
import { rateMessage } from '../../counts/usage'
import { hasForbiddenIdentityText, isReservedOfficialName } from '../../services/safety'
import { base64url } from '../keys'
import { enrol } from '../passkey'
import type { From, Handlers, Place } from '../types'

/** What someone changes about themselves: name, picture, profile, passkeys, devices, and their note after a call. */
export const accountMessages = (place: Place) => {
  const { given, store, waiting, tell, fail } = place
  const rate = ({ ws, id }: From, message: Extract<ClientMessage, { t: 'rate_check' | 'rate' | 'rate_skip' }>): void => {
    // Never guests: the note is an account's.
    const account = store.accountOfMember(id)
    const answer = account ? rateMessage(given.rating, account, message) : message.t === 'rate_check' ? { t: 'rate_none' as const } : null
    if (answer) tell(ws, answer)
  }
  return {
    rate_check: rate, rate, rate_skip: rate,
    passkey({ ws, id }, message) {
      if (message.op === 'begin') {
        ws.data.enrol = base64url(crypto.getRandomValues(new Uint8Array(24)))
        return tell(ws, place.door.accountOf(id, ws.data.enrol))
      }
      if (message.op === 'add') {
        const bound = store.accountOfMember(id)
        if (bound && (!ws.data.accountAuthed || given.isSidRevoked?.(bound, ws.data.sid ?? undefined))) return fail(ws, 'forbidden')
        // What a new passkey signs is asked for once and used once.
        const challenge = ws.data.enrol
        ws.data.enrol = ''
        const made = challenge ? enrol(message.made, { challenge, rp: ws.data.rp }) : null
        if (!made || store.passkeysOf(id).length >= 10) return fail(ws, 'bad')
        if (!store.addPasskey(made, id, cleanName(message.made.label) || 'Passkey', ws.data.sid ?? null)) return fail(ws, 'bad')
      } else if (message.op === 'remove') store.removePasskey(String(message.id ?? ''), id)
      else return fail(ws, 'bad')
      return tell(ws, place.door.accountOf(id))
    },
    device({ ws, id }, message) {
      if (message.op !== 'code') return fail(ws, 'bad')
      const bound = store.accountOfMember(id)
      if (bound && ((!ws.data.accountAuthed && !ws.data.sid) || given.isSidRevoked?.(bound, ws.data.sid ?? undefined))) return fail(ws, 'forbidden')
      return tell(ws, { t: 'code', ...place.door.newCode(id, ws.data.sid ?? null) })
    },
    approve({ ws, id }, message) {
      const bound = store.accountOfMember(id)
      if (bound && ((!ws.data.accountAuthed && !ws.data.sid) || given.isSidRevoked?.(bound, ws.data.sid ?? undefined))) return tell(ws, { t: 'approved', ok: false })
      const held = waiting.get(String(message.pass ?? ''))
      if (!held || held.until < Date.now() || held.ws.data.id) return tell(ws, { t: 'approved', ok: false })
      store.linkDevice(held.device, id, ws.data.sid ?? null)
      held.ws.data.sid = ws.data.sid ?? null
      place.door.comeIn(held.ws, id)
      return tell(ws, { t: 'approved', ok: true })
    },
    claim({ ws, id }, message) {
      if (!place.door.claim(id, message.key)) return fail(ws, 'forbidden')
      place.members.announce(id)
      place.rights.changed({ memberIds: new Set([id]) })
    },
    rename({ ws, id, me, placeAdmin }, message) {
      const name = cleanName(message.name)
      if (!name || hasForbiddenIdentityText(name)) return fail(ws, 'bad')
      // Someone else's name: Single Source of Truth (`placeCaps.renameOthers` + `outranks`).
      // On the shared hub: Owner & Admin (never Mod); on private servers: Mod+.
      if (typeof message.member === 'string' && message.member !== id) {
        const target = place.members.roleOf(message.member)
        if (!target) return fail(ws, 'bad')
        const changingTarget = name.toLowerCase() !== target.name.toLowerCase()
        const targetReclaimingHandle = Boolean(target.account && target.handle && name.toLowerCase() === target.handle.toLowerCase())
        if (changingTarget && !targetReclaimingHandle && isReservedOfficialName(name)) return fail(ws, 'bad')
        const pCaps = place.rights.placeCaps(id, me)
        if (!canRenameOtherMember(me, target, pCaps, store.roles())) return fail(ws, 'forbidden')
        if (place.door.nameInUse(name, target.id)) return fail(ws, 'name_taken')
        store.rename(target.id, name)
        const backToHandle = Boolean(target.account && target.handle && name.toLowerCase() === target.handle.toLowerCase())
        store.setNamed(target.id, !backToHandle)
        store.setLocalNamed(target.id, false)
        place.members.announce(target.id)
        return
      }
      const reclaimingHandle = Boolean(me.account && me.handle && name.toLowerCase() === me.handle.toLowerCase())
      if (name.toLowerCase() !== me.name.toLowerCase() && !reclaimingHandle && isReservedOfficialName(name)) return fail(ws, 'bad')
      if (store.named(id) && !placeAdmin && !reclaimingHandle) return fail(ws, 'forbidden')
      if (place.door.nameInUse(name, id)) return fail(ws, 'name_taken')
      if (reclaimingHandle && store.named(id)) store.setNamed(id, false)
      const homeDisplay = me.account ? cleanName(given.accountDisplayName?.of(me.account) ?? '') : ''
      const expectedHomeName = homeDisplay || me.handle || ''
      const matchesHome = Boolean(expectedHomeName && name.toLowerCase() === expectedHomeName.toLowerCase())
      store.setLocalNamed(id, Boolean(me.account) && !matchesHome)
      store.rename(id, name)
      place.members.announce(id)
    },
    avatar({ ws, id }, message) {
      const chosen = typeof message.file === 'string' ? store.file(message.file) : null
      if (message.file !== null && (!chosen || !isImageType(chosen.type))) return fail(ws, 'bad')
      // On a hosted server, the front desk owns account avatars so an older device with a stale local cache
      // can never overwrite a room back to a previous photo.
      const account = store.accountOfMember(id)
      if (given.accountAvatar && account && given.accountAvatar.of(account) !== undefined) {
        place.members.announce(id)
        return
      }
      store.setAvatar(id, message.file)
      place.members.announce(id)
    },
    profile({ ws, id, me, placeAdmin }, message) {
      // Atomic profile presentation update on this server (name, avatar/preset, mood, primary color).
      const nextName = message.name !== undefined ? cleanName(message.name) : undefined
      const nextMood = message.mood !== undefined ? (message.mood === null ? null : cleanMood(message.mood)) : undefined
      const reclaimingProfileHandle = Boolean(nextName && me.account && me.handle && nextName.toLowerCase() === me.handle.toLowerCase())
      if (
        (nextName && (hasForbiddenIdentityText(nextName) || (nextName.toLowerCase() !== me.name.toLowerCase() && !reclaimingProfileHandle && isReservedOfficialName(nextName))))
        || (nextMood && hasForbiddenIdentityText(nextMood))
      ) {
        return fail(ws, 'bad')
      }
      if (nextName !== undefined) {
        // Only a signed-in account's ES256-verified `handle` may clear an admin `named` lock.
        const reclaimingHandle = Boolean(me.account && me.handle && nextName && nextName.toLowerCase() === me.handle.toLowerCase())
        if (nextName && nextName !== me.name && (reclaimingHandle || !store.named(id) || placeAdmin) && !place.door.nameInUse(nextName, id)) {
          if (!me.handle && !me.account) store.setProfileMeta(id, { handle: me.name })
          if (reclaimingHandle && store.named(id)) store.setNamed(id, false)
          const homeDisplay = me.account ? cleanName(given.accountDisplayName?.of(me.account) ?? '') : ''
          const expectedHomeName = homeDisplay || me.handle || ''
          const matchesHome = Boolean(expectedHomeName && nextName.toLowerCase() === expectedHomeName.toLowerCase())
          store.setLocalNamed(id, Boolean(me.account) && !matchesHome)
          store.rename(id, nextName)
        }
      }
      if (message.avatar !== undefined) {
        if (message.avatar === null || message.avatar === '') {
          store.setPersonaAvatar(id, null)
        } else if (message.avatar === 'none') {
          store.setPersonaAvatar(id, 'none')
        } else if (typeof message.avatar === 'string') {
          const av = message.avatar
          const ok = isPresetAvatar(av) || !!store.file(av)?.type.startsWith('image/') || !!given.accountAvatar?.has?.(av)
          if (ok) store.setPersonaAvatar(id, av)
        }
      }
      if (nextMood !== undefined) {
        if (me.account && given.accountMood && (nextMood ?? '') === (given.accountMood.of(me.account) ?? '')) {
          if (me.mood !== null) store.setMood(id, null)
        } else {
          store.setMood(id, nextMood)
        }
      }
      const patch: { color?: string | null } = {}
      if (message.color !== undefined) patch.color = message.color ? bannerColor(message.color) : null
      if (Object.keys(patch).length) store.setProfileMeta(id, patch)
      place.members.announce(id)
    },
    set_mood({ ws, id, me }, message) {
      const targetId = typeof message.member === 'string' && message.member ? message.member : id
      const target = place.members.roleOf(targetId)
      if (!target) return fail(ws, 'bad')
      const cleaned = cleanMood(message.mood)
      if (target.id !== id) {
        const pCaps = place.rights.placeCaps(id, me)
        if (!canEditOtherMemberMood(me, target, pCaps, store.roles(), Boolean(target.account && given.accountMood?.set && cleaned))) {
          return fail(ws, 'forbidden')
        }
      }
      if (cleaned && hasForbiddenIdentityText(cleaned)) return fail(ws, 'bad')
      if (target.account && given.accountMood?.set) {
        const synced = given.accountMood.set(target.account, cleaned)
        if (synced) {
          if (target.mood !== null) store.setMood(target.id, null)
          // setAccountMood fires onMood -> syncMood when the value changed; announce if it was already equal locally.
          if (target.mood !== null) place.members.announce(target.id)
          return
        }
      }
      store.setMood(target.id, cleaned)
      place.members.announce(target.id)
    },
  } satisfies Partial<Handlers>
}
